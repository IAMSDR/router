import { NextResponse } from "next/server";
import { getModelTestHistory, clearModelTestHistory } from "@/lib/localDb";

// GET /api/models/test/history?model=provider/model — saved test runs for one model.
export async function GET(request) {
  const model = new URL(request.url).searchParams.get("model");
  if (!model) return NextResponse.json({ error: "Model required" }, { status: 400 });
  try {
    const history = await getModelTestHistory(model);
    return NextResponse.json({ model, history });
  } catch (error) {
    console.log("Error reading model test history:", error);
    return NextResponse.json({ error: "Could not load test history" }, { status: 500 });
  }
}

// DELETE /api/models/test/history?model=provider/model — clear saved runs.
export async function DELETE(request) {
  const model = new URL(request.url).searchParams.get("model");
  if (!model) return NextResponse.json({ error: "Model required" }, { status: 400 });
  try {
    await clearModelTestHistory(model);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.log("Error clearing model test history:", error);
    return NextResponse.json({ error: "Could not clear test history" }, { status: 500 });
  }
}
