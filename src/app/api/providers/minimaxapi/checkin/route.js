import "open-sse/index.js";
import { NextResponse } from "next/server";
import { getProviderConnections } from "@/models";
import { getSettings } from "@/lib/localDb";
import {
  getMiniMax2ApiAutoCheckinStatus,
  normalizeMiniMaxAutoCheckinConfig,
  runMiniMax2ApiAutoCheckinTick,
  todayDateString,
} from "@/shared/services/minimaxAutoCheckin";

export const dynamic = "force-dynamic";

/**
 * GET /api/providers/minimaxapi/checkin
 * Local-only: returns Auto Check-in config, runtime scheduler state, and pool check-in readiness.
 */
export async function GET() {
  try {
    const [settings, connections] = await Promise.all([
      getSettings(),
      getProviderConnections({ provider: "minimaxapi" }),
    ]);

    const config = normalizeMiniMaxAutoCheckinConfig(settings?.minimaxapiAutoCheckin);
    const runtime = getMiniMax2ApiAutoCheckinStatus();
    const today = todayDateString();
    const active = connections.filter((c) => c && c.isActive !== false && (c.apiKey || c.accessToken));
    const claimedToday = active.filter((c) => {
      const last = c.providerSpecificData?.lastCheckin;
      return last?.date === today && (last?.claimed === true || last?.already === true);
    }).length;

    return NextResponse.json({
      ok: true,
      config,
      runtime,
      pool: {
        active: active.length,
        claimedToday,
        pendingToday: Math.max(0, active.length - claimedToday),
      },
    });
  } catch (error) {
    console.error("[minimaxapi/checkin GET] error:", error);
    return NextResponse.json({ error: error?.message || "Failed to read check-in status" }, { status: 500 });
  }
}

/**
 * POST /api/providers/minimaxapi/checkin
 * Local-only: runs daily check-in (+400/+1000 points) and 7-day JWT keepalive
 * renewal across active Minimax Api connections through the singleton scheduler lock.
 */
export async function POST(request) {
  try {
    const url = new URL(request.url);
    const dueOnly = url.searchParams.get("dueOnly") === "1";
    const result = await runMiniMax2ApiAutoCheckinTick({ force: !dueOnly });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error("[minimaxapi/checkin POST] error:", error);
    return NextResponse.json({ error: error?.message || "Failed to run daily check-in" }, { status: 500 });
  }
}
