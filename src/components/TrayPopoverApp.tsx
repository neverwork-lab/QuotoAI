import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEMO_ACCOUNTS } from "../data/demoAccounts";
import {
  sanitizeTrayAppearance,
  type TrayAppearance,
} from "../dashboard/trayAppearance";
import * as api from "../services/tauriApi";
import type { AccountRecord } from "../types/account";
import { TrayPopoverCard } from "./TrayPopoverCard";
import "../App.scss";
import "./trayPopover.scss";

const POPOVER_WINDOW_WIDTH = 268;

export function TrayPopoverApp() {
  const { i18n } = useTranslation();
  const inTauri = api.isTauriRuntime();
  const [accounts, setAccounts] = useState<AccountRecord[]>(() =>
    inTauri ? [] : DEMO_ACCOUNTS,
  );
  const [appearance, setAppearance] = useState<TrayAppearance>({});
  const [isDev, setIsDev] = useState(import.meta.env.DEV);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now);
  const rootRef = useRef<HTMLDivElement>(null);

  const applyPreferences = useCallback(
    (preferences: api.AppPreferences | null | undefined) => {
      setAppearance(sanitizeTrayAppearance(preferences?.trayAppearance));
      if (preferences?.language === "zh-CN" || preferences?.language === "en") {
        if (i18n.language !== preferences.language) {
          void i18n.changeLanguage(preferences.language);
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
  }, [inTauri, applyPreferences]);

  useEffect(() => {
    if (!inTauri) return;
    const node = rootRef.current;
    if (!node) return;

    let lastHeight = 0;
    const reportSize = () => {
      const rect = node.getBoundingClientRect();
      const nextHeight = Math.ceil(rect.height);
      if (nextHeight > 0 && nextHeight !== lastHeight) {
        lastHeight = nextHeight;
        void api.setTrayPopoverSize(POPOVER_WINDOW_WIDTH, nextHeight);
      }
    };

    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [inTauri, accounts, appearance, i18n.language]);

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

  return (
    <div
      ref={rootRef}
      className="tray-popover-window"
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
        now={now}
        isDev={isDev}
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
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
    </div>
  );
}
