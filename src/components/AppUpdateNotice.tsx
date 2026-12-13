import { openUrl } from "@tauri-apps/plugin-opener";
import { Download } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { useAppUpdate } from "../services/useAppUpdate";
import "./appUpdateNotice.scss";

const RELEASES = "https://github.com/neverwork-lab/QuotoAI/releases";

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
    progress,
    checkStatus,
    noticeOpen,
    install,
    restart,
    dismiss,
  } = appUpdate;
  const [linkFailed, setLinkFailed] = useState(false);

  if (!noticeOpen) return <section id="app-update" hidden />;
  if (!update) {
    return (
      <section
        id="app-update"
        className="app-update"
        aria-label={t("update.label")}
      >
        <p role="status">{t(`update.${checkStatus}`)}</p>
        {checkStatus !== "checking" && (
          <button className="icon-btn" type="button" onClick={dismiss}>
            {t("update.close")}
          </button>
        )}
      </section>
    );
  }

  const busy =
    phase === "downloading" || phase === "installing" || phase === "restarting";
  const installed = phase === "ready" || phase === "restartFailed";
  const releasePage = `${RELEASES}/tag/v${encodeURIComponent(update.version)}`;

  function openRelease() {
    setLinkFailed(false);
    void openUrl(releasePage).catch(() => setLinkFailed(true));
  }

  return (
    <section
      id="app-update"
      className="app-update"
      aria-label={t("update.label")}
    >
      <div className="app-update-content">
        <Download size={17} className="app-update-icon" aria-hidden="true" />
        <div className="app-update-copy">
          <strong>
            {t(installed ? "update.installedTitle" : "update.availableTitle", {
              version: update.version,
            })}
          </strong>
          <p role="status">
            {linkFailed
              ? t("update.linkFailed", { url: releasePage })
              : t(manualInstall ? "update.manual" : `update.${phase}`, {
                  current: update.currentVersion,
                })}
          </p>
          {phase === "downloading" && (
            <div className="app-update-progress">
              <progress
                aria-label={t("update.downloading")}
                max={100}
                value={progress ?? undefined}
              />
              {progress !== null && <span>{progress}%</span>}
            </div>
          )}
        </div>
      </div>
      {!busy && (
        <div className="app-update-actions">
          <button className="icon-btn" type="button" onClick={dismiss}>
            {t(installed ? "restartLater" : "update.later")}
          </button>
          {!installed && (
            <button
              className={manualInstall ? "primary-cta" : "icon-btn"}
              type="button"
              onClick={openRelease}
            >
              {t(
                manualInstall || phase === "installFailed"
                  ? "update.openRelease"
                  : "update.releaseNotes",
              )}
            </button>
          )}
          {!manualInstall && (
            <button
              className="primary-cta"
              type="button"
              onClick={installed ? restart : install}
            >
              {t(
                installed
                  ? "restartNow"
                  : phase === "installFailed"
                    ? "update.retry"
                    : "update.install",
              )}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
