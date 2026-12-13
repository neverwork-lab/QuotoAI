import { openUrl } from "@tauri-apps/plugin-opener";
import { Download } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppUpdate } from "../services/useAppUpdate";
import "./appUpdateNotice.scss";

const RELEASE_PAGE = "https://github.com/neverwork-lab/QuotoAI/releases/latest";

export function AppUpdateNotice({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const { update, manualInstall, phase, progress, install, restart, dismiss } =
    useAppUpdate(enabled);
  const [linkFailed, setLinkFailed] = useState(false);

  if (!enabled || !update) return null;

  const busy =
    phase === "downloading" || phase === "installing" || phase === "restarting";
  const installed = phase === "ready" || phase === "restartFailed";
  const canOpenRelease = manualInstall || phase === "installFailed";

  function openRelease() {
    setLinkFailed(false);
    void openUrl(RELEASE_PAGE).catch(() => setLinkFailed(true));
  }

  return (
    <section className="app-update" aria-label={t("update.label")}>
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
              ? t("update.linkFailed", { url: RELEASE_PAGE })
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
          {canOpenRelease && (
            <button
              className={manualInstall ? "primary-cta" : "icon-btn"}
              type="button"
              onClick={openRelease}
            >
              {t("update.openRelease")}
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
