import { createHash, randomUUID } from "node:crypto";
import { DefaultExecutor } from "./default.js";
import { renewMiniMax2ApiJwt } from "../services/usage/minimaxapi.js";
import { MINIMAX_CODE_RESPONSE_HEADERS_TIMEOUT_MS } from "../config/runtimeConfig.js";

export const MAVIS_BASE_URL = "https://agent.minimax.io";
export const MAVIS_MESSAGES_URL = `${MAVIS_BASE_URL}/mavis/api/v1/llm/v1/messages`;
export const MAVIS_MODELS_URL = `${MAVIS_BASE_URL}/mavis/api/v1/models?region=en&buildEnv=prod`;

export const DEFAULT_MODEL = "MiniMax-M3";
export const CATALOG = ["MiniMax-M3", "MiniMax-M3.1-Flash"];
const MAX_OUTPUT_TOKENS = 128000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// OpenAI-only fields that must never leak to MiniMax's native Anthropic `/v1/messages` gateway.
const OPENAI_ONLY_KEYS = [
  "stream_options",
  "reasoning_effort",
  "n",
  "presence_penalty",
  "frequency_penalty",
  "seed",
  "random_seed",
  "parallel_tool_calls",
  "response_format",
  "logprobs",
  "top_logprobs",
  "user",
];

function hashToUuidV4(seed) {
  const bytes = createHash("sha256").update(String(seed || "mavis"), "utf8").digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Derive a stable RFC-4122 UUIDv4 for `X-Mavis-Session-Id` so multi-turn conversations
 * stay pinned to the same session/KV-cache bucket instead of rotating on every turn.
 */
export function computeMavisSessionId(body = null, credentials = null) {
  const clientSession = typeof credentials?._clientSessionId === "string" ? credentials._clientSessionId.trim() : "";
  if (clientSession) {
    return UUID_RE.test(clientSession) ? clientSession.toLowerCase() : hashToUuidV4(`mavis:${clientSession}`);
  }
  const connScope = String(credentials?.connectionId || credentials?._connection?.id || "");
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  if (msgs.length === 0 && !body?.system) {
    return connScope ? hashToUuidV4(`mavis:empty:${connScope}`) : randomUUID();
  }
  const extractText = (val) => {
    if (typeof val === "string") return val;
    if (Array.isArray(val)) return val.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
    return "";
  };
  const sysPrefix = extractText(body?.system).slice(0, 256);
  const firstUser = msgs.find((m) => m?.role === "user") || msgs[0];
  const userPrefix = extractText(firstUser?.content).slice(0, 128);
  return hashToUuidV4(`mavis:${connScope}|${sysPrefix}|${userPrefix}`);
}

// Process-wide single-flight JWT renewal map (shared across Next.js route chunks)
// keyed by connectionId or token tail so concurrent 401s share one HTTP renewal.
const INFLIGHT_RENEWALS_KEY = "__9ROUTER_MINIMAXAPI_INFLIGHT_RENEWALS__";
const inFlightRenewals =
  globalThis[INFLIGHT_RENEWALS_KEY] || (globalThis[INFLIGHT_RENEWALS_KEY] = new Map());

/**
 * Normalize requested model aliases to the two servable farmed-account Mavis models.
 * MiniMax-M4 returns 402 insufficient_balance (1008) on farmed accounts and is remapped
 * to MiniMax-M3 (matching minimax2api/mavis.py norm_model).
 */
export function normMiniMax2ApiModel(name) {
  if (!name || typeof name !== "string") return DEFAULT_MODEL;
  const bare = name.split("/").pop().trim();
  const low = bare.toLowerCase();
  if (low === "m4" || low === "minimax-m4") return DEFAULT_MODEL;
  if (low === "m3" || low === "minimax-m3") return "MiniMax-M3";
  if (
    low === "m3.1-flash" ||
    low === "m3.1" ||
    low === "minimax-m3.1-flash" ||
    low === "minimax-m3.1-flash-preview"
  ) {
    return "MiniMax-M3.1-Flash";
  }
  const exact = CATALOG.find((m) => m.toLowerCase() === low);
  return exact || DEFAULT_MODEL;
}

export function buildMavisHeaders(jwt, stream = false, sessionId = null) {
  const token = String(jwt || "").trim();
  return {
    "User-Agent": "MiniMaxAgent",
    "X-Mavis-Agent-Id": "main",
    Authorization: `Bearer ${token}`,
    "x-api-key": "sk-xxx",
    "Content-Type": "application/json",
    Accept: stream ? "text/event-stream" : "application/json",
    "anthropic-version": "2023-06-01",
    // Seconds east-positive (matches JS -60 * getTimezoneOffset())
    "X-Mavis-Timezone-Offset": String(new Date().getTimezoneOffset() * -60),
    "X-Mavis-Session-Id": sessionId || randomUUID(),
  };
}

export class MinimaxApiExecutor extends DefaultExecutor {
  constructor() {
    super("minimaxapi");
    this.config = {
      ...this.config,
      timeoutMs: MINIMAX_CODE_RESPONSE_HEADERS_TIMEOUT_MS,
      retry: {
        ...(this.config?.retry || {}),
        401: { attempts: 0 },
        402: { attempts: 0 },
        403: { attempts: 0 },
        429: { attempts: 0 },
      },
    };
  }

  buildUrl() {
    return MAVIS_MESSAGES_URL;
  }

  buildHeaders(credentials, stream = true, _url = null, _model = null, body = null) {
    const token = credentials?.apiKey || credentials?.accessToken || "";
    const sessionId = computeMavisSessionId(body, credentials);
    return buildMavisHeaders(token, stream, sessionId);
  }

  transformRequest(model, body, stream) {
    const resolvedModel = normMiniMax2ApiModel(model || body?.model);
    const next = { ...(body || {}), model: resolvedModel, stream: Boolean(stream) };

    const rawMaxTokens = Math.floor(Number(next.max_tokens ?? next.max_completion_tokens));
    delete next.max_completion_tokens;
    if (!Number.isFinite(rawMaxTokens) || rawMaxTokens <= 0) {
      next.max_tokens = 4096;
    } else {
      next.max_tokens = Math.min(rawMaxTokens, MAX_OUTPUT_TOKENS);
    }

    // MiniMax Mavis requires temperature in (0.0, 1.0]; drop invalid/zero values and clamp >1.
    if (next.temperature !== undefined) {
      const temp = Number(next.temperature);
      if (Number.isFinite(temp) && temp > 0) {
        next.temperature = Math.min(1.0, Math.max(0.01, temp));
      } else {
        delete next.temperature;
      }
    }
    if (next.top_p !== undefined) {
      const tp = Number(next.top_p);
      if (Number.isFinite(tp) && tp > 0) {
        next.top_p = Math.min(1.0, tp);
      } else {
        delete next.top_p;
      }
    }

    // Strip OpenAI-only helper keys before native Anthropic dispatch.
    const rawEffort = next.output_config?.effort ?? next.reasoning_effort ?? "";
    for (const k of OPENAI_ONLY_KEYS) {
      delete next[k];
    }

    // Mavis accepts `thinking: { type: "adaptive" }` (or `{ type: "enabled", budget_tokens }`).
    // MiniMax-M3 supports disabling thinking; MiniMax-M3.1-Flash always thinks (`thinkingCanDisable: false`)
    // so map disabled/none to adaptive low effort instead of stripping thinking.
    const effort = String(rawEffort).trim().toLowerCase();
    const explicitlyDisabled =
      next.thinking?.type === "disabled" ||
      effort === "none" ||
      effort === "off" ||
      effort === "minimal" ||
      effort === "disabled";
    const canDisableThinking = resolvedModel === "MiniMax-M3";

    if (explicitlyDisabled) {
      if (canDisableThinking) {
        delete next.thinking;
        if (next.output_config?.effort) {
          const { effort: _drop, ...restOut } = next.output_config;
          if (Object.keys(restOut).length > 0) next.output_config = restOut;
          else delete next.output_config;
        }
      } else {
        next.thinking = { type: "adaptive" };
        next.output_config = { ...(next.output_config || {}), effort: "low" };
      }
    } else if (!next.thinking) {
      next.thinking = { type: "adaptive" };
    } else if (next.thinking?.type === "enabled" && Number.isFinite(Number(next.thinking.budget_tokens))) {
      // Anthropic/Mavis requires max_tokens > thinking.budget_tokens.
      const budget = Math.max(1024, Math.floor(Number(next.thinking.budget_tokens)));
      next.thinking = { ...next.thinking, budget_tokens: budget };
      if (next.max_tokens <= budget) {
        next.max_tokens = Math.min(MAX_OUTPUT_TOKENS, budget + 1024);
      }
    }

    // Remove Anthropic-rejected `cache_control` on deferred tools.
    if (Array.isArray(next.tools)) {
      next.tools = next.tools.map((t) => {
        if (t && typeof t === "object" && t.defer_loading === true && t.cache_control) {
          const { cache_control: _drop, ...rest } = t;
          return rest;
        }
        return t;
      });
    }

    return next;
  }

  /**
   * Single-flight JWT renewal on HTTP 401 (keeps rotating ~40d window on farmed accounts).
   */
  async refreshCredentials(credentials, log, proxyOptions = null) {
    const currentJwt = String(credentials?.apiKey || credentials?.accessToken || "").trim();
    if (!currentJwt) return null;

    const flightKey = credentials?.connectionId || currentJwt.slice(-24);
    if (inFlightRenewals.has(flightKey)) {
      return await inFlightRenewals.get(flightKey);
    }

    const promise = (async () => {
      try {
        const psd = credentials?.providerSpecificData || {};
        const renewed = await renewMiniMax2ApiJwt({
          jwt: currentJwt,
          userId: psd.realUserID || psd.realUserId,
          uuid: psd.uuid,
          device: psd.device,
          proxyOptions,
        });
        log?.info?.("MINIMAXAPI", `JWT renewed for conn=${flightKey}`);
        return {
          apiKey: renewed.token,
          accessToken: renewed.token,
          expiresAt: renewed.exp > 0 ? new Date(renewed.exp * 1000).toISOString() : undefined,
        };
      } catch (err) {
        log?.warn?.("MINIMAXAPI", `JWT renewal failed: ${err?.message || "unknown"}`);
        return null;
      } finally {
        if (inFlightRenewals.get(flightKey) === promise) {
          inFlightRenewals.delete(flightKey);
        }
      }
    })();

    inFlightRenewals.set(flightKey, promise);
    return await promise;
  }
}

export default MinimaxApiExecutor;
