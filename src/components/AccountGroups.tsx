import "./accounts.scss";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useTranslation } from "react-i18next";
import { PROVIDER_ORDER } from "../types/account";
import type { AccountRecord, ProviderKind } from "../types/account";
import {
  getAccountAvailability,
  getEffectiveRemainingPct,
  type FilterTab,
} from "../dashboard/accountSummary";
import {
  filterAndSortAvailableAccounts,
  normalizeProviderSortPreference,
  readProviderSortPrefs,
  writeProviderSortPrefs,
  type ProviderSortPreference,
  type ProviderSortPrefsMap,
} from "../dashboard/providerFilterSort";
import {
  resolveCardTheme,
  type CardAppearance,
} from "../dashboard/cardAppearance";
import { resolveSymmetricColumns } from "../dashboard/gridColumns";
import type { ProviderTokenUsage, TokenTotals } from "../services/tauriApi";
import { AccountCard } from "./AccountCard";
import { ProviderSortBar } from "./ProviderSortBar";

function formatCompactTokens(value: number, isZh: boolean): string {
  if (isZh) {
    if (value >= 100_000_000) {
      const n = value / 100_000_000;
      return `${n.toFixed(n >= 10 ? 1 : 2).replace(/\.0+$/, "")}亿`;
    }
    if (value >= 10_000) {
      const n = value / 10_000;
      return `${n.toFixed(n >= 100 ? 0 : 1).replace(/\.0$/, "")}万`;
    }
    if (value >= 1_000) {
      return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}千`;
    }
    return String(value);
  }
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(2).replace(/\.00$/, "")}B`;
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 1 : 2).replace(/\.0+$/, "")}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1).replace(/\.0$/, "")}K`;
  }
  return String(value);
}

type TokenScope = "lastHalfHour" | "lastHour" | "today" | "total";

function ProviderTokenSummary({
  providerLabel,
  usage,
}: {
  providerLabel?: string;
  usage: ProviderTokenUsage;
}) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language.startsWith("zh");
  const fmt = (value: number) => formatCompactTokens(value, isZh);
  const [scope, setScope] = useState<TokenScope>(() =>
    usage.lastHalfHour.totalTokens > 0
      ? "lastHalfHour"
      : usage.lastHour.totalTokens > 0
        ? "lastHour"
        : usage.today.totalTokens > 0
          ? "today"
          : "total",
  );
  const current: TokenTotals = usage[scope];
  const uncachedInput = Math.max(
    0,
    current.inputTokens - current.cacheReadTokens - current.cacheWriteTokens,
  );
  const cacheHitPct =
    current.inputTokens > 0
      ? Math.round((current.cacheReadTokens / current.inputTokens) * 100)
      : 0;
  const detailTitle = [
    `${t("tokenUsage.lastHalfHour")}: ${fmt(usage.lastHalfHour.totalTokens)}`,
    `${t("tokenUsage.lastHour")}: ${fmt(usage.lastHour.totalTokens)}`,
    `${t("tokenUsage.today")}: ${fmt(usage.today.totalTokens)}`,
    `${t("tokenUsage.total")}: ${fmt(usage.total.totalTokens)}`,
    `${t("tokenUsage.input")}: ${fmt(uncachedInput)}`,
    `${t("tokenUsage.output")}: ${fmt(current.outputTokens)}`,
    `${t("tokenUsage.cacheRead")}: ${fmt(current.cacheReadTokens)} (${cacheHitPct}%)`,
    current.cacheWriteTokens > 0
      ? `${t("tokenUsage.cacheWrite")}: ${fmt(current.cacheWriteTokens)}`
      : "",
    t("tokenUsage.sessions", { count: usage.sessionCount }),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="provider-token-bar" title={detailTitle}>
      {providerLabel && (
        <span className="provider-token-name">{providerLabel}</span>
      )}
      <div className="provider-token-scopes" role="group">
        {(["lastHalfHour", "lastHour", "today", "total"] as const).map(
          (key) => (
            <button
              key={key}
              type="button"
              className={`provider-token-scope${scope === key ? " active" : ""}`}
              aria-pressed={scope === key}
              onClick={() => setScope(key)}
            >
              <span>{t(`tokenUsage.${key}`)}</span>
              <strong>{fmt(usage[key].totalTokens)}</strong>
            </button>
          ),
        )}
      </div>
      <div className="provider-token-breakdown">
        <span className="token-metric">
          <span>{t("tokenUsage.input")}</span>
          <strong>{fmt(uncachedInput)}</strong>
        </span>
        <span className="token-metric">
          <span>{t("tokenUsage.output")}</span>
          <strong>{fmt(current.outputTokens)}</strong>
        </span>
        <span className="token-metric is-cache">
          <span>{t("tokenUsage.cacheHit")}</span>
          <strong>
            {fmt(current.cacheReadTokens)}
            {current.inputTokens > 0 ? ` (${cacheHitPct}%)` : ""}
          </strong>
        </span>
        {current.cacheWriteTokens > 0 && (
          <span className="token-metric">
            <span>{t("tokenUsage.cacheWrite")}</span>
            <strong>{fmt(current.cacheWriteTokens)}</strong>
          </span>
        )}
      </div>
    </div>
  );
}

interface Props {
  accounts: AccountRecord[];
  visibleProviders: ProviderKind[];
  filter: FilterTab;
  appearance: CardAppearance;
  revealAccountNames?: boolean;
  tokenUsageByProvider?: Partial<Record<ProviderKind, ProviderTokenUsage>>;
  onRefreshAccount?: (account: AccountRecord) => void;
  refreshingAccountIds?: string[];
  onEdit: (account: AccountRecord) => void;
  onDelete: (account: AccountRecord) => void;
  onReauthorize: (account: AccountRecord) => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  onLaunchDesktop?: (account: AccountRecord) => void;
  onStats?: (account: AccountRecord) => void;
  switchingAccountId: string | null;
  launchingProvider?: ProviderKind | null;
}

export function AccountGroups({
  accounts,
  visibleProviders,
  filter,
  appearance,
  revealAccountNames = true,
  tokenUsageByProvider,
  onRefreshAccount,
  refreshingAccountIds = [],
  onEdit,
  onDelete,
  onReauthorize,
  onSwitchDesktop,
  onLaunchDesktop,
  onStats,
  switchingAccountId,
  launchingProvider = null,
}: Props) {
  const { t } = useTranslation();
  const cardTheme = resolveCardTheme(appearance);
  // One 1-second clock keeps all live HH:MM:SS countdowns in sync.
  const [now, setNow] = useState(Date.now);
  const [sortPrefs, setSortPrefs] = useState<ProviderSortPrefsMap>(
    readProviderSortPrefs,
  );
  const updateSortPref = (
    provider: ProviderKind,
    next: ProviderSortPreference,
  ) => {
    setSortPrefs((prev) => {
      const updated = { ...prev, [provider]: next };
      writeProviderSortPrefs(updated);
      return updated;
    });
  };
  const ungroupedGridRef = useRef<HTMLDivElement>(null);
  const [gridWidth, setGridWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (filter !== "ungrouped") return;
    const node = ungroupedGridRef.current;
    if (!node) return;
    const update = () => {
      const width = node.getBoundingClientRect().width;
      if (width > 0) setGridWidth(width);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [filter]);

  // Show usable accounts first, then exhausted and expired accounts needing action.
  const orderedAccounts = useMemo(() => {
    const visible = new Set(visibleProviders);
    const effectiveQuota = (acc: AccountRecord) =>
      getEffectiveRemainingPct(acc) ?? -1;
    const availabilityTier = (acc: AccountRecord) => {
      const status = getAccountAvailability(acc);
      if (status === "available") return acc.isCurrent ? 0 : 1;
      if (status === "exhausted") return 2;
      if (status === "expired") return 3;
      return 4;
    };

    return accounts
      .map((acc, index) => ({ acc, index }))
      .filter(
        ({ acc }) =>
          visible.has(acc.provider) && (filter !== "in_use" || acc.isCurrent),
      )
      .sort((left, right) => {
        const tierDiff =
          availabilityTier(left.acc) - availabilityTier(right.acc);
        if (tierDiff !== 0) return tierDiff;
        if (availabilityTier(left.acc) <= 1) {
          const quotaDiff =
            effectiveQuota(right.acc) - effectiveQuota(left.acc);
          if (quotaDiff !== 0) return quotaDiff;
        }
        const providerDiff =
          PROVIDER_ORDER.indexOf(left.acc.provider) -
          PROVIDER_ORDER.indexOf(right.acc.provider);
        if (providerDiff !== 0) return providerDiff;
        return left.index - right.index;
      })
      .map(({ acc }) => acc);
  }, [accounts, visibleProviders, filter]);

  const visibleTokenUsages = useMemo(
    () =>
      PROVIDER_ORDER.filter(
        (provider) =>
          visibleProviders.includes(provider) &&
          Boolean(tokenUsageByProvider?.[provider]),
      ).map((provider) => ({
        provider,
        usage: tokenUsageByProvider![provider]!,
      })),
    [visibleProviders, tokenUsageByProvider],
  );

  if (filter === "ungrouped") {
    const providerOrderedAccounts = PROVIDER_ORDER.flatMap((provider) =>
      orderedAccounts.filter((account) => account.provider === provider),
    );
    const cols = resolveSymmetricColumns(
      providerOrderedAccounts.length,
      gridWidth,
      cardTheme,
    );
    return (
      <div
        ref={ungroupedGridRef}
        className={`accounts-flow-grid accounts-flow-grid--ungrouped${providerOrderedAccounts.length === 1 ? " is-single" : ""}`}
        style={{ "--ungrouped-cols": cols } as CSSProperties}
      >
        {providerOrderedAccounts.map((acc) => (
          <AccountCard
            key={acc.id}
            acc={acc}
            now={now}
            appearance={appearance}
            revealAccountNames={revealAccountNames}
            onRefresh={onRefreshAccount}
            refreshing={refreshingAccountIds.includes(acc.id)}
            onEdit={onEdit}
            onDelete={onDelete}
            onReauthorize={onReauthorize}
            onSwitchDesktop={onSwitchDesktop}
            onLaunchDesktop={onLaunchDesktop}
            onStats={onStats}
            switchingAccountId={switchingAccountId}
            launchingProvider={launchingProvider}
          />
        ))}
      </div>
    );
  }

  return (
    <div
      className={`account-provider-sections account-provider-sections--${cardTheme}`}
    >
      {visibleTokenUsages.length > 0 && (
        <div className="token-usage-dock">
          {visibleTokenUsages.map(({ provider, usage }) => (
            <ProviderTokenSummary
              key={provider}
              providerLabel={t(`tab_${provider}`)}
              usage={usage}
            />
          ))}
        </div>
      )}
      {PROVIDER_ORDER.map((provider) => {
        const group = orderedAccounts.filter(
          (account) => account.provider === provider,
        );
        if (group.length === 0) return null;
        return (
          <section
            className="account-provider-section"
            key={provider}
            aria-label={t(`tab_${provider}`)}
          >
            <div className="account-provider-head">
              <h2 className="account-provider-heading">
                {t(`tab_${provider}`)}
                <span>{group.length}</span>
              </h2>
            </div>
            <div className="account-status-sections">
              {(["available", "exhausted", "expired", "unknown"] as const).map(
                (status) => {
                  const statusAccounts = group.filter(
                    (account) => getAccountAvailability(account) === status,
                  );
                  if (statusAccounts.length === 0) return null;
                  const providerPref = normalizeProviderSortPreference(
                    provider,
                    sortPrefs[provider],
                  );
                  const displayAccounts =
                    status === "available"
                      ? filterAndSortAvailableAccounts(
                          statusAccounts,
                          provider,
                          providerPref,
                        )
                      : statusAccounts;
                  const countText =
                    status === "available" &&
                    displayAccounts.length !== statusAccounts.length
                      ? `${displayAccounts.length}/${statusAccounts.length}`
                      : String(statusAccounts.length);
                  return (
                    <section
                      className={`account-status-section status-${status}`}
                      key={status}
                      aria-label={t(`availability_${status}`)}
                    >
                      <div className="account-status-bar">
                        <h3 className="account-status-heading">
                          <span
                            className="account-status-dot"
                            aria-hidden="true"
                          />
                          {t(`availability_${status}`)}
                          <span className="account-status-count">
                            {countText}
                          </span>
                        </h3>
                        {status === "available" && (
                          <ProviderSortBar
                            provider={provider}
                            accounts={statusAccounts}
                            preference={providerPref}
                            onChange={(next) => updateSortPref(provider, next)}
                          />
                        )}
                      </div>
                      <div className="accounts-flow-grid">
                        {displayAccounts.map((acc) => (
                          <AccountCard
                            key={acc.id}
                            acc={acc}
                            now={now}
                            appearance={appearance}
                            revealAccountNames={revealAccountNames}
                            onRefresh={onRefreshAccount}
                            refreshing={refreshingAccountIds.includes(acc.id)}
                            onEdit={onEdit}
                            onDelete={onDelete}
                            onReauthorize={onReauthorize}
                            onSwitchDesktop={onSwitchDesktop}
                            onLaunchDesktop={onLaunchDesktop}
                            onStats={onStats}
                            switchingAccountId={switchingAccountId}
                            launchingProvider={launchingProvider}
                          />
                        ))}
                      </div>
                    </section>
                  );
                },
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
