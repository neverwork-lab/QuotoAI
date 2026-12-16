import {
  ArrowUpCircle,
  CheckCircle2,
  FlaskConical,
  FolderInput,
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
import { SettingsPage } from "./components/SettingsPage";
import {
  clearLegacyCardAppearance,
  readLegacyCardAppearance,
  sanitizeCardAppearance,
  type CardAppearance,
} from "./dashboard/cardAppearance";
import { useAccountDashboard } from "./dashboard/useAccountDashboard";
import * as api from "./services/tauriApi";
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
  const [cardAppearance, setCardAppearance] = useState<CardAppearance>({});
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<
    string | null
  >(null);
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
    switchingAccountId,
    handleSwitchDesktop,
    openAntigravitySignInHelp,
    completeSimulatedAuth,
    handleSaveEdit,
    handleConfirmDelete,
    adding,
    saving,
    deleting,
  } = useAccountDashboard();
  const updatesEnabled = inTauri && !isDev;

  useEffect(() => {
    if (!inTauri) return;
    let active = true;
    void (async () => {
      try {
        const stored = await api.loadPreferences();
        if (!active) return;
        if (stored) {
          const sanitized: api.AppPreferences = {
            cardAppearance: sanitizeCardAppearance(stored.cardAppearance),
            dismissedUpdateVersion: stored.dismissedUpdateVersion ?? null,
          };
          preferencesRef.current = sanitized;
          setCardAppearance(sanitized.cardAppearance ?? {});
          setDismissedUpdateVersion(sanitized.dismissedUpdateVersion ?? null);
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
  const overviewProps = { stats, providerCounts, filter };
  const closeOverview = () => {
    setOverviewOpen(false);
    overviewButton.current?.focus();
  };

  const toggleLanguage = () => {
    void i18n.changeLanguage(i18n.language === "zh-CN" ? "en" : "zh-CN");
  };

  if (settingsOpen) {
    return (
      <div className="app-shell">
        <SettingsPage
          accounts={accounts}
          appearance={cardAppearance}
          onClose={() => setSettingsOpen(false)}
          onSave={async (appearance) => {
            const next: api.AppPreferences = {
              ...preferencesRef.current,
              cardAppearance: appearance,
            };
            if (inTauri) {
              await api.savePreferences(next);
            }
            preferencesRef.current = next;
            setCardAppearance(appearance);
            setSettingsOpen(false);
          }}
        />
      </div>
    );
  }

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
              onClick={() => setSettingsOpen(true)}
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
            visibleProviders={visibleProviders}
            filter={filter}
            onEdit={setEditingAccount}
            onDelete={setDeletingAccount}
            onReauthorize={handleReauthorize}
            onSwitchDesktop={canSwitchDesktop ? handleSwitchDesktop : undefined}
            switchingAccountId={switchingAccountId}
          />
        )}
      </div>

      <footer className="footer-hint">{t("trayHint")}</footer>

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
    </div>
  );
}
