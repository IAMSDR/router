"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/components";
import { ConfirmModal } from "@/shared/components/Modal";

function formatMs(value) {
  return Number.isFinite(value) ? `${Math.round(value)} ms` : "—";
}

export default function ModelBenchmark({ providerId, disabledModelIds, onDisableModels }) {
  const [results, setResults] = useState([]);
  const [total, setTotal] = useState(0);
  const [currentModel, setCurrentModel] = useState(null);
  const [running, setRunning] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState("");
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const runRef = useRef(null);

  useEffect(() => () => runRef.current?.abort(), []);

  const run = async () => {
    if (runRef.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    runRef.current = controller;
    setRunning(true);
    setStopped(false);
    setResults([]);
    setTotal(0);
    setError("");

    try {
      const catalog = await fetch(`/api/models/test?${new URLSearchParams({ providerId })}`, { signal, cache: "no-store" });
      const { models, error: catalogError } = await catalog.json();
      if (!catalog.ok) throw new Error(catalogError || "Could not load provider models.");
      if (!models.length) {
        setError("No chat models are exposed for this provider.");
        return;
      }
      setTotal(models.length);
      for (const { id, model } of models) {
        signal.throwIfAborted();
        setCurrentModel(model);
        const response = await fetch("/api/models/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, benchmark: true }),
          signal,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not complete the model test.");
        setResults((previous) => [...previous, { ...result, id, model }]);
      }
    } catch (error) {
      if (signal.aborted) setStopped(true);
      else setError(error.message || "Model test interrupted.");
    } finally {
      runRef.current = null;
      setCurrentModel(null);
      setRunning(false);
    }
  };

  const disabledIds = new Set(disabledModelIds);
  const failed = results.filter(({ ok, blocked, id }) => !ok && !blocked && !disabledIds.has(id));
  const disableFailed = async () => {
    setDisabling(true);
    setError("");
    try {
      await onDisableModels(failed.map(({ id }) => id));
      setConfirmDisable(false);
    } catch (error) {
      setError(error.message || "Could not disable failed models.");
      setConfirmDisable(false);
    } finally {
      setDisabling(false);
    }
  };

  return (
    <div className="mb-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" icon="science" disabled={running || disabling} onClick={run}>
          {running ? "Testing models…" : "Test All Models"}
        </Button>
        {running && (
          <Button size="sm" variant="secondary" icon="stop" onClick={() => runRef.current?.abort()}>
            Stop
          </Button>
        )}
        {failed.length > 0 && !running && (
          <Button size="sm" variant="secondary" icon="block" disabled={disabling} onClick={() => setConfirmDisable(true)}>
            Disable failed ({failed.length})
          </Button>
        )}
        {total > 0 && (
          <p role="status" className="break-all text-xs text-text-muted">
            {results.length} of {total} tested{stopped ? " · Stopped" : ""}
            {currentModel && ` · Testing ${currentModel}`}
          </p>
        )}
      </div>
      {error && <p role="status" className="break-words text-xs text-red-600 dark:text-red-400">{error}</p>}
      {results.length > 0 && (
        <>
          {/* Mobile: stacked cards */}
          <div className="flex flex-col gap-2 sm:hidden">
            {results.map(({ model, id, ok, blocked, error, responseMs, firstTokenMs, totalMs, tokensPerSecond }) => (
              <div key={model} className="rounded-lg border border-border px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 break-all text-xs font-medium">{model}</p>
                  <span className={`shrink-0 text-[11px] font-medium ${ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                    {ok ? "Passed" : (blocked ? "Not tested" : "Failed")}
                  </span>
                </div>
                <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-text-muted tabular-nums">
                  <span>Response {formatMs(responseMs)}</span>
                  <span>First token {formatMs(firstTokenMs)}</span>
                  <span>Total {formatMs(totalMs)}</span>
                  <span>Speed {Number.isFinite(tokensPerSecond) ? `${tokensPerSecond.toFixed(1)} tok/s` : "—"}</span>
                </div>
                {!ok && <p className="mt-1 break-words text-[11px] text-red-600 dark:text-red-400">{blocked ? `Not tested: ${error}` : error || "Failed"}</p>}
                {disabledIds.has(id) && <p className="mt-0.5 text-[11px] text-text-muted">Disabled</p>}
              </div>
            ))}
          </div>
          {/* Desktop: table */}
          <div className="hidden overflow-x-auto rounded-lg border border-border sm:block">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Provider model benchmark results</caption>
              <thead className="bg-sidebar text-text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Model</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Response</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">First token</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Total</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Tokens/s</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {results.map(({ model, id, ok, blocked, error, responseMs, firstTokenMs, totalMs, tokensPerSecond }) => (
                  <tr key={model}>
                    <th scope="row" className="w-1/2 break-all px-3 py-2 align-top font-medium">
                      {model}
                      {ok
                        ? <p className="text-green-700 dark:text-green-400">Passed</p>
                        : <p className="break-words text-red-600 dark:text-red-400">{blocked ? `Not tested: ${error}` : error || "Failed"}</p>}
                      {disabledIds.has(id) && <p className="text-text-muted">Disabled</p>}
                    </th>
                    <td className="whitespace-nowrap px-3 py-2 text-right align-top tabular-nums">{formatMs(responseMs)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right align-top tabular-nums">{formatMs(firstTokenMs)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right align-top tabular-nums">{formatMs(totalMs)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right align-top tabular-nums">
                      {Number.isFinite(tokensPerSecond) ? tokensPerSecond.toFixed(1) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {results.length > 0 && (
        <p className="text-xs text-text-muted">
          Response measures time to HTTP headers. First token includes streamed reasoning.
          Speed is approximate and requires token usage and output arriving in multiple chunks.
        </p>
      )}
      <ConfirmModal
        isOpen={confirmDisable}
        onClose={() => setConfirmDisable(false)}
        onConfirm={disableFailed}
        title="Disable failed models?"
        message={`Remove ${failed.length} failed model(s) from /v1/models? You can restore them from Disabled models.`}
        confirmText="Disable failed"
        variant="danger"
        loading={disabling}
      />
    </div>
  );
}
