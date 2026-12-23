import { SelectMenu } from "./SelectMenu";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AvailabilityStatus,
  FilterTab,
} from "../dashboard/accountSummary";
import type { ProviderKind } from "../types/account";
import { PROVIDER_ORDER } from "../types/account";

interface Props {
  inUseCount: number;
  providerCounts: Record<ProviderKind, number>;
  filter: FilterTab;
  onFilterChange: (filter: FilterTab) => void;
  availability: AvailabilityStatus;
  availabilityCounts: Record<AvailabilityStatus, number>;
  onAvailabilityChange: (status: AvailabilityStatus) => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
}

export function DashboardOverview({
  inUseCount,
  providerCounts,
  filter,
  onFilterChange,
  availability,
  availabilityCounts,
  onAvailabilityChange,
  searchQuery,
  onSearchChange,
}: Props) {
  const { t } = useTranslation();
  const activeProviders = PROVIDER_ORDER.filter(
    (provider) => providerCounts[provider] > 0 || filter === provider,
  );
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
      <div className="dashboard-tools">
        <SelectMenu
          label={t("providerFilters")}
          value={filter}
          onChange={(value) => onFilterChange(value as FilterTab)}
          options={[
            { value: "all", label: t("tabAll") },
            { value: "in_use", label: `${t("tabInUse")} · ${inUseCount}` },
            ...activeProviders.map((provider) => ({
              value: provider,
              label: `${t(`tab_${provider}`)} · ${providerCounts[provider]}`,
            })),
          ]}
        />
        <label className="account-search">
          <Search size={15} aria-hidden="true" />
          <span className="visually-hidden">{t("accountSearchLabel")}</span>
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={t("accountSearchPlaceholder")}
          />
        </label>
      </div>
    </div>
  );
}
