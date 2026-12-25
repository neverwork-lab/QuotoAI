import { getBundleType } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  resolveUpdaterProxy,
  type NetworkProxyConfig,
} from "../dashboard/networkProxy";
import {
  buildReleaseUrl,
  computeDownloadPercent,
  isManualInstallBundle,
  type UpdateCheckStatus,
  type UpdatePhase,
} from "./appUpdateHelpers";

const STARTUP_DELAY_MS = 1500;
const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 15_000;
const LEGACY_DISMISSED_VERSION_KEY = "quotoai:update:dismissedVersion";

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

interface UseAppUpdateOptions {
  networkProxy?: NetworkProxyConfig;
  dismissedVersion?: string | null;
  onDismissVersion?: (version: string | null) => void;
}

export function useAppUpdate(
  enabled: boolean,
  options: UseAppUpdateOptions = {},
) {
  const { networkProxy, dismissedVersion = null, onDismissVersion } = options;
  const [update, setUpdate] = useState<Update | null>(null);
  const [manualInstall, setManualInstall] = useState(false);
  const [phase, setPhase] = useState<UpdatePhase>("available");
  const [progress, setProgress] = useState<number | null>(null);
  const [checkStatus, setCheckStatus] = useState<UpdateCheckStatus>("idle");
  const [installPromptOpen, setInstallPromptOpen] = useState(false);
  const busy = useRef(false);
  const activeCheck = useRef<AbortController | null>(null);
  const resource = useRef<Update | null>(null);
  const proxyRef = useRef<string | undefined>(
    networkProxy ? resolveUpdaterProxy(networkProxy) : undefined,
  );
  proxyRef.current = networkProxy
    ? resolveUpdaterProxy(networkProxy)
    : undefined;

  const checkForUpdate = useCallback(async () => {
    if (resource.current || activeCheck.current || busy.current) return;

    const controller = new AbortController();
    activeCheck.current = controller;
    setCheckStatus("checking");
    try {
      const bundle = await getBundleType().catch(() => null);
      if (controller.signal.aborted) return;

      const candidate = await check({
        timeout: CHECK_TIMEOUT_MS,
        ...(proxyRef.current ? { proxy: proxyRef.current } : {}),
      });
      if (controller.signal.aborted) {
        await candidate?.close();
        return;
      }

      setManualInstall(isManualInstallBundle(bundle, import.meta.env.DEV));
      resource.current = candidate;
      setUpdate(candidate);
      if (candidate) {
        setPhase("available");
        setProgress(null);
        setCheckStatus("idle");
      } else {
        setCheckStatus("current");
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

    const startupTimer = window.setTimeout(() => {
      void checkForUpdate();
    }, STARTUP_DELAY_MS);

    const periodicTimer = window.setInterval(() => {
      if (!resource.current && !activeCheck.current && !busy.current) {
        void checkForUpdate();
      }
    }, AUTO_CHECK_INTERVAL_MS);

    return () => {
      window.clearTimeout(startupTimer);
      window.clearInterval(periodicTimer);
      activeCheck.current?.abort();
      activeCheck.current = null;
      void resource.current?.close().catch(() => undefined);
      resource.current = null;
    };
  }, [enabled, checkForUpdate]);

  const openReleasePage = useCallback(async () => {
    if (!update) return false;
    try {
      await openUrl(buildReleaseUrl(update.version));
      return true;
    } catch {
      return false;
    }
  }, [update]);

  const startDownload = useCallback(async () => {
    if (!update || busy.current) return;
    if (manualInstall) {
      await openReleasePage();
      return;
    }
    if (phase === "downloaded") {
      setInstallPromptOpen(true);
      return;
    }

    busy.current = true;
    setProgress(null);
    setPhase("downloading");
    let contentLength = 0;
    let downloaded = 0;

    try {
      await update.download((message) => {
        if (message.event === "Started") {
          contentLength = message.data.contentLength ?? 0;
        } else if (message.event === "Progress") {
          downloaded += message.data.chunkLength;
          const pct = computeDownloadPercent(downloaded, contentLength);
          if (pct !== null) setProgress(pct);
        } else if (message.event === "Finished") {
          setProgress(100);
        }
      });
      setPhase("downloaded");
      setInstallPromptOpen(true);
    } catch (error) {
      console.warn("QuotoAI update download failed", error);
      setPhase("downloadFailed");
      setInstallPromptOpen(true);
    } finally {
      busy.current = false;
    }
  }, [update, manualInstall, openReleasePage, phase]);

  const confirmInstall = useCallback(async () => {
    if (!update || manualInstall || busy.current) return;
    busy.current = true;
    setPhase("installing");
    try {
      // On Windows NSIS, install() exits the current process, runs the installer,
      // and automatically launches the updated client when restartAfterInstall is true.
      await update.install({ restartAfterInstall: true });
      // On macOS / Linux, install() resolves after replacing the bundle; relaunch immediately.
      setPhase("restarting");
      try {
        await relaunch();
      } catch (error) {
        console.warn("QuotoAI could not restart after install", error);
        setPhase("restartFailed");
      }
    } catch (error) {
      console.warn("QuotoAI update installation failed", error);
      setPhase("installFailed");
    } finally {
      busy.current = false;
    }
  }, [update, manualInstall]);

  const restart = useCallback(async () => {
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
  }, []);

  const openInstallPrompt = useCallback(() => {
    if (update) setInstallPromptOpen(true);
  }, [update]);

  const closeInstallPrompt = useCallback(() => {
    if (busy.current) return;
    setInstallPromptOpen(false);
  }, []);

  const ignoreVersion = useCallback(() => {
    if (!update || busy.current) return;
    setInstallPromptOpen(false);
    onDismissVersion?.(update.version);
  }, [update, onDismissVersion]);

  const startDownloadFromDialog = useCallback(() => {
    setInstallPromptOpen(false);
    void startDownload();
  }, [startDownload]);

  const triggerHeaderAction = useCallback(() => {
    if (!update) {
      void checkForUpdate();
      return;
    }
    setInstallPromptOpen(true);
  }, [update, checkForUpdate]);

  const triggerPrimaryAction = useCallback(() => {
    if (!update) {
      void checkForUpdate();
      return;
    }
    if (manualInstall) {
      void openReleasePage();
      return;
    }
    if (phase === "downloaded") {
      setInstallPromptOpen(true);
      return;
    }
    if (phase === "installFailed" || phase === "restartFailed") {
      setInstallPromptOpen(true);
      return;
    }
    if (phase === "available" || phase === "downloadFailed") {
      void startDownload();
    }
  }, [
    update,
    manualInstall,
    phase,
    checkForUpdate,
    openReleasePage,
    startDownload,
  ]);

  const isIgnored = Boolean(
    update &&
    phase === "available" &&
    dismissedVersion &&
    dismissedVersion === update.version,
  );

  return {
    update,
    manualInstall,
    phase,
    progress,
    checkStatus,
    installPromptOpen,
    isIgnored,
    checkForUpdate,
    startDownload,
    startDownloadFromDialog,
    confirmInstall,
    restart,
    openReleasePage,
    openInstallPrompt,
    closeInstallPrompt,
    ignoreVersion,
    triggerHeaderAction,
    triggerPrimaryAction,
  };
}
