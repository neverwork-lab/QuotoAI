import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LanguagePreference } from "../../i18n";
import type { CloseAction } from "../../services/tauriApi";
import { Dialog } from "../Dialog";

interface Props {
  titleId: string;
  showOverviewDraft: boolean;
  onChangeShowOverview: (value: boolean) => void;
  languageDraft: LanguagePreference;
  onChangeLanguage: (value: LanguagePreference) => void;
  historyEnabled: boolean;
  autostartDraft: boolean;
  autostartLoaded: boolean;
  onChangeAutostart: (value: boolean) => void;
  closeActionDraft: CloseAction;
  onChangeCloseAction: (value: CloseAction) => void;
  historyCount: number | null;
  historyBusy: boolean;
  historyError: string | null;
  confirmClearAll: boolean;
  onOpenConfirmClearAll: () => void;
  onCloseConfirmClearAll: () => void;
  onClearAllHistory: () => Promise<void>;
  appVersion: string;
  updateCheckStatus: "idle" | "checking" | "current" | "checkFailed";
  updateAvailableVersion: string | null;
  onCheckUpdate?: () => void;
}

export function GeneralSettingsSection({
  titleId,
  showOverviewDraft,
  onChangeShowOverview,
  languageDraft,
  onChangeLanguage,
  historyEnabled,
  autostartDraft,
  autostartLoaded,
  onChangeAutostart,
  closeActionDraft,
  onChangeCloseAction,
  historyCount,
  historyBusy,
  historyError,
  confirmClearAll,
  onOpenConfirmClearAll,
  onCloseConfirmClearAll,
  onClearAllHistory,
  appVersion,
  updateCheckStatus,
  updateAvailableVersion,
  onCheckUpdate,
}: Props) {
  const { t } = useTranslation();

  return (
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
                onChangeShowOverview(event.currentTarget.checked)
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
                  className={languageDraft === value ? "is-active" : undefined}
                  onClick={() => onChangeLanguage(value)}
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
                  onChangeAutostart(event.currentTarget.checked)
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
                    closeActionDraft === value ? "is-active" : undefined
                  }
                  onClick={() => onChangeCloseAction(value)}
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
                !historyEnabled || historyBusy || (historyCount ?? 0) === 0
              }
              onClick={onOpenConfirmClearAll}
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
                <span className="settings-row-desc">{t("update.current")}</span>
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
              disabled={!onCheckUpdate || updateCheckStatus === "checking"}
              onClick={() => onCheckUpdate?.()}
            >
              {updateCheckStatus === "checking" ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              {t("settingsGeneral.checkUpdate")}
            </button>
          </div>
        </div>
      </section>

      {confirmClearAll && (
        <Dialog
          onClose={() => {
            if (!historyBusy) onCloseConfirmClearAll();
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
                  onClick={onCloseConfirmClearAll}
                >
                  {t("cancel")}
                </button>
                <button
                  type="button"
                  className="primary-cta"
                  disabled={historyBusy}
                  onClick={() => void onClearAllHistory()}
                >
                  {historyBusy ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : null}
                  {t("settingsOther.clearAll")}
                </button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </div>
  );
}
