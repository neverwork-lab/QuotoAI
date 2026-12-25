import "./providerSortBar.scss";
import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  collectPlanOptions,
  getProviderSortConfig,
  type PoolFilterKey,
  type ProviderSortPreference,
  type SortMetricKey,
} from "../dashboard/providerFilterSort";
import type { AccountRecord, ProviderKind } from "../types/account";
import { SelectMenu } from "./SelectMenu";

interface Props {
  provider: ProviderKind;
  accounts: AccountRecord[];
  preference: ProviderSortPreference;
  onChange: (next: ProviderSortPreference) => void;
}

export function ProviderSortBar({
  provider,
  accounts,
  preference,
  onChange,
}: Props) {
  const { t } = useTranslation();
  const config = useMemo(() => getProviderSortConfig(provider), [provider]);
  const planOptions = useMemo(() => collectPlanOptions(accounts), [accounts]);

  if (accounts.length <= 1) return null;

  const activePlan =
    preference.plan !== "all" &&
    planOptions.some((item) => item.plan === preference.plan)
      ? preference.plan
      : "all";

  const handlePoolChange = (pool: PoolFilterKey) => {
    onChange({ ...preference, pool });
  };

  const handleSortChange = (sortBy: SortMetricKey) => {
    onChange({ ...preference, sortBy });
  };

  const handlePlanChange = (plan: string) => {
    onChange({ ...preference, plan });
  };

  const handleToggleOrder = () => {
    onChange({
      ...preference,
      sortOrder: preference.sortOrder === "desc" ? "asc" : "desc",
    });
  };

  return (
    <div className="provider-sort-bar">
      {config.pools.length > 0 && (
        <div
          className="provider-sort-pills"
          role="group"
          aria-label={t("sortBar_poolLabel")}
        >
          {config.pools.map((pool) => (
            <button
              key={pool.key}
              type="button"
              className={`provider-sort-pill${preference.pool === pool.key ? " is-active" : ""}`}
              aria-pressed={preference.pool === pool.key}
              onClick={() => handlePoolChange(pool.key)}
            >
              {t(pool.labelKey)}
            </button>
          ))}
        </div>
      )}

      {config.sortPresentation === "pills" ? (
        <div
          className="provider-sort-pills"
          role="group"
          aria-label={t("sortBar_sortLabel")}
        >
          {config.sorts.map((sort) => (
            <button
              key={sort.key}
              type="button"
              className={`provider-sort-pill${preference.sortBy === sort.key ? " is-active" : ""}`}
              aria-pressed={preference.sortBy === sort.key}
              onClick={() => handleSortChange(sort.key)}
            >
              {t(sort.labelKey)}
            </button>
          ))}
        </div>
      ) : (
        <div className="provider-sort-select">
          <SelectMenu
            label={t("sortBar_sortLabel")}
            value={preference.sortBy}
            options={config.sorts.map((sort) => ({
              value: sort.key,
              label: `${t("sortBar_sortPrefix")}${t(sort.labelKey)}`,
            }))}
            onChange={(value) => handleSortChange(value as SortMetricKey)}
          />
        </div>
      )}

      {planOptions.length >= 2 && (
        <div className="provider-sort-select">
          <SelectMenu
            label={t("sortBar_planLabel")}
            value={activePlan}
            options={[
              {
                value: "all",
                label: `${t("sortBar_planAll")} (${accounts.length})`,
              },
              ...planOptions.map((item) => ({
                value: item.plan,
                label: `${item.plan} (${item.count})`,
              })),
            ]}
            onChange={handlePlanChange}
          />
        </div>
      )}

      <button
        type="button"
        className={`provider-sort-order-btn${preference.sortOrder === "asc" ? " is-asc" : ""}`}
        aria-label={t("sortBar_orderLabel")}
        title={t(
          preference.sortOrder === "asc"
            ? "sortBar_order_asc"
            : "sortBar_order_desc",
        )}
        onClick={handleToggleOrder}
      >
        {preference.sortOrder === "asc" ? (
          <ArrowUpNarrowWide size={13} aria-hidden="true" />
        ) : (
          <ArrowDownWideNarrow size={13} aria-hidden="true" />
        )}
        <span>
          {t(
            preference.sortOrder === "asc"
              ? "sortBar_order_asc"
              : "sortBar_order_desc",
          )}
        </span>
      </button>
    </div>
  );
}
