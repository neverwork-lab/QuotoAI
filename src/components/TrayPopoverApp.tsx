import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEMO_ACCOUNTS } from "../data/demoAccounts";
import { formatErrorMessage } from "../dashboard/errorFormatting";
import {
  resolveTrayGridColumns,
  resolveTrayPopoverWidth,
  sanitizeTrayAppearance,
  selectTrayAccounts,
  type TrayAppearance,
} from "../dashboard/trayAppearance";
import * as api from "../services/tauriApi";
import type { AccountRecord, ProviderKind } from "../types/account";
import { resolveEffectiveLanguage } from "../i18n";
import { TrayPopoverCard } from "./TrayPopoverCard";
import "../App.scss";
import "./trayPopover.scss";

export function TrayPopoverApp() {
  const { t, i18n } = useTranslation();
  const inTauri = api.isTauriRuntime();
  const canSwitchDesktop = /Windows/i.test(navigator.userAgent);
  const canLaunchDesktop = true;
  const [accounts, setAccounts] = useState<AccountRecord[]>(() =>
    inTauri ? [] : DEMO_ACCOUNTS,
  );
  const [appearance, setAppearance] = useState<TrayAppearance>({});
  const [revealAccountNames, setRevealAccountNames] = useState(true);
  const [isDev, setIsDev] = useState(import.meta.env.DEV);
  const [refreshing, setRefreshing] = useState(false);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(
    null,
  );
  const [launchingProvider, setLaunchingProvider] =
    useState<ProviderKind | null>(null);
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const rootRef = useRef<HTMLDivElement>(null);
  const switchingRef = useRef(false);
  const launchingRef = useRef(false);

  const visibleCount = useMemo(
    () => selectTrayAccounts(accounts, appearance).length,
    [accounts, appearance],
  );
  const columns = resolveTrayGridColumns(visibleCount);
  const windowWidth = resolveTrayPopoverWidth(columns);

  const applyPreferences = useCallback(
    (preferences: api.AppPreferences | null | undefined) => {
      setAppearance(sanitizeTrayAppearance(preferences?.trayAppearance));
      setRevealAccountNames(preferences?.revealAccountNames !== false);
      if (preferences?.language) {
        const effective = resolveEffectiveLanguage(preferences.language);
        if (i18n.language !== effective) {
          void i18n.changeLanguage(effective);
        }
      }
    },
    [i18n],
  );

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!switchNotice) return;
    const timer = window.setTimeout(() => setSwitchNotice(null), 2800);
    return () => window.clearTimeout(timer);
  }, [switchNotice]);

  useEffect(() => {
    if (!inTauri) return;
    let active = true;

    const loadSnapshot = async () => {
      try {
        const snapshot = await api.getTraySnapshot();
        if (!active) return;
        setAccounts(snapshot.accounts);
        setIsDev(snapshot.isDev);
        applyPreferences(snapshot.preferences);
      } catch (err) {
        console.warn("Failed to load tray snapshot", err);
      }
    };

    void loadSnapshot();

    const cleanups: Array<() => void> = [];
    const subscribe = <T,>(event: string, handler: (payload: T) => void) => {
      void listen<T>(event, (ev) => {
        if (active) handler(ev.payload);
      })
        .then((unlisten) => {
          if (active) cleanups.push(unlisten);
          else unlisten();
        })
        .catch(() => {});
    };

    subscribe<void>("antigravity-login-changed", () => {
      setSwitchNotice(t("antigravitySwitch.changed"));
    });
    subscribe<AccountRecord[]>("accounts-updated", (next) => {
      setAccounts(next);
      setNow(Date.now());
    });
    subscribe<api.AppPreferences>("preferences-updated", (next) => {
      applyPreferences(next);
    });
    subscribe<void>("tray-popover-shown", () => {
      setNow(Date.now());
      void loadSnapshot();
    });

    return () => {
      active = false;
      for (const cleanup of cleanups) cleanup();
    };
  }, [inTauri, applyPreferences, t]);

  useEffect(() => {
    if (!inTauri) return;
    const node = rootRef.current;
    if (!node) return;

    let lastWidth = 0;
    let lastHeight = 0;
    const reportSize = () => {
      const rect = node.getBoundingClientRect();
      const nextWidth = Math.ceil(rect.width);
      const nextHeight = Math.ceil(rect.height);
      if (
        nextWidth > 0 &&
        nextHeight > 0 &&
        (nextWidth !== lastWidth || nextHeight !== lastHeight)
      ) {
        lastWidth = nextWidth;
        lastHeight = nextHeight;
        void api.setTrayPopoverSize(nextWidth, nextHeight);
      }
    };

    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [inTauri, accounts, appearance, i18n.language, windowWidth, switchNotice]);

  useEffect(() => {
    if (!inTauri) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void api.hideTrayPopover();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inTauri]);

  const handleRefresh = async () => {
    if (!inTauri || refreshing) return;
    setRefreshing(true);
    try {
      const next = await api.refreshAllQuotas();
      setAccounts(next);
      setNow(Date.now());
    } catch (err) {
      console.warn("Failed to refresh quotas from tray popover", err);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSwitchDesktop = async (account: AccountRecord) => {
    if (!inTauri || !canSwitchDesktop || switchingRef.current) return;
    const switchKey =
      account.provider === "codex"
        ? "codexSwitch"
        : account.provider === "antigravity"
          ? "antigravitySwitch"
          : null;
    if (!switchKey) return;

    switchingRef.current = true;
    setSwitchingAccountId(account.id);
    setSwitchNotice(null);
    try {
      const { accounts: next, status } =
        account.provider === "codex"
          ? await api.switchCodexAccount(account.id)
          : await api.switchAntigravityAccount(account.id);
      // Re-load so isCurrent matches live IDE credentials after a settle window.
      let accounts = next;
      if (status === "switched" || status === "unconfirmed") {
        try {
          accounts = await api.loadAccounts();
        } catch {
          // Keep the switch payload if a follow-up load fails.
        }
      }
      setAccounts(accounts);
      setNow(Date.now());
      if (status === "switched") {
        const stillTarget = accounts.some(
          (entry) => entry.id === account.id && entry.isCurrent,
        );
        setSwitchNotice(
          stillTarget
            ? t(`${switchKey}.switched`, { name: account.name })
            : t(`${switchKey}.unconfirmed`, { name: account.name }),
        );
      } else if (status === "reauthorize") {
        setSwitchNotice(t(`${switchKey}.reauthorize`, { name: account.name }));
        void api.trayOpenMainWindow();
      } else if (status === "desktopLoginRequired") {
        setSwitchNotice(t("antigravitySwitch.desktopLoginRequired"));
      } else {
        setSwitchNotice(t(`${switchKey}.${status}`, { name: account.name }));
      }
    } catch (err) {
      console.warn("Failed to switch account from tray popover", err);
      setSwitchNotice(formatErrorMessage(err) || t("errorDialog.switchTitle"));
    } finally {
      switchingRef.current = false;
      setSwitchingAccountId(null);
    }
  };

  const handleLaunchDesktop = async (account: AccountRecord) => {
    if (
      !inTauri ||
      !canLaunchDesktop ||
      launchingRef.current ||
      !api.supportsDesktopLaunch(account.provider)
    ) {
      return;
    }
    launchingRef.current = true;
    setLaunchingProvider(account.provider);
    setSwitchNotice(null);
    try {
      const status = await api.openDesktopClient(account.provider);
      const providerName = t(`tab_${account.provider}`);
      setSwitchNotice(
        t(
          status === "focused"
            ? "desktopClient.focused"
            : "desktopClient.launched",
          { provider: providerName },
        ),
      );
    } catch (err) {
      console.warn("Failed to launch desktop client from tray popover", err);
      setSwitchNotice(
        formatErrorMessage(err) || t("desktopClient.failedTitle"),
      );
    } finally {
      launchingRef.current = false;
      setLaunchingProvider(null);
    }
  };

  return (
    <div
      ref={rootRef}
      className="tray-popover-window"
      style={{ width: windowWidth }}
      onMouseEnter={() => {
        if (inTauri) void api.trayPopoverPointerEnter();
      }}
      onMouseLeave={() => {
        if (inTauri) void api.trayPopoverPointerLeave();
      }}
    >
      <TrayPopoverCard
        accounts={accounts}
        appearance={appearance}
        revealAccountNames={revealAccountNames}
        now={now}
        isDev={isDev}
        refreshing={refreshing}
        canSwitchDesktop={canSwitchDesktop}
        canLaunchDesktop={canLaunchDesktop}
        switchingAccountId={switchingAccountId}
        launchingProvider={launchingProvider}
        onRefresh={() => void handleRefresh()}
        onSwitchDesktop={(account) => void handleSwitchDesktop(account)}
        onLaunchDesktop={(account) => void handleLaunchDesktop(account)}
        onOpenSettings={() => {
          if (inTauri) void api.trayOpenMainWindow("tray");
        }}
        onOpenMain={() => {
          if (inTauri) void api.trayOpenMainWindow();
        }}
        onQuit={() => {
          if (inTauri) void api.trayQuitApp();
        }}
      />
      {switchNotice && (
        <div className="tray-popover-notice" role="status">
          {switchNotice}
        </div>
      )}
    </div>
  );
}
