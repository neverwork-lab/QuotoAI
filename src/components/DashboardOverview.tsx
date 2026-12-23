import { useLayoutEffect, useRef } from "react";
import { SelectMenu } from "./SelectMenu";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  formatMonthlySpendOption,
  SPEND_DISPLAY_CURRENCIES,
  type AvailabilityStatus,
  type FilterTab,
  type SpendDisplayCurrency,
  type summarizeAccounts,
} from "../dashboard/accountSummary";
import type { ProviderKind } from "../types/account";
import { PROVIDER_ORDER } from "../types/account";

interface FilterToolsProps {
  children: React.ReactNode;
  inUseCount: number;
  providerCounts: Record<ProviderKind, number>;
  filter: FilterTab;
  onFilterChange: (filter: FilterTab) => void;
}

export function DashboardFilterTools({
  children,
  inUseCount,
  providerCounts,
  filter,
  onFilterChange,
}: FilterToolsProps) {
  const { t } = useTranslation();
  const activeProviders = PROVIDER_ORDER.filter(
    (provider) => providerCounts[provider] > 0 || filter === provider,
  );

  return (
    <>
      <div className="account-filters">
        <div className="provider-filter">
          <span>{t("filterType")}</span>
          <SelectMenu
            label={t("providerFilters")}
            value={filter}
            onChange={(value) => onFilterChange(value as FilterTab)}
            options={[
              { value: "all", label: t("tabAll") },
              { value: "ungrouped", label: t("tabUngrouped") },
              { value: "in_use", label: `${t("tabInUse")} · ${inUseCount}` },
              ...activeProviders.map((provider) => ({
                value: provider,
                label: `${t(`tab_${provider}`)} · ${providerCounts[provider]}`,
              })),
            ]}
          />
        </div>
        {children}
      </div>
    </>
  );
}

export function AccountSearch({
  query,
  onChange,
}: {
  query: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const searchRef = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const panel = searchRef.current;
    const header = panel?.closest(".header-inner");
    if (!panel || !header) return;
    const neighbors = header.querySelectorAll(".brand > *, .account-filters");
    const position = () => {
      if (!panel.open) return;
      const trigger = panel.getBoundingClientRect();
      let edge = header.getBoundingClientRect().left;
      for (const item of neighbors) {
        const rect = item.getBoundingClientRect();
        if (rect.bottom > trigger.top && rect.top < trigger.bottom) {
          edge = Math.max(edge, rect.right);
        }
      }
      const available = Math.floor(trigger.left - edge - 24);
      panel.classList.toggle("float-left", available >= 220);
      panel.style.setProperty("--search-space", Math.max(0, available) + "px");
    };
    const observer = new ResizeObserver(position);
    observer.observe(header);
    neighbors.forEach((item) => observer.observe(item));
    panel.addEventListener("toggle", position);
    return () => {
      panel.removeEventListener("toggle", position);
      observer.disconnect();
    };
  }, []);
  return (
    <details
      ref={searchRef}
      className="header-search"
      onToggle={(event) => {
        const panel = event.currentTarget;
        if (panel.open) panel.querySelector("input")?.focus();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          event.currentTarget.open = false;
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      <summary
        className="icon-btn"
        aria-label={t("accountSearchLabel")}
        title={query.trim() || t("accountSearchLabel")}
      >
        <Search size={16} aria-hidden="true" />
        {query.trim() && <span className="search-indicator" />}
      </summary>
      <label className="account-search">
        <Search size={15} aria-hidden="true" />
        <span className="visually-hidden">{t("accountSearchLabel")}</span>
        <input
          type="search"
          value={query}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t("accountSearchPlaceholder")}
        />
      </label>
    </details>
  );
}

interface StatsRowProps {
  stats: ReturnType<typeof summarizeAccounts>["stats"];
  spendDisplayCurrency: SpendDisplayCurrency;
  onSpendCurrencyChange: (currency: SpendDisplayCurrency) => void;
}

export function DashboardStatsRow({
  stats,
  spendDisplayCurrency,
  onSpendCurrencyChange,
}: StatsRowProps) {
  const { t } = useTranslation();

  return (
    <section className="stats-row" aria-label={t("accountOverview")}>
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
      <div className="stat-item stat-item-spend">
        <label className="stat-label" htmlFor="spend-display-currency">
          {t("monthlySpend")}
        </label>
        <select
          id="spend-display-currency"
          className="stat-currency-select"
          value={spendDisplayCurrency}
          aria-label={t("monthlySpendCurrency")}
          title={t("monthlySpendCurrency")}
          onChange={(event) => {
            onSpendCurrencyChange(event.target.value as SpendDisplayCurrency);
          }}
        >
          {SPEND_DISPLAY_CURRENCIES.map((currency) => (
            <option key={currency} value={currency}>
              {formatMonthlySpendOption(stats.monthlyUsd, currency)}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

interface Props {
  availability: AvailabilityStatus;
  availabilityCounts: Record<AvailabilityStatus, number>;
  onAvailabilityChange: (status: AvailabilityStatus) => void;
}

export function DashboardOverview({
  availability,
  availabilityCounts,
  onAvailabilityChange,
}: Props) {
  const { t } = useTranslation();
  const statuses = (
    ["all", "available", "exhausted", "expired", "unknown"] as const
  ).filter(
    (status) =>
      status === "all" ||
      status === "available" ||
      status === "exhausted" ||
      availabilityCounts[status] > 0 ||
      availability === status,
  );

  return (
    <div className="dashboard-toolbar">
      <SelectMenu
        label={t("availabilityFilters")}
        value={availability}
        onChange={(value) => onAvailabilityChange(value as AvailabilityStatus)}
        options={statuses.map((status) => ({
          value: status,
          label: (
            <span className={`availability-option status-${status}`}>
              <span className="availability-dot" aria-hidden="true" />
              {t(`availability_${status}`)}
              <strong>{availabilityCounts[status]}</strong>
            </span>
          ),
        }))}
      />
      <nav className="availability-strip" aria-label={t("availabilityFilters")}>
        {statuses.map((status) => (
          <button
            key={status}
            type="button"
            className={`availability-filter status-${status}${availability === status ? " active" : ""}`}
            aria-pressed={availability === status}
            onClick={() => onAvailabilityChange(status)}
          >
            <span className="availability-dot" aria-hidden="true" />
            <span>{t(`availability_${status}`)}</span>
            <strong>{availabilityCounts[status]}</strong>
          </button>
        ))}
      </nav>
    </div>
  );
}
