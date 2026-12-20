import { afterEach, describe, expect, it, vi } from "vitest";
import { benchmarkChatModel } from "../../src/app/api/models/test/benchmark.js";

vi.mock("../../src/app/api/models/test/ping.js", () => ({
  getInternalHeaders: async () => ({ "Content-Type": "application/json" }),
}));

const run = () => benchmarkChatModel("example/vendor/model", new AbortController().signal);
const encode = (text) => new TextEncoder().encode(text);
const event = (payload) => `data: ${JSON.stringify(payload)}\r\n\r\n`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("chat model benchmark", () => {
  it("ignores role and heartbeat events and measures output across split SSE chunks", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const first = event({ choices: [{ delta: { content: "Blue" } }] });
    const chunks = [
      [15, ": heartbeat\r\n\r\n" + event({ choices: [{ delta: { role: "assistant" } }] })],
      [30, first.slice(0, 20)],
      [40, first.slice(20)],
      [140, event({ choices: [{ delta: { content: " sky" } }] })],
      [160, event({ choices: [], usage: { completion_tokens: 3 } }) + "data: [DONE]\r\n\r\n"],
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      async pull(controller) {
        const [time, chunk] = chunks.shift();
        await new Promise((resolve) => setImmediate(resolve));
        now = time;
        controller.enqueue(encode(chunk));
        if (chunks.length === 0) controller.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } })));

    expect(await run()).toMatchObject({
      ok: true, firstTokenMs: 40, totalMs: 160, tokensPerSecond: 20,
    });
  });

  it("reports an in-stream error even after receiving tokens", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      event({ choices: [{ delta: { content: "Blue" } }] }) + event({ error: { message: "Upstream closed" } }),
      { headers: { "Content-Type": "text/event-stream" } },
    )));
    expect(await run()).toMatchObject({ ok: false, error: "Upstream closed", tokensPerSecond: null });
  });

  it("leaves streaming-only timings unavailable for a successful JSON completion", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: "Blue" } }] })));
    expect(await run()).toMatchObject({ ok: true, firstTokenMs: null, tokensPerSecond: null });
  });

  it("distinguishes a gateway key failure from an upstream model failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "Missing API key" } }, { status: 401 })));
    expect(await run()).toMatchObject({ ok: false, blocked: true, status: 401 });
  });
});
