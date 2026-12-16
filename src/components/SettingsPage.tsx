import { ArrowLeft, Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEMO_ACCOUNTS } from "../data/demoAccounts";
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
import { AccountCard } from "./AccountCard";
import { Dialog } from "./Dialog";
import { ProviderIcon } from "./ProviderIcon";
import { TrayPopoverCard } from "./TrayPopoverCard";
import "./settings.scss";

export type SettingsTab = "card" | "tray";

interface Props {
  appearance: CardAppearance;
  trayAppearance: TrayAppearance;
  accounts: AccountRecord[];
  initialTab?: SettingsTab;
  onClose: () => void;
  onSave: (next: {
    cardAppearance: CardAppearance;
    trayAppearance: TrayAppearance;
  }) => void | Promise<void>;
  onReauthorize?: (account: AccountRecord) => void;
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

const SETTINGS_TABS: readonly SettingsTab[] = ["card", "tray"];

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
  accounts,
  initialTab = "card",
  onClose,
  onSave,
  onReauthorize,
}: Props) {
  const { t } = useTranslation();
  const titleId = useId();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [draft, setDraft] = useState(appearance);
  const [trayDraft, setTrayDraft] = useState(trayAppearance);
  const [provider, setProvider] = useState<ProviderKind>("codex");
  const [trayProvider, setTrayProvider] = useState<ProviderKind>("codex");
  const [previewAccountByProvider, setPreviewAccountByProvider] = useState<
    Partial<Record<ProviderKind, string>>
  >({});
  const [now] = useState(Date.now);
  const [saveFailed, setSaveFailed] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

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
  const dirty = cardDirty || trayDirty;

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
  const trayQuotaKeys = collectQuotaKeys(trayProvider);
  const providerAccounts = accounts.filter(
    (account) => account.provider === provider,
  );
  const selectedPreviewId = previewAccountByProvider[provider];
  const livePreviewAccount =
    providerAccounts.find((account) => account.id === selectedPreviewId) ??
    providerAccounts.find((account) => account.isCurrent) ??
    providerAccounts[0];
  const liveQuotaKeys = new Set(
    livePreviewAccount
      ? livePreviewAccount.bars.map((bar) => bar.labelKey)
      : [],
  );
  const trayScope = resolveTrayScope(trayDraft);
  const trayScopedAccounts = accounts.filter(
    (account) =>
      account.provider === trayProvider &&
      (trayScope !== "active" || account.isCurrent),
  );
  const trayLiveQuotaKeys = new Set(
    trayScopedAccounts.flatMap((account) =>
      account.bars.map((bar) => bar.labelKey),
    ),
  );
  const cardMissingWeeklyAccount =
    provider === "antigravity" && isAntigravityMissingWeekly(livePreviewAccount)
      ? livePreviewAccount
      : undefined;
  const trayMissingWeeklyAccount =
    trayProvider === "antigravity"
      ? (accounts.find(
          (account) => account.isCurrent && isAntigravityMissingWeekly(account),
        ) ?? accounts.find((account) => isAntigravityMissingWeekly(account)))
      : undefined;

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

  const quotaStyle = draft.quotaStyle?.[provider];
  const updateQuotaStyle = (patch: QuotaAppearance) => {
    setDraft((previous) => ({
      ...previous,
      quotaStyle: {
        ...previous.quotaStyle,
        [provider]: { ...previous.quotaStyle?.[provider], ...patch },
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

  const handleReauthorizeFromSettings = async (target: AccountRecord) => {
    if (!onReauthorize || saving) return;
    if (dirty && !(await handleSave(false))) {
      return;
    }
    onReauthorize(target);
  };

  return (
    <main className="settings-shell">
      <section className="card-settings" aria-labelledby={titleId}>
        <header className="settings-page-header">
          <div className="settings-header-left">
            <button
              type="button"
              className="icon-btn"
              onClick={() => (dirty ? setConfirmLeave(true) : onClose())}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              {t("cardStyle.back")}
            </button>
            <h1 id={titleId}>{t("cardStyle.title")}</h1>
          </div>
          <div className="settings-header-right">
            <div
              className="settings-page-tabs"
              role="tablist"
              aria-label={t("cardStyle.title")}
              onKeyDown={(event) => {
                const index = SETTINGS_TABS.indexOf(activeTab);
                const next =
                  event.key === "ArrowLeft" || event.key === "ArrowRight"
                    ? 1 - index
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? 1
                        : undefined;
                if (next === undefined) return;
                event.preventDefault();
                const value = SETTINGS_TABS[next];
                setActiveTab(value);
                document.getElementById(`${titleId}-tab-${value}`)?.focus();
              }}
            >
              {SETTINGS_TABS.map((tab) => (
                <button
                  key={tab}
                  id={`${titleId}-tab-${tab}`}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab}
                  aria-controls={`${titleId}-tabpanel-${tab}`}
                  tabIndex={activeTab === tab ? 0 : -1}
                  onClick={() => setActiveTab(tab)}
                >
                  {t(
                    tab === "card" ? "cardStyle.tabCard" : "cardStyle.tabTray",
                  )}
                </button>
              ))}
            </div>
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
          </div>
        </header>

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

        {activeTab === "card" ? (
          <div
            id={`${titleId}-tabpanel-card`}
            role="tabpanel"
            aria-labelledby={`${titleId}-tab-card`}
            className="card-settings-body"
          >
            <h2>{t("cardStyle.allCards")}</h2>
            <p className="card-style-hint">{t("cardStyle.fixedIdentity")}</p>
            <div className="card-style-fields">
              <fieldset>
                <legend>{t("cardStyle.actions")}</legend>
                <div className="card-style-choices">
                  {choices("actions", CARD_ACTIONS, (key) =>
                    t(`cardStyle.${key}`),
                  )}
                </div>
              </fieldset>
              <fieldset>
                <legend>{t("cardStyle.membership")}</legend>
                <div className="card-style-choices">
                  {choices("membership", CARD_MEMBERSHIP, (key) =>
                    t(`cardStyle.${key}`),
                  )}
                </div>
              </fieldset>
            </div>
            <h2 className="settings-provider-heading">
              {t("cardStyle.providerQuota")}
            </h2>
            <div
              className="card-style-providers"
              role="tablist"
              aria-label={t("cardStyle.provider")}
              onKeyDown={(event) => {
                const index = PROVIDER_ORDER.indexOf(provider);
                const last = PROVIDER_ORDER.length - 1;
                const next = {
                  ArrowLeft: index === 0 ? last : index - 1,
                  ArrowRight: index === last ? 0 : index + 1,
                  Home: 0,
                  End: last,
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const value = PROVIDER_ORDER[next];
                setProvider(value);
                document
                  .getElementById(`${titleId}-provider-${value}`)
                  ?.focus();
              }}
            >
              {PROVIDER_ORDER.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  id={`${titleId}-provider-${value}`}
                  aria-selected={provider === value}
                  aria-controls={
                    provider === value ? `${titleId}-provider-panel` : undefined
                  }
                  tabIndex={provider === value ? 0 : -1}
                  onClick={() => setProvider(value)}
                >
                  <ProviderIcon provider={value} size={15} />
                  {t(`providerTitle_${value}`)}
                </button>
              ))}
            </div>
            <div
              id={`${titleId}-provider-panel`}
              className="settings-provider-panel"
              role="tabpanel"
              aria-labelledby={`${titleId}-provider-${provider}`}
            >
              <fieldset className="card-style-quota">
                <legend>{t("cardStyle.quota")}</legend>
                <div className="card-style-choices">
                  {choices(provider, quotaKeys, (key) => t(key), liveQuotaKeys)}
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
                <div className="card-style-quota-controls">
                  <fieldset>
                    <legend>{t("cardStyle.resetFormat")}</legend>
                    <div className="card-style-option-grid">
                      {RESET_FORMATS.map((value) => (
                        <label key={value} className="card-style-option">
                          <input
                            type="radio"
                            name={`${titleId}-reset-format`}
                            checked={(quotaStyle?.reset ?? "full") === value}
                            onChange={() => updateQuotaStyle({ reset: value })}
                          />
                          <span>{t(`cardStyle.reset_${value}`)}</span>
                          <small aria-hidden="true">
                            {value === "compact"
                              ? "3h30m"
                              : t("quotaResetAfter", {
                                  duration: t("quotaHoursMinutes", {
                                    hours: 3,
                                    minutes: 30,
                                  }),
                                })}
                          </small>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend>{t("cardStyle.progressStyle")}</legend>
                    <div className="card-style-option-grid">
                      {PROGRESS_STYLES.map((value) => (
                        <label key={value} className="card-style-option">
                          <input
                            type="radio"
                            name={`${titleId}-progress-style`}
                            checked={(quotaStyle?.progress ?? "bar") === value}
                            onChange={() =>
                              updateQuotaStyle({ progress: value })
                            }
                          />
                          <span>{t(`cardStyle.progress_${value}`)}</span>
                          <small
                            className={`card-style-progress-sample sample-${value}`}
                            aria-hidden="true"
                          >
                            75%
                          </small>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <button
                  type="button"
                  className="icon-btn settings-reset-provider"
                  onClick={() =>
                    setDraft((previous) => ({
                      ...previous,
                      [provider]: [],
                      quotaStyle: { ...previous.quotaStyle, [provider]: {} },
                    }))
                  }
                >
                  {t("cardStyle.resetProvider")}
                </button>
              </fieldset>
              <section
                className="card-style-preview"
                aria-labelledby={`${titleId}-preview`}
              >
                <h3 id={`${titleId}-preview`}>
                  {t("cardStyle.providerPreview", {
                    provider: t(`providerTitle_${provider}`),
                  })}
                </h3>
                {providerAccounts.length > 1 && (
                  <div
                    className="card-style-preview-accounts"
                    role="group"
                    aria-label={t("cardStyle.preview")}
                  >
                    {providerAccounts.map((account) => (
                      <button
                        key={account.id}
                        type="button"
                        aria-pressed={livePreviewAccount?.id === account.id}
                        onClick={() =>
                          setPreviewAccountByProvider((prev) => ({
                            ...prev,
                            [provider]: account.id,
                          }))
                        }
                      >
                        {account.name}
                      </button>
                    ))}
                  </div>
                )}
                <div className="card-style-examples">
                  {livePreviewAccount ? (
                    <figure key={livePreviewAccount.id}>
                      <figcaption>
                        {t(
                          livePreviewAccount.isCurrent
                            ? "cardStyle.livePreview"
                            : "cardStyle.previewAccount",
                          {
                            name: livePreviewAccount.name,
                          },
                        )}
                      </figcaption>
                      <AccountCard
                        acc={livePreviewAccount}
                        now={now}
                        appearance={draft}
                        preview
                      />
                    </figure>
                  ) : (
                    examples.map((keys, index) => {
                      const name = t("cardStyle.example", {
                        number: index + 1,
                      });
                      return (
                        <figure key={`${provider}-${keys[0]}`}>
                          <figcaption>
                            {keys.map((key) => t(key)).join(" · ")}
                          </figcaption>
                          <AccountCard
                            acc={exampleAccount(provider, keys, now, name)}
                            now={now}
                            appearance={draft}
                            preview
                          />
                        </figure>
                      );
                    })
                  )}
                </div>
              </section>
            </div>
          </div>
        ) : (
          <div
            id={`${titleId}-tabpanel-tray`}
            role="tabpanel"
            aria-labelledby={`${titleId}-tab-tray`}
            className="card-settings-body"
          >
            <h2>{t("trayStyle.title")}</h2>
            <p className="card-style-hint">{t("trayStyle.hint")}</p>
            <div className="tray-settings-panel">
              <div className="tray-settings-controls">
                <fieldset>
                  <legend>{t("trayStyle.scope")}</legend>
                  <div className="card-style-option-grid">
                    {TRAY_SCOPES.map((value) => (
                      <label key={value} className="card-style-option">
                        <input
                          type="radio"
                          name={`${titleId}-tray-scope`}
                          checked={resolveTrayScope(trayDraft) === value}
                          onChange={() =>
                            setTrayDraft((prev) => ({ ...prev, scope: value }))
                          }
                        />
                        <span>{t(`trayStyle.scope_${value}`)}</span>
                        <small>{t(`trayStyle.scope_${value}Hint`)}</small>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <fieldset>
                  <legend>{t("trayStyle.progressStyle")}</legend>
                  <div className="card-style-option-grid">
                    {TRAY_PROGRESS_STYLES.map((value) => (
                      <label key={value} className="card-style-option">
                        <input
                          type="radio"
                          name={`${titleId}-tray-progress`}
                          checked={
                            resolveTrayProgressStyle(trayDraft) === value
                          }
                          onChange={() =>
                            setTrayDraft((prev) => ({
                              ...prev,
                              progressStyle: value,
                            }))
                          }
                        />
                        <span>{t(`trayStyle.progress_${value}`)}</span>
                        <small
                          className={`card-style-progress-sample sample-${value}`}
                          aria-hidden="true"
                        >
                          75%
                        </small>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <fieldset>
                  <legend>{t("trayStyle.content")}</legend>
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
                </fieldset>

                <fieldset>
                  <legend>{t("trayStyle.providersAndQuotas")}</legend>
                  <div className="card-style-choices">
                    {PROVIDER_ORDER.map((value) => (
                      <label key={value} className="card-style-choice">
                        <input
                          type="checkbox"
                          checked={isTrayProviderVisible(value, trayDraft)}
                          onChange={(event) => {
                            const checked = event.currentTarget.checked;
                            setTrayDraft((prev) => {
                              const hidden = prev.hiddenProviders ?? [];
                              return {
                                ...prev,
                                hiddenProviders: checked
                                  ? hidden.filter((item) => item !== value)
                                  : Array.from(new Set([...hidden, value])),
                              };
                            });
                          }}
                        />
                        {t(`tab_${value}`)}
                      </label>
                    ))}
                  </div>

                  <div
                    className="card-style-providers"
                    role="tablist"
                    aria-label={t("cardStyle.provider")}
                  >
                    {PROVIDER_ORDER.map((value) => (
                      <button
                        key={value}
                        type="button"
                        role="tab"
                        aria-selected={trayProvider === value}
                        onClick={() => setTrayProvider(value)}
                      >
                        <ProviderIcon provider={value} size={14} />
                        {t(`tab_${value}`)}
                      </button>
                    ))}
                  </div>

                  <fieldset className="tray-settings-subfieldset">
                    <legend>
                      {t("trayStyle.quotaWindows", {
                        provider: t(`tab_${trayProvider}`),
                      })}
                    </legend>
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
                  </fieldset>
                </fieldset>
              </div>

              <section
                className="tray-settings-preview"
                aria-labelledby={`${titleId}-tray-preview`}
              >
                <h3 id={`${titleId}-tray-preview`}>
                  {t("trayStyle.previewTitle")}
                </h3>
                <p className="card-style-hint">{t("trayStyle.previewHint")}</p>
                <div className="tray-settings-preview-stage">
                  <TrayPopoverCard
                    accounts={previewAccounts}
                    appearance={trayDraft}
                    now={now}
                    isDev={import.meta.env.DEV}
                    preview
                  />
                </div>
              </section>
            </div>
          </div>
        )}

        <div className="card-settings-footer">
          {saveFailed && <p role="alert">{t("cardStyle.saveFailed")}</p>}
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              if (activeTab === "tray") {
                setTrayDraft({});
              } else {
                setDraft({});
              }
            }}
          >
            {activeTab === "tray" ? t("trayStyle.reset") : t("cardStyle.reset")}
          </button>
          <span className="settings-save-status" role="status">
            {dirty ? t("cardStyle.unsaved") : null}
          </span>
        </div>
      </section>
    </main>
  );
}
