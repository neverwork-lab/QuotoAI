import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import type { AccountRecord } from "../types/account";
import { formatErrorMessage } from "./errorFormatting";

const FOCUS_REFRESH_COOLDOWN_MS = 30_000;
const VISIBLE_POLL_INTERVAL_MS = 3 * 60 * 1000;

interface Options {
  accountCount: number;
  enabled: boolean;
  canRefresh: () => boolean;
  refreshQuotas: () => Promise<void>;
  reloadAccounts: () => Promise<AccountRecord[]>;
  showToast: (message: string) => void;
  showError: (message: string, title?: string) => void;
}

export function useQuotaRefresh({
  accountCount,
  enabled,
  canRefresh,
  refreshQuotas,
  reloadAccounts,
  showToast,
  showError,
}: Options) {
  const { t } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlightRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const accountsCountRef = useRef(0);
  // Let timer and focus handlers read the latest count without restarting polling.
  accountsCountRef.current = accountCount;

  const runQuotaRefresh = useCallback(
    async (opts: { silent: boolean; force: boolean }) => {
      if (!enabled || !canRefresh()) return;
      if (refreshInFlightRef.current) return;
      const now = Date.now();
      if (
        !opts.force &&
        now - lastRefreshAtRef.current < FOCUS_REFRESH_COOLDOWN_MS
      ) {
        return;
      }

      refreshInFlightRef.current = true;
      setRefreshing(true);
      try {
        await refreshQuotas();
        lastRefreshAtRef.current = Date.now();
        if (!opts.silent) {
          showToast(t("refreshedToast"));
        }
      } catch (err) {
        if (!opts.silent) {
          showError(formatErrorMessage(err));
        }
      } finally {
        refreshInFlightRef.current = false;
        setRefreshing(false);
      }
    },
    [enabled, canRefresh, t, showToast, showError, refreshQuotas],
  );

  // Let the backend discover local sessions on first launch, then refresh their quotas.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    reloadAccounts()
      .then((list) => {
        if (cancelled) return;
        if (list.length > 0) {
          void runQuotaRefresh({ silent: true, force: true });
        }
      })
      .catch((err) => {
        if (!cancelled) showError(formatErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, runQuotaRefresh, reloadAccounts, showError]);

  // Refresh on focus or visibility changes and poll only while the window is visible.
  useEffect(() => {
    if (!enabled) return;
    let pollTimer: number | null = null;

    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPolling = () => {
      if (pollTimer !== null || document.hidden) return;
      pollTimer = window.setInterval(() => {
        if (!document.hidden && accountsCountRef.current > 0) {
          void runQuotaRefresh({ silent: true, force: false });
        }
      }, VISIBLE_POLL_INTERVAL_MS);
    };

    const onFocusOrVisible = () => {
      if (document.hidden) {
        stopPolling();
        return;
      }
      startPolling();
      if (!accountsCountRef.current) return;
      void runQuotaRefresh({ silent: true, force: false });
    };

    if (!document.hidden) {
      startPolling();
    }

    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      stopPolling();
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [enabled, runQuotaRefresh]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen("tray-refresh-requested", () => {
      if (!disposed) void runQuotaRefresh({ silent: false, force: true });
    })
      .then((cleanup) => {
        // Registration can finish after the effect has already been cleaned up.
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch((err) => {
        if (!disposed) showError(formatErrorMessage(err));
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled, runQuotaRefresh, showError]);

  return { refreshing, runQuotaRefresh };
}
