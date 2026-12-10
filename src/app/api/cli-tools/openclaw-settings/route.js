"use server";

import { NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import {
  OPENCODE_ANTHROPIC_PROVIDER,
  OPENCODE_OPENAI_PROVIDER,
  isAnthropicNativeModel,
  stripOpenCodeProviderPrefix,
  toOpenCodeModelRef,
} from "@/shared/utils/opencodeConfig";

const execAsync = promisify(exec);

// OpenClaw 2026.5.x writes agents[].model as either a plain string
// (legacy) or as an object `{ primary, fallbacks }`. Normalize to the
// string id so downstream consumers can call `.startsWith()` safely.
const resolveAgentModel = (m) => {
  if (typeof m === "string") return m;
  if (m && typeof m === "object") return m.primary ?? "";
  return "";
};

const getOpenClawDir = () => path.join(os.homedir(), ".openclaw");
const getOpenClawSettingsPath = () => path.join(getOpenClawDir(), "openclaw.json");

// Check if openclaw CLI is installed (via which/where or config file exists)
const checkOpenClawInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where openclaw" : "which openclaw";
    // On Windows, inject %APPDATA%\npm into PATH so npm global packages are found
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(getOpenClawSettingsPath());
      return true;
    } catch {
      return false;
    }
  }
};

// Read current settings.json
const readSettings = async () => {
  try {
    const settingsPath = getOpenClawSettingsPath();
    const content = await fs.readFile(settingsPath, "utf-8");
    // Tolerate JSONC (trailing commas) and treat unparseable files as "no config"
    // rather than throwing a 500 that the UI misreads as "tool not installed".
    const stripped = content.replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(stripped);
  } catch (error) {
    return null;
  }
};

// Check if settings has 9Router config
const has9RouterConfig = (settings) => {
  if (!settings || !settings.models || !settings.models.providers) return false;
  return !!(settings.models.providers[OPENCODE_OPENAI_PROVIDER] || settings.models.providers[OPENCODE_ANTHROPIC_PROVIDER]);
};

// Read per-agent models.json and return current model id (without "9router/" or "9router-anthropic/" prefix)
const readAgentModel = async (agentDir) => {
  try {
    const modelsPath = path.join(agentDir, "models.json");
    const content = await fs.readFile(modelsPath, "utf-8");
    const data = JSON.parse(content);
    const models =
      data?.providers?.[OPENCODE_ANTHROPIC_PROVIDER]?.models ||
      data?.providers?.[OPENCODE_OPENAI_PROVIDER]?.models;
    return models?.[0]?.id || null;
  } catch {
    return null;
  }
};

// GET - Check openclaw CLI and read current settings
export async function GET() {
  try {
    const isInstalled = await checkOpenClawInstalled();
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        settings: null,
        message: "Open Claw CLI is not installed",
      });
    }

    const settings = await readSettings();

    // Enrich agents list with current per-agent model from models.json.
    // Coerce agent.model to its string id when OpenClaw stores it as
    // `{ primary, fallbacks }` so downstream `.startsWith()` calls work.
    const agentList = settings?.agents?.list || [];
    const enrichedAgents = await Promise.all(
      agentList.map(async (agent) => {
        const agentModel = agent.agentDir ? await readAgentModel(agent.agentDir) : null;
        return { ...agent, model: resolveAgentModel(agent.model), currentModel: agentModel };
      })
    );

    return NextResponse.json({
      installed: true,
      settings,
      agents: enrichedAgents,
      has9Router: has9RouterConfig(settings),
      settingsPath: getOpenClawSettingsPath(),
    });
  } catch (error) {
    console.log("Error checking openclaw settings:", error);
    return NextResponse.json({ error: "Failed to check openclaw settings" }, { status: 500 });
  }
}

// Write per-agent models.json using native Anthropic protocol for Claude-format providers
const writeAgentModels = async (agentDir, model, baseUrl, apiKey) => {
  await fs.mkdir(agentDir, { recursive: true });
  const modelsPath = path.join(agentDir, "models.json");
  let existing = {};
  try {
    const content = await fs.readFile(modelsPath, "utf-8");
    existing = JSON.parse(content);
  } catch { /* No existing */ }

  if (!existing.providers) existing.providers = {};
  const cleanModel = stripOpenCodeProviderPrefix(model);
  const isAnthropic = isAnthropicNativeModel(cleanModel);
  const targetKey = isAnthropic ? OPENCODE_ANTHROPIC_PROVIDER : OPENCODE_OPENAI_PROVIDER;
  const staleKey = isAnthropic ? OPENCODE_OPENAI_PROVIDER : OPENCODE_ANTHROPIC_PROVIDER;
  delete existing.providers[staleKey];
  existing.providers[targetKey] = {
    baseUrl,
    apiKey: apiKey || "your_api_key",
    api: isAnthropic ? "anthropic-messages" : "openai-completions",
    models: [{ id: cleanModel, name: cleanModel.split("/").pop() || cleanModel }],
  };
  await fs.writeFile(modelsPath, JSON.stringify(existing, null, 2));
};

// POST - Update 9Router settings (merge with existing settings)
export async function POST(request) {
  try {
    // agentModels: { [agentId]: modelId } for per-agent override
    const { baseUrl, apiKey, model, agentModels = {} } = await request.json();
    
    if (!baseUrl || !model) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    const openclawDir = getOpenClawDir();
    const settingsPath = getOpenClawSettingsPath();

    await fs.mkdir(openclawDir, { recursive: true });

    let settings = {};
    try {
      const existingSettings = await fs.readFile(settingsPath, "utf-8");
      settings = JSON.parse(existingSettings);
    } catch { /* No existing settings */ }

    if (!settings.agents) settings.agents = {};
    if (!settings.agents.defaults) settings.agents.defaults = {};
    if (!settings.agents.defaults.model) settings.agents.defaults.model = {};
    if (!settings.agents.defaults.models) settings.agents.defaults.models = {};
    if (!settings.models) settings.models = {};
    if (!settings.models.providers) settings.models.providers = {};

    const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
    const cleanPrimary = stripOpenCodeProviderPrefix(model);
    const fullModelId = toOpenCodeModelRef(cleanPrimary);

    // Remove all old 9router/* and 9router-anthropic/* entries from agents.defaults.models
    Object.keys(settings.agents.defaults.models)
      .filter((k) => k.startsWith(`${OPENCODE_OPENAI_PROVIDER}/`) || k.startsWith(`${OPENCODE_ANTHROPIC_PROVIDER}/`))
      .forEach((k) => { delete settings.agents.defaults.models[k]; });

    // Update default model
    settings.agents.defaults.model.primary = fullModelId;

    // Collect all unique models (default + per-agent)
    const allModelIds = new Set([cleanPrimary]);
    Object.values(agentModels).forEach((m) => { if (m) allModelIds.add(stripOpenCodeProviderPrefix(m)); });

    // Add fresh 9router models to allowlist
    allModelIds.forEach((m) => {
      settings.agents.defaults.models[toOpenCodeModelRef(m)] = {};
    });

    // Remove old 9router model from each agent in agents.list. The
    // model field may be a plain string or `{ primary, fallbacks }`.
    if (settings.agents.list) {
      settings.agents.list = settings.agents.list.map((agent) => {
        const resolved = resolveAgentModel(agent.model);
        if (resolved.startsWith(`${OPENCODE_OPENAI_PROVIDER}/`) || resolved.startsWith(`${OPENCODE_ANTHROPIC_PROVIDER}/`)) {
          const { model: _, ...rest } = agent;
          return rest;
        }
        return agent;
      });
    }

    // Split Anthropic-native models (minimaxapi, claude, ...) onto native anthropic-messages
    // and OpenAI-native models (mistralvibe, ...) onto openai-completions.
    const anthropicModels = [...allModelIds].filter((m) => isAnthropicNativeModel(m));
    const openaiModels = [...allModelIds].filter((m) => !isAnthropicNativeModel(m));

    if (openaiModels.length > 0) {
      settings.models.providers[OPENCODE_OPENAI_PROVIDER] = {
        baseUrl: normalizedBaseUrl,
        apiKey: apiKey || "your_api_key",
        api: "openai-completions",
        models: openaiModels.map((m) => ({ id: m, name: m.split("/").pop() || m })),
      };
    } else {
      delete settings.models.providers[OPENCODE_OPENAI_PROVIDER];
    }

    if (anthropicModels.length > 0) {
      settings.models.providers[OPENCODE_ANTHROPIC_PROVIDER] = {
        baseUrl: normalizedBaseUrl,
        apiKey: apiKey || "your_api_key",
        api: "anthropic-messages",
        models: anthropicModels.map((m) => ({ id: m, name: m.split("/").pop() || m })),
      };
    } else {
      delete settings.models.providers[OPENCODE_ANTHROPIC_PROVIDER];
    }

    // Set per-agent model in agents.list and write models.json
    if (settings.agents.list) {
      settings.agents.list = settings.agents.list.map((agent) => {
        const agentModel = agentModels[agent.id];
        if (agentModel) return { ...agent, model: toOpenCodeModelRef(agentModel) };
        return agent;
      });

      // Write per-agent models.json for agents with agentDir
      await Promise.all(
        settings.agents.list.map(async (agent) => {
          if (!agent.agentDir) return;
          const agentModel = agentModels[agent.id];
          const modelToWrite = agentModel || cleanPrimary; // fallback to default
          await writeAgentModels(agent.agentDir, modelToWrite, normalizedBaseUrl, apiKey);
        })
      );
    }

    await fs.writeFile(settingsPath, JSON.stringify(settings, null, 2));

    return NextResponse.json({
      success: true,
      message: "Open Claw settings applied successfully!",
      settingsPath,
    });
  } catch (error) {
    console.log("Error updating openclaw settings:", error);
    return NextResponse.json({ error: "Failed to update openclaw settings" }, { status: 500 });
  }
}

// DELETE - Remove 9Router settings only (keep other settings)
export async function DELETE() {
  try {
    const settingsPath = getOpenClawSettingsPath();

    // Read existing settings
    let settings = {};
    try {
      const existingSettings = await fs.readFile(settingsPath, "utf-8");
      settings = JSON.parse(existingSettings);
    } catch (error) {
      if (error.code === "ENOENT") {
        return NextResponse.json({
          success: true,
          message: "No settings file to reset",
        });
      }
      throw error;
    }

    // Remove 9Router & 9router-anthropic from models.providers
    if (settings.models && settings.models.providers) {
      delete settings.models.providers[OPENCODE_OPENAI_PROVIDER];
      delete settings.models.providers[OPENCODE_ANTHROPIC_PROVIDER];
      
      // Remove providers object if empty
      if (Object.keys(settings.models.providers).length === 0) {
        delete settings.models.providers;
      }
    }

    // Remove 9router & 9router-anthropic models from agents.defaults.models allowlist
    if (settings.agents?.defaults?.models) {
      const keysToRemove = Object.keys(settings.agents.defaults.models).filter(
        (k) => k.startsWith(`${OPENCODE_OPENAI_PROVIDER}/`) || k.startsWith(`${OPENCODE_ANTHROPIC_PROVIDER}/`)
      );
      for (const key of keysToRemove) {
        delete settings.agents.defaults.models[key];
      }
      if (Object.keys(settings.agents.defaults.models).length === 0) {
        delete settings.agents.defaults.models;
      }
    }

    // Reset agents.defaults.model.primary if it uses 9router
    const primary = settings.agents?.defaults?.model?.primary || "";
    if (primary.startsWith(`${OPENCODE_OPENAI_PROVIDER}/`) || primary.startsWith(`${OPENCODE_ANTHROPIC_PROVIDER}/`)) {
      delete settings.agents.defaults.model.primary;
    }

    // Write updated settings
    await fs.writeFile(settingsPath, JSON.stringify(settings, null, 2));

    return NextResponse.json({
      success: true,
      message: "9Router settings removed successfully",
    });
  } catch (error) {
    console.log("Error resetting openclaw settings:", error);
    return NextResponse.json({ error: "Failed to reset openclaw settings" }, { status: 500 });
  }
}
