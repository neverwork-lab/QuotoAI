import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  isFilterTab,
  sanitizeSpendDisplayCurrency,
  type FilterTab,
  type SpendDisplayCurrency,
} from "./accountSummary";
import {
  clearLegacyCardAppearance,
  readLegacyCardAppearance,
  sanitizeCardAppearance,
  type CardAppearance,
} from "./cardAppearance";
import {
  DEFAULT_NETWORK_PROXY,
  sanitizeNetworkProxy,
  type NetworkProxyConfig,
} from "./networkProxy";
import {
  DEFAULT_QUOTA_REFRESH,
  sanitizeQuotaRefresh,
  type QuotaRefreshPreferences,
} from "./quotaRefreshPrefs";
import { sanitizeTrayAppearance, type TrayAppearance } from "./trayAppearance";
import { resolveEffectiveLanguage, type LanguagePreference } from "../i18n";
import * as api from "../services/tauriApi";
import {
  clearLegacyDismissedUpdateVersion,
  readLegacyDismissedUpdateVersion,
} from "../services/useAppUpdate";
import type { AccountRecord } from "../types/account";

export interface SavedSettingsPayload {
  cardAppearance: CardAppearance;
  trayAppearance: TrayAppearance;
  quotaRefresh: QuotaRefreshPreferences;
  autoRefreshAuth: api.AutoRefreshAuthConfig;
  showOverviewBar: boolean;
  language: LanguagePreference;
  closeAction: api.CloseAction;
  networkProxy: NetworkProxyConfig;
}

export function useAppPreferences(
  inTauri: boolean,
  onSyncFilter: (filter: FilterTab) => void,
) {
  const { i18n } = useTranslation();
  const [cardAppearance, setCardAppearance] = useState<CardAppearance>({});
  const [trayAppearance, setTrayAppearance] = useState<TrayAppearance>({});
  const [autoRefreshAuth, setAutoRefreshAuth] =
    useState<api.AutoRefreshAuthConfig>(api.DEFAULT_AUTO_REFRESH_AUTH);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<
    string | null
  >(null);
  const [revealAccountNames, setRevealAccountNames] = useState(true);
  const [showOverviewBar, setShowOverviewBar] = useState(false);
  const [languagePref, setLanguagePref] =
    useState<LanguagePreference>("system");
  const [closeAction, setCloseAction] = useState<api.CloseAction>("tray");
  const [networkProxy, setNetworkProxy] = useState<NetworkProxyConfig>(
    DEFAULT_NETWORK_PROXY,
  );
  const [spendDisplayCurrency, setSpendDisplayCurrency] =
    useState<SpendDisplayCurrency>("USD");
  const [quotaChartHiddenSeries, setQuotaChartHiddenSeries] = useState<
    Partial<Record<AccountRecord["provider"], string[]>>
  >({});
  const [quotaRefresh, setQuotaRefresh] = useState<QuotaRefreshPreferences>(
    DEFAULT_QUOTA_REFRESH,
  );
  const preferencesRef = useRef<api.AppPreferences>({});

  const persistPatch = useCallback(
    (patch: Partial<api.AppPreferences>, errorContext: string) => {
      const next: api.AppPreferences = {
        ...preferencesRef.current,
        ...patch,
      };
      preferencesRef.current = next;
      if (inTauri) {
        void api.savePreferences(next).catch((err) => {
          console.warn(errorContext, err);
        });
      }
    },
    [inTauri],
  );

  useEffect(() => {
    if (!inTauri) return;
    let active = true;
    void (async () => {
      try {
        const stored = await api.loadPreferences();
        if (!active) return;
        if (stored) {
          const lang: LanguagePreference =
            stored.language === "zh-CN" ||
            stored.language === "en" ||
            stored.language === "system"
              ? stored.language
              : "system";
          const savedFilter = isFilterTab(stored.activeFilter)
            ? stored.activeFilter
            : undefined;
          const spendCurrency =
            sanitizeSpendDisplayCurrency(stored.spendDisplayCurrency) ?? "USD";
          const refreshPrefs = sanitizeQuotaRefresh(stored.quotaRefresh);
          const nextCloseAction: api.CloseAction =
            stored.closeAction === "quit" ? "quit" : "tray";
          const nextNetworkProxy = sanitizeNetworkProxy(stored.networkProxy);
          const nextShowOverviewBar = stored.showOverviewBar === true;
          const nextHiddenSeries =
            stored.quotaChartHiddenSeries &&
            typeof stored.quotaChartHiddenSeries === "object"
              ? stored.quotaChartHiddenSeries
              : {};
          const sanitized: api.AppPreferences = {
            cardAppearance: sanitizeCardAppearance(stored.cardAppearance),
            trayAppearance: sanitizeTrayAppearance(stored.trayAppearance),
            autoRefreshAuth: api.sanitizeAutoRefreshAuth(
              stored.autoRefreshAuth,
            ),
            ...(savedFilter ? { activeFilter: savedFilter } : {}),
            dismissedUpdateVersion: stored.dismissedUpdateVersion ?? null,
            revealAccountNames: stored.revealAccountNames !== false,
            showOverviewBar: nextShowOverviewBar,
            closeAction: nextCloseAction,
            networkProxy: nextNetworkProxy,
            spendDisplayCurrency: spendCurrency,
            quotaRefresh: refreshPrefs,
            quotaChartHiddenSeries: nextHiddenSeries,
            language: lang,
          };
          preferencesRef.current = sanitized;
          setCardAppearance(sanitized.cardAppearance ?? {});
          setTrayAppearance(sanitized.trayAppearance ?? {});
          setAutoRefreshAuth(
            sanitized.autoRefreshAuth ?? api.DEFAULT_AUTO_REFRESH_AUTH,
          );
          if (savedFilter) {
            onSyncFilter(savedFilter);
          }
          setDismissedUpdateVersion(sanitized.dismissedUpdateVersion ?? null);
          setRevealAccountNames(sanitized.revealAccountNames !== false);
          setShowOverviewBar(nextShowOverviewBar);
          setCloseAction(nextCloseAction);
          setNetworkProxy(nextNetworkProxy);
          setSpendDisplayCurrency(spendCurrency);
          setQuotaChartHiddenSeries(nextHiddenSeries);
          setLanguagePref(lang);
          setQuotaRefresh(refreshPrefs);
          const effectiveLang = resolveEffectiveLanguage(lang);
          if (i18n.language !== effectiveLang) {
            void i18n.changeLanguage(effectiveLang);
          }
          return;
        }
        const legacyAppearance = readLegacyCardAppearance();
        const legacyDismissed = readLegacyDismissedUpdateVersion();
        if (legacyAppearance || legacyDismissed) {
          const migrated: api.AppPreferences = {
            ...(legacyAppearance ? { cardAppearance: legacyAppearance } : {}),
            ...(legacyDismissed
              ? { dismissedUpdateVersion: legacyDismissed }
              : {}),
          };
          preferencesRef.current = migrated;
          setCardAppearance(migrated.cardAppearance ?? {});
          setTrayAppearance(migrated.trayAppearance ?? {});
          setDismissedUpdateVersion(migrated.dismissedUpdateVersion ?? null);
          await api.savePreferences(migrated);
          clearLegacyCardAppearance();
          clearLegacyDismissedUpdateVersion();
        }
      } catch (err) {
        console.warn("Failed to load preferences from disk", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [inTauri, i18n, onSyncFilter]);

  const dismissUpdateVersion = useCallback(
    (nextVersion: string | null) => {
      setDismissedUpdateVersion(nextVersion);
      persistPatch(
        { dismissedUpdateVersion: nextVersion },
        "Failed to save dismissed update version",
      );
    },
    [persistPatch],
  );

  const persistActiveFilter = useCallback(
    (nextFilter: FilterTab) => {
      persistPatch(
        { activeFilter: nextFilter },
        "Failed to persist active filter tab",
      );
    },
    [persistPatch],
  );

  const toggleLanguage = useCallback(() => {
    const nextLang: LanguagePreference =
      i18n.language === "zh-CN" ? "en" : "zh-CN";
    setLanguagePref(nextLang);
    void i18n.changeLanguage(nextLang);
    persistPatch(
      { language: nextLang },
      "Failed to persist language preference",
    );
  }, [i18n, persistPatch]);

  const handleSpendCurrencyChange = useCallback(
    (currency: SpendDisplayCurrency) => {
      setSpendDisplayCurrency(currency);
      persistPatch(
        { spendDisplayCurrency: currency },
        "Failed to persist spend display currency",
      );
    },
    [persistPatch],
  );

  const handleToggleQuotaChartSeries = useCallback(
    (provider: AccountRecord["provider"], labelKey: string) => {
      setQuotaChartHiddenSeries((previous) => {
        const current = previous[provider] ?? [];
        const exists = current.includes(labelKey);
        const nextForProvider = exists
          ? current.filter((item) => item !== labelKey)
          : [...current, labelKey];
        const nextMap: Partial<Record<AccountRecord["provider"], string[]>> = {
          ...previous,
        };
        if (nextForProvider.length > 0) {
          nextMap[provider] = nextForProvider;
        } else {
          delete nextMap[provider];
        }
        persistPatch(
          { quotaChartHiddenSeries: nextMap },
          "Failed to persist quota chart hidden series",
        );
        return nextMap;
      });
    },
    [persistPatch],
  );

  const toggleRevealAccountNames = useCallback(() => {
    setRevealAccountNames((previous) => {
      const next = !previous;
      persistPatch(
        { revealAccountNames: next },
        "Failed to persist account name visibility",
      );
      return next;
    });
  }, [persistPatch]);

  const saveSettings = useCallback(
    async (saved: SavedSettingsPayload) => {
      const next: api.AppPreferences = {
        ...preferencesRef.current,
        cardAppearance: saved.cardAppearance,
        trayAppearance: saved.trayAppearance,
        quotaRefresh: saved.quotaRefresh,
        autoRefreshAuth: saved.autoRefreshAuth,
        showOverviewBar: saved.showOverviewBar,
        language: saved.language,
        closeAction: saved.closeAction,
        networkProxy: saved.networkProxy,
      };
      if (inTauri) {
        await api.savePreferences(next);
      }
      preferencesRef.current = next;
      setCardAppearance(saved.cardAppearance);
      setTrayAppearance(saved.trayAppearance);
      setQuotaRefresh(saved.quotaRefresh);
      setAutoRefreshAuth(saved.autoRefreshAuth);
      setShowOverviewBar(saved.showOverviewBar);
      setLanguagePref(saved.language);
      setCloseAction(saved.closeAction);
      setNetworkProxy(saved.networkProxy);
      const effectiveLang = resolveEffectiveLanguage(saved.language);
      if (i18n.language !== effectiveLang) {
        void i18n.changeLanguage(effectiveLang);
      }
    },
    [inTauri, i18n],
  );

  return {
    cardAppearance,
    trayAppearance,
    autoRefreshAuth,
    dismissedUpdateVersion,
    revealAccountNames,
    showOverviewBar,
    languagePref,
    closeAction,
    networkProxy,
    spendDisplayCurrency,
    quotaChartHiddenSeries,
    quotaRefresh,
    dismissUpdateVersion,
    persistActiveFilter,
    toggleLanguage,
    handleSpendCurrencyChange,
    handleToggleQuotaChartSeries,
    toggleRevealAccountNames,
    saveSettings,
  };
}
