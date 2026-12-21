import { makeKv } from "../helpers/kvStore.js";

const testsKv = makeKv("modelTests");
const MAX_HISTORY_PER_MODEL = 50;

function modelKey(model) {
  return String(model || "").trim();
}

export async function recordModelTest(model, result) {
  const key = modelKey(model);
  if (!key) return null;
  const entry = {
    ok: result.ok === true,
    latencyMs: Number.isFinite(result.latencyMs) ? Math.round(result.latencyMs) : null,
    responseMs: Number.isFinite(result.responseMs) ? Math.round(result.responseMs) : null,
    firstTokenMs: Number.isFinite(result.firstTokenMs) ? Math.round(result.firstTokenMs) : null,
    totalMs: Number.isFinite(result.totalMs) ? Math.round(result.totalMs) : null,
    tokensPerSecond: Number.isFinite(result.tokensPerSecond) ? result.tokensPerSecond : null,
    outputTokens: Number.isFinite(result.outputTokens) ? result.outputTokens : null,
    status: result.status ?? null,
    error: result.error ? String(result.error).slice(0, 500) : null,
    note: result.note ? String(result.note).slice(0, 200) : null,
    testedAt: new Date().toISOString(),
  };
  const history = (await testsKv.get(key)) || [];
  history.unshift(entry);
  await testsKv.set(key, history.slice(0, MAX_HISTORY_PER_MODEL));
  return entry;
}

export async function getModelTestHistory(model) {
  const key = modelKey(model);
  if (!key) return [];
  return (await testsKv.get(key)) || [];
}

export async function clearModelTestHistory(model) {
  const key = modelKey(model);
  if (!key) return;
  await testsKv.remove(key);
}

export async function getAllModelTestHistory() {
  return await testsKv.getAll();
}
