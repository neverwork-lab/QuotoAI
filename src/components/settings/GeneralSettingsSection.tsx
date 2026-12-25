import { Download, ExternalLink, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NetworkProxyConfig } from "../../dashboard/networkProxy";
import type { LanguagePreference } from "../../i18n";
import {
  resolveUpdateActionKind,
  type UpdateCheckStatus,
  type UpdatePhase,
} from "../../services/appUpdateHelpers";
import type { CloseAction } from "../../services/tauriApi";
import { Dialog } from "../Dialog";
import { NetworkProxySettingsGroup } from "./NetworkProxySettingsGroup";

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
  networkProxyDraft: NetworkProxyConfig;
  onChangeNetworkProxy: (value: NetworkProxyConfig) => void;
  historyCount: number | null;
  historyBusy: boolean;
  historyError: string | null;
  confirmClearAll: boolean;
  onOpenConfirmClearAll: () => void;
  onCloseConfirmClearAll: () => void;
  onClearAllHistory: () => Promise<void>;
  appVersion: string;
  updatesEnabled: boolean;
  updateCheckStatus: UpdateCheckStatus;
  updateAvailableVersion: string | null;
  updatePhase: UpdatePhase;
  updateProgress: number | null;
  updateManualInstall: boolean;
  onUpgradeAction?: () => void;
  onOpenReleasePage?: () => void;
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
  networkProxyDraft,
  onChangeNetworkProxy,
  historyCount,
  historyBusy,
  historyError,
  confirmClearAll,
  onOpenConfirmClearAll,
  onCloseConfirmClearAll,
  onClearAllHistory,
  appVersion,
  updatesEnabled,
  updateCheckStatus,
  updateAvailableVersion,
  updatePhase,
  updateProgress,
  updateManualInstall,
  onUpgradeAction,
  onOpenReleasePage,
}: Props) {
  const { t } = useTranslation();
  const updateActionKind = resolveUpdateActionKind({
    hasUpdate: Boolean(updateAvailableVersion),
    manualInstall: updateManualInstall,
    phase: updatePhase,
    checkStatus: updateCheckStatus,
  });
  const isUpdatePrimary =
    updateActionKind === "upgrade" ||
    updateActionKind === "openRelease" ||
    updateActionKind === "install" ||
    updateActionKind === "retryDownload" ||
    updateActionKind === "retryInstall" ||
    updateActionKind === "restart";
  const isUpdateSpinning =
    updateActionKind === "checking" ||
    updateActionKind === "downloading" ||
    updateActionKind === "installing" ||
    updateActionKind === "restarting";
  const updateButtonLabel = (() => {
    switch (updateActionKind) {
      case "check":
      case "checking":
        return t("settingsGeneral.checkUpdate");
      case "upgrade":
        return t("settingsGeneral.upgradeNow");
      case "openRelease":
        return t("update.openRelease");
      case "downloading":
        return updateProgress !== null
          ? t("update.downloadingPercent", { progress: updateProgress })
          : t("update.headerDownloadingShort");
      case "install":
        return t("settingsGeneral.installNow");
      case "installing":
        return t("update.installing");
      case "restarting":
        return t("update.restarting");
      case "retryDownload":
        return t("update.retryDownload");
      case "retryInstall":
        return t("update.retry");
      case "restart":
        return t("restartNow");
    }
  })();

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

      <NetworkProxySettingsGroup
        enabled={historyEnabled}
        proxyDraft={networkProxyDraft}
        onChangeProxy={onChangeNetworkProxy}
      />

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
          <div className="settings-row settings-row--align-top">
            <div className="settings-row-copy">
              <div className="settings-update-title-row">
                <span className="settings-row-title">
                  {t("settingsGeneral.versionLabel")} {appVersion}
                </span>
                {updateAvailableVersion && (
                  <span className="settings-update-badge">
                    {t("update.availableShort", {
                      version: updateAvailableVersion,
                    })}
                  </span>
                )}
              </div>
              {updateCheckStatus === "checking" && (
                <span className="settings-row-desc">
                  {t("update.checking")}
                </span>
              )}
              {updateCheckStatus === "current" && !updateAvailableVersion && (
                <span className="settings-row-desc">{t("update.current")}</span>
              )}
              {updateCheckStatus === "checkFailed" &&
                !updateAvailableVersion && (
                  <span className="settings-leave-error" role="alert">
                    {t("update.checkFailed")}
                  </span>
                )}
              {updateAvailableVersion && (
                <>
                  {updatePhase === "available" && (
                    <span className="settings-row-desc">
                      {updateManualInstall
                        ? t("update.manual")
                        : t("update.availableTitle", {
                            version: updateAvailableVersion,
                          })}
                    </span>
                  )}
                  {updatePhase === "downloading" && (
                    <div className="settings-update-progress">
                      <span className="settings-row-desc">
                        {t("update.downloading")}
                      </span>
                      <div className="settings-update-progress-bar">
                        <progress
                          aria-label={t("update.downloading")}
                          max={100}
                          value={updateProgress ?? undefined}
                        />
                        {updateProgress !== null && (
                          <span>{updateProgress}%</span>
                        )}
                      </div>
                    </div>
                  )}
                  {updatePhase === "downloaded" && (
                    <span className="settings-row-desc">
                      {t("update.downloadedSettingsDesc", {
                        version: updateAvailableVersion,
                      })}
                    </span>
                  )}
                  {updatePhase === "installing" && (
                    <span className="settings-row-desc">
                      {t("update.installing")}
                    </span>
                  )}
                  {updatePhase === "restarting" && (
                    <span className="settings-row-desc">
                      {t("update.restarting")}
                    </span>
                  )}
                  {updatePhase === "downloadFailed" && (
                    <span className="settings-leave-error" role="alert">
                      {t("update.downloadFailed")}
                    </span>
                  )}
                  {updatePhase === "installFailed" && (
                    <span className="settings-leave-error" role="alert">
                      {t("update.installFailed")}
                    </span>
                  )}
                  {updatePhase === "restartFailed" && (
                    <span className="settings-leave-error" role="alert">
                      {t("update.restartFailed")}
                    </span>
                  )}
                  {onOpenReleasePage && (
                    <button
                      type="button"
                      className="settings-update-link"
                      onClick={onOpenReleasePage}
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      <span>{t("update.releaseNotes")}</span>
                    </button>
                  )}
                </>
              )}
            </div>
            <button
              type="button"
              className={`${isUpdatePrimary ? "primary-cta" : "icon-btn"} settings-action-btn settings-update-btn${updateActionKind === "install" ? " is-ready" : isUpdatePrimary ? " is-upgrade" : ""}`}
              disabled={!updatesEnabled || !onUpgradeAction || isUpdateSpinning}
              onClick={() => onUpgradeAction?.()}
            >
              {isUpdateSpinning ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : updateActionKind === "upgrade" ||
                updateActionKind === "install" ? (
                <Download size={14} aria-hidden="true" />
              ) : null}
              <span>{updateButtonLabel}</span>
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
