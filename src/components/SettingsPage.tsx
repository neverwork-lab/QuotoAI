import {
  Check,
  LayoutTemplate,
  Loader2,
  Palette,
  PanelTop,
  RefreshCw,
  Settings2,
  ShieldCheck,
  ShieldOff,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_AUTO_REFRESH_AUTH,
  type AutoRefreshAuthConfig,
  type AutoRefreshStatus,
  type CloseAction,
} from "../services/tauriApi";
import type { LanguagePreference } from "../i18n";
import {
  CARD_ACTIONS,
  CARD_MEMBERSHIP,
  CARD_THEMES,
  QUOTA_OPTIONS,
  isConfigurableQuota,
  PROGRESS_STYLES,
  RESET_FORMATS,
  resolveCardTheme,
  type CardAppearance,
  type CardSection,
  type QuotaAppearance,
} from "../dashboard/cardAppearance";
import {
  DEFAULT_QUOTA_REFRESH,
  FOREGROUND_INTERVAL_OPTIONS,
  isQuotaRefreshEqual,
  type QuotaRefreshPreferences,
} from "../dashboard/quotaRefreshPrefs";
import {
  isTrayAccountNameVisible,
  isTrayAppearanceEqual,
  isTrayProviderVisible,
  isTrayQuotaVisible,
  isTrayResetTimeVisible,
  resolveTrayLayout,
  resolveTrayProgressStyle,
  resolveTrayScope,
  TRAY_LAYOUTS,
  TRAY_PROGRESS_STYLES,
  TRAY_SCOPES,
  type TrayAppearance,
} from "../dashboard/trayAppearance";
import {
  DEFAULT_BILLING,
  PROVIDER_ORDER,
  type AccountRecord,
  type ProviderKind,
} from "../types/account";
import * as api from "../services/tauriApi";
import { formatErrorMessage } from "../dashboard/errorFormatting";
import { AccountCard } from "./AccountCard";
import { Dialog } from "./Dialog";
import { ProviderIcon } from "./ProviderIcon";
import { TrayPopoverCard } from "./TrayPopoverCard";
import "./settings.scss";

export type SettingsTab = "general" | "auth" | "card" | "tray";

const AUTO_REFRESH_INTERVALS = [15, 30, 60, 120] as const;

type SettingsNavId =
  | "general"
  | "auth"
  | "card-theme"
  | "card-common"
  | "tray-common"
  | `card:${ProviderKind}`
  | `tray:${ProviderKind}`;

interface Props {
  appearance: CardAppearance;
  trayAppearance: TrayAppearance;
  quotaRefresh: QuotaRefreshPreferences;
  autoRefreshAuth: AutoRefreshAuthConfig;
  autoRefreshStatus: AutoRefreshStatus | null;
  showOverviewBar: boolean;
  language: LanguagePreference;
  closeAction: CloseAction;
  appVersion: string;
  updateCheckStatus?: "idle" | "checking" | "current" | "checkFailed";
  updateAvailableVersion?: string | null;
  onCheckUpdate?: () => void;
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
  }) => void | Promise<void>;
  onRunKeepAliveNow?: () => void | Promise<void>;
  onReauthorize?: (account: AccountRecord) => void;
  onToast?: (message: string) => void;
}

function isAntigravityMissingWeekly(
  account: AccountRecord | undefined,
): boolean {
  return Boolean(
    account &&
    account.provider === "antigravity" &&
    !account.authExpired &&
    account.bars.some(
      (bar) => bar.labelKey === "agGemini5h" || bar.labelKey === "agClaude5h",
    ) &&
    !account.bars.some(
      (bar) =>
        bar.labelKey === "agGeminiWeekly" || bar.labelKey === "agClaudeWeekly",
    ),
  );
}

const SETTINGS_NAV_ITEMS: readonly SettingsNavId[] = [
  "general",
  "auth",
  "card-theme",
  "card-common",
  ...PROVIDER_ORDER.map((provider) => `card:${provider}` as const),
  "tray-common",
  ...PROVIDER_ORDER.map((provider) => `tray:${provider}` as const),
];

function navFromTab(tab: SettingsTab): SettingsNavId {
  if (tab === "tray") return "tray-common";
  if (tab === "card") return "card-common";
  if (tab === "auth") return "auth";
  return "general";
}

function parseCardProvider(nav: SettingsNavId): ProviderKind | null {
  if (!nav.startsWith("card:")) return null;
  return nav.slice(5) as ProviderKind;
}

function parseTrayProvider(nav: SettingsNavId): ProviderKind | null {
  if (!nav.startsWith("tray:")) return null;
  return nav.slice(5) as ProviderKind;
}

function exampleAccount(
  provider: ProviderKind,
  keys: readonly string[],
  now: number,
  name: string,
  options?: {
    isCurrent?: boolean;
    exhausted?: boolean;
    email?: string;
  },
): AccountRecord {
  const defaultEmail =
    provider === "codex"
      ? "codex.demo@example.com"
      : provider === "antigravity"
        ? "ag.demo@gmail.com"
        : provider === "claude"
          ? "claude.demo@example.com"
          : provider === "cursor"
            ? "grok.demo@example.com"
            : provider === "copilot"
              ? "copilot.demo@github.com"
              : "muse.demo@example.com";
  return {
    id: `preview-${provider}-${name}`,
    provider,
    name,
    email: options?.email ?? defaultEmail,
    plan: DEFAULT_BILLING[provider].plan,
    billing: {
      currency: "USD",
      amount: DEFAULT_BILLING[provider].amount,
      cycle: "monthly",
    },
    renewalDate: new Date(now + 15 * 86400000).toISOString().slice(0, 10),
    isCurrent: options?.isCurrent ?? false,
    bars: keys.map((labelKey, index) => ({
      labelKey,
      remainingPct: options?.exhausted
        ? index === keys.length - 1
          ? 0
          : 65
        : [88, 64, 92, 42][index % 4],
      resetTimeIso: new Date(
        now + (labelKey.toLowerCase().endsWith("5h") ? 2 : 96) * 3600000,
      ).toISOString(),
    })),
    resetTimeLabel: "",
    stale: false,
  };
}

function buildTrayPreviewAccounts(
  targetProvider: ProviderKind | null,
  now: number,
): AccountRecord[] {
  if (targetProvider) {
    const keys = QUOTA_OPTIONS[targetProvider];
    return [
      exampleAccount(targetProvider, keys, now, `${targetProvider}-1`, {
        isCurrent: true,
        email: `${targetProvider}.active@example.com`,
      }),
      exampleAccount(targetProvider, keys, now, `${targetProvider}-2`, {
        isCurrent: false,
        exhausted: true,
        email: `${targetProvider}.backup@example.com`,
      }),
    ];
  }
  return [
    exampleAccount("codex", ["window5h", "windowWeekly"], now, "codex-1", {
      isCurrent: true,
      email: "alex@example.com",
    }),
    exampleAccount("codex", ["window5h", "windowWeekly"], now, "codex-2", {
      isCurrent: false,
      exhausted: true,
      email: "dev.codex@example.com",
    }),
    exampleAccount(
      "antigravity",
      ["agGemini5h", "agGeminiWeekly"],
      now,
      "antigravity-1",
      {
        isCurrent: true,
        email: "team@gmail.com",
      },
    ),
    exampleAccount("claude", ["window5h", "windowWeekly"], now, "claude-1", {
      isCurrent: false,
      email: "claude.pro@example.com",
    }),
  ];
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
  appVersion,
  updateCheckStatus = "idle",
  updateAvailableVersion = null,
  onCheckUpdate,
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
  const provider = cardProvider ?? "codex";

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
  const generalDirty =
    showOverviewDraft !== showOverviewBar ||
    languageDraft !== language ||
    closeActionDraft !== closeAction ||
    (autostartLoaded && autostartDraft !== autostartSaved);
  const dirty =
    cardDirty || trayDirty || refreshDirty || authDirty || generalDirty;

  const collectQuotaKeys = (targetProvider: ProviderKind) =>
    Array.from(
      new Set([
        ...QUOTA_OPTIONS[targetProvider],
        ...accounts
          .filter((account) => account.provider === targetProvider)
          .flatMap((account) => account.bars.map((bar) => bar.labelKey))
          .filter((key) => isConfigurableQuota(targetProvider, key)),
      ]),
    );

  const quotaKeys = collectQuotaKeys(provider);
  const trayQuotaKeys = trayProvider ? collectQuotaKeys(trayProvider) : [];
  const providerAccounts = accounts.filter(
    (account) => account.provider === provider,
  );
  const liveQuotaKeys = new Set(
    providerAccounts.flatMap((account) =>
      account.bars.map((bar) => bar.labelKey),
    ),
  );
  const livePreviewAccount =
    providerAccounts.find((account) => account.isCurrent) ??
    providerAccounts[0];
  const trayScope = resolveTrayScope(trayDraft);
  const trayScopedAccounts = accounts.filter(
    (account) =>
      trayProvider != null &&
      account.provider === trayProvider &&
      (trayScope !== "active" || account.isCurrent),
  );
  const trayLiveQuotaKeys = new Set(
    trayScopedAccounts.flatMap((account) =>
      account.bars.map((bar) => bar.labelKey),
    ),
  );
  const cardMissingWeeklyAccount =
    cardProvider === "antigravity" &&
    isAntigravityMissingWeekly(livePreviewAccount)
      ? livePreviewAccount
      : undefined;
  const trayMissingWeeklyAccount =
    trayProvider === "antigravity"
      ? (accounts.find(
          (account) => account.isCurrent && isAntigravityMissingWeekly(account),
        ) ?? accounts.find((account) => isAntigravityMissingWeekly(account)))
      : undefined;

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

  const examples =
    provider === "codex"
      ? [["window5h", "windowWeekly"], ["windowPrimary"]]
      : provider === "antigravity"
        ? [[...QUOTA_OPTIONS.antigravity], ["agGeminiWeekly"]]
        : provider === "cursor"
          ? [
              ["autoUsage", "totalUsage"],
              ["monthlyQuota", "fastRequests"],
            ]
          : [quotaKeys];
  const extraKeys = quotaKeys.filter(
    (key) => !examples.some((example) => example.includes(key)),
  );
  if (extraKeys.length) examples.push(extraKeys);

  const choices = (
    section: CardSection,
    keys: readonly string[],
    label: (key: string) => string,
    availableKeys?: Set<string>,
  ) =>
    keys.map((key) => {
      const hasLiveData =
        !availableKeys || availableKeys.size === 0 || availableKeys.has(key);
      return (
        <label key={key} className="card-style-choice">
          <input
            type="checkbox"
            checked={!draft[section]?.includes(key)}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setDraft((previous) => {
                const hidden = previous[section] ?? [];
                return {
                  ...previous,
                  [section]: checked
                    ? hidden.filter((item) => item !== key)
                    : [...hidden, key],
                };
              });
            }}
          />
          <span>
            {label(key)}
            {!hasLiveData && (
              <small className="card-style-choice-note">
                {t("cardStyle.quotaNoLiveData")}
              </small>
            )}
          </span>
        </label>
      );
    });

  const quotaStyle = cardProvider
    ? draft.quotaStyle?.[cardProvider]
    : undefined;
  const updateQuotaStyle = (patch: QuotaAppearance) => {
    if (!cardProvider) return;
    setDraft((previous) => ({
      ...previous,
      quotaStyle: {
        ...previous.quotaStyle,
        [cardProvider]: {
          ...previous.quotaStyle?.[cardProvider],
          ...patch,
        },
      },
    }));
  };

  const trayPreviewAccounts = buildTrayPreviewAccounts(trayProvider, now);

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
          <aside className="settings-nav">
            <h2 id={titleId} className="settings-nav-title">
              {t("cardStyle.title")}
            </h2>
            <nav
              className="settings-nav-tabs"
              aria-label={t("cardStyle.title")}
              onKeyDown={(event) => {
                const index = SETTINGS_NAV_ITEMS.indexOf(activeNav);
                const last = SETTINGS_NAV_ITEMS.length - 1;
                const next = {
                  ArrowUp: index === 0 ? last : index - 1,
                  ArrowDown: index === last ? 0 : index + 1,
                  Home: 0,
                  End: last,
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const value = SETTINGS_NAV_ITEMS[next];
                setActiveNav(value);
                document.getElementById(`${titleId}-nav-${value}`)?.focus();
              }}
            >
              <button
                id={`${titleId}-nav-general`}
                type="button"
                className={activeNav === "general" ? "is-active" : undefined}
                aria-current={activeNav === "general" ? "page" : undefined}
                onClick={() => setActiveNav("general")}
              >
                <Settings2 size={15} aria-hidden="true" />
                {t("cardStyle.tabGeneral")}
              </button>
              <button
                id={`${titleId}-nav-auth`}
                type="button"
                className={activeNav === "auth" ? "is-active" : undefined}
                aria-current={activeNav === "auth" ? "page" : undefined}
                onClick={() => setActiveNav("auth")}
              >
                <ShieldCheck size={15} aria-hidden="true" />
                {t("cardStyle.tabAuth")}
              </button>

              <div className="settings-nav-group" role="presentation">
                <div className="settings-nav-group-label">
                  {t("cardStyle.navCardGroup")}
                </div>
                <button
                  id={`${titleId}-nav-card-theme`}
                  type="button"
                  className={
                    activeNav === "card-theme" ? "is-active" : undefined
                  }
                  aria-current={activeNav === "card-theme" ? "page" : undefined}
                  onClick={() => setActiveNav("card-theme")}
                >
                  <Palette size={15} aria-hidden="true" />
                  {t("cardStyle.navCardTheme")}
                </button>
                <button
                  id={`${titleId}-nav-card-common`}
                  type="button"
                  className={
                    activeNav === "card-common" ? "is-active" : undefined
                  }
                  aria-current={
                    activeNav === "card-common" ? "page" : undefined
                  }
                  onClick={() => setActiveNav("card-common")}
                >
                  <LayoutTemplate size={15} aria-hidden="true" />
                  {t("cardStyle.navCardCommon")}
                </button>
                {PROVIDER_ORDER.map((value) => {
                  const id = `card:${value}` as const;
                  return (
                    <button
                      key={id}
                      id={`${titleId}-nav-${id}`}
                      type="button"
                      className={activeNav === id ? "is-active" : undefined}
                      aria-current={activeNav === id ? "page" : undefined}
                      onClick={() => setActiveNav(id)}
                    >
                      <ProviderIcon provider={value} size={15} />
                      {t(`tab_${value}`)}
                    </button>
                  );
                })}
              </div>

              <div className="settings-nav-group" role="presentation">
                <div className="settings-nav-group-label">
                  {t("cardStyle.navTrayGroup")}
                </div>
                <button
                  id={`${titleId}-nav-tray-common`}
                  type="button"
                  className={
                    activeNav === "tray-common" ? "is-active" : undefined
                  }
                  aria-current={
                    activeNav === "tray-common" ? "page" : undefined
                  }
                  onClick={() => setActiveNav("tray-common")}
                >
                  <PanelTop size={15} aria-hidden="true" />
                  {t("cardStyle.navTrayCommon")}
                </button>
                {PROVIDER_ORDER.map((value) => {
                  const id = `tray:${value}` as const;
                  const visible = isTrayProviderVisible(value, trayDraft);
                  return (
                    <button
                      key={id}
                      id={`${titleId}-nav-${id}`}
                      type="button"
                      className={`${activeNav === id ? "is-active" : ""}${visible ? "" : " is-dimmed"}`}
                      aria-current={activeNav === id ? "page" : undefined}
                      onClick={() => setActiveNav(id)}
                    >
                      <ProviderIcon provider={value} size={15} />
                      <span>{t(`tab_${value}`)}</span>
                      {!visible && (
                        <small>{t("trayStyle.providerHidden")}</small>
                      )}
                    </button>
                  );
                })}
              </div>
            </nav>
          </aside>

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

            {activeNav === "card-theme" && (
              <div className="card-settings-body card-theme-body">
                <section className="settings-section">
                  <header className="settings-section-header">
                    <h4>{t("cardStyle.themeTitle")}</h4>
                    <p>{t("cardStyle.themeHint")}</p>
                  </header>
                  <div
                    className="card-theme-grid"
                    role="radiogroup"
                    aria-label={t("cardStyle.themeTitle")}
                  >
                    {CARD_THEMES.map((themeId) => {
                      const selected = resolveCardTheme(draft) === themeId;
                      return (
                        <div
                          key={themeId}
                          role="radio"
                          tabIndex={0}
                          aria-checked={selected}
                          className={`card-theme-option${selected ? " is-active" : ""}`}
                          onClick={() =>
                            setDraft((prev) => ({ ...prev, theme: themeId }))
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              setDraft((prev) => ({ ...prev, theme: themeId }));
                            }
                          }}
                        >
                          <div className="card-theme-option-head">
                            <div className="card-theme-option-copy">
                              <strong>{t(`cardStyle.theme_${themeId}`)}</strong>
                              <span>{t(`cardStyle.theme_${themeId}Desc`)}</span>
                            </div>
                            <span
                              className={`card-theme-check${selected ? " is-active" : ""}`}
                              aria-hidden="true"
                            >
                              {selected && (
                                <Check size={13} strokeWidth={2.75} />
                              )}
                            </span>
                          </div>
                          <div
                            className="card-theme-preview-grid"
                            aria-hidden="true"
                          >
                            {[
                              exampleAccount(
                                "codex",
                                ["window5h", "windowWeekly"],
                                now,
                                "c***0",
                                {
                                  isCurrent: true,
                                  email: "demo@gmail.com",
                                },
                              ),
                              exampleAccount(
                                "codex",
                                ["window5h", "windowWeekly"],
                                now,
                                "g***n",
                                {
                                  isCurrent: false,
                                  exhausted: true,
                                  email: "backup@privaterelay.appleid.com",
                                },
                              ),
                              exampleAccount(
                                "antigravity",
                                [
                                  "agGemini5h",
                                  "agGeminiWeekly",
                                  "agClaude5h",
                                  "agClaudeWeekly",
                                ],
                                now,
                                "b***8",
                                {
                                  isCurrent: true,
                                  email: "pro@gmail.com",
                                },
                              ),
                              exampleAccount(
                                "cursor",
                                ["autoUsage", "totalUsage"],
                                now,
                                "a***1",
                                {
                                  isCurrent: false,
                                  email: "dev@outlook.com",
                                },
                              ),
                            ].map((sampleAcc) => (
                              <AccountCard
                                key={`${themeId}-${sampleAcc.id}`}
                                acc={sampleAcc}
                                now={now}
                                appearance={{ ...draft, theme: themeId }}
                                preview
                              />
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}

            {activeNav === "card-common" && (
              <div className="card-settings-body settings-split-body">
                <div className="settings-split">
                  <div className="settings-split-controls">
                    <section className="settings-section">
                      <p className="card-style-hint">
                        {t("cardStyle.allCardsHint")}
                      </p>
                      <div className="settings-chip-groups">
                        <div className="settings-chip-group">
                          <span className="settings-chip-label">
                            {t("cardStyle.actions")}
                          </span>
                          <div className="settings-chips">
                            {choices("actions", CARD_ACTIONS, (key) =>
                              t(`cardStyle.${key}`),
                            )}
                          </div>
                        </div>
                        <div className="settings-chip-group">
                          <span className="settings-chip-label">
                            {t("cardStyle.membership")}
                          </span>
                          <div className="settings-chips">
                            {choices("membership", CARD_MEMBERSHIP, (key) =>
                              t(`cardStyle.${key}`),
                            )}
                          </div>
                        </div>
                      </div>
                    </section>
                  </div>
                  <aside
                    className="settings-split-preview"
                    aria-labelledby={`${titleId}-common-preview`}
                  >
                    <div className="settings-preview-sticky">
                      <h4 id={`${titleId}-common-preview`}>
                        {t("cardStyle.previewExample")}
                      </h4>
                      <div className="card-style-examples">
                        <figure>
                          <AccountCard
                            acc={exampleAccount(
                              "codex",
                              ["window5h", "windowWeekly"],
                              now,
                              t("cardStyle.example", { number: 1 }),
                            )}
                            now={now}
                            appearance={draft}
                            preview
                          />
                        </figure>
                      </div>
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {cardProvider && (
              <div className="card-settings-body settings-split-body">
                <div className="settings-split">
                  <div className="settings-split-controls">
                    <div className="settings-look-rows">
                      <div className="settings-look-row settings-look-row-checks">
                        <span>{t("cardStyle.sectionQuota")}</span>
                        <div className="settings-chips">
                          {choices(
                            cardProvider,
                            quotaKeys,
                            (key) => t(key),
                            liveQuotaKeys,
                          )}
                        </div>
                      </div>
                      {liveQuotaKeys.size > 0 &&
                        quotaKeys.some((key) => !liveQuotaKeys.has(key)) && (
                          <p className="card-style-hint">
                            {t("cardStyle.quotaLiveHint")}
                          </p>
                        )}
                      {cardMissingWeeklyAccount && (
                        <div className="card-style-unified-callout">
                          <p className="card-style-hint">
                            {t("cardStyle.antigravityUnifiedWeeklyHint", {
                              name: cardMissingWeeklyAccount.name,
                            })}
                          </p>
                          {onReauthorize && (
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={saving}
                              onClick={() =>
                                void handleReauthorizeFromSettings(
                                  cardMissingWeeklyAccount,
                                )
                              }
                            >
                              {t("cardStyle.antigravityReauthorizeWeekly")}
                            </button>
                          )}
                        </div>
                      )}
                      <div className="settings-look-row settings-look-row-inline">
                        <span>{t("cardStyle.sectionLook")}</span>
                        <div className="settings-look-inline">
                          <div className="settings-look-field">
                            <span className="settings-look-field-label">
                              {t("cardStyle.resetFormat")}
                            </span>
                            <div
                              className="settings-segment"
                              role="radiogroup"
                              aria-label={t("cardStyle.resetFormat")}
                            >
                              {RESET_FORMATS.map((value) => (
                                <button
                                  key={value}
                                  type="button"
                                  role="radio"
                                  aria-checked={
                                    (quotaStyle?.reset ?? "full") === value
                                  }
                                  className={
                                    (quotaStyle?.reset ?? "full") === value
                                      ? "is-active"
                                      : undefined
                                  }
                                  onClick={() =>
                                    updateQuotaStyle({ reset: value })
                                  }
                                >
                                  {t(`cardStyle.reset_${value}`)}
                                </button>
                              ))}
                            </div>
                          </div>
                          <span
                            className="settings-look-sep"
                            aria-hidden="true"
                          >
                            |
                          </span>
                          <div className="settings-look-field">
                            <span className="settings-look-field-label">
                              {t("cardStyle.progressStyle")}
                            </span>
                            <div
                              className="settings-segment"
                              role="radiogroup"
                              aria-label={t("cardStyle.progressStyle")}
                            >
                              {PROGRESS_STYLES.map((value) => (
                                <button
                                  key={value}
                                  type="button"
                                  role="radio"
                                  aria-checked={
                                    (quotaStyle?.progress ?? "bar") === value
                                  }
                                  className={
                                    (quotaStyle?.progress ?? "bar") === value
                                      ? "is-active"
                                      : undefined
                                  }
                                  onClick={() =>
                                    updateQuotaStyle({ progress: value })
                                  }
                                >
                                  {t(`cardStyle.progress_${value}`)}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <aside
                    className="settings-split-preview"
                    aria-labelledby={`${titleId}-preview`}
                  >
                    <div className="settings-preview-sticky">
                      <h4 id={`${titleId}-preview`}>
                        {t("cardStyle.providerPreview", {
                          provider: t(`tab_${cardProvider}`),
                        })}
                      </h4>
                      <div className="card-style-examples">
                        <figure>
                          <AccountCard
                            acc={exampleAccount(
                              cardProvider,
                              examples[0] ?? quotaKeys,
                              now,
                              t("cardStyle.example", { number: 1 }),
                            )}
                            now={now}
                            appearance={draft}
                            preview
                          />
                        </figure>
                      </div>
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {activeNav === "tray-common" && (
              <div
                id={`${titleId}-tabpanel-tray`}
                role="tabpanel"
                aria-labelledby={`${titleId}-tab-tray`}
                className="card-settings-body settings-split-body"
              >
                <div className="settings-split">
                  <div className="settings-split-controls">
                    <section className="settings-section">
                      <header className="settings-section-header">
                        <h4>{t("trayStyle.scope")}</h4>
                        <p>{t("trayStyle.hint")}</p>
                      </header>
                      <div className="settings-scope-grid">
                        {TRAY_SCOPES.map((value) => {
                          const selected =
                            resolveTrayScope(trayDraft) === value;
                          return (
                            <button
                              key={value}
                              type="button"
                              className={`settings-scope-card${selected ? " is-active" : ""}`}
                              aria-pressed={selected}
                              onClick={() =>
                                setTrayDraft((prev) => ({
                                  ...prev,
                                  scope: value,
                                }))
                              }
                            >
                              <strong>{t(`trayStyle.scope_${value}`)}</strong>
                              <span>{t(`trayStyle.scope_${value}Hint`)}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="settings-look-row settings-look-row-inline tray-layout-row">
                        <span>{t("trayStyle.layoutTitle")}</span>
                        <div
                          className="settings-segment"
                          role="radiogroup"
                          aria-label={t("trayStyle.layoutTitle")}
                        >
                          {TRAY_LAYOUTS.map((value) => (
                            <button
                              key={value}
                              type="button"
                              role="radio"
                              aria-checked={
                                resolveTrayLayout(trayDraft) === value
                              }
                              className={
                                resolveTrayLayout(trayDraft) === value
                                  ? "is-active"
                                  : undefined
                              }
                              onClick={() =>
                                setTrayDraft((prev) => ({
                                  ...prev,
                                  layout: value,
                                }))
                              }
                            >
                              {t(`trayStyle.layout_${value}`)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </section>

                    <section className="settings-section">
                      <header className="settings-section-header">
                        <h4>{t("trayStyle.sectionLook")}</h4>
                      </header>
                      <div className="settings-look-rows">
                        <div className="settings-look-row settings-look-row-inline">
                          <span>{t("trayStyle.progressStyle")}</span>
                          <div
                            className="settings-segment"
                            role="radiogroup"
                            aria-label={t("trayStyle.progressStyle")}
                          >
                            {TRAY_PROGRESS_STYLES.map((value) => (
                              <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={
                                  resolveTrayProgressStyle(trayDraft) === value
                                }
                                className={
                                  resolveTrayProgressStyle(trayDraft) === value
                                    ? "is-active"
                                    : undefined
                                }
                                onClick={() =>
                                  setTrayDraft((prev) => ({
                                    ...prev,
                                    progressStyle: value,
                                  }))
                                }
                              >
                                {t(`trayStyle.progress_${value}`)}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="settings-look-row settings-look-row-checks">
                          <span>{t("trayStyle.content")}</span>
                          <div className="settings-chips">
                            <label className="card-style-choice">
                              <input
                                type="checkbox"
                                checked={isTrayAccountNameVisible(trayDraft)}
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  setTrayDraft((prev) => ({
                                    ...prev,
                                    showAccountName: checked,
                                  }));
                                }}
                              />
                              <span>{t("trayStyle.showAccountName")}</span>
                            </label>
                            <label className="card-style-choice">
                              <input
                                type="checkbox"
                                checked={isTrayResetTimeVisible(trayDraft)}
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  setTrayDraft((prev) => ({
                                    ...prev,
                                    showResetTime: checked,
                                  }));
                                }}
                              />
                              <span>{t("trayStyle.showResetTime")}</span>
                            </label>
                          </div>
                        </div>
                      </div>
                    </section>
                  </div>

                  <aside
                    className="settings-split-preview"
                    aria-labelledby={`${titleId}-tray-preview`}
                  >
                    <div className="settings-preview-sticky">
                      <h4 id={`${titleId}-tray-preview`}>
                        {t("trayStyle.previewTitle")}
                      </h4>
                      <p className="card-style-hint">
                        {t("trayStyle.previewHint")}
                      </p>
                      <div className="tray-settings-preview-stage">
                        <TrayPopoverCard
                          accounts={trayPreviewAccounts}
                          appearance={trayDraft}
                          now={now}
                          isDev={import.meta.env.DEV}
                          preview
                        />
                      </div>
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {trayProvider && (
              <div className="card-settings-body settings-split-body">
                <div className="settings-split">
                  <div className="settings-split-controls">
                    <section className="settings-section">
                      <header className="settings-section-header">
                        <h4>{t("trayStyle.providersAndQuotas")}</h4>
                        <p>{t("trayStyle.providersHint")}</p>
                      </header>
                      <label className="card-style-choice">
                        <input
                          type="checkbox"
                          checked={isTrayProviderVisible(
                            trayProvider,
                            trayDraft,
                          )}
                          onChange={(event) => {
                            const checked = event.currentTarget.checked;
                            setTrayDraft((prev) => {
                              const hidden = prev.hiddenProviders ?? [];
                              return {
                                ...prev,
                                hiddenProviders: checked
                                  ? hidden.filter(
                                      (item) => item !== trayProvider,
                                    )
                                  : Array.from(
                                      new Set([...hidden, trayProvider]),
                                    ),
                              };
                            });
                          }}
                        />
                        <span>{t("trayStyle.showProvider")}</span>
                      </label>
                    </section>

                    <section className="settings-section">
                      <header className="settings-section-header">
                        <h4>
                          {t("trayStyle.quotaWindows", {
                            provider: t(`tab_${trayProvider}`),
                          })}
                        </h4>
                      </header>
                      <div className="settings-chips">
                        {trayQuotaKeys.map((key) => {
                          const hasLiveData =
                            trayLiveQuotaKeys.size === 0 ||
                            trayLiveQuotaKeys.has(key);
                          return (
                            <label key={key} className="card-style-choice">
                              <input
                                type="checkbox"
                                checked={isTrayQuotaVisible(
                                  trayProvider,
                                  key,
                                  trayDraft,
                                )}
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  setTrayDraft((prev) => {
                                    const currentHidden =
                                      prev.hiddenQuotas?.[trayProvider] ?? [];
                                    const nextHidden = checked
                                      ? currentHidden.filter(
                                          (item) => item !== key,
                                        )
                                      : Array.from(
                                          new Set([...currentHidden, key]),
                                        );
                                    return {
                                      ...prev,
                                      hiddenQuotas: {
                                        ...prev.hiddenQuotas,
                                        [trayProvider]: nextHidden,
                                      },
                                    };
                                  });
                                }}
                              />
                              <span>
                                {t(key)}
                                {!hasLiveData && (
                                  <small className="card-style-choice-note">
                                    {t("cardStyle.quotaNoLiveData")}
                                  </small>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                      {trayLiveQuotaKeys.size > 0 &&
                        trayQuotaKeys.some(
                          (key) => !trayLiveQuotaKeys.has(key),
                        ) && (
                          <p className="card-style-hint">
                            {t("cardStyle.quotaLiveHint")}
                          </p>
                        )}
                      {trayMissingWeeklyAccount && (
                        <div className="card-style-unified-callout">
                          <p className="card-style-hint">
                            {t("cardStyle.antigravityUnifiedWeeklyHint", {
                              name: trayMissingWeeklyAccount.name,
                            })}
                          </p>
                          {onReauthorize && (
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={saving}
                              onClick={() =>
                                void handleReauthorizeFromSettings(
                                  trayMissingWeeklyAccount,
                                )
                              }
                            >
                              {t("cardStyle.antigravityReauthorizeWeekly")}
                            </button>
                          )}
                        </div>
                      )}
                    </section>
                  </div>

                  <aside className="settings-split-preview">
                    <div className="settings-preview-sticky">
                      <h4>
                        {t("cardStyle.providerPreview", {
                          provider: t(`tab_${trayProvider}`),
                        })}
                      </h4>
                      <div className="tray-settings-preview-stage">
                        <TrayPopoverCard
                          accounts={trayPreviewAccounts}
                          appearance={trayDraft}
                          now={now}
                          isDev={import.meta.env.DEV}
                          preview
                        />
                      </div>
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {activeNav === "general" && (
              <div
                id={`${titleId}-tabpanel-general`}
                role="tabpanel"
                aria-labelledby={`${titleId}-tab-general`}
                className="card-settings-body settings-general-body"
              >
                <section className="settings-general-group">
                  <h2 className="settings-general-heading">
                    {t("settingsGeneral.homeSection")}
                  </h2>
                  <div className="settings-list">
                    <label className="settings-row settings-row--interactive">
                      <div className="settings-row-copy">
                        <span className="settings-row-title">
                          {t("settingsGeneral.showOverviewBar")}
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={showOverviewDraft}
                        onChange={(event) =>
                          setShowOverviewDraft(event.currentTarget.checked)
                        }
                      />
                    </label>
                  </div>
                </section>

                <section className="settings-general-group">
                  <h2 className="settings-general-heading">
                    {t("settingsGeneral.appSection")}
                  </h2>
                  <div className="settings-list">
                    <div className="settings-row">
                      <div className="settings-row-copy">
                        <span className="settings-row-title">
                          {t("settingsGeneral.language")}
                        </span>
                      </div>
                      <div
                        className="settings-segment"
                        role="radiogroup"
                        aria-label={t("settingsGeneral.language")}
                      >
                        {(
                          [
                            ["system", "settingsGeneral.languageSystem"],
                            ["zh-CN", "settingsGeneral.languageZh"],
                            ["en", "settingsGeneral.languageEn"],
                          ] as const
                        ).map(([value, labelKey]) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={languageDraft === value}
                            className={
                              languageDraft === value ? "is-active" : undefined
                            }
                            onClick={() => setLanguageDraft(value)}
                          >
                            {t(labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>

                    {historyEnabled && (
                      <label className="settings-row settings-row--interactive">
                        <div className="settings-row-copy">
                          <span className="settings-row-title">
                            {t("settingsGeneral.autostart")}
                          </span>
                        </div>
                        <input
                          type="checkbox"
                          className="settings-switch"
                          checked={autostartDraft}
                          disabled={!autostartLoaded}
                          onChange={(event) =>
                            setAutostartDraft(event.currentTarget.checked)
                          }
                        />
                      </label>
                    )}

                    <div className="settings-row">
                      <div className="settings-row-copy">
                        <span className="settings-row-title">
                          {t("settingsGeneral.closeAction")}
                        </span>
                      </div>
                      <div
                        className="settings-segment"
                        role="radiogroup"
                        aria-label={t("settingsGeneral.closeAction")}
                      >
                        {(
                          [
                            ["tray", "settingsGeneral.closeToTray"],
                            ["quit", "settingsGeneral.closeQuit"],
                          ] as const
                        ).map(([value, labelKey]) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={closeActionDraft === value}
                            className={
                              closeActionDraft === value
                                ? "is-active"
                                : undefined
                            }
                            onClick={() => setCloseActionDraft(value)}
                          >
                            {t(labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="settings-general-group">
                  <h2 className="settings-general-heading">
                    {t("settingsGeneral.statsSection")}
                  </h2>
                  <div className="settings-list">
                    <div className="settings-row settings-row--align-top">
                      <div className="settings-row-copy">
                        <span className="settings-row-title">
                          {t("settingsOther.historyTitle")}
                        </span>
                        <span className="settings-row-desc">
                          {t("settingsOther.historyHint")}
                        </span>
                        <span className="settings-row-meta" role="status">
                          {historyBusy && historyCount == null
                            ? t("settingsOther.historyCountLoading")
                            : t("settingsOther.historyCount", {
                                count: historyCount ?? 0,
                              })}
                        </span>
                        {historyError && (
                          <span className="settings-leave-error" role="alert">
                            {historyError}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="icon-btn settings-action-btn"
                        disabled={
                          !historyEnabled ||
                          historyBusy ||
                          (historyCount ?? 0) === 0
                        }
                        onClick={() => setConfirmClearAll(true)}
                      >
                        {t("settingsOther.clearAll")}
                      </button>
                    </div>
                  </div>
                </section>

                <section className="settings-general-group">
                  <h2 className="settings-general-heading">
                    {t("settingsGeneral.upgradeSection")}
                  </h2>
                  <div className="settings-list">
                    <div className="settings-row">
                      <div className="settings-row-copy">
                        <span className="settings-row-title">
                          {t("settingsGeneral.versionLabel")} {appVersion}
                        </span>
                        {updateCheckStatus === "checking" && (
                          <span className="settings-row-desc">
                            {t("update.checking")}
                          </span>
                        )}
                        {updateCheckStatus === "current" && (
                          <span className="settings-row-desc">
                            {t("update.current")}
                          </span>
                        )}
                        {updateCheckStatus === "checkFailed" && (
                          <span className="settings-leave-error" role="alert">
                            {t("update.checkFailed")}
                          </span>
                        )}
                        {updateAvailableVersion && (
                          <span className="settings-row-desc">
                            {t("update.availableTitle", {
                              version: updateAvailableVersion,
                            })}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="icon-btn settings-action-btn"
                        disabled={
                          !onCheckUpdate || updateCheckStatus === "checking"
                        }
                        onClick={() => onCheckUpdate?.()}
                      >
                        {updateCheckStatus === "checking" ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        {t("settingsGeneral.checkUpdate")}
                      </button>
                    </div>
                  </div>
                </section>

                {confirmClearAll && (
                  <Dialog
                    onClose={() => {
                      if (!historyBusy) setConfirmClearAll(false);
                    }}
                    dismissible={!historyBusy}
                    width={400}
                  >
                    {(clearTitleId) => (
                      <>
                        <h2 id={clearTitleId} className="modal-title">
                          {t("settingsOther.clearAll")}
                        </h2>
                        <div className="settings-leave-desc">
                          {t("settingsOther.clearAllConfirm")}
                        </div>
                        <div className="modal-actions">
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={historyBusy}
                            onClick={() => setConfirmClearAll(false)}
                          >
                            {t("cancel")}
                          </button>
                          <button
                            type="button"
                            className="primary-cta"
                            disabled={historyBusy}
                            onClick={() => void handleClearAllHistory()}
                          >
                            {historyBusy ? (
                              <Loader2
                                size={14}
                                className="spin"
                                aria-hidden="true"
                              />
                            ) : null}
                            {t("settingsOther.clearAll")}
                          </button>
                        </div>
                      </>
                    )}
                  </Dialog>
                )}
              </div>
            )}

            {activeNav === "auth" && (
              <div
                className="card-settings-body"
                id={`${titleId}-tabpanel-auth`}
                role="tabpanel"
                aria-labelledby={`${titleId}-nav-auth`}
              >
                <h2>{t("settingsOther.title")}</h2>
                <p className="card-style-hint">{t("settingsOther.hint")}</p>
                <div className="settings-foreground-row">
                  <label htmlFor={`${titleId}-foreground-interval`}>
                    {t("settingsOther.foregroundInterval")}
                  </label>
                  <select
                    id={`${titleId}-foreground-interval`}
                    className="settings-select"
                    value={refreshDraft.foregroundIntervalSec}
                    onChange={(event) => {
                      const value = Number(event.currentTarget.value);
                      setRefreshDraft((previous) => ({
                        ...previous,
                        foregroundIntervalSec:
                          FOREGROUND_INTERVAL_OPTIONS.find(
                            (option) => option === value,
                          ) ?? previous.foregroundIntervalSec,
                      }));
                    }}
                  >
                    {FOREGROUND_INTERVAL_OPTIONS.map((value) => (
                      <option key={value} value={value}>
                        {t(`settingsOther.interval_${value}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <h2 className="settings-provider-heading">
                  {t("autoRefresh.title")}
                </h2>
                <p className="card-style-hint">{t("autoRefresh.hint")}</p>

                <div className="auth-keepalive-grid">
                  <div className="auth-keepalive-controls">
                    <label className="auth-toggle-card">
                      <div className="auth-toggle-copy">
                        <span className="auth-toggle-title">
                          {t("autoRefresh.enableLabel")}
                        </span>
                        <span className="auth-toggle-desc">
                          {t("autoRefresh.enableDesc")}
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        className="auth-toggle-switch"
                        checked={authDraft.enabled}
                        onChange={(event) => {
                          const enabled = event.currentTarget.checked;
                          setAuthDraft((prev) => ({ ...prev, enabled }));
                        }}
                      />
                    </label>

                    <fieldset
                      className="auth-interval-fieldset"
                      disabled={!authDraft.enabled}
                    >
                      <legend>{t("autoRefresh.intervalTitle")}</legend>
                      <div className="card-style-option-grid">
                        {AUTO_REFRESH_INTERVALS.map((minutes) => (
                          <label key={minutes} className="card-style-option">
                            <input
                              type="radio"
                              name="auto-refresh-interval"
                              value={minutes}
                              checked={authDraft.intervalMinutes === minutes}
                              onChange={() =>
                                setAuthDraft((prev) => ({
                                  ...prev,
                                  intervalMinutes: minutes,
                                }))
                              }
                            />
                            <span>{t(`autoRefresh.interval_${minutes}`)}</span>
                            <small>
                              {t(`autoRefresh.interval_${minutes}Hint`)}
                            </small>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  </div>

                  <aside className="auth-status-panel">
                    <div className="auth-status-head">
                      <span
                        className={`auth-status-pill${authDraft.enabled ? " is-active" : ""}`}
                      >
                        {authDraft.enabled ? (
                          <ShieldCheck size={14} aria-hidden="true" />
                        ) : (
                          <ShieldOff size={14} aria-hidden="true" />
                        )}
                        {t(
                          authDraft.enabled
                            ? "autoRefresh.statusActive"
                            : "autoRefresh.statusPaused",
                        )}
                      </span>
                    </div>

                    <div className="auth-status-metrics">
                      <div className="auth-status-metric">
                        <span className="auth-status-metric-label">
                          {t("autoRefresh.protectedCount")}
                        </span>
                        <span className="auth-status-metric-value is-good">
                          {accounts.filter((a) => !a.authExpired).length}
                        </span>
                      </div>
                      <div className="auth-status-metric">
                        <span className="auth-status-metric-label">
                          {t("autoRefresh.expiredCount")}
                        </span>
                        <span
                          className={`auth-status-metric-value${accounts.some((a) => a.authExpired) ? " is-warn" : ""}`}
                        >
                          {accounts.filter((a) => a.authExpired).length}
                        </span>
                      </div>
                    </div>

                    <div className="auth-status-meta">
                      <span>{t("autoRefresh.lastRun")}</span>
                      <strong>
                        {autoRefreshStatus?.lastRunAt
                          ? new Date(
                              autoRefreshStatus.lastRunAt,
                            ).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                            })
                          : t("autoRefresh.neverRun")}
                      </strong>
                    </div>

                    {onRunKeepAliveNow && (
                      <button
                        type="button"
                        className="icon-btn auth-run-now-btn"
                        disabled={runningKeepAlive}
                        onClick={() => void onRunKeepAliveNow()}
                      >
                        <RefreshCw
                          size={13}
                          className={runningKeepAlive ? "spin" : ""}
                          aria-hidden="true"
                        />
                        {t(
                          runningKeepAlive
                            ? "autoRefresh.runningNow"
                            : "autoRefresh.runNow",
                        )}
                      </button>
                    )}

                    {accounts.some((a) => a.authExpired) && (
                      <p className="auth-expired-note">
                        {t("autoRefresh.expiredTip")}
                      </p>
                    )}
                  </aside>
                </div>
              </div>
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
