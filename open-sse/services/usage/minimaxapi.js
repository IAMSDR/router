/**
 * MiniMax 2API signed web account API:
 *   - Real credit balance (`op_credit_summary`) for 9Router's Quota Tracker (30s TTL cache)
 *   - Daily check-in (`signin/status` -> `signin/claim`, 400/1000 points, idempotent)
 *   - JWT keepalive renewal (`POST /v1/api/user/renewal`, ~40-day window)
 *
 * Protocol verified against minimax2api/minimax.py and minimax2api/checkin.py.
 */

import { createHash, randomUUID } from "node:crypto";
import { fetchWithTimeout, toFiniteNumber } from "./shared.js";

export const AGENT_HOST = "https://agent.minimax.io";
export const SIGN_SALT = "I*7Cf%WZ#S&%1RlZJ&C2";
const WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const USAGE_CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 500;
const GLOBAL_CACHE_KEY = "__9ROUTER_MINIMAXAPI_USAGE_STATE__";
const _state = globalThis[GLOBAL_CACHE_KEY] || (globalThis[GLOBAL_CACHE_KEY] = {
  usageCache: new Map(), // cacheKey -> { expiresAt, value }
  realUidCache: new Map(), // tokenHash -> realUserID
  inFlightUsage: new Map(), // cacheKey -> Promise<object>
  inFlightProfile: new Map(), // tokenHash -> Promise<string>
  epoch: 0,
});
if (typeof _state.epoch !== "number") _state.epoch = 0;
const _usageCache = _state.usageCache;
const _realUidCache = _state.realUidCache;
const _inFlightUsage = _state.inFlightUsage;
const _inFlightProfile = _state.inFlightProfile;

function boundedSet(map, key, value) {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function md5(str) {
  return createHash("md5").update(String(str)).digest("hex");
}

function tokenFingerprint(jwt) {
  return createHash("sha256").update(String(jwt || "")).digest("hex").slice(0, 16);
}

export function decodeJwtClaims(jwt) {
  if (!jwt || typeof jwt !== "string") return {};
  const parts = jwt.split(".");
  if (parts.length < 2) return {};
  try {
    let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8")) || {};
  } catch {
    return {};
  }
}

export function isJwtExpiringSoon(jwt, skewSeconds = 7 * 86400, nowSec = Math.floor(Date.now() / 1000)) {
  const exp = Number(decodeJwtClaims(jwt)?.exp || 0);
  if (!exp) return false;
  return exp < nowSec + skewSeconds;
}

function deriveAccountDeviceProfile(jwt) {
  const digest = createHash("sha256").update(`minimax-device:${String(jwt || "")}`, "utf8").digest();
  // Deterministic RFC-4122 UUIDv4 per account JWT
  const b = Buffer.from(digest.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  // Deterministic 8-digit numeric device_id (10000000..99999999) per account JWT
  const num = digest.readUInt32BE(16);
  const device = String(10_000_000 + (num % 90_000_000));
  return { uuid, device };
}

/**
 * Build a signed web account request (`client=web`):
 *   x-timestamp = floor(now / 1000)
 *   x-signature = md5(ts + SALT + bodyString)   ("" for GET, compact JSON for POST)
 *   Cookie      = _token=<jwt>
 */
export function buildSignedWebAccountRequest(
  path,
  {
    jwt,
    userId = null,
    uuid = null,
    device = null,
    body = undefined,
    method = body === undefined ? "GET" : "POST",
    now = Date.now(),
    tzOffsetSec = -new Date().getTimezoneOffset() * 60,
  } = {},
) {
  const token = String(jwt || "").trim();
  const claims = decodeJwtClaims(token);
  const derived = deriveAccountDeviceProfile(token);
  const resolvedUserId = String(userId || claims?.user?.id || "0");
  const resolvedUuid = String(uuid || derived.uuid);
  const resolvedDevice = String(device || derived.device);
  const tsSec = Math.floor(now / 1000);
  const bodyStr = body === undefined ? "" : JSON.stringify(body);

  const url = new URL(path, AGENT_HOST);
  const params = new URLSearchParams({
    device_platform: "web",
    biz_id: "3",
    app_id: "3001",
    version_code: "22201",
    unix: String(now),
    timezone_offset: String(tzOffsetSec),
    sys_language: "en",
    lang: "en",
    uuid: resolvedUuid,
    device_id: resolvedDevice,
    os_name: "Windows",
    browser_name: "Chrome",
    device_memory: "8",
    cpu_core_num: "8",
    browser_language: "en-US",
    browser_platform: "Win32",
    user_id: resolvedUserId,
    screen_width: "1440",
    screen_height: "900",
    token,
    client: "web",
  });
  url.search = params.toString();

  const headers = {
    accept: "application/json, text/plain, */*",
    "content-type": "application/json",
    origin: AGENT_HOST,
    referer: `${AGENT_HOST}/`,
    "user-agent": WEB_UA,
    token,
    Cookie: `_token=${token}`,
    "x-timestamp": String(tsSec),
    "x-signature": md5(`${tsSec}${SIGN_SALT}${bodyStr}`),
  };

  return {
    url: url.toString(),
    init: {
      method,
      headers,
      ...(body !== undefined ? { body: bodyStr } : {}),
    },
  };
}

async function signedJsonCall(path, opts, proxyOptions = null, fetchFn = fetchWithTimeout) {
  const { url, init } = buildSignedWebAccountRequest(path, opts);
  const res = await fetchFn(url, init, 20_000, proxyOptions);
  const rawText = await res.text().catch(() => "");
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}${rawText ? `: ${rawText.slice(0, 180)}` : ""}`);
    err.status = res.status;
    throw err;
  }
  let json;
  try {
    json = JSON.parse(rawText);
  } catch {
    throw new Error(`Non-JSON response: ${rawText.slice(0, 160)}`);
  }
  const br = json?.base_resp;
  if (br && typeof br.status_code === "number" && br.status_code !== 0) {
    const err = new Error(br.status_msg || `MiniMax status ${br.status_code}`);
    err.code = br.status_code;
    throw err;
  }
  if (typeof json?.error === "string" && json.error) {
    throw new Error(json.error);
  }
  return json;
}

export async function fetchMiniMax2ApiProfile(
  { jwt, uuid, device, proxyOptions = null } = {},
  fetchFn = fetchWithTimeout,
) {
  const fp = tokenFingerprint(jwt);
  const json = await signedJsonCall("/v1/api/user/info", { jwt, uuid, device, method: "GET" }, proxyOptions, fetchFn);
  const userInfo = json?.data?.userInfo || {};
  const realUserId = userInfo.realUserID ? String(userInfo.realUserID) : null;
  if (realUserId) boundedSet(_realUidCache, fp, realUserId);
  return {
    realUserId,
    email: userInfo.userEmail || userInfo.email || null,
    name: userInfo.name || userInfo.userName || null,
    raw: userInfo,
  };
}

export async function resolveRealUserId(
  { jwt, realUserId = null, uuid, device, proxyOptions = null } = {},
  fetchFn = fetchWithTimeout,
) {
  if (realUserId) return String(realUserId);
  const fp = tokenFingerprint(jwt);
  const cached = _realUidCache.get(fp);
  if (cached) return cached;
  if (_inFlightProfile.has(fp)) return await _inFlightProfile.get(fp);

  const p = fetchMiniMax2ApiProfile({ jwt, uuid, device, proxyOptions }, fetchFn)
    .then((prof) => prof.realUserId || String(decodeJwtClaims(jwt)?.user?.id || "0"))
    .finally(() => {
      if (_inFlightProfile.get(fp) === p) _inFlightProfile.delete(fp);
    });
  _inFlightProfile.set(fp, p);
  return await p;
}

export async function fetchMiniMax2ApiMembership(
  { jwt, userId, uuid, device, proxyOptions = null } = {},
  fetchFn = fetchWithTimeout,
) {
  const json = await signedJsonCall(
    "/matrix/api/v1/commerce/get_membership_info",
    { jwt, userId, uuid, device, body: {}, method: "POST" },
    proxyOptions,
    fetchFn,
  );
  return json?.data || json || {};
}

export async function renewMiniMax2ApiJwt(
  { jwt, userId, uuid, device, proxyOptions = null } = {},
  fetchFn = fetchWithTimeout,
) {
  const json = await signedJsonCall(
    "/v1/api/user/renewal",
    { jwt, userId, uuid, device, body: {}, method: "POST" },
    proxyOptions,
    fetchFn,
  );
  const newToken = json?.data?.token;
  if (!newToken || typeof newToken !== "string") {
    throw new Error("Renewal returned no token");
  }
  return {
    token: newToken,
    exp: Number(decodeJwtClaims(newToken)?.exp || 0),
  };
}

export async function checkinMiniMax2ApiAccount(
  { jwt, realUserId = null, uuid, device, proxyOptions = null, renewIfWithinDays = 7 } = {},
  fetchFn = fetchWithTimeout,
) {
  let activeJwt = String(jwt || "").trim();
  if (!activeJwt) {
    return { claimed: false, already: false, error: "missing_jwt" };
  }

  const uid = await resolveRealUserId({ jwt: activeJwt, realUserId, uuid, device, proxyOptions }, fetchFn);

  let renewedToken = null;
  let tokenExp = Number(decodeJwtClaims(activeJwt)?.exp || 0);
  let renewError = null;

  if (renewIfWithinDays > 0 && isJwtExpiringSoon(activeJwt, renewIfWithinDays * 86400)) {
    try {
      const renewed = await renewMiniMax2ApiJwt(
        { jwt: activeJwt, userId: uid, uuid, device, proxyOptions },
        fetchFn,
      );
      activeJwt = renewed.token;
      renewedToken = renewed.token;
      tokenExp = renewed.exp;
    } catch (err) {
      renewError = err?.message || "renewal_failed";
    }
  }

  const panel = await signedJsonCall(
    "/minimax-cloud/api/v1/signin/status",
    { jwt: activeJwt, userId: uid, uuid, device, method: "GET" },
    proxyOptions,
    fetchFn,
  );

  const days = panel?.data?.days || panel?.days || [];
  const today = Array.isArray(days) ? days.find((d) => d?.is_today) : null;
  if (!today) {
    return {
      claimed: false,
      already: false,
      realUserId: uid,
      renewedToken,
      tokenExp,
      renewError,
      error: "no today entry in signin panel",
    };
  }

  if (today.status === 3) {
    return {
      claimed: false,
      already: true,
      dayNo: today.day_no,
      points: today.points,
      realUserId: uid,
      renewedToken,
      tokenExp,
      renewError,
    };
  }

  try {
    await signedJsonCall(
      "/minimax-cloud/api/v1/signin/claim",
      { jwt: activeJwt, userId: uid, uuid, device, body: {}, method: "POST" },
      proxyOptions,
      fetchFn,
    );
    return {
      claimed: true,
      already: false,
      dayNo: today.day_no,
      points: today.points,
      realUserId: uid,
      renewedToken,
      tokenExp,
      renewError,
    };
  } catch (err) {
    const msg = String(err?.message || "").toLowerCase();
    if (msg.includes("already") || msg.includes("signed")) {
      return {
        claimed: false,
        already: true,
        dayNo: today.day_no,
        points: today.points,
        realUserId: uid,
        renewedToken,
        tokenExp,
        renewError,
      };
    }
    return {
      claimed: false,
      already: false,
      realUserId: uid,
      renewedToken,
      tokenExp,
      renewError,
      error: err?.message || "checkin_claim_failed",
    };
  }
}

export function formatLastCheckinLabel(lastCheckin, now = new Date()) {
  if (!lastCheckin || typeof lastCheckin !== "object") {
    return "Belum check-in";
  }
  const today = now.toISOString().slice(0, 10);
  if (lastCheckin.error && !lastCheckin.claimed && !lastCheckin.already) {
    return "Check-in gagal";
  }
  if (lastCheckin.date === today && lastCheckin.checkedAt) {
    const parsed = new Date(lastCheckin.checkedAt);
    if (!Number.isNaN(parsed.getTime())) {
      const hh = String(parsed.getHours()).padStart(2, "0");
      const mm = String(parsed.getMinutes()).padStart(2, "0");
      return `Check-in ${hh}:${mm}`;
    }
  }
  if (lastCheckin.date === today) {
    return "Check-in hari ini";
  }
  if (lastCheckin.date) {
    return `Check-in ${lastCheckin.date}`;
  }
  return "Belum check-in";
}

export function buildMiniMax2ApiUsageResponse(membership, { jwt, lastCheckin = null } = {}) {
  const sum = membership?.op_credit_summary || {};
  const totalRem = toFiniteNumber(
    sum.total_remaining_amount ?? sum.free_remaining_amount ?? membership?.opcredit_balance,
    NaN,
  );
  const credits = Number.isFinite(totalRem) ? Math.round(totalRem * 1000) / 1000 : 0;
  const exp = Number(decodeJwtClaims(jwt)?.exp || 0);
  const remainingPercentage =
    credits >= 50 ? 100 : credits > 0 ? Math.max(10, Math.round((credits / 50) * 100)) : 0;

  return {
    plan: membership?.subscription_type || "Minimax Api",
    quotas: {
      Credits: {
        used: 0,
        total: credits,
        isCreditBalance: false,
        unit: "credits",
        valueText: `${credits.toLocaleString("en-US", { maximumFractionDigits: 2 })} credits`,
        hidePercentage: true,
        remainingPercentage,
        emptyMessage: formatLastCheckinLabel(lastCheckin),
      },
    },
    meta: {
      credits,
      freeCredits: toFiniteNumber(sum.free_remaining_amount, null),
      subscriptionType: membership?.subscription_type || null,
      expiresAt: exp > 0 ? new Date(exp * 1000).toISOString() : null,
      lastCheckin: lastCheckin || null,
    },
  };
}

export async function getMiniMax2ApiUsage(ctx = {}, fetchFn = fetchWithTimeout) {
  const jwt = String(ctx.apiKey || ctx.accessToken || "").trim();
  if (!jwt) {
    return { plan: "Minimax Api", message: "Chat JWT token missing." };
  }

  const psd = ctx.providerSpecificData || {};
  const lastCheckin = psd.lastCheckin || null;
  const cacheKey = ctx.connectionId || tokenFingerprint(jwt);
  if (!ctx.force) {
    const hit = _usageCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        ...hit.value,
        quotas: {
          ...hit.value.quotas,
          ...(hit.value.quotas?.Credits
            ? {
                Credits: {
                  ...hit.value.quotas.Credits,
                  emptyMessage: formatLastCheckinLabel(lastCheckin),
                },
              }
            : {}),
        },
      };
    }
  }

  if (_inFlightUsage.has(cacheKey)) {
    return await _inFlightUsage.get(cacheKey);
  }

  const startEpoch = _state.epoch;
  const job = (async () => {
    try {
      const userId = await resolveRealUserId(
        {
          jwt,
          realUserId: psd.realUserID || psd.realUserId,
          uuid: psd.uuid,
          device: psd.device,
          proxyOptions: ctx.proxyOptions,
        },
        fetchFn,
      );
      const membership = await fetchMiniMax2ApiMembership(
        {
          jwt,
          userId,
          uuid: psd.uuid,
          device: psd.device,
          proxyOptions: ctx.proxyOptions,
        },
        fetchFn,
      );
      const result = buildMiniMax2ApiUsageResponse(membership, { jwt, lastCheckin });
      if (startEpoch === _state.epoch) {
        boundedSet(_usageCache, cacheKey, { expiresAt: Date.now() + USAGE_CACHE_TTL_MS, value: result });
      }
      return result;
    } catch (err) {
      return {
        plan: "Minimax Api",
        message: `Failed to fetch MiniMax credits: ${err?.message || "unknown error"}`,
      };
    } finally {
      if (_inFlightUsage.get(cacheKey) === job) _inFlightUsage.delete(cacheKey);
    }
  })();

  _inFlightUsage.set(cacheKey, job);
  return await job;
}

export function clearMiniMax2ApiUsageCache() {
  _state.epoch += 1;
  _usageCache.clear();
  _realUidCache.clear();
}
