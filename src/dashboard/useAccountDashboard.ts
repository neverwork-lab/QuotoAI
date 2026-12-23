import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTranslation } from "react-i18next";
import { useQuotaRefresh } from "./useQuotaRefresh";
import { DEFAULT_BILLING } from "../types/account";
import type { AccountRecord, ProviderKind, QuotaBar } from "../types/account";
import { DEMO_ACCOUNTS } from "../data/demoAccounts";
import * as api from "../services/tauriApi";
import { hasOAuth, isFilterTab, summarizeAccounts } from "./accountSummary";
import type { FilterTab } from "./accountSummary";

const FILTER_STORAGE_KEY = "quotoai.activeFilter.v1";

function readStoredFilter(): FilterTab {
  try {
    const saved = window.localStorage.getItem(FILTER_STORAGE_KEY);
    if (isFilterTab(saved)) return saved;
  } catch {
    // Ignore storage read errors in restricted webviews.
  }
  return "all";
}
import { formatErrorMessage } from "./errorFormatting";
import {
  DEFAULT_QUOTA_REFRESH,
  type QuotaRefreshPreferences,
} from "./quotaRefreshPrefs";

interface DashboardOptions {
  quotaRefresh?: QuotaRefreshPreferences;
}

export interface ErrorNotice {
  title: string;
  message: string;
}

export interface PendingUiAuth {
  provider: ProviderKind;
  mode: "oauth" | "device-code" | "local";
  sessionId?: string;
  userCode?: string;
}

function getDefaultBars(provider: ProviderKind): QuotaBar[] {
  switch (provider) {
    case "antigravity":
      return [
        { labelKey: "agGemini5h", remainingPct: 100 },
        { labelKey: "agGeminiWeekly", remainingPct: 100 },
      ];
    case "cursor":
      return [
        { labelKey: "fastRequests", remainingPct: 100 },
        { labelKey: "monthlyQuota", remainingPct: 100 },
      ];
    case "copilot":
      return [
        { labelKey: "premiumRequests", remainingPct: 100 },
        { labelKey: "chatCompletions", remainingPct: 100 },
      ];
    case "muse":
      return [
        { labelKey: "window5h", remainingPct: 100 },
        { labelKey: "weeklyTokens", remainingPct: 100 },
      ];
    default:
      return [
        { labelKey: "window5h", remainingPct: 100 },
        { labelKey: "windowWeekly", remainingPct: 100 },
      ];
  }
}

export function useAccountDashboard(options: DashboardOptions = {}) {
  const { t } = useTranslation();
  const inTauri = api.isTauriRuntime();
  const isDev = import.meta.env.DEV;
  const quotaRefresh = options.quotaRefresh ?? DEFAULT_QUOTA_REFRESH;

  const [demoMode, setDemoMode] = useState<boolean>(false);
  // Keep simulated edits isolated from snapshots returned by the desktop backend.
  const [realAccounts, setRealAccounts] = useState<AccountRecord[]>([]);
  const [demoAccounts, setDemoAccounts] = useState<AccountRecord[]>([]);
  const simulation = demoMode || !inTauri;
  const accounts = simulation ? demoAccounts : realAccounts;
  const [filter, setFilterState] = useState<FilterTab>(readStoredFilter);
  const setFilter = useCallback((next: FilterTab) => {
    setFilterState(next);
    try {
      window.localStorage.setItem(FILTER_STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors in restricted webviews.
    }
  }, []);
  const [demoRefreshing, setDemoRefreshing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [toast, setToast] = useState<{ msg: string } | null>(null);
  const [errorNotice, setErrorNotice] = useState<ErrorNotice | null>(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [reauthorizingAccount, setReauthorizingAccount] =
    useState<AccountRecord | null>(null);
  const reauthorizingRef = useRef(false);
  const [pendingAuth, setPendingAuth] = useState<PendingUiAuth | null>(null);
  const [editingAccount, setEditingAccount] = useState<AccountRecord | null>(
    null,
  );
  const [deletingAccount, setDeletingAccount] = useState<AccountRecord | null>(
    null,
  );
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(
    null,
  );
  const [launchingProvider, setLaunchingProvider] =
    useState<ProviderKind | null>(null);
  const switchingAccount = useRef(false);
  const launchingClient = useRef(false);
  const canSwitchDesktop = !simulation && /Windows/i.test(navigator.userAgent);
  // Launch/focus works on Windows, macOS, and Linux; account switching stays Windows-only.
  const canLaunchDesktop = !simulation;
  // Invalidate pending add-account UI responses when the dialog closes.
  const addRequest = useRef(0);
  const toastTimer = useRef<number | undefined>(undefined);
  // Apply snapshots and mutations in command order so a slow refresh cannot
  // overwrite a subsequent edit or restore a deleted card.
  const accountRequests = useRef(Promise.resolve());
  const enqueueAccountRequest = useCallback(
    <T>(operation: () => Promise<T>) => {
      const result = accountRequests.current.then(operation);
      // Keep the queue usable after an error while returning it to the caller.
      accountRequests.current = result.then(
        () => {},
        () => {},
      );
      return result;
    },
    [],
  );
  const reloadAccounts = useCallback(
    () =>
      enqueueAccountRequest(async () => {
        const list = await api.loadAccounts();
        setRealAccounts(list);
        return list;
      }),
    [enqueueAccountRequest],
  );

  const showToast = useCallback((msg: string) => {
    window.clearTimeout(toastTimer.current);
    setToast({ msg });
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const showError = useCallback(
    (message: string, title?: string) => {
      setErrorNotice({
        title: title ?? t("errorDialog.title"),
        message,
      });
    },
    [t],
  );

  const dismissError = useCallback(() => setErrorNotice(null), []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  useEffect(() => {
    if (!inTauri || simulation) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<AccountRecord[]>("accounts-updated", (event) => {
      if (!disposed) {
        setRealAccounts(event.payload);
      }
    })
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [inTauri, simulation]);

  useEffect(() => {
    if (!inTauri || simulation) return;
    let disposed = false;
    const listener = listen("antigravity-login-changed", () => {
      if (!disposed) showToast(t("antigravitySwitch.changed"));
    }).catch(() => undefined);
    return () => {
      disposed = true;
      void listener.then((cleanup) => cleanup?.());
    };
  }, [inTauri, simulation, showToast, t]);

  const refreshQuotas = useCallback(
    () =>
      enqueueAccountRequest(async () => {
        if (reauthorizingRef.current) return;
        const next = await api.refreshAllQuotas();
        setRealAccounts(next);
        return next;
      }),
    [enqueueAccountRequest],
  );
  const { refreshing, runQuotaRefresh } = useQuotaRefresh({
    enabled: !simulation,
    accountCount: realAccounts.length,
    canRefresh: useCallback(() => !reauthorizingRef.current, []),
    refreshQuotas,
    reloadAccounts,
    showToast,
    showError,
    quotaRefresh,
  });

  // Wait for each request before scheduling the next poll. Cleanup also
  // invalidates a response that arrives after the session changes.
  useEffect(() => {
    const sessionId = pendingAuth?.sessionId;
    if (!sessionId) return;

    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const session = await api.pollOAuthLogin(sessionId);
        if (!active) return;
        if (session.status === "pending") {
          timer = window.setTimeout(poll, 1500);
          return;
        }
        if (session.status === "completed" && session.account) {
          const account = session.account;
          if (reauthorizingAccount) {
            await enqueueAccountRequest(async () => {
              if (!active) return;
              setRealAccounts((previous) =>
                previous.map((saved) =>
                  saved.id === account.id ? account : saved,
                ),
              );
            });
          } else {
            await reloadAccounts();
          }
          if (!active) return;
          setPendingAuth(null);
          setShowAddModal(false);
          setReauthorizingAccount(null);
          reauthorizingRef.current = false;
          if (account.provider === "antigravity" && account.stale) {
            showError(
              t("antigravityQuotaNotLoaded", {
                name: account.name,
                error: account.lastError,
              }),
            );
          } else {
            showToast(
              t(reauthorizingAccount ? "signedInAgainToast" : "addedToast", {
                name: account.name,
              }),
            );
          }
        } else {
          setPendingAuth(null);
          setReauthorizingAccount(null);
          reauthorizingRef.current = false;
          if (session.error) showError(formatErrorMessage(session.error));
        }
      } catch (err) {
        if (!active) return;
        setPendingAuth(null);
        setReauthorizingAccount(null);
        reauthorizingRef.current = false;
        showError(formatErrorMessage(err));
      }
    };
    timer = window.setTimeout(poll, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    pendingAuth?.sessionId,
    reauthorizingAccount,
    enqueueAccountRequest,
    reloadAccounts,
    showToast,
    showError,
    t,
  ]);

  const { stats, providerCounts, visibleProviders } = useMemo(
    () => summarizeAccounts(accounts, filter),
    [accounts, filter],
  );

  const cancelAuth = () => {
    addRequest.current += 1;
    setPendingAuth(null);
    if (pendingAuth?.sessionId) {
      void api.cancelOAuthLogin(pendingAuth.sessionId).catch((err) => {
        showError(formatErrorMessage(err));
      });
    }
  };

  const closeAdd = () => {
    cancelAuth();
    setShowAddModal(false);
  };

  const openAdd = () => setShowAddModal(true);

  const closeReauthorization = () => {
    cancelAuth();
    setReauthorizingAccount(null);
    reauthorizingRef.current = false;
  };

  const toggleDemoMode = () => {
    closeAdd();
    setReauthorizingAccount(null);
    reauthorizingRef.current = false;
    setEditingAccount(null);
    setDeletingAccount(null);
    setErrorNotice(null);
    setDemoAccounts(demoMode ? [] : DEMO_ACCOUNTS);
    setDemoMode(!demoMode);
  };

  const handleRefresh = async () => {
    if (demoMode || !inTauri) {
      if (demoRefreshing) return;
      setDemoRefreshing(true);
      window.setTimeout(() => {
        setDemoRefreshing(false);
        showToast(t("refreshedToast"));
      }, 450);
      return;
    }

    await runQuotaRefresh({ silent: false, force: true });
  };

  const handleStartOAuth = async (
    provider: ProviderKind,
    mode: PendingUiAuth["mode"],
    expectedAccountId?: string,
  ) => {
    if (demoMode || !inTauri) {
      setPendingAuth({
        provider,
        mode,
        userCode: mode === "device-code" ? "GHCP-7X92" : undefined,
      });
      return;
    }

    if (adding) return;
    setAdding(true);
    const request = ++addRequest.current;
    try {
      const session =
        mode === "local" && expectedAccountId
          ? await api.startLocalReauthorization(expectedAccountId)
          : await api.startOAuthLogin(
              provider,
              mode === "local" ? undefined : mode,
              expectedAccountId,
            );
      if (request !== addRequest.current) {
        // The dialog may have closed before the backend returned a session ID.
        await api.cancelOAuthLogin(session.sessionId);
        return;
      }
      setPendingAuth({
        provider,
        mode: session.mode,
        sessionId: session.sessionId,
        userCode: session.userCode,
      });
    } catch (err) {
      if (request === addRequest.current) {
        if (expectedAccountId) {
          setReauthorizingAccount(null);
          reauthorizingRef.current = false;
        }
        showError(formatErrorMessage(err));
      }
    } finally {
      setAdding(false);
    }
  };

  const handleScanLocal = async () => {
    if (!inTauri || demoMode || scanning) return;
    setScanning(true);
    try {
      const count = await enqueueAccountRequest(async () => {
        const result = await api.scanLocalAccounts();
        setRealAccounts(result.accounts);
        return result.discoveredCount;
      });
      if (count > 0) {
        showToast(t("scanLocalFound", { count }));
      } else {
        showToast(t("scanLocalNone"));
      }
    } catch (err) {
      showError(formatErrorMessage(err));
    } finally {
      setScanning(false);
    }
  };

  const handleImportLocal = async (provider: ProviderKind) => {
    if (demoMode || !inTauri) {
      completeSimulatedAuth(provider);
      return;
    }

    if (adding) return;
    setAdding(true);
    const request = ++addRequest.current;
    try {
      const account = await enqueueAccountRequest(async () => {
        const imported = await api.importLocalAccount(provider);
        setRealAccounts(await api.loadAccounts());
        return imported;
      });
      if (request !== addRequest.current) return;
      setShowAddModal(false);
      showToast(t("addedToast", { name: account.name }));
    } catch (err) {
      if (request === addRequest.current) showError(formatErrorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const openAntigravitySignInHelp = async () => {
    try {
      await openUrl("https://antigravity.google/docs/install/");
    } catch (err) {
      showError(formatErrorMessage(err));
    }
  };

  const handleReauthorize = (account: AccountRecord) => {
    if (adding || reauthorizingRef.current) return;
    if (simulation) {
      setDemoAccounts((previous) =>
        previous.map((entry) =>
          entry.id === account.id
            ? {
                ...entry,
                authExpired: false,
                stale: false,
                lastError: undefined,
              }
            : entry,
        ),
      );
      showToast(t("signedInAgainToast", { name: account.name }));
      return;
    }

    reauthorizingRef.current = true;
    setReauthorizingAccount(account);
    const mode = hasOAuth(account.provider)
      ? account.provider === "copilot"
        ? "device-code"
        : "oauth"
      : "local";
    void handleStartOAuth(account.provider, mode, account.id);
  };

  const handleSwitchDesktop = async (account: AccountRecord) => {
    if (!canSwitchDesktop || switchingAccount.current) return;
    const switchKey =
      account.provider === "codex"
        ? "codexSwitch"
        : account.provider === "antigravity"
          ? "antigravitySwitch"
          : null;
    if (!switchKey) return;
    // Revoked credentials cannot be activated; open reauthorization instead.
    if (account.authExpired) {
      handleReauthorize(account);
      return;
    }
    switchingAccount.current = true;
    setSwitchingAccountId(account.id);
    let switched = false;
    let reauthorizeTarget: AccountRecord | null = null;
    try {
      const switchDesktop = async () => {
        const { accounts, status } =
          account.provider === "codex"
            ? await api.switchCodexAccount(account.id)
            : await api.switchAntigravityAccount(account.id);
        setRealAccounts(accounts);
        switched = status === "switched";
        if (account.provider === "codex" && status === "reauthorize") {
          reauthorizeTarget =
            accounts.find((entry) => entry.id === account.id) ?? account;
          showToast(t(`${switchKey}.${status}`, { name: account.name }));
        } else if (status === "switched") {
          showToast(t(`${switchKey}.switched`, { name: account.name }));
        } else {
          showError(
            status === "desktopLoginRequired"
              ? t("antigravitySwitch.desktopLoginRequired")
              : t(`${switchKey}.${status}`, { name: account.name }),
            t("errorDialog.switchTitle"),
          );
        }
      };
      // Reach the shared switch guard immediately, even during a queued refresh.
      if (account.provider === "antigravity") await switchDesktop();
      else await enqueueAccountRequest(switchDesktop);
    } catch (error) {
      showError(formatErrorMessage(error), t("errorDialog.switchTitle"));
      void reloadAccounts().catch(() => {});
    } finally {
      switchingAccount.current = false;
      setSwitchingAccountId(null);
    }
    if (reauthorizeTarget) {
      handleReauthorize(reauthorizeTarget);
      return;
    }
    if (switched) void runQuotaRefresh({ silent: true, force: true });
  };

  const handleLaunchDesktop = async (account: AccountRecord) => {
    if (
      !canLaunchDesktop ||
      launchingClient.current ||
      !api.supportsDesktopLaunch(account.provider)
    ) {
      return;
    }
    launchingClient.current = true;
    setLaunchingProvider(account.provider);
    try {
      const status = await api.openDesktopClient(account.provider);
      const providerName = t(`tab_${account.provider}`);
      showToast(
        t(
          status === "focused"
            ? "desktopClient.focused"
            : "desktopClient.launched",
          { provider: providerName },
        ),
      );
    } catch (error) {
      showError(formatErrorMessage(error), t("desktopClient.failedTitle"));
    } finally {
      launchingClient.current = false;
      setLaunchingProvider(null);
    }
  };

  const completeSimulatedAuth = (provider: ProviderKind) => {
    const nextIndex = providerCounts[provider] + 1;
    const padded = String(nextIndex).padStart(2, "0");
    const defaults = DEFAULT_BILLING[provider];
    const labelPrefix = t(`tab_${provider}`);
    const created: AccountRecord = {
      id: `${provider}-${Date.now()}`,
      provider,
      name: `${labelPrefix} 账号 ${padded}`,
      email: `${provider}.${padded}@example.com`,
      plan: defaults.plan,
      billing: {
        currency: "USD",
        amount: defaults.amount,
        cycle: "monthly",
      },
      renewalDate: "2027-01-30",
      isCurrent: providerCounts[provider] === 0,
      bars: getDefaultBars(provider),
      resetTimeLabel: "",
      stale: false,
    };
    setDemoAccounts((prev) => [...prev, created]);
    setPendingAuth(null);
    setShowAddModal(false);
    showToast(t("addedToast", { name: created.name }));
  };

  const handleSaveEdit = async () => {
    if (!editingAccount || saving) return;
    if (demoMode || !inTauri) {
      setDemoAccounts((prev) =>
        prev.map((acc) =>
          acc.id === editingAccount.id ? editingAccount : acc,
        ),
      );
      showToast(t("savedToast", { name: editingAccount.name }));
      setEditingAccount(null);
      return;
    }

    setSaving(true);
    try {
      const saved = await enqueueAccountRequest(async () => {
        const account = await api.updateAccountMeta({
          id: editingAccount.id,
          name: editingAccount.name,
          email: editingAccount.email,
          plan: editingAccount.plan,
          billing: editingAccount.billing,
          renewalDate: editingAccount.renewalDate,
        });
        setRealAccounts((previous) =>
          previous.map((a) => (a.id === account.id ? account : a)),
        );
        return account;
      });
      showToast(t("savedToast", { name: saved.name }));
      setEditingAccount(null);
    } catch (err) {
      showError(formatErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingAccount || deleting) return;
    const removed = deletingAccount;
    setDeleting(true);
    try {
      if (simulation) {
        setDemoAccounts((previous) =>
          previous.filter((account) => account.id !== removed.id),
        );
      } else {
        await enqueueAccountRequest(async () => {
          await api.deleteAccount(removed.id);
          setRealAccounts((previous) =>
            previous.filter((account) => account.id !== removed.id),
          );
        });
      }
      setDeletingAccount(null);
      showToast(t("deletedToast", { name: removed.name }));
    } catch (err) {
      showError(formatErrorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  return {
    inTauri,
    isDev,
    demoMode,
    accounts,
    filter,
    setFilter,
    refreshing: simulation ? demoRefreshing : refreshing,
    scanning,
    toast,
    showToast,
    errorNotice,
    dismissError,
    showAddModal,
    reauthorizingAccount,
    closeReauthorization,
    pendingAuth,
    editingAccount,
    setEditingAccount,
    deletingAccount,
    setDeletingAccount,
    stats,
    providerCounts,
    visibleProviders,
    toggleDemoMode,
    openAdd,
    closeAdd,
    cancelAuth,
    handleRefresh,
    handleStartOAuth,
    handleScanLocal,
    handleImportLocal,
    handleReauthorize,
    canSwitchDesktop,
    canLaunchDesktop,
    switchingAccountId,
    launchingProvider,
    handleSwitchDesktop,
    handleLaunchDesktop,
    openAntigravitySignInHelp,
    completeSimulatedAuth,
    handleSaveEdit,
    handleConfirmDelete,
    adding,
    saving,
    deleting,
  };
}
