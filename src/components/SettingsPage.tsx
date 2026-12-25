import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  resolveCardTheme,
  type CardAppearance,
  type CardSection,
} from "../dashboard/cardAppearance";
import { formatErrorMessage } from "../dashboard/errorFormatting";
import {
  DEFAULT_NETWORK_PROXY,
  isNetworkProxyEqual,
  normalizeManualProxyUrl,
  type NetworkProxyConfig,
} from "../dashboard/networkProxy";
import {
  DEFAULT_QUOTA_REFRESH,
  isQuotaRefreshEqual,
  type QuotaRefreshPreferences,
} from "../dashboard/quotaRefreshPrefs";
import {
  isTrayAppearanceEqual,
  type TrayAppearance,
} from "../dashboard/trayAppearance";
import type { LanguagePreference } from "../i18n";
import type {
  UpdateCheckStatus,
  UpdatePhase,
} from "../services/appUpdateHelpers";
import * as api from "../services/tauriApi";
import {
  DEFAULT_AUTO_REFRESH_AUTH,
  type AutoRefreshAuthConfig,
  type AutoRefreshStatus,
  type CloseAction,
} from "../services/tauriApi";
import { PROVIDER_ORDER, type AccountRecord } from "../types/account";
import { Dialog } from "./Dialog";
import { AuthKeepAliveSection } from "./settings/AuthKeepAliveSection";
import { CardSettingsSection } from "./settings/CardSettingsSection";
import { GeneralSettingsSection } from "./settings/GeneralSettingsSection";
import { SettingsSidebar } from "./settings/SettingsSidebar";
import { TraySettingsSection } from "./settings/TraySettingsSection";
import {
  navFromTab,
  parseCardProvider,
  parseTrayProvider,
  type SettingsNavId,
  type SettingsTab,
} from "./settings/settingsShared";
import "./settings.scss";

export type { SettingsTab };

interface Props {
  appearance: CardAppearance;
  trayAppearance: TrayAppearance;
  quotaRefresh: QuotaRefreshPreferences;
  autoRefreshAuth: AutoRefreshAuthConfig;
  autoRefreshStatus: AutoRefreshStatus | null;
  showOverviewBar: boolean;
  language: LanguagePreference;
  closeAction: CloseAction;
  networkProxy: NetworkProxyConfig;
  appVersion: string;
  updatesEnabled?: boolean;
  updateCheckStatus?: UpdateCheckStatus;
  updateAvailableVersion?: string | null;
  updatePhase?: UpdatePhase;
  updateProgress?: number | null;
  updateManualInstall?: boolean;
  onUpgradeAction?: () => void;
  onOpenReleasePage?: () => void;
  runningKeepAlive?: boolean;
  accounts: AccountRecord[];
  initialTab?: SettingsTab;
  onClose: () => void;
  onSave: (next: {
    cardAppearance: CardAppearance;
    trayAppearance: TrayAppearance;
    quotaRefresh: QuotaRefreshPreferences;
    autoRefreshAuth: AutoRefreshAuthConfig;
    showOverviewBar: boolean;
    language: LanguagePreference;
    closeAction: CloseAction;
    networkProxy: NetworkProxyConfig;
  }) => void | Promise<void>;
  onRunKeepAliveNow?: () => void | Promise<void>;
  onReauthorize?: (account: AccountRecord) => void;
  onToast?: (message: string) => void;
}

export function SettingsPage({
  appearance,
  trayAppearance,
  quotaRefresh,
  autoRefreshAuth,
  autoRefreshStatus,
  showOverviewBar,
  language,
  closeAction,
  networkProxy,
  appVersion,
  updatesEnabled = false,
  updateCheckStatus = "idle",
  updateAvailableVersion = null,
  updatePhase = "available",
  updateProgress = null,
  updateManualInstall = false,
  onUpgradeAction,
  onOpenReleasePage,
  runningKeepAlive = false,
  accounts,
  initialTab = "general",
  onClose,
  onSave,
  onRunKeepAliveNow,
  onReauthorize,
  onToast,
}: Props) {
  const { t } = useTranslation();
  const historyEnabled = api.isTauriRuntime();
  const [activeNav, setActiveNav] = useState<SettingsNavId>(() =>
    navFromTab(initialTab),
  );
  const [draft, setDraft] = useState(appearance);
  const [trayDraft, setTrayDraft] = useState(trayAppearance);
  const [refreshDraft, setRefreshDraft] = useState(quotaRefresh);
  const [authDraft, setAuthDraft] =
    useState<AutoRefreshAuthConfig>(autoRefreshAuth);
  const [showOverviewDraft, setShowOverviewDraft] = useState(showOverviewBar);
  const [languageDraft, setLanguageDraft] =
    useState<LanguagePreference>(language);
  const [closeActionDraft, setCloseActionDraft] =
    useState<CloseAction>(closeAction);
  const [networkProxyDraft, setNetworkProxyDraft] =
    useState<NetworkProxyConfig>(networkProxy);
  const [autostartSaved, setAutostartSaved] = useState(false);
  const [autostartDraft, setAutostartDraft] = useState(false);
  const [autostartLoaded, setAutostartLoaded] = useState(!historyEnabled);
  const [now] = useState(Date.now);
  const [saveFailed, setSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedVisible, setSavedVisible] = useState(false);
  const savedTimerRef = useRef<number | null>(null);
  const [historyCount, setHistoryCount] = useState<number | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const cardProvider = parseCardProvider(activeNav);
  const trayProvider = parseTrayProvider(activeNav);

  useEffect(() => {
    setActiveNav(navFromTab(initialTab));
  }, [initialTab]);

  useEffect(() => {
    setRefreshDraft(quotaRefresh);
  }, [quotaRefresh]);

  useEffect(() => {
    setAuthDraft(autoRefreshAuth);
  }, [autoRefreshAuth]);

  useEffect(() => {
    setShowOverviewDraft(showOverviewBar);
  }, [showOverviewBar]);

  useEffect(() => {
    setLanguageDraft(language);
  }, [language]);

  useEffect(() => {
    setCloseActionDraft(closeAction);
  }, [closeAction]);

  useEffect(() => {
    setNetworkProxyDraft(networkProxy);
  }, [networkProxy]);

  useEffect(() => {
    if (!historyEnabled) return;
    let cancelled = false;
    void api
      .getAutostartEnabled()
      .then((enabled) => {
        if (!cancelled) {
          setAutostartSaved(enabled);
          setAutostartDraft(enabled);
          setAutostartLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setAutostartLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [historyEnabled]);

  useEffect(() => {
    if (!historyEnabled || activeNav !== "general") return;
    let cancelled = false;
    setHistoryBusy(true);
    setHistoryError(null);
    void api
      .quotaHistoryCount()
      .then((count) => {
        if (!cancelled) setHistoryCount(count);
      })
      .catch((err) => {
        if (!cancelled) setHistoryError(formatErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setHistoryBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [historyEnabled, activeNav]);

  const sections: CardSection[] = ["actions", "membership", ...PROVIDER_ORDER];
  const cardDirty =
    resolveCardTheme(appearance) !== resolveCardTheme(draft) ||
    sections.some((section) => {
      const before = appearance[section] ?? [];
      const after = draft[section] ?? [];
      return (
        before.length !== after.length ||
        before.some((item) => !after.includes(item))
      );
    }) ||
    PROVIDER_ORDER.some((value) => {
      const before = appearance.quotaStyle?.[value];
      const after = draft.quotaStyle?.[value];
      return (
        (before?.reset ?? "full") !== (after?.reset ?? "full") ||
        (before?.progress ?? "bar") !== (after?.progress ?? "bar")
      );
    });
  const trayDirty = !isTrayAppearanceEqual(trayAppearance, trayDraft);
  const refreshDirty = !isQuotaRefreshEqual(quotaRefresh, refreshDraft);
  const authDirty =
    autoRefreshAuth.enabled !== authDraft.enabled ||
    autoRefreshAuth.intervalMinutes !== authDraft.intervalMinutes;
  const proxySaveable =
    networkProxyDraft.mode !== "manual" ||
    normalizeManualProxyUrl(networkProxyDraft.url) !== null;
  const generalDirty =
    showOverviewDraft !== showOverviewBar ||
    languageDraft !== language ||
    closeActionDraft !== closeAction ||
    (proxySaveable && !isNetworkProxyEqual(networkProxyDraft, networkProxy)) ||
    (autostartLoaded && autostartDraft !== autostartSaved);
  const dirty =
    cardDirty || trayDirty || refreshDirty || authDirty || generalDirty;

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const showSavedFeedback = useCallback(() => {
    setSavedVisible(true);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      setSavedVisible(false);
      savedTimerRef.current = null;
    }, 2500);
  }, []);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!dirty || saving) return true;
    setSaveFailed(false);
    setSaving(true);
    try {
      if (
        historyEnabled &&
        autostartLoaded &&
        autostartDraft !== autostartSaved
      ) {
        const applied = await api.setAutostartEnabled(autostartDraft);
        setAutostartSaved(applied);
        setAutostartDraft(applied);
      }
      await onSave({
        cardAppearance: draft,
        trayAppearance: trayDraft,
        quotaRefresh: refreshDraft,
        autoRefreshAuth: authDraft,
        showOverviewBar: showOverviewDraft,
        language: languageDraft,
        closeAction: closeActionDraft,
        networkProxy: networkProxyDraft,
      });
      showSavedFeedback();
      return true;
    } catch (err) {
      if (
        historyEnabled &&
        autostartLoaded &&
        autostartDraft !== autostartSaved
      ) {
        onToast?.(
          t("settingsGeneral.autostartFailed", {
            msg: formatErrorMessage(err),
          }),
        );
      }
      setSaveFailed(true);
      return false;
    } finally {
      setSaving(false);
    }
  }, [
    dirty,
    saving,
    historyEnabled,
    autostartLoaded,
    autostartDraft,
    autostartSaved,
    onSave,
    draft,
    trayDraft,
    refreshDraft,
    authDraft,
    showOverviewDraft,
    languageDraft,
    closeActionDraft,
    networkProxyDraft,
    showSavedFeedback,
    onToast,
    t,
  ]);

  useEffect(() => {
    if (dirty && !saving) {
      void handleSave();
    }
  }, [dirty, saving, handleSave]);

  const handleClearAllHistory = async () => {
    if (!historyEnabled || historyBusy) return;
    setHistoryBusy(true);
    setHistoryError(null);
    try {
      const cleared = await api.clearAllQuotaHistory();
      setHistoryCount(0);
      setConfirmClearAll(false);
      onToast?.(t("settingsOther.clearedAllToast", { count: cleared }));
    } catch (err) {
      setHistoryError(formatErrorMessage(err));
    } finally {
      setHistoryBusy(false);
    }
  };

  const handleReauthorizeFromSettings = async (target: AccountRecord) => {
    if (!onReauthorize || saving) return;
    if (dirty && !(await handleSave())) {
      return;
    }
    onReauthorize(target);
  };

  const mainTitle = (() => {
    if (activeNav === "general") return t("cardStyle.tabGeneral");
    if (activeNav === "auth") return t("cardStyle.tabAuth");
    if (activeNav === "card-theme") return t("cardStyle.navCardTheme");
    if (activeNav === "card-common") return t("cardStyle.navCardCommon");
    if (activeNav === "tray-common") return t("cardStyle.navTrayCommon");
    if (cardProvider) return t(`tab_${cardProvider}`);
    if (trayProvider) return t(`tab_${trayProvider}`);
    return t("cardStyle.title");
  })();

  const footerResetLabel = (() => {
    if (activeNav === "general") return t("settingsGeneral.reset");
    if (activeNav === "auth") return t("autoRefresh.reset");
    if (activeNav === "tray-common" || trayProvider)
      return t("trayStyle.reset");
    return t("cardStyle.reset");
  })();

  const requestClose = () => {
    if (saving) return;
    onClose();
  };

  return (
    <Dialog
      className="settings-dialog"
      onClose={requestClose}
      dismissible={!saving && !confirmClearAll}
    >
      {(titleId) => (
        <div className="settings-modal">
          <SettingsSidebar
            titleId={titleId}
            activeNav={activeNav}
            trayDraft={trayDraft}
            onSelectNav={setActiveNav}
          />

          <div className="settings-main">
            <header className="settings-main-header">
              <h3 className="settings-main-title">{mainTitle}</h3>
              <div className="settings-main-actions">
                <span
                  className={`settings-autosave-indicator${savedVisible ? " is-visible" : ""}`}
                  role="status"
                  aria-live="polite"
                >
                  {savedVisible ? t("cardStyle.saved") : ""}
                </span>
                <button
                  type="button"
                  className="settings-close-btn"
                  aria-label={t("quotaStats.close")}
                  onClick={requestClose}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </header>

            {(activeNav === "card-theme" ||
              activeNav === "card-common" ||
              cardProvider != null) && (
              <CardSettingsSection
                titleId={titleId}
                mode={
                  activeNav === "card-theme"
                    ? "theme"
                    : activeNav === "card-common"
                      ? "common"
                      : "provider"
                }
                cardProvider={cardProvider}
                accounts={accounts}
                draft={draft}
                onChangeDraft={setDraft}
                now={now}
                saving={saving}
                onReauthorize={
                  onReauthorize ? handleReauthorizeFromSettings : undefined
                }
              />
            )}

            {(activeNav === "tray-common" || trayProvider != null) && (
              <TraySettingsSection
                titleId={titleId}
                trayProvider={trayProvider}
                accounts={accounts}
                trayDraft={trayDraft}
                onChangeTrayDraft={setTrayDraft}
                now={now}
                saving={saving}
                onReauthorize={
                  onReauthorize ? handleReauthorizeFromSettings : undefined
                }
              />
            )}

            {activeNav === "general" && (
              <GeneralSettingsSection
                titleId={titleId}
                showOverviewDraft={showOverviewDraft}
                onChangeShowOverview={setShowOverviewDraft}
                languageDraft={languageDraft}
                onChangeLanguage={setLanguageDraft}
                historyEnabled={historyEnabled}
                autostartDraft={autostartDraft}
                autostartLoaded={autostartLoaded}
                onChangeAutostart={setAutostartDraft}
                closeActionDraft={closeActionDraft}
                onChangeCloseAction={setCloseActionDraft}
                networkProxyDraft={networkProxyDraft}
                onChangeNetworkProxy={setNetworkProxyDraft}
                historyCount={historyCount}
                historyBusy={historyBusy}
                historyError={historyError}
                confirmClearAll={confirmClearAll}
                onOpenConfirmClearAll={() => setConfirmClearAll(true)}
                onCloseConfirmClearAll={() => setConfirmClearAll(false)}
                onClearAllHistory={handleClearAllHistory}
                appVersion={appVersion}
                updatesEnabled={updatesEnabled}
                updateCheckStatus={updateCheckStatus}
                updateAvailableVersion={updateAvailableVersion}
                updatePhase={updatePhase}
                updateProgress={updateProgress}
                updateManualInstall={updateManualInstall}
                onUpgradeAction={onUpgradeAction}
                onOpenReleasePage={onOpenReleasePage}
              />
            )}

            {activeNav === "auth" && (
              <AuthKeepAliveSection
                titleId={titleId}
                accounts={accounts}
                refreshDraft={refreshDraft}
                onChangeRefresh={setRefreshDraft}
                authDraft={authDraft}
                onChangeAuth={setAuthDraft}
                autoRefreshStatus={autoRefreshStatus}
                runningKeepAlive={runningKeepAlive}
                onRunKeepAliveNow={onRunKeepAliveNow}
              />
            )}

            <div className="card-settings-footer">
              {saveFailed && <p role="alert">{t("cardStyle.saveFailed")}</p>}
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  if (activeNav === "general") {
                    setShowOverviewDraft(false);
                    setLanguageDraft("system");
                    setCloseActionDraft("tray");
                    setNetworkProxyDraft({ ...DEFAULT_NETWORK_PROXY });
                    setAutostartDraft(false);
                  } else if (activeNav === "auth") {
                    setAuthDraft({ ...DEFAULT_AUTO_REFRESH_AUTH });
                    setRefreshDraft({ ...DEFAULT_QUOTA_REFRESH });
                  } else if (
                    activeNav === "tray-common" ||
                    trayProvider != null
                  ) {
                    setTrayDraft({});
                  } else if (activeNav === "card-theme") {
                    setDraft((previous) => ({
                      ...previous,
                      theme: "modern",
                    }));
                  } else if (activeNav === "card-common") {
                    setDraft((previous) => ({
                      ...previous,
                      actions: [],
                      membership: [],
                    }));
                  } else if (cardProvider) {
                    setDraft((previous) => ({
                      ...previous,
                      [cardProvider]: [],
                      quotaStyle: {
                        ...previous.quotaStyle,
                        [cardProvider]: {},
                      },
                    }));
                  }
                }}
              >
                {footerResetLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
