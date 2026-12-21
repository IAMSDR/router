import { UPDATER_CONFIG } from "@/shared/constants/config";
import { keyAccessDeniedMessage } from "@/shared/constants/keyAccess";
import { parseSSELine } from "open-sse/utils/streamHelpers.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { getInternalHeaders } from "./ping";
import { recordModelTest } from "@/lib/localDb";

const TIMEOUT_MS = 30_000;

function hasOutput(message) {
  return [message?.content, message?.reasoning_content, message?.reasoning]
    .some((text) => typeof text === "string" && text.length > 0);
}

export async function benchmarkChatModel(model, requestSignal) {
  const headers = await getInternalHeaders(stripModelContextMarker(model).model);
  const baseUrl = `http://127.0.0.1:${process.env.PORT || UPDATER_CONFIG.appPort}`;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = AbortSignal.any([requestSignal, timeout]);
  const start = performance.now();
  const elapsed = () => performance.now() - start;
  let responseMs = null;
  let firstTokenMs = null;
  let lastTokenMs = null;
  let outputTokens = null;
  let status = null;

  const result = (error = null) => ({
    ok: !error,
    error,
    status,
    responseMs,
    firstTokenMs,
    totalMs: elapsed(),
    tokensPerSecond: !error && outputTokens > 1 && lastTokenMs > firstTokenMs
      ? (outputTokens - 1) * 1000 / (lastTokenMs - firstTokenMs)
      : null,
  });
  const save = (value) => {
    recordModelTest(model, value).catch(() => {});
    return value;
  };

  try {
    const response = await fetch(`${baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers,
      redirect: "error",
      signal,
      body: JSON.stringify({
        model,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: 1024,
        messages: [{ role: "user", content: "In one short paragraph, explain why the sky is blue." }],
      }),
    });
    responseMs = elapsed();
    status = response.status;

    if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
      const data = await response.json().catch(() => null);
      signal.throwIfAborted();
      const detail = data?.error?.message || data?.message || data?.error;
    if (status === 401 && (detail === "Missing API key" || detail === "Invalid API key")) {
      return save({ ...result("This test needs an active 9Router API key."), blocked: true });
    }
    if (detail === keyAccessDeniedMessage(model) || ["key_expired", "quota_exceeded"].includes(data?.error?.code)) {
      return save({ ...result(String(detail).slice(0, 500)), blocked: true });
    }
    if (!response.ok) return save(result(`HTTP ${status}${detail ? `: ${String(detail).slice(0, 500)}` : ""}`));
    if (detail) return save(result(String(detail).slice(0, 500)));
    return save(result(hasOutput(data?.choices?.[0]?.message) ? null : "No output received"));
    }

    if (!response.body) return result("Empty response stream");
    let buffer = "";
    let finished = false;

    for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
      const receivedAt = elapsed();
      buffer += text;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const event = parseSSELine(line);
        if (event?.error) return save(result(String(event.error.message || event.error).slice(0, 500)));
        if (event?.done) return save(result(firstTokenMs === null ? "No output received" : null));
        if (hasOutput(event?.choices?.[0]?.delta)) {
          lastTokenMs = receivedAt;
          firstTokenMs ??= lastTokenMs;
        }
        const count = event?.usage?.completion_tokens;
        if (Number.isFinite(count) && count > 0) outputTokens = count;
        if (event?.choices?.[0]?.finish_reason) finished = true;
      }
    }

    if (!finished) return save(result("Response stream ended early"));
    return save(result(firstTokenMs === null ? "No output received" : null));
  } catch (error) {
    if (requestSignal.aborted) throw error;
    return save(result(timeout.aborted ? "No complete response within 30 seconds" : "Could not read the model response"));
  }
}
