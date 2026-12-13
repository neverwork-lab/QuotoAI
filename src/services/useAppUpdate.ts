import { BundleType, getBundleType } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useEffect, useRef, useState } from "react";

const STARTUP_DELAY_MS = 1000;
const CHECK_TIMEOUT_MS = 15_000;

type UpdatePhase =
  | "available"
  | "downloading"
  | "installing"
  | "ready"
  | "restarting"
  | "installFailed"
  | "restartFailed";

export function useAppUpdate(enabled: boolean) {
  const [update, setUpdate] = useState<Update | null>(null);
  const [manualInstall, setManualInstall] = useState(false);
  const [phase, setPhase] = useState<UpdatePhase>("available");
  const [progress, setProgress] = useState<number | null>(null);
  const busy = useRef(false);
  const resource = useRef<Update | null>(null);

  useEffect(() => {
    if (!enabled) return;

    let disposed = false;
    const timer = window.setTimeout(async () => {
      try {
        const bundle = await getBundleType();
        if (disposed) return;
        const candidate = await check({ timeout: CHECK_TIMEOUT_MS });
        if (disposed) {
          await candidate?.close();
          return;
        }

        setManualInstall(
          bundle !== BundleType.Nsis &&
            bundle !== BundleType.App &&
            bundle !== BundleType.AppImage,
        );
        resource.current = candidate;
        setUpdate(candidate);
      } catch (error) {
        // A missing release or an offline startup should not interrupt the dashboard.
        console.debug("QuotoAI update check failed", error);
      }
    }, STARTUP_DELAY_MS);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      void resource.current?.close().catch(() => undefined);
      resource.current = null;
    };
  }, [enabled]);

  async function install() {
    if (!update || manualInstall || busy.current) return;
    busy.current = true;
    setProgress(null);
    setPhase("downloading");
    let contentLength = 0;
    let downloaded = 0;

    try {
      await update.downloadAndInstall((message) => {
        if (message.event === "Started") {
          contentLength = message.data.contentLength ?? 0;
        } else if (message.event === "Progress") {
          downloaded += message.data.chunkLength;
          if (contentLength > 0) {
            setProgress(
              Math.min(100, Math.floor((downloaded / contentLength) * 100)),
            );
          }
        } else if (message.event === "Finished") {
          setPhase("installing");
        }
      });
      // NSIS exits the old process and relaunches QuotoAI after installation.
      setPhase("ready");
    } catch (error) {
      console.warn("QuotoAI update installation failed", error);
      setPhase("installFailed");
    } finally {
      busy.current = false;
    }
  }

  async function restart() {
    if (busy.current) return;
    busy.current = true;
    setPhase("restarting");
    try {
      await relaunch();
    } catch (error) {
      console.warn("QuotoAI could not restart", error);
      setPhase("restartFailed");
    } finally {
      busy.current = false;
    }
  }

  function dismiss() {
    if (busy.current || !update) return;
    void resource.current?.close().catch(() => undefined);
    resource.current = null;
    setUpdate(null);
  }

  return { update, manualInstall, phase, progress, install, restart, dismiss };
}
