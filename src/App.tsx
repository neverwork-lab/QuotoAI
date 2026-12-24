import { listen } from "@tauri-apps/api/event";
import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  FolderInput,
  Eye,
  EyeOff,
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
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { version } from "../package.json";
import { AccountGroups } from "./components/AccountGroups";
import { AddAccountDialog } from "./components/AddAccountDialog";
import { AppUpdateNotice } from "./components/AppUpdateNotice";
import { CompactAccountList } from "./components/CompactAccountList";
import {
  AccountSearch,
  DashboardFilterTools,
  DashboardOverview,
  DashboardStatsRow,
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
  type SpendDisplayCurrency,
} from "./dashboard/accountSummary";
import { resolveEffectiveLanguage, type LanguagePreference } from "./i18n";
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
import { PROVIDER_ORDER, type AccountRecord } from "./types/account";
import {
  clearLegacyDismissedUpdateVersion,
  readLegacyDismissedUpdateVersion,
  useAppUpdate,
} from "./services/useAppUpdate";
import "./App.scss";

type ViewportMode = "full" | "compact" | "mini";

function resolveViewportMode(width: number, height: number): ViewportMode {
  if (width < 500 || height < 310) return "mini";
  if (width < 840) return "compact";
  return "full";
}

// The dashboard hook owns state and desktop commands. This component composes the UI.
export default function App() {
  const { t, i18n } = useTranslation();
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
  const [cardAppearance, setCardAppearance] = useState<CardAppearance>({});
  const [trayAppearance, setTrayAppearance] = useState<TrayAppearance>({});
  const [autoRefreshAuth, setAutoRefreshAuth] =
    useState<api.AutoRefreshAuthConfig>(api.DEFAULT_AUTO_REFRESH_AUTH);
  const [autoRefreshStatus, setAutoRefreshStatus] =
    useState<api.AutoRefreshStatus | null>(null);
  const [tokenUsageByProvider, setTokenUsageByProvider] = useState<
    Partial<Record<api.ProviderTokenUsage["provider"], api.ProviderTokenUsage>>
  >({});
  const [runningKeepAlive, setRunningKeepAlive] = useState(false);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<
    string | null
  >(null);
  const [revealAccountNames, setRevealAccountNames] = useState(true);
  const [showOverviewBar, setShowOverviewBar] = useState(false);
  const [languagePref, setLanguagePref] =
    useState<LanguagePreference>("system");
  const [closeAction, setCloseAction] = useState<api.CloseAction>("tray");
  const [spendDisplayCurrency, setSpendDisplayCurrency] =
    useState<SpendDisplayCurrency>("USD");
  const [quotaChartHiddenSeries, setQuotaChartHiddenSeries] = useState<
    Partial<Record<AccountRecord["provider"], string[]>>
  >({});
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
          const lang: LanguagePreference =
            stored.language === "zh-CN" ||
            stored.language === "en" ||
            stored.language === "system"
              ? stored.language
              : "system";
          const savedFilter = isFilterTab(stored.activeFilter)
            ? stored.activeFilter
            : undefined;
          const spendCurrency =
            sanitizeSpendDisplayCurrency(stored.spendDisplayCurrency) ?? "USD";
          const refreshPrefs = sanitizeQuotaRefresh(stored.quotaRefresh);
          const nextCloseAction: api.CloseAction =
            stored.closeAction === "quit" ? "quit" : "tray";
          const nextShowOverviewBar = stored.showOverviewBar === true;
          const nextHiddenSeries =
            stored.quotaChartHiddenSeries &&
            typeof stored.quotaChartHiddenSeries === "object"
              ? stored.quotaChartHiddenSeries
              : {};
          const sanitized: api.AppPreferences = {
            cardAppearance: sanitizeCardAppearance(stored.cardAppearance),
            trayAppearance: sanitizeTrayAppearance(stored.trayAppearance),
            autoRefreshAuth: api.sanitizeAutoRefreshAuth(
              stored.autoRefreshAuth,
            ),
            ...(savedFilter ? { activeFilter: savedFilter } : {}),
            dismissedUpdateVersion: stored.dismissedUpdateVersion ?? null,
            revealAccountNames: stored.revealAccountNames !== false,
            showOverviewBar: nextShowOverviewBar,
            closeAction: nextCloseAction,
            spendDisplayCurrency: spendCurrency,
            quotaRefresh: refreshPrefs,
            quotaChartHiddenSeries: nextHiddenSeries,
            language: lang,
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
          setShowOverviewBar(nextShowOverviewBar);
          setCloseAction(nextCloseAction);
          setSpendDisplayCurrency(spendCurrency);
          setQuotaChartHiddenSeries(nextHiddenSeries);
          setLanguagePref(lang);
          setQuotaRefresh(refreshPrefs);
          const effectiveLang = resolveEffectiveLanguage(lang);
          if (i18n.language !== effectiveLang) {
            void i18n.changeLanguage(effectiveLang);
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
    const nextLang: LanguagePreference =
      i18n.language === "zh-CN" ? "en" : "zh-CN";
    setLanguagePref(nextLang);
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

  const handleSpendCurrencyChange = (currency: SpendDisplayCurrency) => {
    setSpendDisplayCurrency(currency);
    const nextPrefs: api.AppPreferences = {
      ...preferencesRef.current,
      spendDisplayCurrency: currency,
    };
    preferencesRef.current = nextPrefs;
    if (inTauri) {
      void api.savePreferences(nextPrefs).catch((err) => {
        console.warn("Failed to persist spend display currency", err);
      });
    }
  };

  const handleToggleQuotaChartSeries = (
    provider: AccountRecord["provider"],
    labelKey: string,
  ) => {
    setQuotaChartHiddenSeries((previous) => {
      const current = previous[provider] ?? [];
      const exists = current.includes(labelKey);
      const nextForProvider = exists
        ? current.filter((item) => item !== labelKey)
        : [...current, labelKey];
      const nextMap: Partial<Record<AccountRecord["provider"], string[]>> = {
        ...previous,
      };
      if (nextForProvider.length > 0) {
        nextMap[provider] = nextForProvider;
      } else {
        delete nextMap[provider];
      }
      const nextPrefs: api.AppPreferences = {
        ...preferencesRef.current,
        quotaChartHiddenSeries: nextMap,
      };
      preferencesRef.current = nextPrefs;
      if (inTauri) {
        void api.savePreferences(nextPrefs).catch((err) => {
          console.warn("Failed to persist quota chart hidden series", err);
        });
      }
      return nextMap;
    });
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

  const isMiniMode = viewportMode === "mini";
  const isCompactMode = viewportMode === "compact";
  const miniProviders = PROVIDER_ORDER.filter(
    (provider) => providerCounts[provider] > 0 || filter === provider,
  );

  return (
    <div className={`app-shell viewport-${viewportMode}`}>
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
                    title={updateLabel}
                    aria-label={`${versionLabel} · ${updateLabel}`}
                    aria-controls="app-update"
                    aria-expanded={appUpdate.noticeOpen}
                    onClick={() => void appUpdate.checkForUpdate(true)}
                  >
                    {versionLabel}
                    {appUpdate.update && (
                      <ArrowUpCircle size={13} aria-hidden />
                    )}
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
                      setAvailability("all");
                      handleFilterChange("all");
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
                      setAvailability("all");
                      handleFilterChange("ungrouped");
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
                      setAvailability("available");
                      if (filter === "in_use") handleFilterChange("all");
                    }}
                  >
                    <span>{t("miniFilterAvailable")}</span>
                    <strong>{stats.available}</strong>
                  </button>
                  <button
                    type="button"
                    className={filter === "in_use" ? "is-active" : undefined}
                    onClick={() => {
                      setAvailability("all");
                      handleFilterChange("in_use");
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
                        setAvailability("all");
                        handleFilterChange(provider);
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
                {...filterToolsProps}
                onFilterChange={handleFilterChange}
              >
                <DashboardOverview {...overviewProps} />
              </DashboardFilterTools>
            )}
          </div>

          <div className="header-actions">
            {isMiniMode ? (
              <>
                {inTauri && (
                  <button
                    type="button"
                    className={`icon-btn header-mini-btn${alwaysOnTop ? " is-pinned" : ""}`}
                    onClick={toggleAlwaysOnTop}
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
                  onClick={openAdd}
                  title={t("addAccount")}
                  aria-label={t("addAccount")}
                >
                  <Plus size={14} aria-hidden="true" />
                </button>
              </>
            ) : (
              <>
                <AccountSearch query={searchQuery} onChange={setSearchQuery} />
                <button
                  type="button"
                  className="icon-btn header-add-btn"
                  onClick={openAdd}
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

        {showOverviewBar && !isMiniMode && (
          <DashboardStatsRow
            stats={stats}
            spendDisplayCurrency={spendDisplayCurrency}
            onSpendCurrencyChange={handleSpendCurrencyChange}
          />
        )}

        <div className="main-content-stage">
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
                  : availability !== "all" ||
                      (filter !== "all" && filter !== "ungrouped")
                    ? t("statusNoResults")
                    : t("emptyTitle")}
              </div>
              <div className="empty-state-desc">
                {normalizedSearch
                  ? t("searchNoResultsHint")
                  : availability !== "all" ||
                      (filter !== "all" && filter !== "ungrouped")
                    ? t("statusNoResultsHint")
                    : isDev
                      ? t("emptyDesc")
                      : t("emptyDescProd")}
              </div>
              <div className="empty-state-actions">
                {normalizedSearch && (
                  <button
                    className="icon-btn"
                    onClick={() => setSearchQuery("")}
                  >
                    {t("clearSearch")}
                  </button>
                )}
                {(availability !== "all" ||
                  (filter !== "all" && filter !== "ungrouped")) && (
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
          ) : isMiniMode ? (
            <CompactAccountList
              accounts={statusAccounts}
              appearance={cardAppearance}
              revealAccountNames={revealAccountNames}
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
              appearance={cardAppearance}
              revealAccountNames={revealAccountNames}
              visibleProviders={visibleProviders}
              filter={filter}
              tokenUsageByProvider={tokenUsageByProvider}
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
          hiddenSeriesKeys={quotaChartHiddenSeries[statsAccount.provider] ?? []}
          onToggleSeries={(labelKey) =>
            handleToggleQuotaChartSeries(statsAccount.provider, labelKey)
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
          appearance={cardAppearance}
          trayAppearance={trayAppearance}
          quotaRefresh={quotaRefresh}
          autoRefreshAuth={autoRefreshAuth}
          autoRefreshStatus={autoRefreshStatus}
          showOverviewBar={showOverviewBar}
          language={languagePref}
          closeAction={closeAction}
          appVersion={versionLabel}
          updateCheckStatus={appUpdate.checkStatus}
          updateAvailableVersion={appUpdate.update?.version ?? null}
          onCheckUpdate={
            updatesEnabled
              ? () => {
                  void appUpdate.checkForUpdate(true);
                }
              : undefined
          }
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
              showOverviewBar: saved.showOverviewBar,
              language: saved.language,
              closeAction: saved.closeAction,
            };
            if (inTauri) {
              await api.savePreferences(next);
            }
            preferencesRef.current = next;
            setCardAppearance(saved.cardAppearance);
            setTrayAppearance(saved.trayAppearance);
            setQuotaRefresh(saved.quotaRefresh);
            setAutoRefreshAuth(saved.autoRefreshAuth);
            setShowOverviewBar(saved.showOverviewBar);
            setLanguagePref(saved.language);
            setCloseAction(saved.closeAction);
            const effectiveLang = resolveEffectiveLanguage(saved.language);
            if (i18n.language !== effectiveLang) {
              void i18n.changeLanguage(effectiveLang);
            }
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
