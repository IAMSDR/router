"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import { Skeleton } from "@/shared/components/Loading";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { fmtCompactTokens } from "./tokenDisplay";

const fmtInt = (n) => new Intl.NumberFormat().format(Math.round(n || 0));
const fmtCost = (n) => `$${(n || 0).toFixed(2)}`;
const fmtMs = (n) => (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n || 0)}ms`);
const fmtPct = (n) => `${(n || 0).toFixed(1)}%`;
const fmtHour = (hourKey) => {
  if (!hourKey) return "—";
  const d = new Date(`${hourKey}:00Z`);
  if (Number.isNaN(d.getTime())) return hourKey;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", hour12: false, timeZoneName: "short" });
};

const RISK_COLORS = ["#10b981", "#f59e0b", "#ef4444"];

function riskColor(value, warnAt, dangerAt) {
  if (value >= dangerAt) return RISK_COLORS[2];
  if (value >= warnAt) return RISK_COLORS[1];
  return RISK_COLORS[0];
}

function StatCard({ icon, label, value, sub, tone = "neutral" }) {
  const toneClass = {
    neutral: "text-text-main",
    success: "text-success",
    warning: "text-warning",
    error: "text-error",
    info: "text-info",
  }[tone];
  return (
    <Card className="flex min-w-0 flex-col gap-1.5 p-3 sm:p-4">
      <div className="flex items-center gap-1.5 text-text-muted">
        <span className="material-symbols-outlined text-[15px]">{icon}</span>
        <span className="text-[11px] font-semibold uppercase tracking-wide truncate">{label}</span>
      </div>
      <span className={`truncate text-xl font-bold tabular-nums sm:text-2xl ${toneClass}`} title={String(value)}>
        {value}
      </span>
      {sub && <span className="truncate text-[11px] text-text-muted">{sub}</span>}
    </Card>
  );
}

StatCard.propTypes = {
  icon: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  value: PropTypes.string.isRequired,
  sub: PropTypes.string,
  tone: PropTypes.string,
};

function MiniBar({ value, max, color }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.07]">
      <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${pct}%`, backgroundColor: color }} />
    </div>
  );
}

MiniBar.propTypes = {
  value: PropTypes.number.isRequired,
  max: PropTypes.number.isRequired,
  color: PropTypes.string.isRequired,
};

function ModelHealthTable({ models, onSelect }) {
  const [sortBy, setSortBy] = useState("requests");
  const [sortAsc, setSortAsc] = useState(false);
  const sorted = useMemo(() => {
    const arr = [...models];
    arr.sort((a, b) => {
      const va = a[sortBy];
      const vb = b[sortBy];
      if (typeof va === "string" || typeof vb === "string") {
        return sortAsc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
      }
      return sortAsc ? va - vb : vb - va;
    });
    return arr;
  }, [models, sortBy, sortAsc]);

  const toggleSort = (field) => {
    if (sortBy === field) setSortAsc((v) => !v);
    else {
      setSortBy(field);
      setSortAsc(false);
    }
  };

  const maxRequests = Math.max(...models.map((m) => m.requests), 1);
  const header = (field, label, align = "text-left") => (
    <th className={`whitespace-nowrap px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-text-muted ${align}`}>
      <button type="button" onClick={() => toggleSort(field)} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]">
        {label}
        <span className={`text-[9px] ${sortBy === field ? "opacity-90" : "opacity-30"}`}>{sortBy === field ? (sortAsc ? "↑" : "↓") : "↕"}</span>
      </button>
    </th>
  );

  if (!models.length) {
    return <div className="px-3 py-8 text-center text-sm text-text-muted">No request details recorded. Enable request details in settings to collect latency and health data.</div>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm tabular-nums">
        <thead>
          <tr className="border-b border-border-subtle">
            {header("model", "Model")}
            {header("provider", "Provider")}
            {header("requests", "Reqs", "text-right")}
            {header("avgTotalMs", "Avg", "text-right")}
            {header("p95TotalMs", "p95", "text-right")}
            {header("avgTtftMs", "TTFT", "text-right")}
            {header("errorRate", "Errors", "text-right")}
            {header("cost", "Cost", "text-right")}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {sorted.map((m) => (
            <tr
              key={`${m.provider}/${m.model}`}
              className="cursor-pointer transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
              onClick={() => onSelect?.(m)}
            >
              <td className="max-w-[220px] truncate px-3 py-2 font-mono text-xs text-text-main" title={m.model}>
                {m.model}
              </td>
              <td className="px-3 py-2 text-xs text-text-muted">{m.provider}</td>
              <td className="relative px-3 py-2 text-right text-xs">
                <div className="relative z-[1]">{fmtInt(m.requests)}</div>
                <div className="absolute inset-y-1.5 right-2 z-0 w-[60%]">
                  <MiniBar value={m.requests} max={maxRequests} color="var(--color-primary)" />
                </div>
              </td>
              <td className="px-3 py-2 text-right text-xs text-text-muted">{fmtMs(m.avgTotalMs)}</td>
              <td className="px-3 py-2 text-right text-xs text-text-muted">{fmtMs(m.p95TotalMs)}</td>
              <td className="px-3 py-2 text-right text-xs text-text-muted">{m.avgTtftMs ? fmtMs(m.avgTtftMs) : "—"}</td>
              <td className="px-3 py-2 text-right text-xs font-semibold" style={{ color: riskColor(m.errorRate, 2, 10) }}>
                {m.errors > 0 ? `${fmtInt(m.errors)} (${fmtPct(m.errorRate)})` : "0"}
              </td>
              <td className="px-3 py-2 text-right text-xs text-warning">{m.cost > 0 ? fmtCost(m.cost) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

ModelHealthTable.propTypes = {
  models: PropTypes.array.isRequired,
  onSelect: PropTypes.func,
};

const HOUR_LABEL = (h) => {
  if (!h) return "";
  const d = new Date(`${h}:00Z`);
  return Number.isNaN(d.getTime()) ? h : d.toLocaleTimeString(undefined, { hour: "2-digit", hour12: false });
};

function HourlyActivity({ hourly }) {
  const data = useMemo(
    () =>
      Object.entries(hourly || {})
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-24)
        .map(([hour, d]) => ({ hour: HOUR_LABEL(hour), requests: d.requests, errors: d.errors, fullHour: hour })),
    [hourly]
  );
  if (!data.length) return null;
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      <div className="flex items-center gap-2">
        <span className="material-symbols-outlined text-[16px] text-text-muted">schedule</span>
        <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Requests per hour (last 24 buckets)</span>
      </div>
      <ResponsiveContainer width="100%" height={140}>
        <BarChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" strokeOpacity={0.5} vertical={false} />
          <XAxis dataKey="hour" tick={{ fontSize: 9, fill: "currentColor", fillOpacity: 0.5 }} tickLine={false} axisLine={false} interval="preserveStartEnd" />
          <YAxis tick={{ fontSize: 9, fill: "currentColor", fillOpacity: 0.5 }} tickLine={false} axisLine={false} width={32} allowDecimals={false} />
          <Tooltip
            contentStyle={{
              backgroundColor: "var(--color-surface)",
              border: "1px solid var(--color-border)",
              borderRadius: "12px",
              fontSize: "12px",
              color: "var(--color-text-main)",
            }}
            formatter={(value, name) => [value, name === "requests" ? "Requests" : "Errors"]}
            labelFormatter={(label, payload) => payload?.[0]?.payload?.fullHour || label}
          />
          <Bar dataKey="requests" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false}>
            {data.map((d, i) => (
              <Cell key={i} fill={d.errors > 0 ? RISK_COLORS[1] : "var(--color-primary)"} fillOpacity={0.85} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </Card>
  );
}

HourlyActivity.propTypes = {
  hourly: PropTypes.object,
};

function ModelDrilldown({ model, onClose }) {
  if (!model) return null;
  const rows = [
    ["Requests", fmtInt(model.requests)],
    ["Errors", `${fmtInt(model.errors)} (${fmtPct(model.errorRate)})`],
    ["Avg latency", fmtMs(model.avgTotalMs)],
    ["p95 latency", fmtMs(model.p95TotalMs)],
    ["Avg TTFT", model.avgTtftMs ? fmtMs(model.avgTtftMs) : "—"],
    ["p95 TTFT", model.p95TtftMs ? fmtMs(model.p95TtftMs) : "—"],
    ["Input tokens", fmtInt(model.promptTokens)],
    ["Output tokens", fmtInt(model.completionTokens)],
    ["Cached tokens", fmtInt(model.cachedTokens)],
    ["Est. cost", fmtCost(model.cost)],
    ["Last used", model.lastUsed ? new Date(model.lastUsed).toLocaleString() : "—"],
  ];
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="material-symbols-outlined text-[16px] text-text-muted">data_usage</span>
          <span className="truncate font-mono text-xs text-text-main" title={model.model}>{model.model}</span>
          <span className="shrink-0 text-[11px] text-text-muted">({model.provider})</span>
        </div>
        <button type="button" onClick={onClose} className="rounded-full p-1 text-text-muted hover:bg-black/[0.05] dark:hover:bg-white/[0.07]" aria-label="Close model details">
          <span className="material-symbols-outlined text-[16px]">close</span>
        </button>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <div className="text-[10px] uppercase tracking-wide text-text-muted">{label}</div>
            <div className="truncate text-sm font-semibold tabular-nums text-text-main" title={String(value)}>{value}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

ModelDrilldown.propTypes = {
  model: PropTypes.object,
  onClose: PropTypes.func.isRequired,
};

function InsightsSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Card key={i} className="flex min-w-0 flex-col gap-2 p-3 sm:p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-6 w-16" />
          </Card>
        ))}
      </div>
      <Card className="p-3 sm:p-4">
        <Skeleton className="h-8 w-full" />
      </Card>
    </div>
  );
}

export default function AnalyticsTab({ period }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedModel, setSelectedModel] = useState(null);

  const fetchInsights = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/usage/insights?period=${period}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load insights");
      setData(json);
    } catch (e) {
      setError(e?.message || "Failed to load insights");
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    queueMicrotask(fetchInsights);
  }, [fetchInsights]);

  if (loading && !data) return <InsightsSkeleton />;
  if (error && !data) {
    return (
      <Card className="flex min-w-0 flex-col items-center gap-3 p-8 text-center">
        <span className="material-symbols-outlined text-[32px] text-text-muted">error_outline</span>
        <span className="text-sm text-text-muted">{error}</span>
        <button type="button" onClick={fetchInsights} className="rounded-full bg-primary px-4 py-1.5 text-sm font-medium text-on-primary">Retry</button>
      </Card>
    );
  }
  if (!data) return null;

  const { overview, peak, models, providers, hourly } = data;
  const topModel = models[0];
  const slowestModel = models.filter((m) => m.avgTotalMs > 0).sort((a, b) => b.avgTotalMs - a.avgTotalMs)[0];
  const riskiestModel = models.filter((m) => m.requests >= 3).sort((a, b) => b.errorRate - a.errorRate)[0];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* Health overview */}
      <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard icon="data_usage" label="Requests" value={fmtInt(overview.totalRequests)} sub={`${overview.detailRequests} traced`} />
        <StatCard
          icon="check_circle"
          label="Success"
          value={fmtPct(overview.successRate)}
          sub={`${fmtInt(overview.errorCount)} errors`}
          tone={overview.successRate >= 99 ? "success" : overview.successRate >= 95 ? "warning" : "error"}
        />
        <StatCard icon="speed" label="Avg latency" value={fmtMs(overview.avgTotalMs)} sub={`p95 ${fmtMs(overview.p95TotalMs)}`} />
        <StatCard icon="bolt" label="Avg TTFT" value={fmtMs(overview.avgTtftMs)} sub="time to first token" />
        <StatCard icon="memory" label="Tokens" value={fmtCompactTokens(overview.totalPromptTokens + overview.totalCompletionTokens)} sub={`${fmtCompactTokens(overview.totalPromptTokens)} in / ${fmtCompactTokens(overview.totalCompletionTokens)} out`} />
        <StatCard icon="payments" label="Est. cost" value={fmtCost(overview.totalCost)} sub={`${overview.uniqueModels} models · ${overview.uniqueProviders} providers`} tone="warning" />
      </div>

      {/* Peak + standouts */}
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="flex min-w-0 flex-col gap-2 p-3 sm:p-4">
          <div className="flex items-center gap-1.5 text-text-muted">
            <span className="material-symbols-outlined text-[15px]">bar_chart</span>
            <span className="text-[11px] font-semibold uppercase tracking-wide">Peak hour</span>
          </div>
          <span className="truncate text-sm font-bold text-text-main">{peak.requests ? fmtHour(peak.requests.hour) : "No data"}</span>
          {peak.requests && <span className="text-[11px] text-text-muted">{fmtInt(peak.requests.requests)} requests · {fmtCompactTokens(peak.requests.tokens)} tokens</span>}
        </Card>
        <Card className="flex min-w-0 flex-col gap-2 p-3 sm:p-4">
          <div className="flex items-center gap-1.5 text-text-muted">
            <span className="material-symbols-outlined text-[15px]">star</span>
            <span className="text-[11px] font-semibold uppercase tracking-wide">Top model</span>
          </div>
          <span className="truncate font-mono text-xs font-bold text-text-main" title={topModel?.model}>{topModel?.model || "—"}</span>
          {topModel && <span className="text-[11px] text-text-muted">{fmtInt(topModel.requests)} reqs · {fmtCompactTokens(topModel.promptTokens + topModel.completionTokens)} tokens</span>}
        </Card>
        <Card className="flex min-w-0 flex-col gap-2 p-3 sm:p-4">
          <div className="flex items-center gap-1.5 text-text-muted">
            <span className="material-symbols-outlined text-[15px]">hourglass_top</span>
            <span className="text-[11px] font-semibold uppercase tracking-wide">Slowest model</span>
          </div>
          <span className="truncate font-mono text-xs font-bold text-text-main" title={slowestModel?.model}>{slowestModel?.model || "—"}</span>
          {slowestModel && <span className="text-[11px] text-text-muted">avg {fmtMs(slowestModel.avgTotalMs)}</span>}
        </Card>
        <Card className="flex min-w-0 flex-col gap-2 p-3 sm:p-4">
          <div className="flex items-center gap-1.5 text-text-muted">
            <span className="material-symbols-outlined text-[15px]">warning_amber</span>
            <span className="text-[11px] font-semibold uppercase tracking-wide">Highest error rate</span>
          </div>
          <span className="truncate font-mono text-xs font-bold text-text-main" title={riskiestModel?.model}>{riskiestModel?.model || "—"}</span>
          {riskiestModel && (
            <span className="text-[11px]" style={{ color: riskColor(riskiestModel.errorRate, 2, 10) }}>
              {fmtPct(riskiestModel.errorRate)} of {fmtInt(riskiestModel.requests)} reqs
            </span>
          )}
        </Card>
      </div>

      <HourlyActivity hourly={hourly} />

      {selectedModel && <ModelDrilldown model={selectedModel} onClose={() => setSelectedModel(null)} />}

      {/* Model health table */}
      <Card className="overflow-hidden" padding="none">
        <div className="flex items-center gap-2 border-b border-border-subtle px-3 py-2.5">
          <span className="material-symbols-outlined text-[16px] text-text-muted">monitoring</span>
          <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Model health &amp; latency</span>
          <span className="ml-auto text-[10px] text-text-muted">click a row for details</span>
        </div>
        <ModelHealthTable models={models} onSelect={setSelectedModel} />
      </Card>

      {/* Provider summary */}
      {providers.length > 0 && (
        <Card className="overflow-hidden" padding="none">
          <div className="flex items-center gap-2 border-b border-border-subtle px-3 py-2.5">
            <span className="material-symbols-outlined text-[16px] text-text-muted">hub</span>
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Provider health</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm tabular-nums">
              <thead>
                <tr className="border-b border-border-subtle">
                  <th className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-text-muted">Provider</th>
                  <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-text-muted">Reqs</th>
                  <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-text-muted">Avg</th>
                  <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-text-muted">p95</th>
                  <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-text-muted">Errors</th>
                  <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-text-muted">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {providers.map((p) => (
                  <tr key={p.provider} className="transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.03]">
                    <td className="px-3 py-2 text-xs font-medium text-text-main">{p.provider}</td>
                    <td className="px-3 py-2 text-right text-xs text-text-muted">{fmtInt(p.requests)}</td>
                    <td className="px-3 py-2 text-right text-xs text-text-muted">{fmtMs(p.avgTotalMs)}</td>
                    <td className="px-3 py-2 text-right text-xs text-text-muted">{fmtMs(p.p95TotalMs)}</td>
                    <td className="px-3 py-2 text-right text-xs font-semibold" style={{ color: riskColor(p.errorRate, 2, 10) }}>
                      {p.errors > 0 ? `${fmtInt(p.errors)} (${fmtPct(p.errorRate)})` : "0"}
                    </td>
                    <td className="px-3 py-2 text-right text-xs text-warning">{p.cost > 0 ? fmtCost(p.cost) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

AnalyticsTab.propTypes = {
  period: PropTypes.string,
};
