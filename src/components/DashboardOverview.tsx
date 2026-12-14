import { useTranslation } from "react-i18next";
import type { FilterTab, summarizeAccounts } from "../dashboard/accountSummary";
import type { ProviderKind } from "../types/account";
import { PROVIDER_ORDER, PROVIDER_THEMES } from "../types/account";

interface Props {
  stats: ReturnType<typeof summarizeAccounts>["stats"];
  providerCounts: Record<ProviderKind, number>;
  filter: FilterTab;
  onFilterChange: (filter: FilterTab) => void;
}

export function DashboardOverview({
  stats,
  providerCounts,
  filter,
  onFilterChange,
}: Props) {
  const { t } = useTranslation();

  return (
    <div className="dashboard-overview">
      <section className="stats-row">
        <div className="stat-item">
          <span className="stat-label">{t("totalAccounts")}</span>
          <span className="stat-value">{stats.total}</span>
        </div>
        <div className="stat-item">
          <span className="stat-label">{t("availableAccounts")}</span>
          <span className="stat-value available">{stats.available}</span>
        </div>
        <div className="stat-item">
          <span className="stat-label">{t("exhaustedAccounts")}</span>
          <span className="stat-value exhausted">{stats.exhausted}</span>
        </div>
        <div className="stat-item">
          <span className="stat-label">{t("monthlySpend")}</span>
          <span className="stat-value">${stats.monthlyUsd}</span>
        </div>
      </section>

      <nav className="tabs-scroll" aria-label={t("providerFilters")}>
        <button
          className={`tab-btn ${filter === "all" ? "active" : ""}`}
          aria-pressed={filter === "all"}
          onClick={() => onFilterChange("all")}
        >
          {t("tabAll")} ({stats.total})
        </button>
        <button
          className={`tab-btn tab-btn-in-use ${filter === "in_use" ? "active" : ""}`}
          aria-pressed={filter === "in_use"}
          onClick={() => onFilterChange("in_use")}
        >
          <span className="brand-dot brand-dot-in-use" aria-hidden="true" />
          {t("tabInUse")} ({stats.inUse})
        </button>
        {PROVIDER_ORDER.map((provider) => {
          const theme = PROVIDER_THEMES[provider];
          return (
            <button
              key={provider}
              className={`tab-btn ${filter === provider ? "active" : ""}`}
              aria-pressed={filter === provider}
              style={
                filter === provider
                  ? { borderColor: theme.border, background: theme.softBg }
                  : undefined
              }
              onClick={() => onFilterChange(provider)}
            >
              <span
                className="brand-dot"
                style={{ background: theme.accent }}
              />
              {t(`tab_${provider}`)} ({providerCounts[provider]})
            </button>
          );
        })}
      </nav>
    </div>
  );
}
