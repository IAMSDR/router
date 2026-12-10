import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";

import minimaxapi from "../../open-sse/providers/registry/minimaxapi.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../open-sse/providers/index.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import { parseModel, resolveProviderAlias } from "../../open-sse/services/model.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import {
  MAVIS_MESSAGES_URL,
  MinimaxApiExecutor,
  buildMavisHeaders,
  computeMavisSessionId,
  normMiniMax2ApiModel,
} from "../../open-sse/executors/minimaxapi.js";
import {
  SIGN_SALT,
  buildMiniMax2ApiUsageResponse,
  buildSignedWebAccountRequest,
  checkinMiniMax2ApiAccount,
  decodeJwtClaims,
  isJwtExpiringSoon,
} from "../../open-sse/services/usage/minimaxapi.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import { parseMiniMax2ApiBulkJson } from "../../src/shared/utils/bulkAdd.js";
import { checkFallbackError } from "../../open-sse/services/accountFallback.js";
import {
  msUntilNextDailyResetUtc,
  normalizeMiniMaxAutoCheckinConfig,
  runMiniMax2ApiAutoCheckinTick,
  selectDueMiniMax2ApiConnections,
} from "../../src/shared/services/minimaxAutoCheckin.js";

function makeFakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

describe("minimaxapi built-in provider registry & executor", () => {
  it("registers minimaxapi with verified Mavis models, format, and aliases", () => {
    expect(minimaxapi.id).toBe("minimaxapi");
    expect(minimaxapi.display.name).toBe("Minimax Api");
    expect(minimaxapi.category).toBe("freeTier");
    expect(minimaxapi.features).toEqual({ usage: true, usageApikey: true });
    expect(PROVIDERS.minimaxapi.baseUrl).toBe(MAVIS_MESSAGES_URL);
    expect(PROVIDERS.minimaxapi.format).toBe("claude");
    expect(PROVIDER_MODELS.minimaxapi.map((m) => m.id)).toEqual([
      "MiniMax-M3",
      "MiniMax-M3.1-Flash",
    ]);

    for (const alias of ["minimaxapi", "mma", "mavis"]) {
      expect(resolveProviderAlias(alias)).toBe("minimaxapi");
      expect(getExecutor(alias)).toBeInstanceOf(MinimaxApiExecutor);
    }

    expect(parseModel("minimaxapi/MiniMax-M3.1-Flash")).toEqual({
      provider: "minimaxapi",
      model: "MiniMax-M3.1-Flash",
      isAlias: false,
      providerAlias: "minimaxapi",
    });

    const capsM3 = getCapabilitiesForModel("minimaxapi", "MiniMax-M3");
    expect(capsM3.contextWindow).toBe(512000);
    expect(capsM3.vision).toBe(true);
    expect(capsM3.reasoning).toBe(true);
    expect(getThinkingLevels("minimaxapi", "MiniMax-M3")).toEqual(["none", "high"]);
    expect(getThinkingLevels("minimaxapi", "MiniMax-M3.1-Flash")).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("normalizes model aliases, remaps unservable M4 to M3, and sets Mavis headers", () => {
    expect(normMiniMax2ApiModel("m3")).toBe("MiniMax-M3");
    expect(normMiniMax2ApiModel("MiniMax-M4")).toBe("MiniMax-M3");
    expect(normMiniMax2ApiModel("m3.1-flash")).toBe("MiniMax-M3.1-Flash");
    expect(normMiniMax2ApiModel("MiniMax-M3.1-Flash-Preview")).toBe("MiniMax-M3.1-Flash");

    const headers = buildMavisHeaders("eyJ.fake.jwt", true);
    expect(headers["Authorization"]).toBe("Bearer eyJ.fake.jwt");
    expect(headers["x-api-key"]).toBe("sk-xxx");
    expect(headers["User-Agent"]).toBe("MiniMaxAgent");
    expect(headers["X-Mavis-Agent-Id"]).toBe("main");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["Accept"]).toBe("text/event-stream");
    expect(headers["X-Mavis-Session-Id"]).toMatch(/^[0-9a-f-]{36}$/i);

    const exec = new MinimaxApiExecutor();
    const defaultBody = exec.transformRequest("MiniMax-M4", { messages: [] }, true);
    expect(defaultBody.model).toBe("MiniMax-M3");
    expect(defaultBody.max_tokens).toBe(4096);
    expect(defaultBody.thinking).toEqual({ type: "adaptive" });

    const noThinkBody = exec.transformRequest("MiniMax-M3", { messages: [], thinking: { type: "disabled" } }, false);
    expect(noThinkBody.thinking).toBeUndefined();

    const noneEffortBody = exec.transformRequest(
      "MiniMax-M3",
      { messages: [], reasoning_effort: "none", output_config: { effort: "none" } },
      true
    );
    expect(noneEffortBody.thinking).toBeUndefined();
    expect(noneEffortBody.reasoning_effort).toBeUndefined();
    expect(noneEffortBody.output_config).toBeUndefined();

    // Error classification: accountScoped cooldowns prevent zero-credit storm
    const e402 = checkFallbackError(402, "insufficient balance", 0, "minimaxapi");
    expect(e402.shouldFallback).toBe(true);
    expect(e402.accountScoped).toBe(true);
    expect(e402.cooldownMs).toBe(30 * 60 * 1000);

    const e401 = checkFallbackError(401, "unauthorized", 0, "minimaxapi");
    expect(e401.shouldFallback).toBe(true);
    expect(e401.accountScoped).toBe(true);
    expect(e401.cooldownMs).toBe(15 * 60 * 1000);
  });
});

describe("minimaxapi signed account API, quota tracker, check-in, and JSON bulk import", () => {
  it("computes byte-identical MD5 x-signature for GET and POST requests", () => {
    const jwt = makeFakeJwt({ user: { id: "1001" }, exp: Math.floor(Date.now() / 1000) + 3600 });
    expect(decodeJwtClaims(jwt).user.id).toBe("1001");
    expect(isJwtExpiringSoon(jwt, 7 * 86400)).toBe(true);

    const now = 1760000000123;
    const ts = Math.floor(now / 1000);
    const getReq = buildSignedWebAccountRequest("/v1/api/user/info", {
      jwt,
      userId: "9999",
      uuid: "u-1",
      device: "dev-1",
      now,
    });
    expect(getReq.init.method).toBe("GET");
    expect(getReq.init.headers["x-timestamp"]).toBe(String(ts));
    expect(getReq.init.headers["x-signature"]).toBe(
      createHash("md5").update(`${ts}${SIGN_SALT}`).digest("hex")
    );
    expect(getReq.init.headers.Cookie).toBe(`_token=${jwt}`);
    expect(getReq.url).toContain("user_id=9999");

    const postReq = buildSignedWebAccountRequest("/matrix/api/v1/commerce/get_membership_info", {
      jwt,
      userId: "9999",
      body: {},
      now,
    });
    expect(postReq.init.method).toBe("POST");
    expect(postReq.init.body).toBe("{}");
    expect(postReq.init.headers["x-signature"]).toBe(
      createHash("md5").update(`${ts}${SIGN_SALT}{}`).digest("hex")
    );
  });

  it("formats credit balance for ProviderLimits and runs check-in + JWT renewal", async () => {
    const expiringJwt = makeFakeJwt({ user: { id: "10" }, exp: Math.floor(Date.now() / 1000) + 3600 });
    const freshJwt = makeFakeJwt({ user: { id: "10" }, exp: Math.floor(Date.now() / 1000) + 40 * 86400 });

    const now = new Date();
    const checkedIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 45, 0).toISOString();
    const usage = buildMiniMax2ApiUsageResponse(
      {
        subscription_type: "free",
        op_credit_summary: { total_remaining_amount: "393.608", free_remaining_amount: "393.608" },
      },
      {
        jwt: freshJwt,
        lastCheckin: {
          date: now.toISOString().slice(0, 10),
          claimed: true,
          checkedAt: checkedIso,
        },
      },
    );
    const rows = parseQuotaData("minimaxapi", usage);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Credits");
    expect(rows[0].total).toBe(393.608);
    expect(rows[0].isCreditBalance).toBe(false);
    expect(rows[0].remainingPercentage).toBe(100);
    expect(rows[0].valueText).toBe("393.61 credits");
    expect(rows[0].hidePercentage).toBe(true);
    expect(rows[0].emptyMessage).toBe("Check-in 14:45");

    const usageNoCheckin = buildMiniMax2ApiUsageResponse(
      { subscription_type: "free", op_credit_summary: { total_remaining_amount: "0" } },
      { jwt: freshJwt },
    );
    const rowsNoCheckin = parseQuotaData("minimaxapi", usageNoCheckin);
    expect(rowsNoCheckin[0].remainingPercentage).toBe(0);
    expect(rowsNoCheckin[0].emptyMessage).toBe("Belum check-in");

    const calls = [];
    const fakeFetch = async (url) => {
      const p = new URL(url).pathname;
      calls.push(p);
      if (p === "/v1/api/user/info") {
        return new Response(JSON.stringify({ data: { userInfo: { realUserID: "55555" } } }), { status: 200 });
      }
      if (p === "/v1/api/user/renewal") {
        return new Response(JSON.stringify({ data: { token: freshJwt } }), { status: 200 });
      }
      if (p === "/minimax-cloud/api/v1/signin/status") {
        return new Response(
          JSON.stringify({ data: { days: [{ is_today: true, status: 2, day_no: 4, points: 1000 }] } }),
          { status: 200 },
        );
      }
      if (p === "/minimax-cloud/api/v1/signin/claim") {
        return new Response(JSON.stringify({ base_resp: { status_code: 0 }, data: {} }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const res = await checkinMiniMax2ApiAccount({ jwt: expiringJwt }, fakeFetch);
    expect(res.claimed).toBe(true);
    expect(res.points).toBe(1000);
    expect(res.realUserId).toBe("55555");
    expect(res.renewedToken).toBe(freshJwt);
    expect(calls).toEqual([
      "/v1/api/user/info",
      "/v1/api/user/renewal",
      "/minimax-cloud/api/v1/signin/status",
      "/minimax-cloud/api/v1/signin/claim",
    ]);
  });

  it("parses jwt_pool.json format cleanly and strips passwords", () => {
    const raw = JSON.stringify([
      {
        email: "u1@test.local",
        username: "u1",
        token: "eyJ.tok1.sig",
        uuid: "uuid-1",
        device: "123456",
        password: "never_store_this_password",
      },
      {
        email: "u2@test.local",
        token: "eyJ.tok1.sig", // duplicate token skipped
      },
    ]);
    const parsed = parseMiniMax2ApiBulkJson(raw, ["u1@test.local"]);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.skipped).toBe(1);
    expect(parsed.entries[0]).toEqual({
      name: "u1@test.local 2",
      apiKey: "eyJ.tok1.sig",
      skipped: false,
      providerSpecificData: {
        email: "u1@test.local",
        uuid: "uuid-1",
        device: "123456",
      },
    });
    expect(JSON.stringify(parsed)).not.toContain("never_store_this_password");
  });

  it("selects only due accounts and prevents overlapping auto check-in ticks", async () => {
    const today = "2026-12-09";
    const freshExp = Math.floor(Date.now() / 1000) + 30 * 86400;
    const soonExp = Math.floor(Date.now() / 1000) + 2 * 86400;
    const freshJwt = makeFakeJwt({ user: { id: "1" }, exp: freshExp });
    const soonJwt = makeFakeJwt({ user: { id: "2" }, exp: soonExp });

    const conns = [
      {
        id: "c1",
        name: "already-today",
        isActive: true,
        apiKey: freshJwt,
        providerSpecificData: { lastCheckin: { date: today, claimed: true } },
      },
      {
        id: "c2",
        name: "expiring-jwt-even-claimed",
        isActive: true,
        apiKey: soonJwt,
        providerSpecificData: { lastCheckin: { date: today, already: true } },
      },
      {
        id: "c3",
        name: "unclaimed-today",
        isActive: true,
        apiKey: freshJwt,
      },
      {
        id: "c4",
        name: "disabled",
        isActive: false,
        apiKey: freshJwt,
      },
    ];

    const sel = selectDueMiniMax2ApiConnections(conns, { force: false, renewWithinDays: 7, today });
    expect(sel.active).toHaveLength(3);
    expect(sel.due.map((c) => c.id)).toEqual(["c2", "c3"]);
    expect(sel.skippedFresh).toBe(1);

    const cfg = normalizeMiniMaxAutoCheckinConfig({ intervalMinutes: 5, concurrency: 99 });
    expect(cfg.intervalMinutes).toBe(30);
    expect(cfg.concurrency).toBe(5);

    let checkinCalls = 0;
    let savedSummary = null;
    const deps = {
      sleep: async () => {},
      getSettings: async () => ({ minimaxapiAutoCheckin: { enabled: true, intervalMinutes: 360, renewWithinDays: 7, concurrency: 2 } }),
      getConnections: async () => [conns[2]],
      resolveProxy: async () => ({}),
      checkinOne: async () => {
        checkinCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return { claimed: true, already: false, dayNo: 2, points: 400, realUserId: "777" };
      },
      persistOutcome: async () => {},
      updateSettings: async (patch) => { savedSummary = patch.minimaxapiAutoCheckin; },
    };

    // Launch two concurrent ticks — second must coalesce on the first without duplicating check-in calls
    const [r1, r2] = await Promise.all([
      runMiniMax2ApiAutoCheckinTick({ force: true, deps }),
      runMiniMax2ApiAutoCheckinTick({ force: true, deps }),
    ]);
    expect(checkinCalls).toBe(1);
    expect(r1.claimed).toBe(1);
    expect(r2.claimed).toBe(1);
    expect(savedSummary?.lastSummary?.claimed).toBe(1);
  });

  it("hardens Mavis session affinity, M3.1-Flash thinking, OpenAI key stripping, per-account device profile, and daily UTC reset timing", () => {
    const exec = new MinimaxApiExecutor();
    const creds = { apiKey: "jwt-a", connectionId: "conn-1" };
    const body1 = {
      system: "You are a coding agent.",
      messages: [{ role: "user", content: "build app" }],
      temperature: 0, // MiniMax rejects 0; must be stripped
      top_p: 1.5, // clamped to 1
      stream_options: { include_usage: true },
      presence_penalty: 0.5,
      parallel_tool_calls: true,
      reasoning_effort: "none",
      tools: [{ name: "t1", defer_loading: true, cache_control: { type: "ephemeral" }, input_schema: { type: "object" } }],
    };

    // MiniMax-M3.1-Flash cannot disable thinking: must map disabled/none to adaptive low effort
    const flash = exec.transformRequest("MiniMax-M3.1-Flash", body1, true, creds);
    expect(flash.thinking).toEqual({ type: "adaptive" });
    expect(flash.output_config?.effort).toBe("low");
    expect(flash.temperature).toBeUndefined();
    expect(flash.top_p).toBe(1);
    expect(flash.stream_options).toBeUndefined();
    expect(flash.presence_penalty).toBeUndefined();
    expect(flash.parallel_tool_calls).toBeUndefined();
    expect(flash.tools[0].cache_control).toBeUndefined();

    // MiniMax-M3 can disable thinking cleanly
    const m3Off = exec.transformRequest("MiniMax-M3", { messages: [{ role: "user", content: "hi" }], thinking: { type: "disabled" } }, true, creds);
    expect(m3Off.thinking).toBeUndefined();

    // Enabled thinking budget_tokens ensures max_tokens > budget_tokens
    const m3Budget = exec.transformRequest("MiniMax-M3", { messages: [{ role: "user", content: "hi" }], max_tokens: 2048, thinking: { type: "enabled", budget_tokens: 4096 } }, true, creds);
    expect(m3Budget.max_tokens).toBe(5120);

    // X-Mavis-Session-Id is a stable RFC-4122 UUIDv4 across turns of the same conversation
    const h1 = exec.buildHeaders(creds, true, null, "MiniMax-M3", flash);
    const h2 = exec.buildHeaders(creds, true, null, "MiniMax-M3", { ...flash, messages: [...flash.messages, { role: "assistant", content: "ok" }, { role: "user", content: "next" }] });
    expect(h1["X-Mavis-Session-Id"]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(h1["X-Mavis-Session-Id"]).toBe(h2["X-Mavis-Session-Id"]);
    expect(computeMavisSessionId(flash, { ...creds, connectionId: "conn-2" })).not.toBe(h1["X-Mavis-Session-Id"]);

    // Signed web requests derive deterministic unique uuid + device_id per account JWT (not shared hardcoded 27191809)
    const jwtA = makeFakeJwt({ user: { id: "1" }, exp: 2000000000 });
    const jwtB = makeFakeJwt({ user: { id: "2" }, exp: 2000000000 });
    const reqA1 = new URL(buildSignedWebAccountRequest("/v1/api/user/info", { jwt: jwtA }).url).searchParams;
    const reqA2 = new URL(buildSignedWebAccountRequest("/v1/api/user/info", { jwt: jwtA }).url).searchParams;
    const reqB1 = new URL(buildSignedWebAccountRequest("/v1/api/user/info", { jwt: jwtB }).url).searchParams;
    expect(reqA1.get("uuid")).toBe(reqA2.get("uuid"));
    expect(reqA1.get("device_id")).toBe(reqA2.get("device_id"));
    expect(reqA1.get("device_id")).not.toBe(reqB1.get("device_id"));
    expect(reqA1.get("device_id")).not.toBe("27191809");

    // Global daily reset timer targets 00:02 UTC (= 07:02 WIB)
    const beforeReset = new Date("2026-12-09T23:50:00.000Z"); // 06:50 WIB -> 12 min until 00:02 UTC
    expect(msUntilNextDailyResetUtc(beforeReset)).toBe(12 * 60 * 1000);
    const afterReset = new Date("2026-12-10T00:10:00.000Z"); // 07:10 WIB -> next day 00:02 UTC (23h 52m)
    expect(msUntilNextDailyResetUtc(afterReset)).toBe((23 * 60 + 52) * 60 * 1000);
  });
});
