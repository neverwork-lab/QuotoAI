import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Code2,
  Cpu,
  ExternalLink,
  FolderInput,
  GitBranch,
  Globe,
  Loader2,
  LogIn,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  TerminalSquare,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  AccountRecord,
  BillingCycle,
  CURRENCY_SYMBOLS,
  CurrencyCode,
  DEFAULT_BILLING,
  OAuthPendingSession,
  PLAN_OPTIONS,
  PROVIDER_CURRENCIES,
  PROVIDER_ORDER,
  PROVIDER_THEMES,
  ProviderKind,
  QuotaBar,
} from "./types/account";
import { DEMO_ACCOUNTS } from "./data/demoAccounts";
import * as api from "./services/tauriApi";
import "./App.css";

type FilterTab = "all" | ProviderKind;

const FOCUS_REFRESH_COOLDOWN_MS = 30_000;
const VISIBLE_POLL_INTERVAL_MS = 3 * 60 * 1000;

interface PendingUiAuth {
  provider: ProviderKind;
  mode: "oauth" | "device-code";
  sessionId?: string;
  userCode?: string;
  authUrl?: string;
}

function getBarTone(pct: number): "high" | "mid" | "zero" {
  if (pct <= 0) return "zero";
  if (pct <= 50) return "mid";
  return "high";
}

/** Providers with a real in-app login flow; the rest import the official client's active session. */
function hasOAuth(provider: ProviderKind): boolean {
  return provider === "codex" || provider === "copilot";
}

/** Providers whose credentials we can safely swap in-app (verified against the official client's format). */
function canSwitchInApp(provider: ProviderKind): boolean {
  return provider === "codex";
}

function isFreePlan(plan: string): boolean {
  const lower = plan.trim().toLowerCase();
  return lower === "free" || lower === "free trial" || lower === "hobby" || lower === "trial";
}

function isAccountAvailable(acc: AccountRecord): boolean {
  return (acc.bars[0]?.remainingPct ?? 100) > 0;
}

function ProviderIcon({ provider, size = 15 }: { provider: ProviderKind; size?: number }) {
  switch (provider) {
    case "codex":
      return <TerminalSquare size={size} />;
    case "antigravity":
      return <Sparkles size={size} />;
    case "claude":
      return <Bot size={size} />;
    case "cursor":
      return <Code2 size={size} />;
    case "copilot":
      return <GitBranch size={size} />;
    case "muse":
      return <Cpu size={size} />;
  }
}

function getDefaultBars(provider: ProviderKind): QuotaBar[] {
  switch (provider) {
    case "antigravity":
      return [
        { labelKey: "geminiPro", remainingPct: 100 },
        { labelKey: "geminiFlash", remainingPct: 100 },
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

export function App() {
  const { t, i18n } = useTranslation();
  const inTauri = api.isTauriRuntime();
  const isDev = import.meta.env.DEV;

  const [demoMode, setDemoMode] = useState<boolean>(false);
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [filter, setFilter] = useState<FilterTab>("all");
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [pendingAuth, setPendingAuth] = useState<PendingUiAuth | null>(null);
  const [editingAccount, setEditingAccount] = useState<AccountRecord | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<AccountRecord | null>(null);
  const [restartPrompt, setRestartPrompt] = useState<{ provider: ProviderKind; name: string } | null>(null);
  const [restarting, setRestarting] = useState(false);

  const refreshInFlightRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const accountsCountRef = useRef(0);
  accountsCountRef.current = accounts.length;

  const showToast = (msg: string, isError = false) => {
    setToast({ msg, isError });
    window.setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, 3200);
  };

  const runQuotaRefresh = useCallback(
    async (opts: { silent: boolean; force: boolean }) => {
      if (!inTauri || demoMode) return;
      if (refreshInFlightRef.current) return;
      const now = Date.now();
      if (!opts.force && now - lastRefreshAtRef.current < FOCUS_REFRESH_COOLDOWN_MS) {
        return;
      }

      refreshInFlightRef.current = true;
      setRefreshing(true);
      try {
        const updated = await api.refreshAllQuotas();
        lastRefreshAtRef.current = Date.now();
        setAccounts(updated);
        if (!opts.silent) {
          showToast(t("refreshedToast"));
        }
      } catch (err) {
        if (!opts.silent) {
          showToast(t("errorPrefix", { msg: String(err) }), true);
        }
      } finally {
        refreshInFlightRef.current = false;
        setRefreshing(false);
      }
    },
    [inTauri, demoMode, t],
  );

  // Load real accounts from encrypted Rust vault on mount (auto-discovers local clients on first launch)
  useEffect(() => {
    if (!inTauri || demoMode) return;
    let cancelled = false;
    api
      .loadAccounts()
      .then((list) => {
        if (cancelled) return;
        setAccounts(list);
        if (list.length > 0) {
          void runQuotaRefresh({ silent: true, force: true });
        }
      })
      .catch((err) => showToast(t("errorPrefix", { msg: String(err) }), true));
    return () => {
      cancelled = true;
    };
  }, [inTauri, demoMode, runQuotaRefresh]);

  // Auto-refresh on window focus / visibility restore (30s cooldown) + 3-min polling only while visible
  useEffect(() => {
    if (!inTauri || demoMode) return;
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
  }, [inTauri, demoMode, runQuotaRefresh]);

  // Listen for tray "Refresh All Quotas" event
  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    listen("tray-refresh-requested", () => {
      handleRefresh();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [inTauri, demoMode]);

  // Poll real OAuth session when pending in Tauri
  useEffect(() => {
    if (!inTauri || demoMode || !pendingAuth?.sessionId) return;
    const sessionId = pendingAuth.sessionId;
    const timer = window.setInterval(async () => {
      try {
        const res: OAuthPendingSession = await api.pollOAuthLogin(sessionId);
        if (res.status === "completed" && res.account) {
          window.clearInterval(timer);
          setAccounts((prev) => {
            const exists = prev.some((a) => a.id === res.account!.id);
            return exists
              ? prev.map((a) => (a.id === res.account!.id ? res.account! : a))
              : [...prev, res.account!];
          });
          setPendingAuth(null);
          setShowAddModal(false);
          showToast(t("addedToast", { name: res.account.name }));
        } else if (res.status === "failed" || res.status === "cancelled") {
          window.clearInterval(timer);
          setPendingAuth(null);
          if (res.error) {
            showToast(t("errorPrefix", { msg: res.error }), true);
          }
        }
      } catch {
        window.clearInterval(timer);
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [inTauri, demoMode, pendingAuth?.sessionId]);

  const stats = useMemo(() => {
    const total = accounts.length;
    const available = accounts.filter(isAccountAvailable).length;
    const monthlyUsd = accounts.reduce((sum, acc) => {
      if (isFreePlan(acc.plan) || acc.billing.currency !== "USD") return sum;
      if (acc.billing.cycle === "monthly") return sum + acc.billing.amount;
      if (acc.billing.cycle === "quarterly") return sum + acc.billing.amount / 3;
      if (acc.billing.cycle === "yearly") return sum + acc.billing.amount / 12;
      return sum;
    }, 0);
    return {
      total,
      available,
      exhausted: total - available,
      monthlyUsd: monthlyUsd.toFixed(2),
    };
  }, [accounts]);

  const providerCounts = useMemo(() => {
    const counts: Record<ProviderKind, number> = {
      codex: 0,
      antigravity: 0,
      claude: 0,
      cursor: 0,
      copilot: 0,
      muse: 0,
    };
    for (const acc of accounts) counts[acc.provider] += 1;
    return counts;
  }, [accounts]);

  const visibleProviders = useMemo(() => {
    if (filter !== "all") return [filter];
    return PROVIDER_ORDER.filter((p) => providerCounts[p] > 0);
  }, [filter, providerCounts]);

  const recommendation = useMemo(() => {
    const scope =
      filter === "all" ? accounts : accounts.filter((a) => a.provider === filter);
    const exhaustedCurrent = scope.find(
      (a) => a.isCurrent && (a.bars[0]?.remainingPct ?? 100) === 0,
    );
    if (!exhaustedCurrent || !canSwitchInApp(exhaustedCurrent.provider)) return null;

    const candidates = accounts
      .filter(
        (a) =>
          a.provider === exhaustedCurrent.provider &&
          !a.isCurrent &&
          (a.bars[0]?.remainingPct ?? 0) > 0,
      )
      .sort((a, b) => (b.bars[0]?.remainingPct ?? 0) - (a.bars[0]?.remainingPct ?? 0));

    if (candidates.length === 0) return null;
    return {
      current: exhaustedCurrent,
      target: candidates[0],
    };
  }, [accounts, filter]);

  const toggleDemoMode = () => {
    const next = !demoMode;
    setDemoMode(next);
    if (next) {
      setAccounts(DEMO_ACCOUNTS);
    } else if (inTauri) {
      api
        .loadAccounts()
        .then(setAccounts)
        .catch((err) => showToast(t("errorPrefix", { msg: String(err) }), true));
    } else {
      setAccounts([]);
    }
  };

  const handleConfirmRestart = async () => {
    if (!restartPrompt) return;
    setRestarting(true);
    try {
      await api.restartProviderClient(restartPrompt.provider);
      showToast(t("restartedToast"));
    } catch (err) {
      showToast(t("errorPrefix", { msg: String(err) }), true);
    } finally {
      setRestarting(false);
      setRestartPrompt(null);
    }
  };

  const handleSwitch = async (target: AccountRecord) => {
    if (switchingId || target.isCurrent || !canSwitchInApp(target.provider)) return;
    setSwitchingId(target.id);

    if (demoMode || !inTauri) {
      window.setTimeout(() => {
        setAccounts((prev) =>
          prev.map((acc) => {
            if (acc.provider !== target.provider) return acc;
            return { ...acc, isCurrent: acc.id === target.id };
          }),
        );
        setSwitchingId(null);
        showToast(t("switchSuccess", { name: target.name }));
      }, 400);
      return;
    }

    try {
      const res = await api.switchAccount(target.id);
      if (res.clientRunning) setRestartPrompt({ provider: target.provider, name: target.name });
      setAccounts((prev) =>
        prev.map((acc) => {
          if (acc.provider !== target.provider) return acc;
          return { ...acc, isCurrent: acc.id === target.id };
        }),
      );
      showToast(t("switchSuccess", { name: target.name }));
    } catch (err) {
      showToast(t("errorPrefix", { msg: String(err) }), true);
    } finally {
      setSwitchingId(null);
    }
  };

  const handleRefresh = async () => {
    if (demoMode || !inTauri) {
      if (refreshing) return;
      setRefreshing(true);
      window.setTimeout(() => {
        setRefreshing(false);
        showToast(t("refreshedToast"));
      }, 450);
      return;
    }

    await runQuotaRefresh({ silent: false, force: true });
  };

  const toggleLanguage = () => {
    const next = i18n.language === "zh-CN" ? "en" : "zh-CN";
    i18n.changeLanguage(next);
  };

  const handleStartOAuth = async (
    provider: ProviderKind,
    mode: "oauth" | "device-code",
  ) => {
    if (demoMode || !inTauri) {
      setPendingAuth({
        provider,
        mode,
        userCode: mode === "device-code" ? "GHCP-7X92" : undefined,
      });
      return;
    }

    try {
      const session = await api.startOAuthLogin(provider, mode);
      setPendingAuth({
        provider,
        mode: session.mode,
        sessionId: session.sessionId,
        userCode: session.userCode,
        authUrl: session.authUrl,
      });
    } catch (err) {
      showToast(t("errorPrefix", { msg: String(err) }), true);
    }
  };

  const handleScanLocal = async () => {
    if (!inTauri || demoMode || scanning) return;
    setScanning(true);
    try {
      const updated = await api.scanLocalAccounts();
      setAccounts(updated);
      if (updated.length > 0) {
        showToast(t("scanLocalFound", { count: updated.length }));
      } else {
        showToast(t("scanLocalNone"));
      }
    } catch (err) {
      showToast(t("errorPrefix", { msg: String(err) }), true);
    } finally {
      setScanning(false);
    }
  };

  const handleImportLocal = async (provider: ProviderKind) => {
    if (demoMode || !inTauri) {
      completeSimulatedAuth(provider);
      return;
    }

    try {
      const acc = await api.importLocalAccount(provider);
      setAccounts((prev) => {
        const others = prev.map((a) =>
          a.provider === provider ? { ...a, isCurrent: a.id === acc.id } : a,
        );
        return others.some((a) => a.id === acc.id)
          ? others.map((a) => (a.id === acc.id ? acc : a))
          : [...others, acc];
      });
      setShowAddModal(false);
      showToast(t("addedToast", { name: acc.name }));
    } catch (err) {
      showToast(t("errorPrefix", { msg: String(err) }), true);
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
    setAccounts((prev) => [...prev, created]);
    setPendingAuth(null);
    setShowAddModal(false);
    showToast(t("addedToast", { name: created.name }));
  };

  const handleSaveEdit = async () => {
    if (!editingAccount) return;
    if (demoMode || !inTauri) {
      setAccounts((prev) =>
        prev.map((acc) => (acc.id === editingAccount.id ? editingAccount : acc)),
      );
      showToast(t("savedToast", { name: editingAccount.name }));
      setEditingAccount(null);
      return;
    }

    try {
      const saved = await api.updateAccountMeta({
        id: editingAccount.id,
        name: editingAccount.name,
        email: editingAccount.email,
        plan: editingAccount.plan,
        billing: editingAccount.billing,
        renewalDate: editingAccount.renewalDate,
      });
      setAccounts((prev) => prev.map((a) => (a.id === saved.id ? saved : a)));
      showToast(t("savedToast", { name: saved.name }));
      setEditingAccount(null);
    } catch (err) {
      showToast(t("errorPrefix", { msg: String(err) }), true);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingAccount) return;
    const removed = deletingAccount;
    if (!demoMode && inTauri) {
      try {
        await api.deleteAccount(removed.id);
      } catch (err) {
        showToast(t("errorPrefix", { msg: String(err) }), true);
        return;
      }
    }
    setAccounts((prev) => prev.filter((acc) => acc.id !== removed.id));
    setDeletingAccount(null);
    showToast(t("deletedToast", { name: removed.name }));
  };

  return (
    <div className="app-shell">
      <header className="header">
        <div className="brand">
          <img
            src="/quotoai.svg"
            alt="QuotoAI"
            width={28}
            height={28}
            style={{ borderRadius: 7, display: "block" }}
          />
          <span className="brand-title">{t("appTitle")}</span>
          {isDev && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: "0.06em",
                padding: "2px 6px",
                borderRadius: 5,
                background: "rgba(245, 158, 11, 0.14)",
                color: "#fbbf24",
                border: "1px solid rgba(245, 158, 11, 0.35)",
              }}
            >
              DEV
            </span>
          )}
        </div>

        <div className="header-actions">
          <button className="icon-btn" onClick={toggleLanguage} title="Switch Language">
            <Globe size={13} />
            {i18n.language === "zh-CN" ? "EN" : "中文"}
          </button>
          <button className="icon-btn" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw size={13} className={refreshing ? "spin" : ""} />
            {t("refreshAll")}
          </button>
          {inTauri && !demoMode && (
            <button
              className="icon-btn"
              onClick={handleScanLocal}
              disabled={scanning}
              title={t("scanLocalBtn")}
            >
              {scanning ? <Loader2 size={13} className="spin" /> : <FolderInput size={13} />}
              {t("scanLocalBtn")}
            </button>
          )}
          <button
            className="primary-cta"
            onClick={() => {
              setPendingAuth(null);
              setShowAddModal(true);
            }}
          >
            <Plus size={14} />
            {t("addAccount")}
          </button>
          {isDev && (
            <button
              className="icon-btn"
              onClick={toggleDemoMode}
              style={
                demoMode
                  ? { borderColor: "rgba(245, 158, 11, 0.45)", color: "#fcd34d" }
                  : undefined
              }
            >
              {demoMode ? t("demoModeOn") : t("demoModeOff")}
            </button>
          )}
        </div>
      </header>

      <div className="main-container">
        <section className="stats-row">
          <div className="stat-item">
            <span className="stat-label">{t("totalAccounts")}</span>
            <span className="stat-value">{stats.total}</span>
          </div>
          <div className="stat-item">
            <span className="stat-label">{t("availableAccounts")}</span>
            <span className="stat-value available">{stats.available}</span>
          </div>
          <div className="stat-item">
            <span className="stat-label">{t("exhaustedAccounts")}</span>
            <span className="stat-value exhausted">{stats.exhausted}</span>
          </div>
          <div className="stat-item">
            <span className="stat-label">{t("monthlySpend")}</span>
            <span className="stat-value">${stats.monthlyUsd}</span>
          </div>
        </section>

        <nav className="tabs-scroll">
          <button
            className={`tab-btn ${filter === "all" ? "active" : ""}`}
            onClick={() => setFilter("all")}
          >
            {t("tabAll")} ({accounts.length})
          </button>
          {PROVIDER_ORDER.map((provider) => {
            const theme = PROVIDER_THEMES[provider];
            return (
              <button
                key={provider}
                className={`tab-btn ${filter === provider ? "active" : ""}`}
                style={
                  filter === provider
                    ? { borderColor: theme.border, background: theme.softBg }
                    : undefined
                }
                onClick={() => setFilter(provider)}
              >
                <span className="brand-dot" style={{ background: theme.accent }} />
                {t(`tab_${provider}`)} ({providerCounts[provider]})
              </button>
            );
          })}
        </nav>

        {recommendation && (
          <div className="recommend-banner">
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Zap size={14} />
              {t("recommendBanner", {
                current: recommendation.current.name,
                target: recommendation.target.name,
                pct: recommendation.target.bars[0]?.remainingPct ?? 0,
              })}
            </span>
            <button
              className="recommend-btn"
              onClick={() => handleSwitch(recommendation.target)}
            >
              {t("quickSwitch")}
            </button>
          </div>
        )}

        {visibleProviders.length === 0 ? (
          <div
            style={{
              border: "1px dashed var(--border-subtle)",
              borderRadius: 14,
              padding: "48px 20px",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 12,
            }}
          >
            <img
              src="/quotoai.svg"
              alt="QuotoAI"
              width={56}
              height={56}
              style={{ borderRadius: 14, marginBottom: 4 }}
            />
            <div style={{ fontSize: 16, fontWeight: 600 }}>{t("emptyTitle")}</div>
            <div style={{ fontSize: 13, color: "var(--text-muted)", maxWidth: 460 }}>
              {isDev ? t("emptyDesc") : t("emptyDescProd")}
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
              <button
                className="primary-cta"
                onClick={() => {
                  setPendingAuth(null);
                  setShowAddModal(true);
                }}
              >
                <Plus size={14} />
                {t("addAccount")}
              </button>
              {inTauri && (
                <button className="icon-btn" onClick={handleScanLocal} disabled={scanning}>
                  {scanning ? <Loader2 size={14} className="spin" /> : <FolderInput size={14} />}
                  {t("scanLocalBtn")}
                </button>
              )}
              {isDev && (
                <button className="icon-btn" onClick={toggleDemoMode}>
                  {t("enableDemoBtn")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="groups-flow-grid">
            {visibleProviders.map((provider) => {
              const theme = PROVIDER_THEMES[provider];
              const groupAccounts = accounts.filter((a) => a.provider === provider);
              const count = groupAccounts.length;
              const spanClass =
                filter !== "all" || count >= 4
                  ? "span-full"
                  : count === 3
                    ? "span-3"
                    : count === 2
                      ? "span-2"
                      : "span-1";
              const innerCols = filter !== "all" ? Math.min(4, Math.max(1, count)) : Math.min(4, count);

              return (
                <section
                  key={provider}
                  className={`provider-group-box ${spanClass}`}
                  style={{
                    borderColor: theme.softBg.replace(/[\d.]+\)$/, "0.32)"),
                  }}
                >
                  <div className="group-box-header">
                    <div className="group-box-title">
                      <span style={{ color: theme.badgeText, display: "inline-flex" }}>
                        <ProviderIcon provider={provider} size={13} />
                      </span>
                      <span>{t(`providerTitle_${provider}`)}</span>
                      <span
                        className="group-box-count"
                        style={{ background: theme.softBg, color: theme.badgeText }}
                      >
                        {count}
                      </span>
                    </div>
                  </div>

                  <div
                    className="group-cards-grid"
                    style={{ "--inner-cols": innerCols } as React.CSSProperties}
                  >
                    {groupAccounts.map((acc) => {
                      const resetText = acc.resetTimeLabel || t("unknownReset");

                      return (
                        <article
                          key={acc.id}
                          className={`account-card ${acc.isCurrent ? "is-current" : ""}`}
                          style={
                            acc.isCurrent
                              ? {
                                  background: `linear-gradient(180deg, ${theme.softBg} 0%, #161b24 100%)`,
                                  borderColor: theme.border,
                                }
                              : undefined
                          }
                        >
                          {acc.isCurrent && (
                            <div
                              className="card-accent-stripe"
                              style={{ background: theme.accent }}
                            />
                          )}

                          <div>
                            <div className="card-header">
                              <div className="card-title-group">
                                <div
                                  className="provider-badge"
                                  style={{ background: theme.softBg, color: theme.badgeText }}
                                >
                                  <ProviderIcon provider={acc.provider} size={14} />
                                </div>
                                <div>
                                  <div className="account-name">
                                    <span>{acc.name}</span>
                                  </div>
                                  <div className="account-meta">
                                    {(() => {
                                      const parts: string[] = [];
                                      const free = isFreePlan(acc.plan);
                                      if (acc.plan) parts.push(acc.plan);
                                      if (!free && (acc.billing.amount > 0 || acc.billing.currency !== "NONE")) {
                                        const sym =
                                          acc.billing.currency === "NONE"
                                            ? ""
                                            : acc.billing.currency === "CUSTOM"
                                              ? acc.billing.customCurrencySymbol || "$"
                                              : CURRENCY_SYMBOLS[acc.billing.currency] || "";
                                        const cycleStr =
                                          acc.billing.cycle === "one_time"
                                            ? ` (${t("cycle_one_time")})`
                                            : acc.billing.cycle === "custom"
                                              ? `/${acc.billing.customCycleLabel || "?"}`
                                              : `/${t(`cycle_${acc.billing.cycle}`)}`;
                                        parts.push(`${sym}${acc.billing.amount}${cycleStr}`);
                                      }
                                      if (!free && acc.renewalDate) {
                                        parts.push(t("expiresOn", { date: acc.renewalDate }));
                                      }
                                      return parts.map((text, idx) => (
                                        <span key={idx}>
                                          {idx > 0 ? "· " : ""}
                                          {text}
                                        </span>
                                      ));
                                    })()}
                                  </div>
                                </div>
                              </div>

                              <div className="card-header-actions">
                                <button
                                  className="card-icon-btn"
                                  title={t("editAccount")}
                                  onClick={() => setEditingAccount({ ...acc })}
                                >
                                  <Pencil size={13} />
                                </button>
                                <button
                                  className="card-icon-btn danger"
                                  title={t("deleteAccount")}
                                  onClick={() => setDeletingAccount(acc)}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </div>

                            {acc.bars.map((bar) => {
                              const tone = getBarTone(bar.remainingPct);
                              const barColor =
                                tone === "zero"
                                  ? "var(--red)"
                                  : tone === "mid"
                                    ? "var(--amber)"
                                    : theme.accent;
                              return (
                                <div key={bar.labelKey} className="quota-row">
                                  <div className="quota-label-line">
                                    <span className="quota-name">{t(bar.labelKey)}</span>
                                    <span className={`quota-pct ${tone}`}>
                                      {t("remainingPct", { pct: bar.remainingPct })}
                                    </span>
                                  </div>
                                  <div className="progress-track">
                                    <div
                                      className="progress-fill"
                                      style={{
                                        width: `${bar.remainingPct}%`,
                                        background: barColor,
                                      }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          <div className="card-footer">
                            <div className="reset-line">
                              {t("resetTimeLabel")}
                              {resetText}
                            </div>

                            {acc.isCurrent ? (
                              <span
                                className="active-pill"
                                style={{
                                  background: theme.softBg,
                                  color: theme.badgeText,
                                  border: `1px solid ${theme.border}`,
                                }}
                              >
                                <span
                                  className="active-dot"
                                  style={{ background: theme.accent }}
                                />
                                {t("currentAccount")}
                              </span>
                            ) : (
                              <span
                                className={
                                  canSwitchInApp(acc.provider)
                                    ? "switch-wrap"
                                    : "switch-wrap switch-wrap-unsupported"
                                }
                                data-tooltip={
                                  canSwitchInApp(acc.provider) ? undefined : t("switchUnsupported")
                                }
                              >
                                <button
                                  className={`switch-btn ${
                                    canSwitchInApp(acc.provider) ? "" : "switch-btn-unsupported"
                                  }`}
                                  disabled={switchingId === acc.id || !canSwitchInApp(acc.provider)}
                                  onClick={() => handleSwitch(acc)}
                                >
                                  {switchingId === acc.id ? (
                                    <>
                                      <Loader2 size={12} className="spin" /> {t("switchingBtn")}
                                    </>
                                  ) : (
                                    t("switchBtn")
                                  )}
                                </button>
                              </span>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>

      <footer className="footer-hint">{t("trayHint")}</footer>

      {toast && (
        <div className="toast">
          {toast.isError ? (
            <AlertCircle size={14} color="#ef4444" />
          ) : (
            <CheckCircle2 size={14} color="#10b981" />
          )}
          <span>{toast.msg}</span>
        </div>
      )}

      {/* OAuth Add Account Modal (backdrop click intentionally disabled while authorizing) */}
      {showAddModal && (
        <div className="modal-backdrop">
          <div className="modal-card auth-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">{t("modalTitle")}</div>
              <button
                className="icon-btn"
                onClick={() => {
                  if (pendingAuth?.sessionId && inTauri && !demoMode) {
                    void api.cancelOAuthLogin(pendingAuth.sessionId);
                  }
                  setPendingAuth(null);
                  setShowAddModal(false);
                }}
              >
                <X size={14} />
              </button>
            </div>
            <div className="modal-subtitle">{t("modalSubtitle")}</div>

            {pendingAuth ? (
              <div className="oauth-pending-box">
                <Loader2 size={24} color="#38bdf8" className="spin" />
                <div style={{ fontSize: 13 }}>
                  {pendingAuth.mode === "device-code"
                    ? t("waitingDeviceCode")
                    : t("waitingOAuth")}
                </div>
                {pendingAuth.userCode && (
                  <div className="device-code-pill">{pendingAuth.userCode}</div>
                )}
                <div className="modal-actions">
                  <button
                    className="btn-secondary"
                    onClick={() => {
                      if (pendingAuth.sessionId && inTauri && !demoMode) {
                        void api.cancelOAuthLogin(pendingAuth.sessionId);
                      }
                      setPendingAuth(null);
                    }}
                  >
                    {t("cancelAuth")}
                  </button>
                  {(demoMode || !inTauri) && (
                    <button
                      className="btn-primary"
                      onClick={() => completeSimulatedAuth(pendingAuth.provider)}
                    >
                      <ExternalLink size={12} style={{ marginRight: 5, verticalAlign: "-1px" }} />
                      {t("simCompleteAuth")}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="auth-provider-grid">
                {PROVIDER_ORDER.map((provider) => {
                  const count = providerCounts[provider];
                  const theme = PROVIDER_THEMES[provider];
                  return (
                    <div
                      key={provider}
                      className="auth-provider-card"
                      style={count > 0 ? { borderColor: theme.border } : undefined}
                    >
                      <div className="auth-provider-top">
                        <div>
                          <div className="auth-provider-name">
                            <span style={{ color: theme.badgeText, display: "inline-flex" }}>
                              <ProviderIcon provider={provider} size={15} />
                            </span>
                            {t(`providerTitle_${provider}`)}
                          </div>
                          <div className="auth-provider-desc">
                            {t(`providerDesc_${provider}`)}
                          </div>
                        </div>
                        {count > 0 && (
                          <span
                            className="auth-badge"
                            style={{
                              background: theme.softBg,
                              color: theme.badgeText,
                              border: `1px solid ${theme.border}`,
                            }}
                          >
                            {t("authorizedCount", { count })}
                          </span>
                        )}
                      </div>
                      <div className="auth-actions-row">
                        {hasOAuth(provider) ? (
                          <>
                            <button
                              className="btn-outline-brand"
                              style={{
                                background: theme.softBg,
                                border: `1px solid ${theme.border}`,
                                color: theme.badgeText,
                              }}
                              onClick={() =>
                                handleStartOAuth(
                                  provider,
                                  provider === "copilot" ? "device-code" : "oauth",
                                )
                              }
                            >
                              <LogIn size={13} />
                              {count > 0 ? t("authAddMoreBtn") : t("authLoginBtn")}
                            </button>
                            <button
                              className="icon-btn"
                              onClick={() => handleImportLocal(provider)}
                            >
                              <FolderInput size={12} />
                              {t("importLocalBtn")}
                            </button>
                          </>
                        ) : (
                          <button
                            className="btn-outline-brand"
                            style={{
                              background: theme.softBg,
                              border: `1px solid ${theme.border}`,
                              color: theme.badgeText,
                            }}
                            onClick={() => handleImportLocal(provider)}
                          >
                            <FolderInput size={13} />
                            {t("importLocalBtn")}
                          </button>
                        )}
                        {provider === "codex" && (
                          <button
                            className="link-btn"
                            onClick={() => handleStartOAuth("codex", "device-code")}
                          >
                            {t("deviceCodeLink")}
                          </button>
                        )}
                      </div>
                      {!hasOAuth(provider) && (
                        <div className="auth-hint">{t("importHint")}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit Account Modal */}
      {editingAccount && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">{t("editModalTitle")}</div>
              <button className="icon-btn" onClick={() => setEditingAccount(null)}>
                <X size={14} />
              </button>
            </div>

            <div className="field">
              <label>{t("nameLabel")}</label>
              <input
                value={editingAccount.name}
                onChange={(e) =>
                  setEditingAccount({ ...editingAccount, name: e.target.value })
                }
              />
            </div>

            <div className="field">
              <label>{t("emailLabel")}</label>
              <input
                value={editingAccount.email}
                onChange={(e) =>
                  setEditingAccount({ ...editingAccount, email: e.target.value })
                }
              />
            </div>

            <div className="field">
              <label>{t("planLabel")}</label>
              {(() => {
                const presets = PLAN_OPTIONS[editingAccount.provider];
                const isCustomPlan = !presets.includes(editingAccount.plan);
                return (
                  <>
                    <select
                      value={isCustomPlan ? "__custom__" : editingAccount.plan}
                      onChange={(e) => {
                        const val = e.target.value;
                        const nextPlan = val === "__custom__" ? "" : val;
                        setEditingAccount({
                          ...editingAccount,
                          plan: nextPlan,
                          ...(isFreePlan(nextPlan)
                            ? {
                                billing: {
                                  ...editingAccount.billing,
                                  currency: "NONE" as CurrencyCode,
                                  amount: 0,
                                },
                                renewalDate: "",
                              }
                            : {}),
                        });
                      }}
                    >
                      {presets.map((tier) => (
                        <option key={tier} value={tier}>
                          {tier}
                        </option>
                      ))}
                      <option value="__custom__">{t("customOption")}</option>
                    </select>
                    {isCustomPlan && (
                      <input
                        placeholder={t("customPlanPlaceholder")}
                        value={editingAccount.plan}
                        onChange={(e) =>
                          setEditingAccount({
                            ...editingAccount,
                            plan: e.target.value,
                          })
                        }
                      />
                    )}
                  </>
                );
              })()}
            </div>

            {!isFreePlan(editingAccount.plan) && (
              <>
                <div className="field">
                  <label>{t("costLabel")}</label>
                  <div className="billing-row">
                    <select
                      value={editingAccount.billing.currency}
                      onChange={(e) =>
                        setEditingAccount({
                          ...editingAccount,
                          billing: {
                            ...editingAccount.billing,
                            currency: e.target.value as CurrencyCode,
                          },
                        })
                      }
                    >
                      <option value="NONE">{t("notSetOption")}</option>
                      {PROVIDER_CURRENCIES[editingAccount.provider].map((code) => (
                        <option key={code} value={code}>
                          {code} ({CURRENCY_SYMBOLS[code]})
                        </option>
                      ))}
                      <option value="CUSTOM">{t("customOption")}</option>
                    </select>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={editingAccount.billing.amount}
                      onChange={(e) =>
                        setEditingAccount({
                          ...editingAccount,
                          billing: {
                            ...editingAccount.billing,
                            amount: Math.max(0, Number(e.target.value) || 0),
                          },
                        })
                      }
                    />
                    <select
                      value={editingAccount.billing.cycle}
                      onChange={(e) =>
                        setEditingAccount({
                          ...editingAccount,
                          billing: {
                            ...editingAccount.billing,
                            cycle: e.target.value as BillingCycle,
                          },
                        })
                      }
                    >
                      <option value="monthly">/{t("cycle_monthly")}</option>
                      <option value="quarterly">/{t("cycle_quarterly")}</option>
                      <option value="yearly">/{t("cycle_yearly")}</option>
                      <option value="one_time">{t("cycle_one_time")}</option>
                      <option value="custom">{t("customOption")}</option>
                    </select>
                  </div>
                  {(editingAccount.billing.currency === "CUSTOM" ||
                    editingAccount.billing.cycle === "custom") && (
                    <div className="custom-inline-row">
                      {editingAccount.billing.currency === "CUSTOM" ? (
                        <input
                          placeholder={t("customCurrencyPlaceholder")}
                          value={editingAccount.billing.customCurrencySymbol || ""}
                          onChange={(e) =>
                            setEditingAccount({
                              ...editingAccount,
                              billing: {
                                ...editingAccount.billing,
                                customCurrencySymbol: e.target.value,
                              },
                            })
                          }
                        />
                      ) : (
                        <div />
                      )}
                      {editingAccount.billing.cycle === "custom" ? (
                        <input
                          placeholder={t("customCyclePlaceholder")}
                          value={editingAccount.billing.customCycleLabel || ""}
                          onChange={(e) =>
                            setEditingAccount({
                              ...editingAccount,
                              billing: {
                                ...editingAccount.billing,
                                customCycleLabel: e.target.value,
                              },
                            })
                          }
                        />
                      ) : (
                        <div />
                      )}
                    </div>
                  )}
                </div>

                <div className="field">
                  <label>{t("expiryLabel")}</label>
                  <input
                    type="date"
                    value={editingAccount.renewalDate}
                    onChange={(e) =>
                      setEditingAccount({ ...editingAccount, renewalDate: e.target.value })
                    }
                  />
                </div>
              </>
            )}

            <div className="modal-actions">
              <button className="btn-secondary" onClick={() => setEditingAccount(null)}>
                {t("cancel")}
              </button>
              <button className="btn-primary" onClick={handleSaveEdit}>
                {t("saveChanges")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restart client prompt */}
      {restartPrompt && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ width: 420 }}>
            <div className="modal-title">{t("restartTitle")}</div>
            <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.6 }}>
              {t("restartDesc", { name: restartPrompt.name, provider: t(`tab_${restartPrompt.provider}`) })}
            </div>
            <div className="modal-actions">
              <button className="btn-secondary" disabled={restarting} onClick={() => setRestartPrompt(null)}>
                {t("restartLater")}
              </button>
              <button className="btn-primary" disabled={restarting} onClick={handleConfirmRestart}>
                {restarting ? <Loader2 size={13} className="spin" /> : null} {t("restartNow")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirm Modal */}
      {deletingAccount && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ width: 380 }}>
            <div className="modal-title">{t("confirmDeleteTitle")}</div>
            <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.5 }}>
              {t("confirmDeleteDesc", { name: deletingAccount.name })}
            </div>
            <div className="modal-actions">
              <button className="btn-secondary" onClick={() => setDeletingAccount(null)}>
                {t("cancel")}
              </button>
              <button className="btn-danger" onClick={handleConfirmDelete}>
                {t("confirmDeleteBtn")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
