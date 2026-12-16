import { ArrowLeft } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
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
  DEFAULT_BILLING,
  PROVIDER_ORDER,
  type AccountRecord,
  type ProviderKind,
} from "../types/account";
import { AccountCard } from "./AccountCard";
import { ProviderIcon } from "./ProviderIcon";
import "./settings.scss";

interface Props {
  appearance: CardAppearance;
  accounts: AccountRecord[];
  onClose: () => void;
  onSave: (appearance: CardAppearance) => void | Promise<void>;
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
    email: "",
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

export function SettingsPage({ appearance, accounts, onClose, onSave }: Props) {
  const { t } = useTranslation();
  const titleId = useId();
  const [draft, setDraft] = useState(appearance);
  const [provider, setProvider] = useState<ProviderKind>("codex");
  const [now] = useState(Date.now);
  const [saveFailed, setSaveFailed] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const sections: CardSection[] = ["actions", "membership", ...PROVIDER_ORDER];
  const dirty =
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
  const quotaKeys = Array.from(
    new Set([
      ...QUOTA_OPTIONS[provider],
      ...accounts
        .filter((account) => account.provider === provider)
        .flatMap((account) => account.bars.map((bar) => bar.labelKey))
        .filter((key) => isConfigurableQuota(provider, key)),
    ]),
  );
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
  ) =>
    keys.map((key) => (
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
        {label(key)}
      </label>
    ));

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

  return (
    <main className="main-container">
      <section className="card-settings" aria-labelledby={titleId}>
        <header className="settings-page-header">
          <button
            type="button"
            className="icon-btn"
            onClick={() => (dirty ? setConfirmLeave(true) : onClose())}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            {t("cardStyle.back")}
          </button>
          <h1 id={titleId}>{t("cardStyle.title")}</h1>
        </header>
        {confirmLeave && (
          <div
            className="settings-discard"
            role="group"
            aria-label={t("cardStyle.unsaved")}
          >
            <p role="status">{t("cardStyle.leavePrompt")}</p>
            <button
              type="button"
              className="icon-btn"
              autoFocus
              onClick={() => setConfirmLeave(false)}
            >
              {t("cardStyle.keepEditing")}
            </button>
            <button type="button" className="icon-btn" onClick={onClose}>
              {t("cardStyle.discard")}
            </button>
          </div>
        )}
        <div className="card-settings-body">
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
              document.getElementById(`${titleId}-provider-${value}`)?.focus();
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
                {choices(provider, quotaKeys, (key) => t(key))}
              </div>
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
                          onChange={() => updateQuotaStyle({ progress: value })}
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
              <div className="card-style-examples">
                {examples.map((keys, index) => {
                  const name = t("cardStyle.example", { number: index + 1 });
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
                })}
              </div>
            </section>
          </div>
        </div>
        <div className="card-settings-footer">
          {saveFailed && <p role="alert">{t("cardStyle.saveFailed")}</p>}
          <button
            type="button"
            className="icon-btn"
            onClick={() => setDraft({})}
          >
            {t("cardStyle.reset")}
          </button>
          <div>
            <span className="settings-save-status" role="status">
              {dirty && t("cardStyle.unsaved")}
            </span>
            <button
              type="button"
              className="primary-cta"
              onClick={async () => {
                if (!dirty) {
                  onClose();
                  return;
                }
                setSaveFailed(false);
                try {
                  await onSave(draft);
                } catch {
                  setSaveFailed(true);
                }
              }}
            >
              {t("cardStyle.save")}
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
