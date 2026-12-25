import {
  AlertTriangle,
  Download,
  ExternalLink,
  Loader2,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { buildReleaseUrl } from "../services/appUpdateHelpers";
import type { useAppUpdate } from "../services/useAppUpdate";
import { Dialog } from "./Dialog";
import "./appUpdateNotice.scss";

export function AppUpdateNotice({
  appUpdate,
}: {
  appUpdate: ReturnType<typeof useAppUpdate>;
}) {
  const { t } = useTranslation();
  const {
    update,
    manualInstall,
    phase,
    installPromptOpen,
    startDownload,
    startDownloadFromDialog,
    confirmInstall,
    restart,
    openReleasePage,
    closeInstallPrompt,
    ignoreVersion,
  } = appUpdate;
  const [linkFailed, setLinkFailed] = useState(false);

  if (!installPromptOpen || !update) return null;

  const busy = phase === "installing" || phase === "restarting";
  const isError =
    phase === "downloadFailed" ||
    phase === "installFailed" ||
    phase === "restartFailed";
  const releasePage = buildReleaseUrl(update.version);

  async function handleOpenRelease() {
    setLinkFailed(false);
    const ok = await openReleasePage();
    if (!ok) setLinkFailed(true);
  }

  const title = (() => {
    if (phase === "downloaded") {
      return t("update.downloadedTitle", { version: update.version });
    }
    if (phase === "installing") {
      return t("update.installing");
    }
    if (phase === "restarting") {
      return t("update.restarting");
    }
    return t("update.availableTitle", { version: update.version });
  })();

  const description = (() => {
    if (linkFailed) {
      return t("update.linkFailed", { url: releasePage });
    }
    if (phase === "available") {
      return manualInstall
        ? t("update.manual")
        : t("update.availablePromptDesc");
    }
    if (phase === "downloaded") {
      return t("update.downloadedDesc");
    }
    if (phase === "installing") {
      return t("update.installing");
    }
    if (phase === "restarting") {
      return t("update.restarting");
    }
    if (phase === "downloadFailed") {
      return t("update.downloadFailed");
    }
    if (phase === "installFailed") {
      return t("update.installFailed");
    }
    if (phase === "restartFailed") {
      return t("update.restartFailed");
    }
    return t("update.available", { current: update.currentVersion });
  })();

  return (
    <Dialog
      onClose={closeInstallPrompt}
      dismissible={!busy}
      width={440}
      className="app-update-dialog"
    >
      {(titleId) => (
        <div className="app-update-modal">
          <div className="app-update-modal-head">
            <div
              className={`app-update-modal-icon${isError ? " is-error" : ""}`}
              aria-hidden="true"
            >
              {busy ? (
                <Loader2 size={20} className="spin" />
              ) : isError ? (
                <AlertTriangle size={20} />
              ) : (
                <Sparkles size={20} />
              )}
            </div>
            <div className="app-update-modal-copy">
              <h2 id={titleId} className="modal-title app-update-modal-title">
                {title}
              </h2>
              <p className="app-update-modal-meta">
                v{update.currentVersion} → v{update.version}
              </p>
            </div>
          </div>

          <p className="app-update-modal-desc" role="status">
            {description}
          </p>

          {(phase === "available" || phase === "downloaded") &&
            update.body?.trim() && (
              <div className="app-update-notes">
                <pre>{update.body.trim()}</pre>
              </div>
            )}

          {!busy && (
            <div className="app-update-modal-footer">
              <button
                type="button"
                className="app-update-link-btn"
                onClick={() => void handleOpenRelease()}
              >
                <ExternalLink size={13} aria-hidden="true" />
                <span>
                  {isError || (phase === "available" && manualInstall)
                    ? t("update.openRelease")
                    : t("update.releaseNotes")}
                </span>
              </button>

              <div className="app-update-modal-actions">
                {phase === "available" ? (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={ignoreVersion}
                  >
                    {t("update.ignoreVersion")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={closeInstallPrompt}
                  >
                    {phase === "downloaded"
                      ? t("update.installLater")
                      : phase === "restartFailed"
                        ? t("restartLater")
                        : t("update.close")}
                  </button>
                )}

                {phase === "available" && !manualInstall && (
                  <button
                    type="button"
                    className="primary-cta"
                    onClick={startDownloadFromDialog}
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>{t("settingsGeneral.upgradeNow")}</span>
                  </button>
                )}

                {phase === "available" && manualInstall && (
                  <button
                    type="button"
                    className="primary-cta"
                    onClick={() => void handleOpenRelease()}
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    <span>{t("update.openRelease")}</span>
                  </button>
                )}

                {phase === "downloaded" && (
                  <button
                    type="button"
                    className="primary-cta"
                    onClick={() => void confirmInstall()}
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>{t("update.install")}</span>
                  </button>
                )}

                {phase === "downloadFailed" && (
                  <button
                    type="button"
                    className="primary-cta"
                    onClick={() => void startDownload()}
                  >
                    {t("update.retryDownload")}
                  </button>
                )}

                {phase === "installFailed" && (
                  <button
                    type="button"
                    className="primary-cta"
                    onClick={() => void confirmInstall()}
                  >
                    {t("update.retry")}
                  </button>
                )}

                {phase === "restartFailed" && (
                  <button
                    type="button"
                    className="primary-cta"
                    onClick={() => void restart()}
                  >
                    {t("restartNow")}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
