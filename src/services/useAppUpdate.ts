import { BundleType, getBundleType } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useRef, useState } from "react";

const STARTUP_DELAY_MS = 1000;
const CHECK_TIMEOUT_MS = 15_000;
const LEGACY_DISMISSED_VERSION_KEY = "quotoai:update:dismissedVersion";

type CheckStatus = "idle" | "checking" | "current" | "checkFailed";

export function readLegacyDismissedUpdateVersion(): string | null {
  try {
    return window.localStorage.getItem(LEGACY_DISMISSED_VERSION_KEY);
  } catch {
    return null;
  }
}

export function clearLegacyDismissedUpdateVersion() {
  try {
    window.localStorage.removeItem(LEGACY_DISMISSED_VERSION_KEY);
  } catch {
    // Ignore storage cleanup errors in restricted webviews.
  }
}

type UpdatePhase =
  | "available"
  | "downloading"
  | "installing"
  | "ready"
  | "restarting"
  | "installFailed"
  | "restartFailed";

interface UseAppUpdateOptions {
  dismissedVersion?: string | null;
  onDismissVersion?: (version: string) => void;
}

export function useAppUpdate(
  enabled: boolean,
  options: UseAppUpdateOptions = {},
) {
  const [update, setUpdate] = useState<Update | null>(null);
  const [manualInstall, setManualInstall] = useState(false);
  const [phase, setPhase] = useState<UpdatePhase>("available");
  const [progress, setProgress] = useState<number | null>(null);
  const [checkStatus, setCheckStatus] = useState<CheckStatus>("idle");
  const [noticeOpen, setNoticeOpen] = useState(false);
  const busy = useRef(false);
  const requested = useRef(false);
  const activeCheck = useRef<AbortController | null>(null);
  const resource = useRef<Update | null>(null);
  const dismissedRef = useRef(options.dismissedVersion ?? null);
  dismissedRef.current = options.dismissedVersion ?? null;

  const checkForUpdate = useCallback(async (manual: boolean) => {
    requested.current = true;
    if (manual) setNoticeOpen(true);
    if (resource.current || activeCheck.current) return;

    const controller = new AbortController();
    activeCheck.current = controller;
    setCheckStatus("checking");
    try {
      const bundle = await getBundleType();
      if (controller.signal.aborted) return;
      const candidate = await check({ timeout: CHECK_TIMEOUT_MS });
      if (controller.signal.aborted) {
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
      setCheckStatus(candidate ? "idle" : "current");
      if (candidate && dismissedRef.current !== candidate.version) {
        setNoticeOpen(true);
      }
    } catch (error) {
      if (!controller.signal.aborted) setCheckStatus("checkFailed");
      console.debug("QuotoAI update check failed", error);
    } finally {
      if (activeCheck.current === controller) activeCheck.current = null;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const timer = window.setTimeout(() => {
      if (!requested.current) void checkForUpdate(false);
    }, STARTUP_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      activeCheck.current?.abort();
      activeCheck.current = null;
      void resource.current?.close().catch(() => undefined);
      resource.current = null;
    };
  }, [enabled, checkForUpdate]);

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
    if (busy.current) return;
    setNoticeOpen(false);
    if (update && (phase === "available" || phase === "installFailed")) {
      options.onDismissVersion?.(update.version);
    }
  }

  return {
    update,
    manualInstall,
    phase,
    progress,
    checkStatus,
    noticeOpen,
    checkForUpdate,
    install,
    restart,
    dismiss,
  };
}
