import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  CARD_ACTIONS,
  CARD_MEMBERSHIP,
  CARD_THEMES,
  PROGRESS_STYLES,
  QUOTA_OPTIONS,
  RESET_FORMATS,
  resolveCardTheme,
  type CardAppearance,
  type CardSection,
  type QuotaAppearance,
} from "../../dashboard/cardAppearance";
import type { AccountRecord, ProviderKind } from "../../types/account";
import { AccountCard } from "../AccountCard";
import {
  collectQuotaKeys,
  exampleAccount,
  isAntigravityMissingWeekly,
} from "./settingsShared";

interface Props {
  titleId: string;
  mode: "theme" | "common" | "provider";
  cardProvider: ProviderKind | null;
  accounts: AccountRecord[];
  draft: CardAppearance;
  onChangeDraft: (updater: (prev: CardAppearance) => CardAppearance) => void;
  now: number;
  saving: boolean;
  onReauthorize?: (account: AccountRecord) => void | Promise<void>;
}

export function CardSettingsSection({
  titleId,
  mode,
  cardProvider,
  accounts,
  draft,
  onChangeDraft,
  now,
  saving,
  onReauthorize,
}: Props) {
  const { t } = useTranslation();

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
              onChangeDraft((previous) => {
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

  if (mode === "theme") {
    return (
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
                    onChangeDraft((prev) => ({ ...prev, theme: themeId }))
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onChangeDraft((prev) => ({ ...prev, theme: themeId }));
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
                      {selected && <Check size={13} strokeWidth={2.75} />}
                    </span>
                  </div>
                  <div className="card-theme-preview-grid" aria-hidden="true">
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
    );
  }

  if (mode === "common") {
    return (
      <div className="card-settings-body settings-split-body">
        <div className="settings-split">
          <div className="settings-split-controls">
            <section className="settings-section">
              <p className="card-style-hint">{t("cardStyle.allCardsHint")}</p>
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
    );
  }

  if (!cardProvider) return null;

  const quotaKeys = collectQuotaKeys(cardProvider, accounts);
  const providerAccounts = accounts.filter(
    (account) => account.provider === cardProvider,
  );
  const liveQuotaKeys = new Set(
    providerAccounts.flatMap((account) =>
      account.bars.map((bar) => bar.labelKey),
    ),
  );
  const livePreviewAccount =
    providerAccounts.find((account) => account.isCurrent) ??
    providerAccounts[0];
  const cardMissingWeeklyAccount =
    cardProvider === "antigravity" &&
    isAntigravityMissingWeekly(livePreviewAccount)
      ? livePreviewAccount
      : undefined;

  const examples =
    cardProvider === "codex"
      ? [["window5h", "windowWeekly"], ["windowPrimary"]]
      : cardProvider === "antigravity"
        ? [[...QUOTA_OPTIONS.antigravity], ["agGeminiWeekly"]]
        : cardProvider === "cursor"
          ? [
              ["autoUsage", "totalUsage"],
              ["monthlyQuota", "fastRequests"],
            ]
          : [quotaKeys];

  const quotaStyle = draft.quotaStyle?.[cardProvider];
  const updateQuotaStyle = (patch: QuotaAppearance) => {
    onChangeDraft((previous) => ({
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

  return (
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
                    onClick={() => void onReauthorize(cardMissingWeeklyAccount)}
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
                        aria-checked={(quotaStyle?.reset ?? "full") === value}
                        className={
                          (quotaStyle?.reset ?? "full") === value
                            ? "is-active"
                            : undefined
                        }
                        onClick={() => updateQuotaStyle({ reset: value })}
                      >
                        {t(`cardStyle.reset_${value}`)}
                      </button>
                    ))}
                  </div>
                </div>
                <span className="settings-look-sep" aria-hidden="true">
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
                        aria-checked={(quotaStyle?.progress ?? "bar") === value}
                        className={
                          (quotaStyle?.progress ?? "bar") === value
                            ? "is-active"
                            : undefined
                        }
                        onClick={() => updateQuotaStyle({ progress: value })}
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
  );
}
