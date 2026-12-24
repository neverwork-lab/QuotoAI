import { FolderInput, Loader2, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AvailabilityStatus,
  FilterTab,
} from "../dashboard/accountSummary";

interface EmptyAccountStateProps {
  normalizedSearch: string;
  availability: AvailabilityStatus;
  filter: FilterTab;
  isDev: boolean;
  inTauri: boolean;
  demoMode: boolean;
  scanning: boolean;
  onClearSearch: () => void;
  onClearFilters: () => void;
  onOpenAdd: () => void;
  onScanLocal: () => void;
  onToggleDemoMode: () => void;
}

export function EmptyAccountState({
  normalizedSearch,
  availability,
  filter,
  isDev,
  inTauri,
  demoMode,
  scanning,
  onClearSearch,
  onClearFilters,
  onOpenAdd,
  onScanLocal,
  onToggleDemoMode,
}: EmptyAccountStateProps) {
  const { t } = useTranslation();
  const hasFilter =
    availability !== "all" || (filter !== "all" && filter !== "ungrouped");

  return (
    <div className="empty-state-card">
      <img
        src="/quotoai.svg"
        alt="QuotoAI"
        width={56}
        height={56}
        className="empty-state-logo"
      />
      <div className="empty-state-title">
        {normalizedSearch
          ? t("searchNoResults")
          : hasFilter
            ? t("statusNoResults")
            : t("emptyTitle")}
      </div>
      <div className="empty-state-desc">
        {normalizedSearch
          ? t("searchNoResultsHint")
          : hasFilter
            ? t("statusNoResultsHint")
            : isDev
              ? t("emptyDesc")
              : t("emptyDescProd")}
      </div>
      <div className="empty-state-actions">
        {normalizedSearch && (
          <button className="icon-btn" onClick={onClearSearch}>
            {t("clearSearch")}
          </button>
        )}
        {hasFilter && (
          <button className="icon-btn" onClick={onClearFilters}>
            {t("clearFilters")}
          </button>
        )}
        <button className="primary-cta" onClick={onOpenAdd}>
          <Plus size={14} />
          {t("addAccount")}
        </button>
        {inTauri && !demoMode && (
          <button
            className="icon-btn"
            onClick={onScanLocal}
            disabled={scanning}
          >
            {scanning ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <FolderInput size={14} />
            )}
            {t("scanLocalBtn")}
          </button>
        )}
        {isDev && (
          <button className="icon-btn" onClick={onToggleDemoMode}>
            {t("enableDemoBtn")}
          </button>
        )}
      </div>
    </div>
  );
}
