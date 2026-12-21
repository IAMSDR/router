import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson } from "@/lib/db/helpers/jsonCol.js";

export const dynamic = "force-dynamic";

const VALID_PERIODS = new Set(["today", "24h", "7d", "30d", "60d", "all"]);

function periodCutoff(period) {
  if (period === "all") return null;
  if (period === "today") {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return start.toISOString();
  }
  const ms = { "24h": 86400000, "7d": 604800000, "30d": 2592000000, "60d": 5184000000 }[period];
  return new Date(Date.now() - ms).toISOString();
}

const NUM = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function avg(nums) {
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function inputTokensOf(tokens) {
  const prompt = NUM(tokens?.prompt_tokens) || NUM(tokens?.input_tokens) || 0;
  const cached = NUM(tokens?.cached_tokens) || NUM(tokens?.cache_read_input_tokens) || 0;
  return prompt < cached ? cached : prompt;
}

function outputTokensOf(tokens) {
  return NUM(tokens?.completion_tokens) || NUM(tokens?.output_tokens) || 0;
}

function cachedTokensOf(tokens) {
  return NUM(tokens?.cached_tokens) || NUM(tokens?.cache_read_input_tokens) || 0;
}

function emptyModelStat() {
  return { requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalMs: 0, ttfts: [], totals: [], lastUsed: null };
}

function foldModelStat(stat, { status, tokens, latency, timestamp }) {
  stat.requests += 1;
  if (status && status !== "success" && status !== "ok" && status !== "completed") stat.errors += 1;
  stat.inputTokens += inputTokensOf(tokens);
  stat.outputTokens += outputTokensOf(tokens);
  stat.cachedTokens += cachedTokensOf(tokens);
  const total = NUM(latency?.total);
  if (total > 0) {
    stat.totalMs += total;
    stat.totals.push(total);
    const ttft = NUM(latency?.ttft);
    if (ttft > 0) stat.ttfts.push(ttft);
  }
  if (timestamp && (!stat.lastUsed || timestamp > stat.lastUsed)) stat.lastUsed = timestamp;
}

function finalizeModelStat(stat) {
  const timed = stat.totals.length;
  const sortedTotals = [...stat.totals].sort((a, b) => a - b);
  const sortedTtfts = [...stat.ttfts].sort((a, b) => a - b);
  return {
    requests: stat.requests,
    errors: stat.errors,
    inputTokens: stat.inputTokens,
    outputTokens: stat.outputTokens,
    cachedTokens: stat.cachedTokens,
    avgTotalMs: timed ? Math.round(stat.totalMs / timed) : 0,
    p95TotalMs: Math.round(percentile(sortedTotals, 95)),
    avgTtftMs: Math.round(avg(stat.ttfts)),
    p95TtftMs: Math.round(percentile(sortedTtfts, 95)),
    lastUsed: stat.lastUsed,
  };
}

function finalizeWithHistoryFallback(finalized, histLatency) {
  if (finalized.avgTotalMs > 0 || !histLatency) return finalized;
  return {
    ...finalized,
    avgTotalMs: Math.round(histLatency.sum / histLatency.count),
    p95TotalMs: Math.round(histLatency.sum / histLatency.count),
  };
}

async function buildInsights(period) {
  const db = await getAdapter();
  const cutoff = periodCutoff(period);

  // Friendly provider names (custom nodes store name separately from id)
  const providerNames = {};
  try {
    const { getProviderNodes } = await import("@/lib/db/repos/nodesRepo.js");
    const nodes = await getProviderNodes();
    for (const n of nodes) if (n.id && n.name) providerNames[n.id] = n.name;
  } catch {}

  // --- Aggregates from requestDetails (has latency + status) ---
  const detailWhere = cutoff ? "WHERE timestamp >= ?" : "";
  const detailParams = cutoff ? [cutoff] : [];
  const detailRows = db.all(
    `SELECT timestamp, provider, model, status, data FROM requestDetails ${detailWhere}`,
    detailParams
  );

  const byModel = {};
  const byProvider = {};
  let errorCount = 0;
  let detailRequests = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let totalSum = 0;
  let totalCount = 0;
  const allTotals = [];
  const hourly = {};

  for (const row of detailRows) {
    const record = parseJson(row.data, {}) || {};
    const tokens = record.tokens || {};
    const latency = record.latency || {};
    const provider = row.provider || "unknown";
    const model = row.model || "unknown";
    const failed = row.status && row.status !== "success" && row.status !== "ok" && row.status !== "completed";
    if (failed) errorCount += 1;
    detailRequests += 1;

    const total = NUM(latency.total);
    if (total > 0) {
      totalSum += total;
      totalCount += 1;
      allTotals.push(total);
    }
    const ttft = NUM(latency.ttft);
    if (ttft > 0) {
      ttftSum += ttft;
      ttftCount += 1;
    }

    const hourKey = row.timestamp ? row.timestamp.slice(0, 13) : null;
    if (hourKey) {
      const hour = hourly[hourKey] ||= { requests: 0, errors: 0, tokens: 0 };
      hour.requests += 1;
      if (failed) hour.errors += 1;
      hour.tokens += inputTokensOf(tokens) + outputTokensOf(tokens);
    }

    const mKey = `${model}|${provider}`;
    const m = byModel[mKey] ||= emptyModelStat();
    foldModelStat(m, { status: row.status, tokens, latency, timestamp: row.timestamp });

    const p = byProvider[provider] ||= emptyModelStat();
    foldModelStat(p, { status: row.status, tokens, latency, timestamp: row.timestamp });
  }

  // --- Totals from usageHistory (authoritative for cost + all traffic) ---
  const histWhere = cutoff ? "WHERE timestamp >= ?" : "";
  const histParams = cutoff ? [cutoff] : [];
  const histRows = db.all(
    `SELECT timestamp, provider, model, promptTokens, completionTokens, cost, status, tokens FROM usageHistory ${histWhere}`,
    histParams
  );

  let totalRequests = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCost = 0;
  const modelCost = {};
  const histLatency = {};
  for (const r of histRows) {
    totalRequests += 1;
    totalPromptTokens += NUM(r.promptTokens);
    totalCompletionTokens += NUM(r.completionTokens);
    totalCost += NUM(r.cost);
    const tokens = parseJson(r.tokens, {}) || {};
    const key = `${r.model || "unknown"}|${r.provider || "unknown"}`;
    const mc = modelCost[key] ||= { cost: 0, requests: 0, promptTokens: 0, completionTokens: 0 };
    mc.cost += NUM(r.cost);
    mc.requests += 1;
    mc.promptTokens += NUM(r.promptTokens) || inputTokensOf(tokens);
    mc.completionTokens += NUM(r.completionTokens) || outputTokensOf(tokens);
    if (r.latencyMs > 0) {
      const hl = histLatency[key] ||= { sum: 0, count: 0 };
      hl.sum += NUM(r.latencyMs);
      hl.count += 1;
    }
  }

  const models = Object.entries(byModel).map(([key, stat]) => {
    const [model, provider] = key.split("|");
    const providerName = providerNames[provider] || provider;
    const cost = modelCost[key]?.cost || 0;
    const requests = modelCost[key]?.requests || stat.requests;
    const promptTokens = modelCost[key]?.promptTokens ?? stat.inputTokens;
    const completionTokens = modelCost[key]?.completionTokens ?? stat.outputTokens;
    const hl = histLatency[key];
    return finalizeWithHistoryFallback({
      model,
      provider: providerName,
      ...finalizeModelStat(stat),
      requests,
      promptTokens,
      completionTokens,
      cost,
      errorRate: requests > 0 ? (stat.errors / requests) * 100 : 0,
      latencySource: stat.totals.length ? "details" : hl ? "history" : "none",
    }, hl);
  });

  const providers = Object.entries(byProvider).map(([provider, stat]) => {
    const requests = Object.entries(modelCost)
      .filter(([k]) => k.endsWith(`|${provider}`))
      .reduce((sum, [, v]) => sum + v.requests, 0);
    return finalizeWithHistoryFallback({
      provider: providerNames[provider] || provider,
      ...finalizeModelStat(stat),
      requests: requests || stat.requests,
      cost: Object.entries(modelCost)
        .filter(([k]) => k.endsWith(`|${provider}`))
        .reduce((sum, [, v]) => sum + v.cost, 0),
      errorRate: requests > 0 ? (stat.errors / requests) * 100 : 0,
    }, null);
  });

  const sortedTotals = [...allTotals].sort((a, b) => a - b);
  const successRate = detailRequests > 0 ? ((detailRequests - errorCount) / detailRequests) * 100 : 100;

  // Fill empty hours between first and last activity so the chart has no gaps.
  const hourKeys = Object.keys(hourly).sort();
  const filledHourly = {};
  if (hourKeys.length) {
    const start = new Date(`${hourKeys[0]}:00Z`).getTime();
    const end = new Date(`${hourKeys[hourKeys.length - 1]}:00Z`).getTime();
    for (let t = start; t <= end; t += 3600000) {
      const d = new Date(t);
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}T${String(d.getUTCHours()).padStart(2, "0")}`;
      filledHourly[key] = hourly[key] || { requests: 0, errors: 0, tokens: 0 };
    }
    // Cap to last 48 buckets to bound payload for "all" periods
    const keys = Object.keys(filledHourly);
    if (keys.length > 48) {
      for (const k of keys.slice(0, keys.length - 48)) delete filledHourly[k];
    }
  }

  // Busiest hour + peak tokens hour
  const hourEntries = Object.entries(filledHourly);
  const peakRequests = hourEntries.reduce((best, [hour, d]) => (!best || d.requests > best.requests ? { hour, ...d } : best), null);
  const peakTokens = hourEntries.reduce((best, [hour, d]) => (!best || d.tokens > best.tokens ? { hour, ...d } : best), null);

  return {
    period,
    generatedAt: new Date().toISOString(),
    overview: {
      totalRequests,
      detailRequests,
      successRate,
      errorCount,
      totalPromptTokens,
      totalCompletionTokens,
      totalCost,
      avgTotalMs: totalCount ? Math.round(totalSum / totalCount) : 0,
      p95TotalMs: Math.round(percentile(sortedTotals, 95)),
      avgTtftMs: ttftCount ? Math.round(ttftSum / ttftCount) : 0,
      uniqueModels: models.length,
      uniqueProviders: providers.length,
    },
    peak: { requests: peakRequests, tokens: peakTokens },
    hourly: filledHourly,
    models: models.sort((a, b) => b.requests - a.requests).slice(0, 50),
    providers: providers.sort((a, b) => b.requests - a.requests),
  };
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "7d";
    if (!VALID_PERIODS.has(period)) {
      return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    }
    const insights = await buildInsights(period);
    return NextResponse.json(insights);
  } catch (error) {
    console.error("[API] Failed to get usage insights:", error);
    return NextResponse.json({ error: "Failed to fetch usage insights" }, { status: 500 });
  }
}
