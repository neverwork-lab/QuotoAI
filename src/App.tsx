import { listen } from "@tauri-apps/api/event";
import {
  ArrowUpCircle,
  CheckCircle2,
  FlaskConical,
  FolderInput,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { version } from "../package.json";
import { AccountGroups } from "./components/AccountGroups";
import { AddAccountDialog } from "./components/AddAccountDialog";
import { AppUpdateNotice } from "./components/AppUpdateNotice";
import {
  AccountSearch,
  DashboardFilterTools,
  DashboardOverview,
} from "./components/DashboardOverview";
import { DeleteAccountDialog } from "./components/DeleteAccountDialog";
import { EditAccountDialog } from "./components/EditAccountDialog";
import { ErrorDialog } from "./components/ErrorDialog";
import { ReauthorizeDialog } from "./components/ReauthorizeDialog";
import { SettingsPage, type SettingsTab } from "./components/SettingsPage";
import {
  getAccountAvailability,
  isFilterTab,
  sanitizeSpendDisplayCurrency,
  type AvailabilityStatus,
  type FilterTab,
} from "./dashboard/accountSummary";
import {
  clearLegacyCardAppearance,
  readLegacyCardAppearance,
  sanitizeCardAppearance,
  type CardAppearance,
} from "./dashboard/cardAppearance";
import {
  DEFAULT_QUOTA_REFRESH,
  sanitizeQuotaRefresh,
  type QuotaRefreshPreferences,
} from "./dashboard/quotaRefreshPrefs";
import {
  sanitizeTrayAppearance,
  type TrayAppearance,
} from "./dashboard/trayAppearance";
import { useAccountDashboard } from "./dashboard/useAccountDashboard";
import { QuotaStatsDialog } from "./components/QuotaStatsDialog";
import * as api from "./services/tauriApi";
import type { AccountRecord } from "./types/account";
import {
  clearLegacyDismissedUpdateVersion,
  readLegacyDismissedUpdateVersion,
  useAppUpdate,
} from "./services/useAppUpdate";
import "./App.scss";

// The dashboard hook owns state and desktop commands. This component composes the UI.
export default function App() {
  const { t, i18n } = useTranslation();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [availability, setAvailability] = useState<AvailabilityStatus>("all");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [cardAppearance, setCardAppearance] = useState<CardAppearance>({});
  const [trayAppearance, setTrayAppearance] = useState<TrayAppearance>({});
  const [autoRefreshAuth, setAutoRefreshAuth] =
    useState<api.AutoRefreshAuthConfig>(api.DEFAULT_AUTO_REFRESH_AUTH);
  const [autoRefreshStatus, setAutoRefreshStatus] =
    useState<api.AutoRefreshStatus | null>(null);
  const [runningKeepAlive, setRunningKeepAlive] = useState(false);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<
    string | null
  >(null);
  const [revealAccountNames, setRevealAccountNames] = useState(true);
  const [quotaRefresh, setQuotaRefresh] = useState<QuotaRefreshPreferences>(
    DEFAULT_QUOTA_REFRESH,
  );
  const [statsAccount, setStatsAccount] = useState<AccountRecord | null>(null);
  const preferencesRef = useRef<api.AppPreferences>({});
  const {
    inTauri,
    isDev,
    demoMode,
    accounts,
    filter,
    setFilter,
    refreshing,
    scanning,
    toast,
    errorNotice,
    dismissError,
    showAddModal,
    reauthorizingAccount,
    closeReauthorization,
    pendingAuth,
    editingAccount,
    setEditingAccount,
    deletingAccount,
    setDeletingAccount,
    providerCounts,
    visibleProviders,
    toggleDemoMode,
    openAdd,
    closeAdd,
    cancelAuth,
    handleRefresh,
    handleStartOAuth,
    handleScanLocal,
    handleImportLocal,
    handleReauthorize,
    canSwitchDesktop,
    canLaunchDesktop,
    switchingAccountId,
    launchingProvider,
    handleSwitchDesktop,
    handleLaunchDesktop,
    openAntigravitySignInHelp,
    completeSimulatedAuth,
    handleSaveEdit,
    handleConfirmDelete,
    adding,
    saving,
    deleting,
    showToast,
  } = useAccountDashboard({ quotaRefresh });
  const updatesEnabled = inTauri && !isDev;

  useEffect(() => {
    if (!inTauri) return;
    let active = true;
    void (async () => {
      try {
        const stored = await api.loadPreferences();
        if (!active) return;
        if (stored) {
          const lang =
            stored.language === "zh-CN" || stored.language === "en"
              ? stored.language
              : undefined;
          const savedFilter = isFilterTab(stored.activeFilter)
            ? stored.activeFilter
            : undefined;
          const spendCurrency =
            sanitizeSpendDisplayCurrency(stored.spendDisplayCurrency) ?? "USD";
          const refreshPrefs = sanitizeQuotaRefresh(stored.quotaRefresh);
          const sanitized: api.AppPreferences = {
            cardAppearance: sanitizeCardAppearance(stored.cardAppearance),
            trayAppearance: sanitizeTrayAppearance(stored.trayAppearance),
            autoRefreshAuth: api.sanitizeAutoRefreshAuth(
              stored.autoRefreshAuth,
            ),
            ...(savedFilter ? { activeFilter: savedFilter } : {}),
            dismissedUpdateVersion: stored.dismissedUpdateVersion ?? null,
            revealAccountNames: stored.revealAccountNames !== false,
            spendDisplayCurrency: spendCurrency,
            quotaRefresh: refreshPrefs,
            ...(lang ? { language: lang } : {}),
          };
          preferencesRef.current = sanitized;
          setCardAppearance(sanitized.cardAppearance ?? {});
          setTrayAppearance(sanitized.trayAppearance ?? {});
          setAutoRefreshAuth(
            sanitized.autoRefreshAuth ?? api.DEFAULT_AUTO_REFRESH_AUTH,
          );
          if (savedFilter) {
            setFilter(savedFilter);
          }
          setDismissedUpdateVersion(sanitized.dismissedUpdateVersion ?? null);
          setRevealAccountNames(sanitized.revealAccountNames !== false);
          setQuotaRefresh(refreshPrefs);
          if (lang && i18n.language !== lang) {
            void i18n.changeLanguage(lang);
          }
          return;
        }
        const legacyAppearance = readLegacyCardAppearance();
        const legacyDismissed = readLegacyDismissedUpdateVersion();
        if (legacyAppearance || legacyDismissed) {
          const migrated: api.AppPreferences = {
            ...(legacyAppearance ? { cardAppearance: legacyAppearance } : {}),
            ...(legacyDismissed
              ? { dismissedUpdateVersion: legacyDismissed }
              : {}),
          };
          preferencesRef.current = migrated;
          setCardAppearance(migrated.cardAppearance ?? {});
          setTrayAppearance(migrated.trayAppearance ?? {});
          setDismissedUpdateVersion(migrated.dismissedUpdateVersion ?? null);
          await api.savePreferences(migrated);
          clearLegacyCardAppearance();
          clearLegacyDismissedUpdateVersion();
        }
      } catch (err) {
        console.warn("Failed to load preferences from disk", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [inTauri, i18n, setFilter]);

  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<string>("open-settings-tab", (event) => {
      if (disposed) return;
      const tab: SettingsTab =
        event.payload === "tray"
          ? "tray"
          : event.payload === "card"
            ? "card"
            : event.payload === "auth"
              ? "auth"
              : "general";
      setSettingsTab(tab);
      setSettingsOpen(true);
    })
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [inTauri]);

  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void api
      .getAutoRefreshStatus()
      .then((status) => {
        if (!disposed) setAutoRefreshStatus(status);
      })
      .catch(() => {});
    void listen<api.AutoRefreshStatus>("auto-refresh-completed", (event) => {
      if (!disposed) setAutoRefreshStatus(event.payload);
    })
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [inTauri]);

  const appUpdate = useAppUpdate(updatesEnabled, {
    dismissedVersion: dismissedUpdateVersion,
    onDismissVersion: (nextVersion) => {
      const next: api.AppPreferences = {
        ...preferencesRef.current,
        dismissedUpdateVersion: nextVersion,
      };
      preferencesRef.current = next;
      setDismissedUpdateVersion(nextVersion);
      if (inTauri) {
        void api.savePreferences(next).catch((err) => {
          console.warn("Failed to save dismissed update version", err);
        });
      }
    },
  });
  const versionLabel = `v${version}`;
  const updateLabel = appUpdate.update ? t("update.label") : t("update.check");
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const searchedAccounts = normalizedSearch
    ? accounts.filter((account) =>
        [
          account.name,
          account.email,
          account.plan,
          account.provider,
          t(`tab_${account.provider}`),
        ]
          .filter(Boolean)
          .some((value) =>
            value.toLocaleLowerCase().includes(normalizedSearch),
          ),
      )
    : accounts;
  const availabilityCounts: Record<AvailabilityStatus, number> = {
    all: 0,
    available: 0,
    exhausted: 0,
    expired: 0,
    unknown: 0,
  };
  for (const account of searchedAccounts) {
    if (
      !visibleProviders.includes(account.provider) ||
      (filter === "in_use" && !account.isCurrent)
    )
      continue;
    availabilityCounts.all += 1;
    availabilityCounts[getAccountAvailability(account)] += 1;
  }
  const statusScopedAccounts =
    availability === "all"
      ? searchedAccounts
      : searchedAccounts.filter(
          (account) => getAccountAvailability(account) === availability,
        );
  const statusProviderCounts = { ...providerCounts };
  for (const provider of Object.keys(statusProviderCounts) as Array<
    keyof typeof statusProviderCounts
  >) {
    statusProviderCounts[provider] = 0;
  }
  for (const account of statusScopedAccounts)
    statusProviderCounts[account.provider] += 1;
  const filterToolsProps = {
    inUseCount: statusScopedAccounts.filter((account) => account.isCurrent)
      .length,
    providerCounts: statusProviderCounts,
    filter,
  };
  const overviewProps = {
    availability,
    availabilityCounts,
    onAvailabilityChange: setAvailability,
  };
  const statusAccounts =
    availability === "all"
      ? searchedAccounts
      : searchedAccounts.filter(
          (account) => getAccountAvailability(account) === availability,
        );
  const visibleAccountCount = statusAccounts.filter(
    (account) =>
      visibleProviders.includes(account.provider) &&
      (filter !== "in_use" || account.isCurrent),
  ).length;
  const handleFilterChange = (nextFilter: FilterTab) => {
    setFilter(nextFilter);
    const nextPrefs: api.AppPreferences = {
      ...preferencesRef.current,
      activeFilter: nextFilter,
    };
    preferencesRef.current = nextPrefs;
    if (inTauri) {
      void api.savePreferences(nextPrefs).catch((err) => {
        console.warn("Failed to persist active filter tab", err);
      });
    }
  };

  const toggleLanguage = () => {
    const nextLang = i18n.language === "zh-CN" ? "en" : "zh-CN";
    void i18n.changeLanguage(nextLang);
    const nextPrefs: api.AppPreferences = {
      ...preferencesRef.current,
      language: nextLang,
    };
    preferencesRef.current = nextPrefs;
    if (inTauri) {
      void api.savePreferences(nextPrefs).catch((err) => {
        console.warn("Failed to persist language preference", err);
      });
    }
  };

  const toggleRevealAccountNames = () => {
    const next = !revealAccountNames;
    setRevealAccountNames(next);
    const nextPrefs: api.AppPreferences = {
      ...preferencesRef.current,
      revealAccountNames: next,
    };
    preferencesRef.current = nextPrefs;
    if (inTauri) {
      void api.savePreferences(nextPrefs).catch((err) => {
        console.warn("Failed to persist account name visibility", err);
      });
    }
  };

  return (
    <div className="app-shell">
      <header className="header">
        <div className="header-inner">
          <div className="brand">
            <img
              src="/quotoai.svg"
              alt=""
              className="brand-logo"
              width={28}
              height={28}
            />
            <span className="brand-title">{t("appTitle")}</span>
            {updatesEnabled ? (
              <button
                type="button"
                className="brand-version brand-version-button"
                title={updateLabel}
                aria-label={`${versionLabel} · ${updateLabel}`}
                aria-controls="app-update"
                aria-expanded={appUpdate.noticeOpen}
                onClick={() => void appUpdate.checkForUpdate(true)}
              >
                {versionLabel}
                {appUpdate.update && <ArrowUpCircle size={13} aria-hidden />}
              </button>
            ) : (
              <span className="brand-version">{versionLabel}</span>
            )}
            {isDev && <span className="brand-dev-badge">DEV</span>}
          </div>

          <div className="header-center">
            <DashboardFilterTools
              {...filterToolsProps}
              onFilterChange={handleFilterChange}
            >
              <DashboardOverview {...overviewProps} />
            </DashboardFilterTools>
          </div>

          <div className="header-actions">
            <AccountSearch query={searchQuery} onChange={setSearchQuery} />
            <details
              className="header-tools"
              onBlur={(event) => {
                if (
                  !event.currentTarget.contains(
                    event.relatedTarget as Node | null,
                  )
                )
                  event.currentTarget.open = false;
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
                  if ((event.target as HTMLElement).closest("button"))
                    event.currentTarget
                      .closest("details")
                      ?.removeAttribute("open");
                }}
              >
                <button
                  type="button"
                  className="icon-btn header-ghost"
                  onClick={handleRefresh}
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
                  onClick={openAdd}
                  title={t("addAccount")}
                  aria-label={t("addAccount")}
                >
                  <Plus size={14} />
                  <span>{t("addAccount")}</span>
                </button>
                {inTauri && !demoMode && (
                  <button
                    className="icon-btn header-ghost"
                    onClick={handleScanLocal}
                    disabled={scanning}
                    title={t("scanLocalBtn")}
                    aria-label={t("scanLocalBtn")}
                  >
                    {scanning ? (
                      <Loader2 size={14} className="spin" />
                    ) : (
                      <FolderInput size={14} />
                    )}
                    <span>{t("scanLocalBtn")}</span>
                  </button>
                )}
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
                  onClick={() => {
                    setSettingsTab("auth");
                    setSettingsOpen(true);
                  }}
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
                  onClick={toggleRevealAccountNames}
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
                  onClick={() => {
                    setSettingsTab("general");
                    setSettingsOpen(true);
                  }}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  <span>{t("toolbarSettings")}</span>
                </button>
                <button
                  className="icon-btn header-ghost"
                  onClick={toggleLanguage}
                  title="Switch Language"
                >
                  <Globe size={13} />
                  <span>{i18n.language === "zh-CN" ? "EN" : "中文"}</span>
                </button>
                {isDev && <hr />}
                {isDev && (
                  <button
                    className="icon-btn header-ghost"
                    onClick={toggleDemoMode}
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

      <div className="main-container">
        {updatesEnabled && <AppUpdateNotice appUpdate={appUpdate} />}

        {visibleProviders.length === 0 || visibleAccountCount === 0 ? (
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
                : availability !== "all" || filter !== "all"
                  ? t("statusNoResults")
                  : t("emptyTitle")}
            </div>
            <div className="empty-state-desc">
              {normalizedSearch
                ? t("searchNoResultsHint")
                : availability !== "all" || filter !== "all"
                  ? t("statusNoResultsHint")
                  : isDev
                    ? t("emptyDesc")
                    : t("emptyDescProd")}
            </div>
            <div className="empty-state-actions">
              {normalizedSearch && (
                <button className="icon-btn" onClick={() => setSearchQuery("")}>
                  {t("clearSearch")}
                </button>
              )}
              {(availability !== "all" || filter !== "all") && (
                <button
                  className="icon-btn"
                  onClick={() => {
                    setAvailability("all");
                    handleFilterChange("all");
                  }}
                >
                  {t("clearFilters")}
                </button>
              )}
              <button className="primary-cta" onClick={openAdd}>
                <Plus size={14} />
                {t("addAccount")}
              </button>
              {inTauri && !demoMode && (
                <button
                  className="icon-btn"
                  onClick={handleScanLocal}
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
                <button className="icon-btn" onClick={toggleDemoMode}>
                  {t("enableDemoBtn")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <AccountGroups
            accounts={statusAccounts}
            appearance={cardAppearance}
            revealAccountNames={revealAccountNames}
            visibleProviders={visibleProviders}
            filter={filter}
            onEdit={setEditingAccount}
            onDelete={setDeletingAccount}
            onReauthorize={handleReauthorize}
            onSwitchDesktop={canSwitchDesktop ? handleSwitchDesktop : undefined}
            onLaunchDesktop={canLaunchDesktop ? handleLaunchDesktop : undefined}
            onStats={setStatsAccount}
            switchingAccountId={switchingAccountId}
            launchingProvider={launchingProvider}
          />
        )}
      </div>

      {statsAccount && (
        <QuotaStatsDialog
          account={statsAccount}
          simulation={demoMode || !inTauri}
          onClose={() => setStatsAccount(null)}
          onToast={showToast}
        />
      )}

      {toast &&
        createPortal(
          <div className="toast" role="status">
            <CheckCircle2 size={14} color="#10b981" />
            <span>{toast.msg}</span>
          </div>,
          document.querySelector("dialog[open]") ?? document.body,
        )}
      {showAddModal && (
        <AddAccountDialog
          providerCounts={providerCounts}
          pendingAuth={pendingAuth}
          busy={adding}
          simulation={demoMode || !inTauri}
          onClose={closeAdd}
          onCancel={cancelAuth}
          onStart={handleStartOAuth}
          onImport={handleImportLocal}
          onSimulate={completeSimulatedAuth}
        />
      )}
      {editingAccount && (
        <EditAccountDialog
          editingAccount={editingAccount}
          saving={saving}
          onChange={setEditingAccount}
          onClose={() => setEditingAccount(null)}
          onSave={handleSaveEdit}
        />
      )}
      {reauthorizingAccount && (
        <ReauthorizeDialog
          account={reauthorizingAccount}
          pendingAuth={pendingAuth}
          onClose={closeReauthorization}
          onOpenHelp={
            inTauri &&
            !demoMode &&
            reauthorizingAccount.provider === "antigravity"
              ? openAntigravitySignInHelp
              : undefined
          }
        />
      )}
      {deletingAccount && (
        <DeleteAccountDialog
          deletingAccount={deletingAccount}
          deleting={deleting}
          onClose={() => setDeletingAccount(null)}
          onConfirm={handleConfirmDelete}
        />
      )}
      {errorNotice && (
        <ErrorDialog
          title={errorNotice.title}
          message={errorNotice.message}
          onClose={dismissError}
        />
      )}
      {settingsOpen && (
        <SettingsPage
          accounts={accounts}
          appearance={cardAppearance}
          trayAppearance={trayAppearance}
          quotaRefresh={quotaRefresh}
          autoRefreshAuth={autoRefreshAuth}
          autoRefreshStatus={autoRefreshStatus}
          runningKeepAlive={runningKeepAlive}
          initialTab={settingsTab}
          onClose={() => setSettingsOpen(false)}
          onSave={async (saved) => {
            const next: api.AppPreferences = {
              ...preferencesRef.current,
              cardAppearance: saved.cardAppearance,
              trayAppearance: saved.trayAppearance,
              quotaRefresh: saved.quotaRefresh,
              autoRefreshAuth: saved.autoRefreshAuth,
            };
            if (inTauri) {
              await api.savePreferences(next);
            }
            preferencesRef.current = next;
            setCardAppearance(saved.cardAppearance);
            setTrayAppearance(saved.trayAppearance);
            setQuotaRefresh(saved.quotaRefresh);
            setAutoRefreshAuth(saved.autoRefreshAuth);
          }}
          onRunKeepAliveNow={
            inTauri && !demoMode
              ? async () => {
                  if (runningKeepAlive) return;
                  setRunningKeepAlive(true);
                  try {
                    const status = await api.runAutoRefreshNow();
                    setAutoRefreshStatus(status);
                  } finally {
                    setRunningKeepAlive(false);
                  }
                }
              : undefined
          }
          onToast={showToast}
          onReauthorize={
            inTauri && !demoMode
              ? (account) => {
                  setSettingsOpen(false);
                  handleReauthorize(account);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
