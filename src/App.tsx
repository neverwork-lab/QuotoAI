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
  Menu,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { version } from "../package.json";
import { AccountGroups } from "./components/AccountGroups";
import { AddAccountDialog } from "./components/AddAccountDialog";
import { AppUpdateNotice } from "./components/AppUpdateNotice";
import { DashboardOverview } from "./components/DashboardOverview";
import { DeleteAccountDialog } from "./components/DeleteAccountDialog";
import { EditAccountDialog } from "./components/EditAccountDialog";
import { ErrorDialog } from "./components/ErrorDialog";
import { ReauthorizeDialog } from "./components/ReauthorizeDialog";
import { SettingsPage, type SettingsTab } from "./components/SettingsPage";
import {
  clearLegacyCardAppearance,
  readLegacyCardAppearance,
  sanitizeCardAppearance,
  type CardAppearance,
} from "./dashboard/cardAppearance";
import {
  sanitizeSpendDisplayCurrency,
  type SpendDisplayCurrency,
} from "./dashboard/accountSummary";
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
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [cardAppearance, setCardAppearance] = useState<CardAppearance>({});
  const [trayAppearance, setTrayAppearance] = useState<TrayAppearance>({});
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<
    string | null
  >(null);
  const [revealAccountNames, setRevealAccountNames] = useState(true);
  const [spendDisplayCurrency, setSpendDisplayCurrency] =
    useState<SpendDisplayCurrency>("USD");
  const [quotaRefresh, setQuotaRefresh] = useState<QuotaRefreshPreferences>(
    DEFAULT_QUOTA_REFRESH,
  );
  const [statsAccount, setStatsAccount] = useState<AccountRecord | null>(null);
  const preferencesRef = useRef<api.AppPreferences>({});
  const overviewId = useId();
  const overviewButton = useRef<HTMLButtonElement>(null);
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
    stats,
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
          const spendCurrency =
            sanitizeSpendDisplayCurrency(stored.spendDisplayCurrency) ?? "USD";
          const refreshPrefs = sanitizeQuotaRefresh(stored.quotaRefresh);
          const sanitized: api.AppPreferences = {
            cardAppearance: sanitizeCardAppearance(stored.cardAppearance),
            trayAppearance: sanitizeTrayAppearance(stored.trayAppearance),
            dismissedUpdateVersion: stored.dismissedUpdateVersion ?? null,
            revealAccountNames: stored.revealAccountNames !== false,
            spendDisplayCurrency: spendCurrency,
            quotaRefresh: refreshPrefs,
            ...(lang ? { language: lang } : {}),
          };
          preferencesRef.current = sanitized;
          setCardAppearance(sanitized.cardAppearance ?? {});
          setTrayAppearance(sanitized.trayAppearance ?? {});
          setDismissedUpdateVersion(sanitized.dismissedUpdateVersion ?? null);
          setRevealAccountNames(sanitized.revealAccountNames !== false);
          setSpendDisplayCurrency(spendCurrency);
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
  }, [inTauri, i18n]);

  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<string>("open-settings-tab", (event) => {
      if (disposed) return;
      const tab =
        event.payload === "tray"
          ? "tray"
          : event.payload === "card"
            ? "card"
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
  const overviewProps = {
    stats,
    providerCounts,
    filter,
    spendDisplayCurrency,
    onSpendCurrencyChange: (next: SpendDisplayCurrency) => {
      setSpendDisplayCurrency(next);
      const nextPrefs: api.AppPreferences = {
        ...preferencesRef.current,
        spendDisplayCurrency: next,
      };
      preferencesRef.current = nextPrefs;
      if (inTauri) {
        void api.savePreferences(nextPrefs).catch((err) => {
          console.warn("Failed to persist spend display currency", err);
        });
      }
    },
  };
  const closeOverview = () => {
    setOverviewOpen(false);
    overviewButton.current?.focus();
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
      <header
        className="header"
        onKeyDown={(event) => {
          if (overviewOpen && event.key === "Escape") {
            event.preventDefault();
            closeOverview();
          }
        }}
      >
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

          <div className="header-actions">
            <button
              className="icon-btn"
              onClick={toggleLanguage}
              title="Switch Language"
            >
              <Globe size={13} />
              {i18n.language === "zh-CN" ? "EN" : "中文"}
            </button>
            <button
              className="icon-btn"
              onClick={handleRefresh}
              disabled={refreshing}
              title={t("refreshAll")}
            >
              <RefreshCw size={13} className={refreshing ? "spin" : ""} />
              <span className="header-secondary-label">{t("refreshAll")}</span>
            </button>
            <button
              type="button"
              className="icon-btn"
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
            </button>
            {inTauri && !demoMode && (
              <button
                className="icon-btn"
                onClick={handleScanLocal}
                disabled={scanning}
                title={t("scanLocalBtn")}
              >
                {scanning ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <FolderInput size={13} />
                )}
                <span className="header-secondary-label">
                  {t("scanLocalBtn")}
                </span>
              </button>
            )}
            <button className="primary-cta" onClick={openAdd}>
              <Plus size={14} />
              {t("addAccount")}
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("cardStyle.personalize")}
              title={t("cardStyle.personalizeHint")}
              onClick={() => {
                setSettingsTab("general");
                setSettingsOpen(true);
              }}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span className="header-secondary-label">
                {t("cardStyle.personalize")}
              </span>
            </button>
            {isDev && (
              <button
                className="icon-btn"
                onClick={toggleDemoMode}
                aria-pressed={demoMode}
                title={demoMode ? t("demoModeOn") : t("demoModeOff")}
                style={
                  demoMode
                    ? {
                        borderColor: "rgba(245, 158, 11, 0.45)",
                        color: "#fcd34d",
                      }
                    : undefined
                }
              >
                <FlaskConical size={13} />
                <span className="header-demo-label">
                  {demoMode ? t("demoModeOn") : t("demoModeOff")}
                </span>
              </button>
            )}
            <button
              ref={overviewButton}
              className="icon-btn overview-toggle"
              type="button"
              aria-label={t("accountOverview")}
              aria-controls={overviewId}
              aria-expanded={overviewOpen}
              title={t("accountOverview")}
              onClick={() => setOverviewOpen(!overviewOpen)}
            >
              <Menu
                size={16}
                className="overview-menu-icon"
                aria-hidden="true"
              />
              <X size={16} className="overview-close-icon" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div
          id={overviewId}
          className="header-overview"
          data-open={overviewOpen}
          inert={!overviewOpen}
        >
          <div className="header-overview-clip">
            <div className="header-overview-content">
              <DashboardOverview
                {...overviewProps}
                onFilterChange={(nextFilter) => {
                  setFilter(nextFilter);
                  closeOverview();
                }}
              />
            </div>
          </div>
        </div>
      </header>

      <div className="main-container">
        {updatesEnabled && <AppUpdateNotice appUpdate={appUpdate} />}
        <div className="desktop-overview">
          <DashboardOverview {...overviewProps} onFilterChange={setFilter} />
        </div>

        {visibleProviders.length === 0 ? (
          <div
            style={{
              border: "1px dashed var(--border-subtle)",
              borderRadius: 14,
              padding: "48px 20px",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 12,
            }}
          >
            <img
              src="/quotoai.svg"
              alt="QuotoAI"
              width={56}
              height={56}
              style={{ borderRadius: 14, marginBottom: 4 }}
            />
            <div style={{ fontSize: 16, fontWeight: 600 }}>
              {filter === "in_use" ? t("emptyInUseTitle") : t("emptyTitle")}
            </div>
            <div
              style={{
                fontSize: 13,
                color: "var(--text-muted)",
                maxWidth: 460,
              }}
            >
              {filter === "in_use"
                ? t("emptyInUseDesc")
                : isDev
                  ? t("emptyDesc")
                  : t("emptyDescProd")}
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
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
            accounts={accounts}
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
          initialTab={settingsTab}
          onClose={() => setSettingsOpen(false)}
          onSave={async (saved) => {
            const next: api.AppPreferences = {
              ...preferencesRef.current,
              cardAppearance: saved.cardAppearance,
              trayAppearance: saved.trayAppearance,
              quotaRefresh: saved.quotaRefresh,
            };
            if (inTauri) {
              await api.savePreferences(next);
            }
            preferencesRef.current = next;
            setCardAppearance(saved.cardAppearance);
            setTrayAppearance(saved.trayAppearance);
            setQuotaRefresh(saved.quotaRefresh);
          }}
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
