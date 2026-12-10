/**
 * Built-in Minimax Api automatic daily check-in & JWT keepalive scheduler.
 *
 * Guarantees:
 * - Strictly one singleton scheduler per Node process (`globalThis.__minimaxAutoCheckin`).
 * - Zero-overlap execution: concurrent timer ticks or manual triggers coalesce on `_activeRun`.
 * - Bounded concurrency (`1..5`) + jittered pacing so 100+ account pools never burst upstream.
 * - Safe atomic per-connection updates (merges fresh `providerSpecificData` inside transaction).
 */

import {
  getProviderConnectionById,
  getProviderConnections,
  getSettings,
  updateProviderConnection,
  updateSettings,
} from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import {
  checkinMiniMax2ApiAccount,
  clearMiniMax2ApiUsageCache,
  isJwtExpiringSoon,
} from "open-sse/services/usage/minimaxapi.js";

export const DEFAULT_MINIMAX_AUTO_CHECKIN = Object.freeze({
  enabled: true,
  intervalMinutes: 360,
  renewWithinDays: 7,
  concurrency: 3,
  lastRunAt: null,
  lastSummary: null,
});

const INITIAL_DELAY_MS = 15_000;
const MIN_INTERVAL_MIN = 30;
const MAX_INTERVAL_MIN = 1440;
// Global daily check-in reset on agent.minimax.io is 00:00 UTC (= 07:00 WIB);
// fire synchronized batch sweep 2 minutes after reset so every account claims promptly.
const DAILY_RESET_UTC_MINUTE_OFFSET = 2;

const g = (globalThis.__minimaxAutoCheckin ??= {
  started: false,
  initialTimer: null,
  intervalTimer: null,
  dailyResetTimer: null,
  nextDailyResetAt: null,
  activeRun: null,
  intervalMs: DEFAULT_MINIMAX_AUTO_CHECKIN.intervalMinutes * 60_000,
});

/**
 * Compute milliseconds until the next global daily check-in reset boundary
 * (`00:02 UTC` = `07:02 WIB`), so all active accounts claim together right after reset.
 */
export function msUntilNextDailyResetUtc(now = new Date()) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const d = new Date(nowMs);
  const target = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    0,
    DAILY_RESET_UTC_MINUTE_OFFSET,
    0,
    0,
  );
  const nextTarget = target > nowMs ? target : target + 86_400_000;
  return Math.max(1000, nextTarget - nowMs);
}

function isNonServerRuntime() {
  if (typeof window !== "undefined") return true;
  const phase = process.env.NEXT_PHASE || "";
  if (
    phase === "phase-production-build" ||
    phase === "phase-export" ||
    phase === "phase-static"
  ) {
    return true;
  }
  return process.env.NEXT_RUNTIME === "edge";
}

export function normalizeMiniMaxAutoCheckinConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const intervalMinutes = Math.max(
    MIN_INTERVAL_MIN,
    Math.min(MAX_INTERVAL_MIN, Number(src.intervalMinutes) || DEFAULT_MINIMAX_AUTO_CHECKIN.intervalMinutes)
  );
  const renewWithinDays = Math.max(
    1,
    Math.min(30, Number(src.renewWithinDays) || DEFAULT_MINIMAX_AUTO_CHECKIN.renewWithinDays)
  );
  const concurrency = Math.max(
    1,
    Math.min(5, Number(src.concurrency) || DEFAULT_MINIMAX_AUTO_CHECKIN.concurrency)
  );
  return {
    enabled: src.enabled !== false,
    intervalMinutes,
    renewWithinDays,
    concurrency,
    lastRunAt: src.lastRunAt || null,
    lastSummary: src.lastSummary || null,
  };
}

export function todayDateString(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/**
 * Pure selector for scheduler ticks: returns connections needing either
 * today's check-in OR proactive JWT renewal (or all when `force === true`).
 */
export function selectDueMiniMax2ApiConnections(
  connections,
  { force = false, renewWithinDays = 7, today = todayDateString() } = {},
) {
  const active = [];
  const due = [];
  let skippedFresh = 0;

  for (const conn of Array.isArray(connections) ? connections : []) {
    if (!conn || conn.isActive === false) continue;
    const jwt = conn.apiKey || conn.accessToken;
    if (!jwt) continue;
    active.push(conn);

    if (force) {
      due.push(conn);
      continue;
    }

    const last = conn.providerSpecificData?.lastCheckin;
    const claimedToday =
      last?.date === today && (last?.claimed === true || last?.already === true);
    const needsRenew = isJwtExpiringSoon(jwt, renewWithinDays * 86400);

    if (!claimedToday || needsRenew) {
      due.push(conn);
    } else {
      skippedFresh += 1;
    }
  }

  return { active, due, skippedFresh };
}

async function persistCheckinOutcome(connId, res, today) {
  const latest = await getProviderConnectionById(connId);
  if (!latest) return;

  const latestPsd = latest.providerSpecificData || {};
  const nextPsd = { ...latestPsd };
  let psdChanged = false;

  if (res.realUserId && nextPsd.realUserID !== res.realUserId) {
    nextPsd.realUserID = res.realUserId;
    psdChanged = true;
  }

  if (res.claimed || res.already || res.error) {
    nextPsd.lastCheckin = {
      date: today,
      claimed: Boolean(res.claimed),
      already: Boolean(res.already),
      dayNo: res.dayNo ?? null,
      points: res.points ?? null,
      checkedAt: new Date().toISOString(),
      error: res.error || null,
    };
    psdChanged = true;
  }

  const patch = {};
  if (res.renewedToken) {
    patch.apiKey = res.renewedToken;
    if (latest.accessToken) patch.accessToken = res.renewedToken;
    if (res.tokenExp > 0) patch.expiresAt = new Date(res.tokenExp * 1000).toISOString();
  }
  if (psdChanged) {
    patch.providerSpecificData = nextPsd;
  }
  if (Object.keys(patch).length > 0) {
    await updateProviderConnection(connId, patch);
  }
}

/**
 * Execute one non-overlapping check-in + JWT renewal sweep.
 * If a sweep is already running, returns the active promise instead of launching a second race.
 */
export function runMiniMax2ApiAutoCheckinTick({ force = false, deps = null } = {}) {
  if (g.activeRun) {
    return g.activeRun;
  }

  const run = (async () => {
    const startedMs = Date.now();
    const sleep = deps?.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const loadSettings = deps?.getSettings || getSettings;
    const loadConnections = deps?.getConnections || (() => getProviderConnections({ provider: "minimaxapi" }));
    const runOne = deps?.checkinOne || checkinMiniMax2ApiAccount;
    const saveOutcome = deps?.persistOutcome || persistCheckinOutcome;
    const saveSummary = deps?.updateSettings || updateSettings;
    const resolveProxy = deps?.resolveProxy || resolveConnectionProxyConfig;

    try {
      const settings = await loadSettings();
      const cfg = normalizeMiniMaxAutoCheckinConfig(settings?.minimaxapiAutoCheckin);

      if (!force && !cfg.enabled) {
        return { skipped: true, reason: "disabled", total: 0, claimed: 0, already: 0, renewed: 0, failed: 0 };
      }

      const connections = await loadConnections();
      const today = todayDateString();
      const { active, due, skippedFresh } = selectDueMiniMax2ApiConnections(connections, {
        force,
        renewWithinDays: cfg.renewWithinDays,
        today,
      });

      if (due.length === 0) {
        const summary = {
          total: active.length,
          eligible: 0,
          claimed: 0,
          already: 0,
          renewed: 0,
          skippedFresh,
          failed: 0,
          durationMs: Date.now() - startedMs,
          finishedAt: new Date().toISOString(),
        };
        if (active.length > 0) {
          await saveSummary({
            minimaxapiAutoCheckin: {
              ...cfg,
              lastRunAt: summary.finishedAt,
              lastSummary: summary,
            },
          }).catch(() => {});
        }
        return { ...summary, results: [] };
      }

      let claimed = 0;
      let already = 0;
      let renewed = 0;
      let failed = 0;
      const results = new Array(due.length);
      let cursor = 0;
      const cap = Math.max(1, Math.min(cfg.concurrency, due.length));

      const worker = async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= due.length) break;
          const conn = due[idx];
          const psd = conn.providerSpecificData || {};

          try {
            const proxyCfg = await resolveProxy(psd);
            const proxyOptions = {
              connectionProxyEnabled: proxyCfg?.connectionProxyEnabled === true,
              connectionProxyUrl: proxyCfg?.connectionProxyUrl || "",
              connectionNoProxy: proxyCfg?.connectionNoProxy || "",
              vercelRelayUrl: proxyCfg?.vercelRelayUrl || "",
              strictProxy: false,
            };

            const res = await runOne({
              jwt: conn.apiKey || conn.accessToken,
              realUserId: psd.realUserID || psd.realUserId,
              uuid: psd.uuid,
              device: psd.device,
              proxyOptions,
              renewIfWithinDays: cfg.renewWithinDays,
            });

            await saveOutcome(conn.id, res, today);

            if (res.renewedToken) renewed += 1;
            if (res.claimed) claimed += 1;
            else if (res.already) already += 1;
            else if (res.error) failed += 1;

            results[idx] = {
              id: conn.id,
              name: conn.name,
              claimed: Boolean(res.claimed),
              already: Boolean(res.already),
              renewed: Boolean(res.renewedToken),
              dayNo: res.dayNo ?? null,
              points: res.points ?? null,
              error: res.error || null,
            };
          } catch (err) {
            failed += 1;
            results[idx] = {
              id: conn.id,
              name: conn.name,
              claimed: false,
              already: false,
              renewed: false,
              error: err?.message || "checkin_failed",
            };
          }

          if (cursor < due.length) {
            await sleep(150 + Math.floor(Math.random() * 250));
          }
        }
      };

      await Promise.all(Array.from({ length: cap }, () => worker()));
      clearMiniMax2ApiUsageCache();

      const finishedAt = new Date().toISOString();
      const summary = {
        total: active.length,
        eligible: due.length,
        claimed,
        already,
        renewed,
        skippedFresh,
        failed,
        durationMs: Date.now() - startedMs,
        finishedAt,
      };

      await saveSummary({
        minimaxapiAutoCheckin: {
          ...cfg,
          lastRunAt: finishedAt,
          lastSummary: summary,
        },
      }).catch(() => {});

      if (claimed > 0 || renewed > 0 || failed > 0) {
        console.log(
          `[MinimaxCheckin] total=${summary.total} claimed=${claimed} already=${already} renewed=${renewed} skipped=${skippedFresh} failed=${failed}`
        );
      }

      return { ...summary, results };
    } finally {
      g.activeRun = null;
    }
  })();

  g.activeRun = run;
  return run;
}

export function getMiniMax2ApiAutoCheckinStatus() {
  return {
    started: g.started,
    running: Boolean(g.activeRun),
    intervalMs: g.intervalMs,
    nextDailyResetAt: g.nextDailyResetAt || null,
  };
}

export function startMiniMax2ApiAutoCheckin({ intervalMinutes } = {}) {
  if (g.started) return false;
  if (isNonServerRuntime()) return false;

  const cfg = normalizeMiniMaxAutoCheckinConfig({ intervalMinutes });
  g.started = true;
  g.intervalMs = cfg.intervalMinutes * 60_000;

  const safeTick = () => {
    runMiniMax2ApiAutoCheckinTick({ force: false }).catch((err) => {
      console.warn("[MinimaxCheckin] tick error (swallowed):", err?.message || err);
    });
  };

  const armDailyResetTimer = () => {
    if (!g.started) return;
    if (g.dailyResetTimer) {
      clearTimeout(g.dailyResetTimer);
      g.dailyResetTimer = null;
    }
    const delayMs = msUntilNextDailyResetUtc();
    g.nextDailyResetAt = new Date(Date.now() + delayMs).toISOString();
    g.dailyResetTimer = setTimeout(() => {
      g.dailyResetTimer = null;
      safeTick();
      armDailyResetTimer();
    }, delayMs);
    if (g.dailyResetTimer.unref) g.dailyResetTimer.unref();
  };

  g.initialTimer = setTimeout(safeTick, INITIAL_DELAY_MS);
  if (g.initialTimer.unref) g.initialTimer.unref();

  g.intervalTimer = setInterval(safeTick, g.intervalMs);
  if (g.intervalTimer.unref) g.intervalTimer.unref();

  armDailyResetTimer();

  return true;
}

export function stopMiniMax2ApiAutoCheckin() {
  if (g.initialTimer) {
    clearTimeout(g.initialTimer);
    g.initialTimer = null;
  }
  if (g.intervalTimer) {
    clearInterval(g.intervalTimer);
    g.intervalTimer = null;
  }
  if (g.dailyResetTimer) {
    clearTimeout(g.dailyResetTimer);
    g.dailyResetTimer = null;
  }
  g.nextDailyResetAt = null;
  g.started = false;
}

export function configureMiniMax2ApiAutoCheckin(settings) {
  const cfg = normalizeMiniMaxAutoCheckinConfig(settings?.minimaxapiAutoCheckin);
  if (!cfg.enabled) {
    stopMiniMax2ApiAutoCheckin();
    return false;
  }
  const desiredMs = cfg.intervalMinutes * 60_000;
  if (g.started && g.intervalMs !== desiredMs) {
    stopMiniMax2ApiAutoCheckin();
  }
  return startMiniMax2ApiAutoCheckin({ intervalMinutes: cfg.intervalMinutes });
}
