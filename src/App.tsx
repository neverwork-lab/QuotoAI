import { listen } from "@tauri-apps/api/event";
import { CheckCircle2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { version } from "../package.json";
import { AccountGroups } from "./components/AccountGroups";
import { AddAccountDialog } from "./components/AddAccountDialog";
import { AppHeader } from "./components/AppHeader";
import { AppUpdateNotice } from "./components/AppUpdateNotice";
import { CompactAccountList } from "./components/CompactAccountList";
import { DashboardStatsRow } from "./components/DashboardOverview";
import { DeleteAccountDialog } from "./components/DeleteAccountDialog";
import { EditAccountDialog } from "./components/EditAccountDialog";
import { EmptyAccountState } from "./components/EmptyAccountState";
import { ErrorDialog } from "./components/ErrorDialog";
import { QuotaStatsDialog } from "./components/QuotaStatsDialog";
import { ReauthorizeDialog } from "./components/ReauthorizeDialog";
import { SettingsPage, type SettingsTab } from "./components/SettingsPage";
import type { AvailabilityStatus, FilterTab } from "./dashboard/accountSummary";
import { useAccountDashboard } from "./dashboard/useAccountDashboard";
import { useAppPreferences } from "./dashboard/useAppPreferences";
import {
  projectFilteredAccounts,
  resolveViewportMode,
  type ViewportMode,
} from "./dashboard/viewportMode";
import * as api from "./services/tauriApi";
import { useAppUpdate } from "./services/useAppUpdate";
import type { AccountRecord } from "./types/account";
import "./App.scss";

// The dashboard and preferences hooks own state and desktop commands. This component composes the UI.
export default function App() {
  const { t } = useTranslation();
  const [viewportMode, setViewportMode] = useState<ViewportMode>(() =>
    typeof window !== "undefined"
      ? resolveViewportMode(window.innerWidth, window.innerHeight)
      : "full",
  );
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [availability, setAvailability] = useState<AvailabilityStatus>("all");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [autoRefreshStatus, setAutoRefreshStatus] =
    useState<api.AutoRefreshStatus | null>(null);
  const [tokenUsageByProvider, setTokenUsageByProvider] = useState<
    Partial<Record<api.ProviderTokenUsage["provider"], api.ProviderTokenUsage>>
  >({});
  const [runningKeepAlive, setRunningKeepAlive] = useState(false);
  const [statsAccount, setStatsAccount] = useState<AccountRecord | null>(null);

  const inTauriRuntime = api.isTauriRuntime();
  const syncFilterRef = useRef<(next: FilterTab) => void>(() => {});
  const syncFilterStable = useCallback((next: FilterTab) => {
    syncFilterRef.current(next);
  }, []);

  const prefs = useAppPreferences(inTauriRuntime, syncFilterStable);
  const {
    inTauri,
    isDev,
    demoMode,
    accounts,
    stats,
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
    handleRefreshAccount,
    refreshingAccountIds,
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
  } = useAccountDashboard({ quotaRefresh: prefs.quotaRefresh });
  syncFilterRef.current = setFilter;

  const updatesEnabled = inTauri;

  useEffect(() => {
    const onResize = () => {
      setViewportMode(
        resolveViewportMode(window.innerWidth, window.innerHeight),
      );
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    let active = true;
    void api
      .getAlwaysOnTop()
      .then((pinned) => {
        if (active) setAlwaysOnTop(pinned);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [inTauri]);

  const toggleAlwaysOnTop = () => {
    if (!inTauri) return;
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    void api
      .setAlwaysOnTop(next)
      .then((applied) => setAlwaysOnTop(applied))
      .catch(() => setAlwaysOnTop(!next));
  };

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
    if (!inTauri || demoMode) {
      setTokenUsageByProvider({});
      return;
    }
    let disposed = false;
    const loadUsage = () => {
      void api
        .getLocalTokenUsage()
        .then((items) => {
          if (disposed) return;
          const next: Partial<
            Record<api.ProviderTokenUsage["provider"], api.ProviderTokenUsage>
          > = {};
          for (const item of items) {
            next[item.provider] = item;
          }
          setTokenUsageByProvider(next);
        })
        .catch(() => {});
    };
    loadUsage();
    const timer = window.setInterval(() => {
      if (!document.hidden) loadUsage();
    }, 60_000);
    const onFocus = () => {
      if (!document.hidden) loadUsage();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [inTauri, demoMode]);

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
    networkProxy: prefs.networkProxy,
    dismissedVersion: prefs.dismissedUpdateVersion,
    onDismissVersion: prefs.dismissUpdateVersion,
  });
  const versionLabel = `v${version}`;
  const updateLabel = appUpdate.update ? t("update.label") : t("update.check");
  const {
    normalizedSearch,
    availabilityCounts,
    statusProviderCounts,
    statusAccounts,
    inUseCount,
    visibleAccountCount,
  } = projectFilteredAccounts(accounts, {
    searchQuery,
    availability,
    filter,
    visibleProviders,
    providerCounts,
    translateProvider: (provider) => t(`tab_${provider}`),
  });

  const handleFilterChange = (nextFilter: FilterTab) => {
    setFilter(nextFilter);
    prefs.persistActiveFilter(nextFilter);
  };

  const isMiniMode = viewportMode === "mini";

  return (
    <div className={`app-shell viewport-${viewportMode}`}>
      <AppHeader
        viewportMode={viewportMode}
        versionLabel={versionLabel}
        updatesEnabled={updatesEnabled}
        updateLabel={updateLabel}
        updateVersion={
          appUpdate.isIgnored ? null : (appUpdate.update?.version ?? null)
        }
        updatePhase={appUpdate.phase}
        updateProgress={appUpdate.progress}
        updateManualInstall={appUpdate.manualInstall}
        onUpgradeAction={appUpdate.triggerHeaderAction}
        isDev={isDev}
        inTauri={inTauri}
        demoMode={demoMode}
        stats={stats}
        filter={filter}
        availability={availability}
        availabilityCounts={availabilityCounts}
        providerCounts={providerCounts}
        statusProviderCounts={statusProviderCounts}
        inUseCount={inUseCount}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onAvailabilityChange={setAvailability}
        onFilterChange={handleFilterChange}
        alwaysOnTop={alwaysOnTop}
        onToggleAlwaysOnTop={toggleAlwaysOnTop}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        onOpenAdd={openAdd}
        autoRefreshAuth={prefs.autoRefreshAuth}
        revealAccountNames={prefs.revealAccountNames}
        onToggleRevealAccountNames={prefs.toggleRevealAccountNames}
        onOpenSettings={(tab) => {
          setSettingsTab(tab);
          setSettingsOpen(true);
        }}
        onToggleLanguage={prefs.toggleLanguage}
        onToggleDemoMode={toggleDemoMode}
      />

      <div className="main-container">
        {prefs.showOverviewBar && !isMiniMode && (
          <DashboardStatsRow
            stats={stats}
            spendDisplayCurrency={prefs.spendDisplayCurrency}
            onSpendCurrencyChange={prefs.handleSpendCurrencyChange}
          />
        )}

        <div className="main-content-stage">
          {visibleProviders.length === 0 || visibleAccountCount === 0 ? (
            <EmptyAccountState
              normalizedSearch={normalizedSearch}
              availability={availability}
              filter={filter}
              isDev={isDev}
              inTauri={inTauri}
              demoMode={demoMode}
              scanning={scanning}
              onClearSearch={() => setSearchQuery("")}
              onClearFilters={() => {
                setAvailability("all");
                handleFilterChange("all");
              }}
              onOpenAdd={openAdd}
              onScanLocal={handleScanLocal}
              onToggleDemoMode={toggleDemoMode}
            />
          ) : isMiniMode ? (
            <CompactAccountList
              accounts={statusAccounts}
              appearance={prefs.cardAppearance}
              revealAccountNames={prefs.revealAccountNames}
              visibleProviders={visibleProviders}
              filter={filter}
              onEdit={setEditingAccount}
              onReauthorize={handleReauthorize}
              onSwitchDesktop={
                canSwitchDesktop ? handleSwitchDesktop : undefined
              }
              onLaunchDesktop={
                canLaunchDesktop ? handleLaunchDesktop : undefined
              }
              onStats={setStatsAccount}
              switchingAccountId={switchingAccountId}
              launchingProvider={launchingProvider}
            />
          ) : (
            <AccountGroups
              accounts={statusAccounts}
              appearance={prefs.cardAppearance}
              revealAccountNames={prefs.revealAccountNames}
              visibleProviders={visibleProviders}
              filter={filter}
              tokenUsageByProvider={tokenUsageByProvider}
              onRefreshAccount={handleRefreshAccount}
              refreshingAccountIds={refreshingAccountIds}
              onEdit={setEditingAccount}
              onDelete={setDeletingAccount}
              onReauthorize={handleReauthorize}
              onSwitchDesktop={
                canSwitchDesktop ? handleSwitchDesktop : undefined
              }
              onLaunchDesktop={
                canLaunchDesktop ? handleLaunchDesktop : undefined
              }
              onStats={setStatsAccount}
              switchingAccountId={switchingAccountId}
              launchingProvider={launchingProvider}
            />
          )}
        </div>
      </div>

      {statsAccount && (
        <QuotaStatsDialog
          account={statsAccount}
          simulation={demoMode || !inTauri}
          hiddenSeriesKeys={
            prefs.quotaChartHiddenSeries[statsAccount.provider] ?? []
          }
          onToggleSeries={(labelKey) =>
            prefs.handleToggleQuotaChartSeries(statsAccount.provider, labelKey)
          }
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
          scanning={scanning}
          simulation={demoMode || !inTauri}
          onClose={closeAdd}
          onCancel={cancelAuth}
          onStart={handleStartOAuth}
          onImport={handleImportLocal}
          onScanLocal={inTauri && !demoMode ? handleScanLocal : undefined}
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
          appearance={prefs.cardAppearance}
          trayAppearance={prefs.trayAppearance}
          quotaRefresh={prefs.quotaRefresh}
          autoRefreshAuth={prefs.autoRefreshAuth}
          autoRefreshStatus={autoRefreshStatus}
          showOverviewBar={prefs.showOverviewBar}
          language={prefs.languagePref}
          closeAction={prefs.closeAction}
          networkProxy={prefs.networkProxy}
          appVersion={versionLabel}
          updatesEnabled={updatesEnabled}
          updateCheckStatus={appUpdate.checkStatus}
          updateAvailableVersion={appUpdate.update?.version ?? null}
          updatePhase={appUpdate.phase}
          updateProgress={appUpdate.progress}
          updateManualInstall={appUpdate.manualInstall}
          onUpgradeAction={
            updatesEnabled ? appUpdate.triggerPrimaryAction : undefined
          }
          onOpenReleasePage={
            updatesEnabled && appUpdate.update
              ? () => {
                  void appUpdate.openReleasePage();
                }
              : undefined
          }
          runningKeepAlive={runningKeepAlive}
          initialTab={settingsTab}
          onClose={() => setSettingsOpen(false)}
          onSave={prefs.saveSettings}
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
      {updatesEnabled && <AppUpdateNotice appUpdate={appUpdate} />}
    </div>
  );
}
