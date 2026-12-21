"use client";

import PropTypes from "prop-types";
import Card from "@/shared/components/Card";

const fmt = (n) => new Intl.NumberFormat().format(n || 0);
const fmtCost = (n) => `$${(n || 0).toFixed(2)}`;

function OverviewCard({ icon, label, value, sub, valueClass = "text-text-main" }) {
  return (
    <Card className="flex min-w-0 flex-col gap-1.5 px-3 py-3 sm:px-4">
      <div className="flex items-center gap-1.5 text-text-muted">
        <span className="material-symbols-outlined text-[15px]">{icon}</span>
        <span className="truncate text-[11px] font-semibold uppercase tracking-wide sm:text-xs">{label}</span>
      </div>
      <span className={`w-full truncate text-lg font-bold tabular-nums xl:text-xl ${valueClass}`} title={String(value)}>
        {value}
      </span>
      {sub && <span className="truncate text-[10px] text-text-muted">{sub}</span>}
    </Card>
  );
}

OverviewCard.propTypes = {
  icon: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  value: PropTypes.string.isRequired,
  sub: PropTypes.string,
  valueClass: PropTypes.string,
};

export default function OverviewCards({ stats }) {
  const totalTokens = (stats.totalPromptTokens || 0) + (stats.totalCompletionTokens || 0);
  const cacheHitRate = totalTokens > 0 ? ((stats.totalCachedTokens || 0) / (stats.totalPromptTokens || 1)) * 100 : 0;
  const avgPerRequest = stats.totalRequests > 0 ? Math.round(totalTokens / stats.totalRequests) : 0;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 sm:gap-4">
      <OverviewCard
        icon="data_usage"
        label="Total Requests"
        value={fmt(stats.totalRequests)}
        sub={avgPerRequest > 0 ? `~${fmt(avgPerRequest)} tokens / request` : undefined}
      />
      <OverviewCard
        icon="login"
        label="Input Tokens"
        value={fmt(stats.totalPromptTokens)}
        sub={`of ${fmt(totalTokens)} total`}
        valueClass="text-primary"
      />
      <OverviewCard
        icon="bolt"
        label="Cached Tokens"
        value={fmt(stats.totalCachedTokens)}
        sub={cacheHitRate > 0 ? `${cacheHitRate.toFixed(1)}% cache hit rate` : "no cached traffic"}
        valueClass="text-info"
      />
      <OverviewCard
        icon="logout"
        label="Output Tokens"
        value={fmt(stats.totalCompletionTokens)}
        sub={`of ${fmt(totalTokens)} total`}
        valueClass="text-success"
      />
      <OverviewCard
        icon="payments"
        label="Est. Cost"
        value={`~${fmtCost(stats.totalCost)}`}
        sub="Estimated, not actual billing"
        valueClass="text-warning"
      />
    </div>
  );
}

OverviewCards.propTypes = {
  stats: PropTypes.object.isRequired,
};
