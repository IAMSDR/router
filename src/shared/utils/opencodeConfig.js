import { PROVIDERS } from "open-sse/config/providers.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { ALIAS_TO_ID } from "@/shared/constants/providers";
import { PROVIDER_ID_TO_ALIAS } from "@/shared/constants/models";

export const OPENCODE_OPENAI_PROVIDER = "9router";
export const OPENCODE_ANTHROPIC_PROVIDER = "9router-anthropic";

const ALIAS_TO_PROVIDER_ID = {
  ...Object.fromEntries(Object.entries(PROVIDER_ID_TO_ALIAS).map(([id, alias]) => [alias, id])),
  ...ALIAS_TO_ID,
};

/**
 * Resolve provider ID from a prefixed model string like "minimaxapi/MiniMax-M3".
 */
export function resolveProviderIdFromModel(fullModelId) {
  if (!fullModelId || typeof fullModelId !== "string") return null;
  const slash = fullModelId.indexOf("/");
  if (slash <= 0) return null;
  const prefix = fullModelId.slice(0, slash).trim();
  return ALIAS_TO_PROVIDER_ID[prefix] || prefix;
}

/**
 * True when the upstream provider speaks native Anthropic Messages API (`format: "claude"`),
 * so OpenCode should connect via `@ai-sdk/anthropic` (`/v1/messages`) without OpenAI double-bridging.
 */
export function isAnthropicNativeModel(fullModelId) {
  const providerId = resolveProviderIdFromModel(fullModelId);
  if (!providerId) return false;
  if (providerId.startsWith("anthropic-compatible")) return true;
  return PROVIDERS[providerId]?.format === "claude";
}

/**
 * Strip known OpenCode 9Router provider prefixes ("9router/" or "9router-anthropic/").
 */
export function stripOpenCodeProviderPrefix(value) {
  if (!value || typeof value !== "string") return "";
  if (value.startsWith(`${OPENCODE_ANTHROPIC_PROVIDER}/`)) {
    return value.slice(OPENCODE_ANTHROPIC_PROVIDER.length + 1);
  }
  if (value.startsWith(`${OPENCODE_OPENAI_PROVIDER}/`)) {
    return value.slice(OPENCODE_OPENAI_PROVIDER.length + 1);
  }
  return value;
}

/**
 * Prefix a model ID with the matching OpenCode provider ("9router-anthropic/..." or "9router/...").
 */
export function toOpenCodeModelRef(fullModelId) {
  const clean = stripOpenCodeProviderPrefix(fullModelId);
  if (!clean) return "";
  const ocProvider = isAnthropicNativeModel(clean)
    ? OPENCODE_ANTHROPIC_PROVIDER
    : OPENCODE_OPENAI_PROVIDER;
  return `${ocProvider}/${clean}`;
}

/**
 * Build updated `opencode.json` provider/model/agent fields while routing Claude-format built-ins
 * natively through `@ai-sdk/anthropic` (`/v1/messages`) and keeping OpenAI models on `@ai-sdk/openai-compatible`.
 */
export function applyOpenCodeProvidersConfig(existingConfig, {
  baseUrl,
  apiKey,
  models = [],
  activeModel,
  subagentModel,
  buildVariants = null,
}) {
  const config = existingConfig && typeof existingConfig === "object"
    ? JSON.parse(JSON.stringify(existingConfig))
    : {};

  const normalizedBaseUrl = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
  const list = Array.isArray(models)
    ? models.map(stripOpenCodeProviderPrefix).filter(Boolean)
    : [];

  if (!config.provider) config.provider = {};

  const existingOpenAI = config.provider[OPENCODE_OPENAI_PROVIDER] || {};
  const existingAnthropic = config.provider[OPENCODE_ANTHROPIC_PROVIDER] || {};

  const openaiModels = { ...(existingOpenAI.models || {}) };
  const anthropicModels = { ...(existingAnthropic.models || {}) };

  for (const m of list) {
    const isAnthropic = isAnthropicNativeModel(m);
    const targetMap = isAnthropic ? anthropicModels : openaiModels;
    const staleMap = isAnthropic ? openaiModels : anthropicModels;
    // Remove from the other provider map so models never remain duplicated across both entries.
    delete staleMap[m];

    const entry = {
      name: m,
      modalities: { input: ["text", "image"], output: ["text"] },
    };
    const slash = m.indexOf("/");
    if (slash > 0) {
      const providerId = resolveProviderIdFromModel(m);
      const modelId = m.slice(slash + 1);
      const caps = getCapabilitiesForModel(providerId, modelId);
      if (caps?.contextWindow || caps?.maxOutput) {
        entry.limit = {
          ...(caps.contextWindow ? { context: caps.contextWindow } : {}),
          ...(caps.maxOutput ? { output: caps.maxOutput } : {}),
        };
      }
    }
    // Always regenerate variants from the active model capability table so stale/invalid levels are replaced cleanly.
    const variants = typeof buildVariants === "function" ? buildVariants(m, isAnthropic) : null;
    if (variants) entry.variants = variants;
    targetMap[m] = entry;
  }

  if (Object.keys(openaiModels).length > 0) {
    config.provider[OPENCODE_OPENAI_PROVIDER] = {
      npm: existingOpenAI.npm || "@ai-sdk/openai-compatible",
      ...existingOpenAI,
      options: {
        ...(existingOpenAI.options || {}),
        baseURL: normalizedBaseUrl,
        apiKey,
      },
      models: openaiModels,
    };
  } else {
    delete config.provider[OPENCODE_OPENAI_PROVIDER];
  }

  if (Object.keys(anthropicModels).length > 0) {
    config.provider[OPENCODE_ANTHROPIC_PROVIDER] = {
      ...existingAnthropic,
      npm: "@ai-sdk/anthropic",
      options: {
        ...(existingAnthropic.options || {}),
        baseURL: normalizedBaseUrl,
        apiKey,
      },
      models: anthropicModels,
    };
  } else {
    delete config.provider[OPENCODE_ANTHROPIC_PROVIDER];
  }

  if (activeModel === "") {
    config.model = "";
  } else {
    const resolvedActive = stripOpenCodeProviderPrefix(activeModel) || list[0];
    if (resolvedActive) {
      config.model = toOpenCodeModelRef(resolvedActive);
    }
  }

  const resolvedSubagent = stripOpenCodeProviderPrefix(subagentModel)
    || stripOpenCodeProviderPrefix(activeModel)
    || list[0];
  if (resolvedSubagent) {
    if (!config.agent) config.agent = {};
    config.agent.explorer = {
      description: "Fast explorer subagent for codebase exploration",
      mode: "subagent",
      model: toOpenCodeModelRef(resolvedSubagent),
    };
  }

  return config;
}

/**
 * Inspect an opencode.json config and extract unified 9Router models, active model, subagent, and baseURL.
 */
export function readOpenCode9RouterSummary(config) {
  if (!config?.provider) {
    return { has9Router: false, models: [], baseURL: null, activeModel: null, subagentModel: null };
  }
  const openaiProv = config.provider[OPENCODE_OPENAI_PROVIDER];
  const anthropicProv = config.provider[OPENCODE_ANTHROPIC_PROVIDER];
  const has9Router = Boolean(openaiProv || anthropicProv);
  const models = Array.from(new Set([
    ...Object.keys(anthropicProv?.models || {}),
    ...Object.keys(openaiProv?.models || {}),
  ]));
  const baseURL = anthropicProv?.options?.baseURL || openaiProv?.options?.baseURL || null;
  const activeRaw = typeof config.model === "string" ? config.model : "";
  const activeModel = (activeRaw.startsWith(`${OPENCODE_OPENAI_PROVIDER}/`) || activeRaw.startsWith(`${OPENCODE_ANTHROPIC_PROVIDER}/`))
    ? stripOpenCodeProviderPrefix(activeRaw)
    : null;
  const subRaw = typeof config.agent?.explorer?.model === "string" ? config.agent.explorer.model : "";
  const subagentModel = (subRaw.startsWith(`${OPENCODE_OPENAI_PROVIDER}/`) || subRaw.startsWith(`${OPENCODE_ANTHROPIC_PROVIDER}/`))
    ? stripOpenCodeProviderPrefix(subRaw)
    : null;
  return { has9Router, models, baseURL, activeModel, subagentModel };
}
