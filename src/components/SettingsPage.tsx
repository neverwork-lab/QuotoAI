import {
  LayoutTemplate,
  Loader2,
  PanelTop,
  RefreshCw,
  Settings2,
  ShieldCheck,
  ShieldOff,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEMO_ACCOUNTS } from "../data/demoAccounts";
import {
  DEFAULT_AUTO_REFRESH_AUTH,
  type AutoRefreshAuthConfig,
  type AutoRefreshStatus,
} from "../services/tauriApi";
import {
  CARD_ACTIONS,
  CARD_MEMBERSHIP,
  QUOTA_OPTIONS,
  isConfigurableQuota,
  PROGRESS_STYLES,
  RESET_FORMATS,
  type CardAppearance,
  type CardSection,
  type QuotaAppearance,
} from "../dashboard/cardAppearance";
import {
  BACKGROUND_INTERVAL_OPTIONS,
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
  resolveTrayProgressStyle,
  resolveTrayScope,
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
  runningKeepAlive?: boolean;
  accounts: AccountRecord[];
  initialTab?: SettingsTab;
  onClose: () => void;
  onSave: (next: {
    cardAppearance: CardAppearance;
    trayAppearance: TrayAppearance;
    quotaRefresh: QuotaRefreshPreferences;
    autoRefreshAuth: AutoRefreshAuthConfig;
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
): AccountRecord {
  return {
    id: name,
    provider,
    name,
    email:
      provider === "codex"
        ? "preview@privaterelay.appleid.com"
        : provider === "antigravity"
          ? "preview@gmail.com"
          : "preview@outlook.com",
    plan: DEFAULT_BILLING[provider].plan,
    billing: {
      currency: "USD",
      amount: DEFAULT_BILLING[provider].amount,
      cycle: "monthly",
    },
    renewalDate: new Date(now + 15 * 86400000).toISOString().slice(0, 10),
    isCurrent: false,
    bars: keys.map((labelKey, index) => ({
      labelKey,
      remainingPct: [85, 61, 100, 8][index % 4],
      resetTimeIso: new Date(
        now + (labelKey.toLowerCase().endsWith("5h") ? 2 : 96) * 3600000,
      ).toISOString(),
    })),
    resetTimeLabel: "",
    stale: false,
  };
}

export function SettingsPage({
  appearance,
  trayAppearance,
  quotaRefresh,
  autoRefreshAuth,
  autoRefreshStatus,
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
  const [now] = useState(Date.now);
  const [saveFailed, setSaveFailed] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [saving, setSaving] = useState(false);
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
  const dirty = cardDirty || trayDirty || refreshDirty || authDirty;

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
    if (activeNav === "card-common") return t("cardStyle.navCardCommon");
    if (activeNav === "tray-common") return t("cardStyle.navTrayCommon");
    if (cardProvider) return t(`tab_${cardProvider}`);
    if (trayProvider) return t(`tab_${trayProvider}`);
    return t("cardStyle.title");
  })();

  const footerResetLabel = (() => {
    if (activeNav === "general") return t("settingsOther.reset");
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

  const previewAccounts =
    accounts.length > 0 ? accounts : [DEMO_ACCOUNTS[0], DEMO_ACCOUNTS[2]];

  const handleSave = async (andClose = false): Promise<boolean> => {
    if (!dirty || saving) return true;
    setSaveFailed(false);
    setSaving(true);
    try {
      await onSave({
        cardAppearance: draft,
        trayAppearance: trayDraft,
        quotaRefresh: refreshDraft,
        autoRefreshAuth: authDraft,
      });
      setConfirmLeave(false);
      if (andClose) onClose();
      return true;
    } catch {
      setSaveFailed(true);
      return false;
    } finally {
      setSaving(false);
    }
  };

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
    if (dirty && !(await handleSave(false))) {
      return;
    }
    onReauthorize(target);
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty) setConfirmLeave(true);
    else onClose();
  };

  return (
    <Dialog
      className="settings-dialog"
      onClose={requestClose}
      dismissible={!saving && !confirmLeave && !confirmClearAll}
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
                <button
                  type="button"
                  className={`primary-cta settings-save-btn${dirty ? " is-dirty" : " is-hidden"}`}
                  title={dirty ? t("cardStyle.unsaved") : undefined}
                  tabIndex={dirty ? 0 : -1}
                  aria-hidden={!dirty}
                  disabled={!dirty || saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : null}
                  {t("cardStyle.save")}
                </button>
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
                    </section>

                    <section className="settings-section">
                      <header className="settings-section-header">
                        <h4>{t("trayStyle.sectionLook")}</h4>
                      </header>
                      <div className="settings-look-rows">
                        <div className="settings-look-row">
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
                          <div className="card-style-choices">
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
                              {t("trayStyle.showAccountName")}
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
                              {t("trayStyle.showResetTime")}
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
                          accounts={previewAccounts}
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
                      <div className="card-style-choices">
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
                      <h4>{t("trayStyle.previewTitle")}</h4>
                      <div className="tray-settings-preview-stage">
                        <TrayPopoverCard
                          accounts={previewAccounts}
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
                className="card-settings-body"
              >
                <h2>{t("settingsOther.title")}</h2>
                <p className="card-style-hint">{t("settingsOther.hint")}</p>
                <div className="card-style-fields settings-other-fields">
                  <fieldset>
                    <legend>{t("settingsOther.foregroundInterval")}</legend>
                    <select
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
                  </fieldset>
                  <fieldset>
                    <legend>{t("settingsOther.backgroundEnabled")}</legend>
                    <label className="card-style-choice">
                      <input
                        type="checkbox"
                        checked={refreshDraft.backgroundEnabled}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setRefreshDraft((previous) => ({
                            ...previous,
                            backgroundEnabled: checked,
                          }));
                        }}
                      />
                      <span>{t("settingsOther.backgroundEnabled")}</span>
                    </label>
                  </fieldset>
                  <fieldset>
                    <legend>{t("settingsOther.backgroundInterval")}</legend>
                    <select
                      className="settings-select"
                      value={refreshDraft.backgroundIntervalSec}
                      disabled={!refreshDraft.backgroundEnabled}
                      onChange={(event) => {
                        const value = Number(event.currentTarget.value);
                        setRefreshDraft((previous) => ({
                          ...previous,
                          backgroundIntervalSec:
                            BACKGROUND_INTERVAL_OPTIONS.find(
                              (option) => option === value,
                            ) ?? previous.backgroundIntervalSec,
                        }));
                      }}
                    >
                      {BACKGROUND_INTERVAL_OPTIONS.map((value) => (
                        <option key={value} value={value}>
                          {t(`settingsOther.interval_${value}`)}
                        </option>
                      ))}
                    </select>
                  </fieldset>
                </div>

                <h2 className="settings-provider-heading">
                  {t("settingsOther.historyTitle")}
                </h2>
                <p className="card-style-hint">
                  {t("settingsOther.historyHint")}
                </p>
                <p className="settings-history-count" role="status">
                  {historyBusy && historyCount == null
                    ? t("settingsOther.historyCountLoading")
                    : t("settingsOther.historyCount", {
                        count: historyCount ?? 0,
                      })}
                </p>
                {historyError && (
                  <p className="settings-leave-error" role="alert">
                    {historyError}
                  </p>
                )}
                <div className="settings-other-actions">
                  <button
                    type="button"
                    className="icon-btn"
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
                <h2>{t("autoRefresh.title")}</h2>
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
                    setRefreshDraft({ ...DEFAULT_QUOTA_REFRESH });
                  } else if (activeNav === "auth") {
                    setAuthDraft({ ...DEFAULT_AUTO_REFRESH_AUTH });
                  } else if (
                    activeNav === "tray-common" ||
                    trayProvider != null
                  ) {
                    setTrayDraft({});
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
              <span className="settings-save-status" role="status">
                {dirty ? t("cardStyle.unsaved") : null}
              </span>
            </div>
          </div>

          {confirmLeave && (
            <Dialog
              onClose={() => {
                if (!saving) setConfirmLeave(false);
              }}
              dismissible={!saving}
              width={400}
            >
              {(leaveTitleId) => (
                <>
                  <h2 id={leaveTitleId} className="modal-title">
                    {t("cardStyle.unsaved")}
                  </h2>
                  <div className="settings-leave-desc">
                    {t("cardStyle.leavePrompt")}
                  </div>
                  {saveFailed && (
                    <p className="settings-leave-error" role="alert">
                      {t("cardStyle.saveFailed")}
                    </p>
                  )}
                  <div className="modal-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={saving}
                      onClick={() => setConfirmLeave(false)}
                    >
                      {t("cardStyle.keepEditing")}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={saving}
                      onClick={onClose}
                    >
                      {t("cardStyle.discard")}
                    </button>
                    <button
                      type="button"
                      className="primary-cta"
                      disabled={saving}
                      aria-busy={saving}
                      autoFocus
                      onClick={() => void handleSave(true)}
                    >
                      {saving ? (
                        <>
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                          {t("cardStyle.save")}
                        </>
                      ) : (
                        t("cardStyle.save")
                      )}
                    </button>
                  </div>
                </>
              )}
            </Dialog>
          )}
        </div>
      )}
    </Dialog>
  );
}
