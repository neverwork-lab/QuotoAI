import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import type { AccountRecord } from "../types/account";
import { formatErrorMessage } from "./errorFormatting";
import {
  isRefreshPressureError,
  type QuotaRefreshPreferences,
} from "./quotaRefreshPrefs";

const FOCUS_REFRESH_COOLDOWN_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60 * 1000;

interface Options {
  enabled: boolean;
  accountCount: number;
  canRefresh: () => boolean;
  refreshQuotas: () => Promise<AccountRecord[] | void>;
  reloadAccounts: () => Promise<AccountRecord[]>;
  showToast: (message: string) => void;
  showError: (message: string, title?: string) => void;
  quotaRefresh: QuotaRefreshPreferences;
}

function nextBackoffMs(previous: number): number {
  if (previous <= 0) return 2 * 60 * 1000;
  return Math.min(MAX_BACKOFF_MS, previous * 2);
}

export function useQuotaRefresh({
  enabled,
  accountCount,
  canRefresh,
  refreshQuotas,
  reloadAccounts,
  showToast,
  showError,
  quotaRefresh,
}: Options) {
  const { t } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlightRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const accountsCountRef = useRef(0);
  const backoffUntilRef = useRef(0);
  const backoffStepRef = useRef(0);
  const prefsRef = useRef(quotaRefresh);
  // Let timer and focus handlers read the latest count without restarting polling.
  accountsCountRef.current = accountCount;
  prefsRef.current = quotaRefresh;
  const runQuotaRefresh = useCallback(
    async (opts: { silent: boolean; force: boolean }) => {
      if (!enabled || !canRefresh()) return;
      if (refreshInFlightRef.current) {
        // A manual click can reveal progress of an existing background request.
        if (!opts.silent) setRefreshing(true);
        return;
      }
      const now = Date.now();
      if (!opts.force && now < backoffUntilRef.current) {
        return;
      }
      if (
        !opts.force &&
        now - lastRefreshAtRef.current < FOCUS_REFRESH_COOLDOWN_MS
      ) {
        return;
      }

      refreshInFlightRef.current = true;
      setRefreshing(!opts.silent);
      try {
        const accounts = await refreshQuotas();
        lastRefreshAtRef.current = Date.now();
        const pressure = Array.isArray(accounts)
          ? accounts.some((account) =>
              isRefreshPressureError(account.lastError),
            )
          : false;
        if (pressure) {
          backoffStepRef.current = nextBackoffMs(backoffStepRef.current);
          backoffUntilRef.current = Date.now() + backoffStepRef.current;
        } else {
          backoffStepRef.current = 0;
          backoffUntilRef.current = 0;
        }
        if (!opts.silent) {
          showToast(t("refreshedToast"));
        }
      } catch (err) {
        const message = formatErrorMessage(err);
        if (isRefreshPressureError(message)) {
          backoffStepRef.current = nextBackoffMs(backoffStepRef.current);
          backoffUntilRef.current = Date.now() + backoffStepRef.current;
        }
        if (!opts.silent) {
          showError(message);
        }
      } finally {
        // Failed requests also cool down before focus can trigger another attempt.
        lastRefreshAtRef.current = Date.now();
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
      .then(() => {
        if (cancelled) return;
        void runQuotaRefresh({ silent: true, force: true });
      })
      .catch((err) => {
        if (!cancelled) showError(formatErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, runQuotaRefresh, reloadAccounts, showError]);

  // Poll while visible at the foreground interval; optionally continue slower in background.
  useEffect(() => {
    if (!enabled) return;
    let pollTimer: number | null = null;

    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const activeIntervalMs = () => {
      const prefs = prefsRef.current;
      if (document.hidden) {
        if (!prefs.backgroundEnabled) return null;
        return prefs.backgroundIntervalSec * 1000;
      }
      return prefs.foregroundIntervalSec * 1000;
    };

    const startPolling = () => {
      stopPolling();
      const intervalMs = activeIntervalMs();
      if (intervalMs == null) return;
      pollTimer = window.setInterval(() => {
        if (accountsCountRef.current <= 0) return;
        if (document.hidden && !prefsRef.current.backgroundEnabled) return;
        void runQuotaRefresh({ silent: true, force: false });
      }, intervalMs);
    };

    const onFocusOrVisible = () => {
      startPolling();
      if (document.hidden || !accountsCountRef.current) return;
      void runQuotaRefresh({ silent: true, force: false });
    };

    startPolling();

    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      stopPolling();
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [
    enabled,
    runQuotaRefresh,
    quotaRefresh.foregroundIntervalSec,
    quotaRefresh.backgroundEnabled,
    quotaRefresh.backgroundIntervalSec,
  ]);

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
