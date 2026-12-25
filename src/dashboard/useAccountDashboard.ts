import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTranslation } from "react-i18next";
import { useQuotaRefresh } from "./useQuotaRefresh";
import type { AccountRecord, ProviderKind } from "../types/account";
import { DEMO_ACCOUNTS } from "../data/demoAccounts";
import * as api from "../services/tauriApi";
import { summarizeAccounts } from "./accountSummary";
import type { FilterTab } from "./accountSummary";
import {
  buildSimulatedAccount,
  readStoredFilter,
  resolveReauthorizeMode,
  resolveSwitchI18nKey,
  writeStoredFilter,
  type ErrorNotice,
  type PendingUiAuth,
} from "./accountDashboardHelpers";
import { formatErrorMessage } from "./errorFormatting";
import {
  DEFAULT_QUOTA_REFRESH,
  type QuotaRefreshPreferences,
} from "./quotaRefreshPrefs";
import { useOAuthPolling } from "./useOAuthPolling";

export type { ErrorNotice, PendingUiAuth };

interface DashboardOptions {
  quotaRefresh?: QuotaRefreshPreferences;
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
    writeStoredFilter(next);
  }, []);
  const [demoRefreshing, setDemoRefreshing] = useState(false);
  const [refreshingAccountIds, setRefreshingAccountIds] = useState<string[]>(
    [],
  );
  const singleRefreshAtRef = useRef<Map<string, number>>(new Map());
  const singleRefreshInFlightRef = useRef<Set<string>>(new Set());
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

  useOAuthPolling({
    pendingAuth,
    reauthorizingAccount,
    reauthorizingRef,
    enqueueAccountRequest,
    reloadAccounts,
    setRealAccounts,
    setPendingAuth,
    setShowAddModal,
    setReauthorizingAccount,
    showToast,
    showError,
  });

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

  const handleRefreshAccount = useCallback(
    async (account: AccountRecord) => {
      const id = account.id;
      const now = Date.now();
      const last = singleRefreshAtRef.current.get(id) ?? 0;
      if (singleRefreshInFlightRef.current.has(id) || now - last < 3_000) {
        return;
      }
      singleRefreshAtRef.current.set(id, now);
      singleRefreshInFlightRef.current.add(id);
      setRefreshingAccountIds((prev) =>
        prev.includes(id) ? prev : [...prev, id],
      );

      if (simulation) {
        window.setTimeout(() => {
          singleRefreshInFlightRef.current.delete(id);
          setRefreshingAccountIds((prev) => prev.filter((item) => item !== id));
          showToast(t("refreshedToast"));
        }, 350);
        return;
      }

      try {
        await enqueueAccountRequest(async () => {
          if (reauthorizingRef.current) return;
          const next = await api.refreshSingleAccountQuota(id);
          setRealAccounts(next);
        });
      } catch (err) {
        showError(formatErrorMessage(err));
      } finally {
        singleRefreshInFlightRef.current.delete(id);
        setRefreshingAccountIds((prev) => prev.filter((item) => item !== id));
      }
    },
    [enqueueAccountRequest, showError, showToast, simulation, t],
  );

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
    void handleStartOAuth(
      account.provider,
      resolveReauthorizeMode(account.provider),
      account.id,
    );
  };

  const handleSwitchDesktop = async (account: AccountRecord) => {
    if (!canSwitchDesktop || switchingAccount.current) return;
    const switchKey = resolveSwitchI18nKey(account.provider);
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
    const created = buildSimulatedAccount(
      provider,
      providerCounts[provider],
      t(`tab_${provider}`),
    );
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
    handleRefreshAccount,
    refreshingAccountIds,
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
