import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  FlaskConical,
  Globe,
  Loader2,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AvailabilityStatus,
  FilterTab,
} from "../dashboard/accountSummary";
import type { ViewportMode } from "../dashboard/viewportMode";
import type { UpdatePhase } from "../services/appUpdateHelpers";
import type { AutoRefreshAuthConfig } from "../services/tauriApi";
import { PROVIDER_ORDER, type ProviderKind } from "../types/account";
import {
  AccountSearch,
  DashboardFilterTools,
  DashboardOverview,
} from "./DashboardOverview";
import type { SettingsTab } from "./SettingsPage";

interface AppHeaderProps {
  viewportMode: ViewportMode;
  versionLabel: string;
  updatesEnabled: boolean;
  updateLabel: string;
  updateVersion: string | null;
  updatePhase: UpdatePhase;
  updateProgress: number | null;
  updateManualInstall: boolean;
  onUpgradeAction: () => void;
  isDev: boolean;
  inTauri: boolean;
  demoMode: boolean;
  stats: { total: number; available: number; inUse: number };
  filter: FilterTab;
  availability: AvailabilityStatus;
  availabilityCounts: Record<AvailabilityStatus, number>;
  providerCounts: Record<ProviderKind, number>;
  statusProviderCounts: Record<ProviderKind, number>;
  inUseCount: number;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onAvailabilityChange: (next: AvailabilityStatus) => void;
  onFilterChange: (next: FilterTab) => void;
  alwaysOnTop: boolean;
  onToggleAlwaysOnTop: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenAdd: () => void;
  autoRefreshAuth: AutoRefreshAuthConfig;
  revealAccountNames: boolean;
  onToggleRevealAccountNames: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onToggleLanguage: () => void;
  onToggleDemoMode: () => void;
}

export function AppHeader({
  viewportMode,
  versionLabel,
  updatesEnabled,
  updateLabel,
  updateVersion,
  updatePhase,
  updateProgress,
  updateManualInstall,
  onUpgradeAction,
  isDev,
  inTauri,
  demoMode,
  stats,
  filter,
  availability,
  availabilityCounts,
  providerCounts,
  statusProviderCounts,
  inUseCount,
  searchQuery,
  onSearchChange,
  onAvailabilityChange,
  onFilterChange,
  alwaysOnTop,
  onToggleAlwaysOnTop,
  refreshing,
  onRefresh,
  onOpenAdd,
  autoRefreshAuth,
  revealAccountNames,
  onToggleRevealAccountNames,
  onOpenSettings,
  onToggleLanguage,
  onToggleDemoMode,
}: AppHeaderProps) {
  const { t, i18n } = useTranslation();
  const isMiniMode = viewportMode === "mini";
  const isCompactMode = viewportMode === "compact";
  const hasUpdate = Boolean(updateVersion);
  const updateBusy =
    updatePhase === "downloading" ||
    updatePhase === "installing" ||
    updatePhase === "restarting";
  const updateReady = updatePhase === "downloaded";
  const headerUpdateTooltip = (() => {
    if (!updateVersion) return updateLabel;
    if (updateManualInstall) {
      return t("update.headerUpgradeTitle", { version: updateVersion });
    }
    if (updatePhase === "downloading") {
      return updateProgress !== null
        ? t("update.headerDownloadingTitle", {
            version: updateVersion,
            progress: updateProgress,
          })
        : t("update.downloading");
    }
    if (updatePhase === "downloaded") {
      return t("update.headerInstallTitle", { version: updateVersion });
    }
    if (updatePhase === "installing") return t("update.installing");
    if (updatePhase === "restarting") return t("update.restarting");
    return t("update.headerUpgradeTitle", { version: updateVersion });
  })();
  const miniProviders = PROVIDER_ORDER.filter(
    (provider) => providerCounts[provider] > 0 || filter === provider,
  );

  return (
    <header className="header">
      <div className="header-inner">
        <div className="brand" title={`${t("appTitle")} ${versionLabel}`}>
          <img
            src="/quotoai.svg"
            alt={t("appTitle")}
            className="brand-logo"
            width={isMiniMode ? 22 : 28}
            height={isMiniMode ? 22 : 28}
          />
          {!isMiniMode && !isCompactMode && (
            <>
              <span className="brand-title">{t("appTitle")}</span>
              {updatesEnabled ? (
                <button
                  type="button"
                  className="brand-version brand-version-button"
                  title={headerUpdateTooltip}
                  aria-label={`${versionLabel} · ${headerUpdateTooltip}`}
                  disabled={updateBusy}
                  onClick={onUpgradeAction}
                >
                  {versionLabel}
                </button>
              ) : (
                <span className="brand-version">{versionLabel}</span>
              )}
              {isDev && <span className="brand-dev-badge">DEV</span>}
            </>
          )}
        </div>

        <div className="header-center">
          {isMiniMode ? (
            <details
              className="mini-summary-menu"
              onBlur={(event) => {
                if (
                  !event.currentTarget.contains(
                    event.relatedTarget as Node | null,
                  )
                ) {
                  event.currentTarget.open = false;
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector("summary")?.focus();
                }
              }}
            >
              <summary className="mini-summary-pill">
                <span
                  className={`mini-summary-dot${stats.available > 0 ? " is-ok" : " is-empty"}`}
                  aria-hidden="true"
                />
                <span>
                  {t("miniSummary", {
                    available: stats.available,
                    total: stats.total,
                  })}
                </span>
                <ChevronDown size={12} aria-hidden="true" />
              </summary>
              <div
                className="mini-summary-dropdown"
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("button")) {
                    event.currentTarget
                      .closest("details")
                      ?.removeAttribute("open");
                  }
                }}
              >
                <button
                  type="button"
                  className={
                    availability === "all" && filter === "all"
                      ? "is-active"
                      : undefined
                  }
                  onClick={() => {
                    onAvailabilityChange("all");
                    onFilterChange("all");
                  }}
                >
                  <span>{t("miniFilterAll")}</span>
                  <strong>{stats.total}</strong>
                </button>
                <button
                  type="button"
                  className={
                    availability === "all" && filter === "ungrouped"
                      ? "is-active"
                      : undefined
                  }
                  onClick={() => {
                    onAvailabilityChange("all");
                    onFilterChange("ungrouped");
                  }}
                >
                  <span>{t("tabUngrouped")}</span>
                  <strong>{stats.total}</strong>
                </button>
                <button
                  type="button"
                  className={
                    availability === "available" ? "is-active" : undefined
                  }
                  onClick={() => {
                    onAvailabilityChange("available");
                    if (filter === "in_use") onFilterChange("all");
                  }}
                >
                  <span>{t("miniFilterAvailable")}</span>
                  <strong>{stats.available}</strong>
                </button>
                <button
                  type="button"
                  className={filter === "in_use" ? "is-active" : undefined}
                  onClick={() => {
                    onAvailabilityChange("all");
                    onFilterChange("in_use");
                  }}
                >
                  <span>{t("tabInUse")}</span>
                  <strong>{stats.inUse}</strong>
                </button>
                {miniProviders.length > 0 && <hr />}
                {miniProviders.map((provider) => (
                  <button
                    key={provider}
                    type="button"
                    className={filter === provider ? "is-active" : undefined}
                    onClick={() => {
                      onAvailabilityChange("all");
                      onFilterChange(provider);
                    }}
                  >
                    <span>{t(`tab_${provider}`)}</span>
                    <strong>{providerCounts[provider]}</strong>
                  </button>
                ))}
              </div>
            </details>
          ) : (
            <DashboardFilterTools
              inUseCount={inUseCount}
              providerCounts={statusProviderCounts}
              filter={filter}
              onFilterChange={onFilterChange}
            >
              <DashboardOverview
                availability={availability}
                availabilityCounts={availabilityCounts}
                onAvailabilityChange={onAvailabilityChange}
              />
            </DashboardFilterTools>
          )}
        </div>

        <div className="header-actions">
          {updatesEnabled && hasUpdate && updateVersion && (
            <button
              type="button"
              className={`icon-btn header-update-btn${updateReady ? " is-ready" : ""}${updateBusy ? " is-busy" : ""}${isMiniMode ? " header-mini-btn" : ""}`}
              onClick={onUpgradeAction}
              disabled={updateBusy}
              title={headerUpdateTooltip}
              aria-label={headerUpdateTooltip}
            >
              {updateBusy ? (
                <Loader2 size={15} className="spin" aria-hidden="true" />
              ) : updateReady ? (
                <CheckCircle2 size={16} aria-hidden="true" />
              ) : (
                <ArrowUpCircle size={16} aria-hidden="true" />
              )}
              {!updateBusy && (
                <span className="header-update-dot" aria-hidden="true" />
              )}
            </button>
          )}
          {isMiniMode ? (
            <>
              {inTauri && (
                <button
                  type="button"
                  className={`icon-btn header-mini-btn${alwaysOnTop ? " is-pinned" : ""}`}
                  onClick={onToggleAlwaysOnTop}
                  aria-pressed={alwaysOnTop}
                  title={alwaysOnTop ? t("unpinWindow") : t("pinWindow")}
                  aria-label={alwaysOnTop ? t("unpinWindow") : t("pinWindow")}
                >
                  {alwaysOnTop ? (
                    <PinOff size={14} aria-hidden="true" />
                  ) : (
                    <Pin size={14} aria-hidden="true" />
                  )}
                </button>
              )}
              <button
                type="button"
                className="icon-btn header-mini-btn"
                onClick={onOpenAdd}
                title={t("addAccount")}
                aria-label={t("addAccount")}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <AccountSearch query={searchQuery} onChange={onSearchChange} />
              <button
                type="button"
                className="icon-btn header-add-btn"
                onClick={onOpenAdd}
                title={t("addAccount")}
                aria-label={t("addAccount")}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
            </>
          )}
          <details
            className="header-tools"
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(
                  event.relatedTarget as Node | null,
                )
              ) {
                event.currentTarget.open = false;
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}
          >
            <summary
              className="icon-btn"
              aria-label={t("moreActions")}
              title={t("moreActions")}
            >
              <MoreHorizontal size={18} />
            </summary>
            <div
              className="header-tools-menu"
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("button")) {
                  event.currentTarget
                    .closest("details")
                    ?.removeAttribute("open");
                }
              }}
            >
              <button
                type="button"
                className="icon-btn header-ghost"
                onClick={onRefresh}
                disabled={refreshing}
                title={t("refreshAll")}
                aria-label={t("refreshAll")}
              >
                <RefreshCw size={14} className={refreshing ? "spin" : ""} />
                <span>{t("toolbarRefresh")}</span>
              </button>
              <button
                type="button"
                className="icon-btn header-ghost"
                onClick={onOpenAdd}
                title={t("addAccount")}
                aria-label={t("addAccount")}
              >
                <Plus size={14} />
                <span>{t("addAccount")}</span>
              </button>
              <hr />
              <button
                type="button"
                className={`icon-btn header-ghost keepalive-pill${autoRefreshAuth.enabled ? " is-active" : ""}`}
                title={
                  autoRefreshAuth.enabled
                    ? t("autoRefresh.headerBadgeOn", {
                        minutes: autoRefreshAuth.intervalMinutes,
                      })
                    : t("autoRefresh.headerBadgeOff")
                }
                aria-label={t("cardStyle.tabAuth")}
                onClick={() => onOpenSettings("auth")}
              >
                {autoRefreshAuth.enabled ? (
                  <ShieldCheck size={14} aria-hidden="true" />
                ) : (
                  <ShieldOff size={14} aria-hidden="true" />
                )}
                <span>{t("cardStyle.tabAuth")}</span>
                {autoRefreshAuth.enabled && (
                  <span className="keepalive-dot" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="icon-btn header-ghost"
                onClick={onToggleRevealAccountNames}
                aria-pressed={revealAccountNames}
                aria-label={
                  revealAccountNames
                    ? t("hideAccountNames")
                    : t("revealAccountNames")
                }
                title={
                  revealAccountNames
                    ? t("hideAccountNames")
                    : t("revealAccountNames")
                }
              >
                {revealAccountNames ? (
                  <Eye size={14} aria-hidden="true" />
                ) : (
                  <EyeOff size={14} aria-hidden="true" />
                )}
                <span>
                  {revealAccountNames
                    ? t("hideAccountNames")
                    : t("revealAccountNames")}
                </span>
              </button>
              <hr />
              <button
                type="button"
                className="icon-btn header-ghost"
                aria-label={t("toolbarSettings")}
                title={t("cardStyle.personalizeHint")}
                onClick={() => onOpenSettings("general")}
              >
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>{t("toolbarSettings")}</span>
              </button>
              <button
                className="icon-btn header-ghost"
                onClick={onToggleLanguage}
                title="Switch Language"
              >
                <Globe size={13} />
                <span>{i18n.language === "zh-CN" ? "EN" : "中文"}</span>
              </button>
              {isDev && <hr />}
              {isDev && (
                <button
                  className="icon-btn header-ghost"
                  onClick={onToggleDemoMode}
                  aria-pressed={demoMode}
                  title={demoMode ? t("demoModeOn") : t("demoModeOff")}
                  style={
                    demoMode
                      ? {
                          color: "#fcd34d",
                          background: "rgba(245, 158, 11, 0.12)",
                        }
                      : undefined
                  }
                >
                  <FlaskConical size={14} />
                  <span>{demoMode ? t("demoModeOn") : t("demoModeOff")}</span>
                </button>
              )}
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}
