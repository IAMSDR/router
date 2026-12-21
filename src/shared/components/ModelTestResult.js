"use client";

import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import Button from "./Button";
import { useDialogBehavior } from "./Modal";

export function formatMs(value) {
  return Number.isFinite(value) && value != null ? `${Math.round(value)} ms` : "—";
}

export function formatTokensPerSecond(value) {
  return Number.isFinite(value) && value != null ? `${value.toFixed(1)} tok/s` : "—";
}

export function formatRelativeTime(iso) {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  return new Date(iso).toLocaleDateString();
}

function HistoryEntry({ entry }) {
  return (
    <div className={`rounded-lg border px-3 py-2 ${entry.ok ? "border-green-500/30" : "border-red-500/40"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className={`flex items-center gap-1 text-xs font-medium ${entry.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
          <span className="material-symbols-outlined text-[14px]">{entry.ok ? "check_circle" : "cancel"}</span>
          {entry.ok ? "Passed" : "Failed"}
        </span>
        <span className="text-[10px] text-text-muted" title={new Date(entry.testedAt).toLocaleString()}>
          {formatRelativeTime(entry.testedAt)}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-text-muted tabular-nums">
        <span>Latency {formatMs(entry.latencyMs)}</span>
        {entry.firstTokenMs != null && <span>First token {formatMs(entry.firstTokenMs)}</span>}
        {entry.tokensPerSecond != null && <span>{formatTokensPerSecond(entry.tokensPerSecond)}</span>}
        {entry.outputTokens != null && <span>{entry.outputTokens} out tokens</span>}
      </div>
      {entry.error && <p className="mt-1 break-words text-[11px] text-red-500">{entry.error}</p>}
    </div>
  );
}

HistoryEntry.propTypes = {
  entry: PropTypes.shape({
    ok: PropTypes.bool,
    latencyMs: PropTypes.number,
    firstTokenMs: PropTypes.number,
    tokensPerSecond: PropTypes.number,
    outputTokens: PropTypes.number,
    error: PropTypes.string,
    testedAt: PropTypes.string,
  }).isRequired,
};

export default function ModelTestResult({ model, result, testing }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  // Bumping the nonce re-runs the history effect; used by the refresh button.
  const [reloadNonce, setReloadNonce] = useState(0);
  const panelRef = useRef(null);
  useDialogBehavior({ isOpen: historyOpen, onClose: () => setHistoryOpen(false), panelRef });

  useEffect(() => {
    if (!historyOpen) return;
    let cancelled = false;
    queueMicrotask(() => setHistoryLoading(true));
    fetch(`/api/models/test/history?model=${encodeURIComponent(model)}`, { cache: "no-store" })
      .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => null) }))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (ok) setHistory(data?.history || []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => { cancelled = true; };
  }, [historyOpen, model, reloadNonce]);

  const clearHistory = async () => {
    try {
      const res = await fetch(`/api/models/test/history?model=${encodeURIComponent(model)}`, { method: "DELETE" });
      if (res.ok) setHistory([]);
    } catch {
      // leave the current list in place
    }
  };
  const refreshHistory = () => setReloadNonce((n) => n + 1);

  const ok = result?.ok === true;
  const hasResult = !!result && (result.ok === true || result.ok === false);
  const showDetail = hasResult || testing;

  return (
    <>
      {showDetail && (
        <div
          role="status"
          className={`mt-2 w-full rounded-lg border px-2.5 py-1.5 text-[11px] ${ok ? "border-green-500/30 bg-green-500/5" : "border-red-500/40 bg-red-500/5"}`}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className={`flex items-center gap-1 font-medium ${ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
              <span className="material-symbols-outlined text-[14px]">{ok ? "check_circle" : "cancel"}</span>
              {ok ? "Passed" : "Failed"}
            </span>
            {Number.isFinite(result?.latencyMs) && <span className="text-text-muted tabular-nums">{formatMs(result.latencyMs)}</span>}
            {Number.isFinite(result?.tokensPerSecond) && <span className="text-text-muted tabular-nums">{formatTokensPerSecond(result.tokensPerSecond)}</span>}
            {Number.isFinite(result?.outputTokens) && <span className="text-text-muted tabular-nums">{result.outputTokens} tokens</span>}
            {testing && <span className="text-text-muted">Testing…</span>}
          </div>
          {result?.error && <p className="mt-1 break-words text-red-500">{result.error}</p>}
          {result?.note && <p className="mt-0.5 text-text-muted">{result.note}</p>}
          {model && (
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="mt-1 flex items-center gap-1 text-[10px] text-text-muted hover:text-primary"
            >
              <span className="material-symbols-outlined text-[13px]">history</span>
              Test history
            </button>
          )}
        </div>
      )}
      {!showDetail && model && (
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          className="mt-1 flex items-center gap-1 text-[10px] text-text-muted hover:text-primary opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity"
        >
          <span className="material-symbols-outlined text-[13px]">history</span>
          History
        </button>
      )}

      {historyOpen && (
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 lg-scrim fade-in cursor-pointer" onClick={() => setHistoryOpen(false)} aria-hidden="true" />
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Test history for ${model}`}
            tabIndex={-1}
            className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[85dvh] w-full max-w-lg flex-col rounded-t-[28px] border border-border bg-bg p-4 shadow-2xl slide-in-bottom sm:inset-y-0 sm:bottom-auto sm:top-0 sm:my-auto sm:max-h-[80dvh] sm:rounded-[28px]"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-text-main">Test history</h3>
                <p className="truncate font-mono text-[11px] text-text-muted">{model}</p>
              </div>
              <div className="flex items-center gap-1">
                <Button size="xs" variant="ghost" icon="refresh" onClick={refreshHistory} loading={historyLoading} aria-label="Refresh history" />
                <Button size="xs" variant="ghost" icon="delete" onClick={clearHistory} aria-label="Clear history" />
                <Button size="xs" variant="ghost" icon="close" onClick={() => setHistoryOpen(false)} aria-label="Close" />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
              {history.length === 0 && !historyLoading && (
                <p className="py-6 text-center text-xs text-text-muted">No saved test runs yet.</p>
              )}
              <div className="flex flex-col gap-2">
                {history.map((entry, index) => <HistoryEntry key={`${entry.testedAt}-${index}`} entry={entry} />)}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

ModelTestResult.propTypes = {
  model: PropTypes.string,
  result: PropTypes.shape({
    ok: PropTypes.bool,
    latencyMs: PropTypes.number,
    firstTokenMs: PropTypes.number,
    totalMs: PropTypes.number,
    tokensPerSecond: PropTypes.number,
    outputTokens: PropTypes.number,
    error: PropTypes.string,
    note: PropTypes.string,
  }),
  testing: PropTypes.bool,
};
