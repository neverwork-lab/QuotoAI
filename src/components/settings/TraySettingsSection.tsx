import { useTranslation } from "react-i18next";
import {
  isTrayAccountNameVisible,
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
} from "../../dashboard/trayAppearance";
import type { AccountRecord, ProviderKind } from "../../types/account";
import { TrayPopoverCard } from "../TrayPopoverCard";
import {
  buildTrayPreviewAccounts,
  collectQuotaKeys,
  isAntigravityMissingWeekly,
} from "./settingsShared";

interface Props {
  titleId: string;
  trayProvider: ProviderKind | null;
  accounts: AccountRecord[];
  trayDraft: TrayAppearance;
  onChangeTrayDraft: (
    updater: (prev: TrayAppearance) => TrayAppearance,
  ) => void;
  now: number;
  saving: boolean;
  onReauthorize?: (account: AccountRecord) => void | Promise<void>;
}

export function TraySettingsSection({
  titleId,
  trayProvider,
  accounts,
  trayDraft,
  onChangeTrayDraft,
  now,
  saving,
  onReauthorize,
}: Props) {
  const { t } = useTranslation();
  const trayPreviewAccounts = buildTrayPreviewAccounts(trayProvider, now);

  if (!trayProvider) {
    return (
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
                  const selected = resolveTrayScope(trayDraft) === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`settings-scope-card${selected ? " is-active" : ""}`}
                      aria-pressed={selected}
                      onClick={() =>
                        onChangeTrayDraft((prev) => ({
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
                      aria-checked={resolveTrayLayout(trayDraft) === value}
                      className={
                        resolveTrayLayout(trayDraft) === value
                          ? "is-active"
                          : undefined
                      }
                      onClick={() =>
                        onChangeTrayDraft((prev) => ({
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
                          onChangeTrayDraft((prev) => ({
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
                          onChangeTrayDraft((prev) => ({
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
                          onChangeTrayDraft((prev) => ({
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
              <p className="card-style-hint">{t("trayStyle.previewHint")}</p>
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
    );
  }

  const trayQuotaKeys = collectQuotaKeys(trayProvider, accounts);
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
  const trayMissingWeeklyAccount =
    trayProvider === "antigravity"
      ? (accounts.find(
          (account) => account.isCurrent && isAntigravityMissingWeekly(account),
        ) ?? accounts.find((account) => isAntigravityMissingWeekly(account)))
      : undefined;

  return (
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
                checked={isTrayProviderVisible(trayProvider, trayDraft)}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  onChangeTrayDraft((prev) => {
                    const hidden = prev.hiddenProviders ?? [];
                    return {
                      ...prev,
                      hiddenProviders: checked
                        ? hidden.filter((item) => item !== trayProvider)
                        : Array.from(new Set([...hidden, trayProvider])),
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
                  trayLiveQuotaKeys.size === 0 || trayLiveQuotaKeys.has(key);
                return (
                  <label key={key} className="card-style-choice">
                    <input
                      type="checkbox"
                      checked={isTrayQuotaVisible(trayProvider, key, trayDraft)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        onChangeTrayDraft((prev) => {
                          const currentHidden =
                            prev.hiddenQuotas?.[trayProvider] ?? [];
                          const nextHidden = checked
                            ? currentHidden.filter((item) => item !== key)
                            : Array.from(new Set([...currentHidden, key]));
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
              trayQuotaKeys.some((key) => !trayLiveQuotaKeys.has(key)) && (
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
                    onClick={() => void onReauthorize(trayMissingWeeklyAccount)}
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
  );
}
