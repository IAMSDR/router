import { NextResponse } from "next/server";
import { buildModelsList } from "@/app/api/v1/models/route";
import { benchmarkChatModel } from "./benchmark";
import { pingModelByKind } from "./ping";

// Use the same provider catalog that clients see, with no combo or other-provider entries.
export async function GET(request) {
  const providerId = new URL(request.url).searchParams.get("providerId");
  if (!providerId) return NextResponse.json({ error: "Provider required" }, { status: 400 });
  try {
    const models = await buildModelsList(["llm"], { providerId });
    return NextResponse.json({
      models: models.map(({ id, owned_by }) => ({ model: id, id: id.slice(owned_by.length + 1) })),
    });
  } catch {
    return NextResponse.json({ error: "Could not load provider models" }, { status: 500 });
  }
}

// POST /api/models/test - Ping a single model via internal completions or embeddings
export async function POST(request) {
  try {
    const { model, kind, benchmark } = await request.json();
    if (typeof model !== "string" || !model.trim()) {
      return NextResponse.json({ error: "Model required" }, { status: 400 });
    }
    const result = benchmark === true
      ? await benchmarkChatModel(model, request.signal)
      : await pingModelByKind(model, kind || "llm");
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
