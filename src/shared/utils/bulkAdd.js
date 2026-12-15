// Bulk-add API-key planner.
//
// Background: the backend upserts apikey connections BY NAME
// (src/lib/db/repos/connectionsRepo.js ~L144: existing = all.find(c =>
// c.authType === "apikey" && c.name === data.name)). A colliding name
// overwrites an existing key instead of inserting a new one. Bulk-add used to
// derive "<base> <lineIndex>" from the paste position, blind to existing
// names, so re-adding keys often silently replaced earlier ones.
//
// This planner gap-fills the smallest free "<base> <n>" against both existing
// connection names and names already assigned earlier in the same batch, so a
// generated name is never reused and the backend always inserts.
//
// ponytail: only numeric-suffix collision is handled. A user who manually
// types an exact existing non-numbered custom name (no index) will still hit
// the backend upsert — but bulk auto-naming always appends " <n>", so this
// path is unreachable from the bulk modal. Upgrade path: a backend
// "skip-if-exists" flag on POST /api/providers if single-add ever needs it.

/**
 * Parse one bulk line into { baseName, exactName?, apiKey, providerSpecificData? }.
 * @param {string} line
 * @param {{isCloudflareAi?: boolean, isMistralVibe?: boolean}} [opts]
 * @returns {{baseName: string, exactName?: boolean, apiKey: string, providerSpecificData?: object}|null}
 */
function parseLine(line, opts = {}) {
  const { isCloudflareAi = false, isMistralVibe = false } = opts;
  const trimmed = line.trim();
  if (!isCloudflareAi && !isMistralVibe && /^LLM\|/i.test(trimmed)) {
    return { baseName: 'LLM', apiKey: trimmed };
  }

  if (isMistralVibe) {
    // Supported formats for Mistral Vibe:
    //   1) apiKey:sessionCookie
    //   2) name|apiKey:sessionCookie
    //   3) name|apiKey|sessionCookie
    //   4) name|apiKey
    //   5) apiKey
    const pipeParts = trimmed.split("|");
    if (pipeParts.length >= 3) {
      const baseName = pipeParts[0].trim();
      const apiKey = pipeParts[1].trim();
      const sessionCookie = pipeParts.slice(2).join("|").trim();
      const psd = {};
      if (baseName.includes("@")) psd.email = baseName;
      if (sessionCookie) psd.sessionCookie = sessionCookie;
      return {
        baseName: baseName || "Key",
        exactName: Boolean(baseName),
        apiKey,
        ...(Object.keys(psd).length ? { providerSpecificData: psd } : {}),
      };
    }

    if (pipeParts.length === 2) {
      const baseName = pipeParts[0].trim();
      const rest = pipeParts[1].trim();
      const colonIdx = rest.indexOf(":");
      const apiKey = colonIdx !== -1 ? rest.slice(0, colonIdx).trim() : rest;
      const sessionCookie = colonIdx !== -1 ? rest.slice(colonIdx + 1).trim() : "";
      const psd = {};
      if (baseName.includes("@")) psd.email = baseName;
      if (sessionCookie) psd.sessionCookie = sessionCookie;
      return {
        baseName: baseName || "Key",
        exactName: Boolean(baseName),
        apiKey,
        ...(Object.keys(psd).length ? { providerSpecificData: psd } : {}),
      };
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx !== -1) {
      const apiKey = trimmed.slice(0, colonIdx).trim();
      const sessionCookie = trimmed.slice(colonIdx + 1).trim();
      return {
        baseName: "Key",
        apiKey,
        ...(sessionCookie ? { providerSpecificData: { sessionCookie } } : {}),
      };
    }

    return { baseName: "Key", apiKey: trimmed };
  }

  const parts = trimmed.split("|");

  if (isCloudflareAi && parts.length >= 3) {
    // name|apiKey|accountId  (apiKey may itself contain pipes)
    const baseName = parts[0].trim();
    const apiKey = parts.slice(1, -1).join("|").trim();
    const accountId = parts[parts.length - 1].trim();
    return {
      baseName: baseName || "Key",
      apiKey,
      providerSpecificData: { accountId },
    };
  }

  if (parts.length >= 2) {
    // name|apiKey  (apiKey may itself contain pipes)
    const baseName = parts[0].trim();
    const apiKey = parts.slice(1).join("|").trim();
    return { baseName: baseName || "Key", apiKey };
  }

  // apiKey only — auto-named "Key N"
  const apiKey = parts[0].trim();
  return { baseName: "Key", apiKey };
}

function allocateUniqueName(used, baseName, preferExact = false) {
  const base = (baseName || "Key").trim() || "Key";
  if (preferExact && !used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  let idx = preferExact ? 2 : 1;
  let name;
  for (;;) {
    name = `${base} ${idx}`;
    if (!used.has(name.toLowerCase())) break;
    idx += 1;
  }
  used.add(name.toLowerCase());
  return name;
}

/**
 * Smallest free "<base> <n>" not present in `used` (lowercased names).
 * @param {string} base
 * @param {Set<string>} used
 * @returns {string}
 */
function nextFreeName(base, used) {
  let idx = 1;
  for (;;) {
    const name = `${base} ${idx}`;
    if (!used.has(name.toLowerCase())) return name;
    idx += 1;
  }
}

/**
 * Default connection name for a single add, based on the provider name and
 * the indexes already used by saved connections (same rule as bulk add).
 * @param {string} base provider display name
 * @param {string[]|null|undefined} existingNames
 * @returns {string}
 */
export function nextConnectionName(base, existingNames) {
  const safeExisting = Array.isArray(existingNames) ? existingNames : [];
  const used = new Set(safeExisting.map((n) => (typeof n === "string" ? n.toLowerCase() : "")));
  return nextFreeName(base?.trim() || "Key", used);
}

/**
 * Plan a bulk add: parse lines, assign collision-free "<base> <n>" names.
 *
 * @param {string[]} lines raw paste lines
 * @param {string[]|null|undefined} existingNames connection names already saved
 * @param {{isCloudflareAi?: boolean, isMistralVibe?: boolean}} [opts]
 * @returns {{name: string, apiKey: string, skipped: boolean, providerSpecificData?: object}[]}
 */
export function planBulkAdd(lines, existingNames, opts = {}) {
  const { isCloudflareAi = false, isMistralVibe = false } = opts;

  const safeExisting = Array.isArray(existingNames) ? existingNames : [];
  const used = new Set(safeExisting.map((n) => (typeof n === "string" ? n.toLowerCase() : "")));

  const out = [];
  for (const raw of lines) {
    const line = typeof raw === "string" ? raw.trim() : "";
    if (!line) continue;

    const parsed = parseLine(line, { isCloudflareAi, isMistralVibe });
    if (!parsed || !parsed.apiKey) continue;

    const name = allocateUniqueName(used, parsed.baseName, parsed.exactName === true);
    const entry = { name, apiKey: parsed.apiKey, skipped: false };
    if (parsed.providerSpecificData) entry.providerSpecificData = parsed.providerSpecificData;
    out.push(entry);
  }
  return out;
}

/**
 * Parse a Mistral Vibe JSON export (e.g. mistralfarmer/output/account.json:
 * `[{ email, pw, apikey, session }]`) into normalized bulk-add entries.
 * Never retains `pw`. Deduplicates duplicate apiKeys within the file.
 */
export function parseMistralVibeBulkJson(rawText, existingNames = []) {
  let parsed;
  try {
    parsed = typeof rawText === "string" ? JSON.parse(rawText) : rawText;
  } catch {
    throw new Error("Invalid JSON file");
  }

  let items = [];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.accounts)) items = parsed.accounts;
    else if (Array.isArray(parsed.keys)) items = parsed.keys;
    else if (parsed.apikey || parsed.apiKey || parsed.api_key) items = [parsed];
    else {
      // Map of { email: { apikey, session } }
      items = Object.entries(parsed).map(([k, v]) =>
        v && typeof v === "object" ? { email: v.email || k, ...v } : { email: k, apikey: v }
      );
    }
  }

  const safeExisting = Array.isArray(existingNames) ? existingNames : [];
  const used = new Set(safeExisting.map((n) => (typeof n === "string" ? n.toLowerCase() : "")));
  const seenKeys = new Set();

  const entries = [];
  let skipped = 0;

  for (const item of items) {
    if (!item || typeof item !== "object") {
      skipped += 1;
      continue;
    }
    const apiKey = String(item.apikey || item.apiKey || item.api_key || item.key || "").trim();
    if (!apiKey || seenKeys.has(apiKey)) {
      skipped += 1;
      continue;
    }
    seenKeys.add(apiKey);

    const email = String(item.email || "").trim();
    const rawName = String(item.name || email || "").trim();
    const sessionCookie = String(item.session || item.sessionCookie || item.session_cookie || item.cookie || "").trim();

    const name = allocateUniqueName(used, rawName || "Key", Boolean(rawName));
    const psd = {};
    if (email) psd.email = email;
    if (sessionCookie) psd.sessionCookie = sessionCookie;

    entries.push({
      name,
      apiKey,
      skipped: false,
      ...(Object.keys(psd).length ? { providerSpecificData: psd } : {}),
    });
  }

  return { entries, skipped };
}

/**
 * Parse a Minimax Api JWT pool JSON export (e.g. minimax2api/data/jwt_pool.json:
 * `[{ email, token, uuid, device, ... }]`) into normalized bulk-add entries.
 * Never retains `password`. Deduplicates duplicate JWT tokens within the file.
 */
export function parseMiniMax2ApiBulkJson(rawText, existingNames = []) {
  let parsed;
  try {
    parsed = typeof rawText === "string" ? JSON.parse(rawText) : rawText;
  } catch {
    throw new Error("Invalid JSON file");
  }

  let items = [];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.accounts)) items = parsed.accounts;
    else if (Array.isArray(parsed.data)) items = parsed.data;
    else if (parsed.token || parsed.jwt || parsed.apiKey) items = [parsed];
  }

  const safeExisting = Array.isArray(existingNames) ? existingNames : [];
  const used = new Set(safeExisting.map((n) => (typeof n === "string" ? n.toLowerCase() : "")));
  const seenTokens = new Set();

  const entries = [];
  let skipped = 0;

  for (const item of items) {
    if (!item || typeof item !== "object") {
      skipped += 1;
      continue;
    }
    const token = String(item.token || item.jwt || item.apiKey || item.apikey || "").trim();
    if (!token || seenTokens.has(token)) {
      skipped += 1;
      continue;
    }
    seenTokens.add(token);

    const email = String(item.email || "").trim();
    const rawName = String(item.name || email || item.username || "").trim();
    const name = allocateUniqueName(used, rawName || "MiniMax", Boolean(rawName));

    const psd = {};
    if (email) psd.email = email;
    if (item.uuid) psd.uuid = String(item.uuid).trim();
    if (item.device) psd.device = String(item.device).trim();
    if (item.realUserID || item.real_user_id) psd.realUserID = String(item.realUserID || item.real_user_id).trim();

    entries.push({
      name,
      apiKey: token,
      skipped: false,
      ...(Object.keys(psd).length ? { providerSpecificData: psd } : {}),
    });
  }

  return { entries, skipped };
}
