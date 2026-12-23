import "./compactAccounts.scss";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight,
  ChevronDown,
  LineChart,
  Loader2,
  Pencil,
  Play,
  RotateCw,
} from "lucide-react";
import { PROVIDER_ORDER, PROVIDER_THEMES } from "../types/account";
import type { AccountRecord, ProviderKind, QuotaBar } from "../types/account";
import {
  getAccountAvailability,
  getEffectiveRemainingPct,
  type FilterTab,
} from "../dashboard/accountSummary";
import {
  maskAccountLabel,
  resolveAccountPrefix,
} from "../dashboard/accountIdentity";
import type { CardAppearance } from "../dashboard/cardAppearance";
import { supportsDesktopLaunch } from "../services/tauriApi";
import { ProviderIcon } from "./ProviderIcon";

interface Props {
  accounts: AccountRecord[];
  visibleProviders: ProviderKind[];
  filter: FilterTab;
  appearance: CardAppearance;
  revealAccountNames?: boolean;
  onEdit: (account: AccountRecord) => void;
  onReauthorize: (account: AccountRecord) => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  onLaunchDesktop?: (account: AccountRecord) => void;
  onStats?: (account: AccountRecord) => void;
  switchingAccountId: string | null;
  launchingProvider?: ProviderKind | null;
}

function compactQuotaLabel(
  bar: QuotaBar,
  isZh: boolean,
  t: (key: string) => string,
): string {
  switch (bar.labelKey) {
    case "window5h":
      return "5h";
    case "windowWeekly":
      return isZh ? "周" : "W";
    case "agGemini5h":
      return isZh ? "Ge5h" : "G5h";
    case "agGeminiWeekly":
      return isZh ? "Ge周" : "GW";
    case "agClaude5h":
      return isZh ? "Cl5h" : "C5h";
    case "agClaudeWeekly":
      return isZh ? "Cl周" : "CW";
    case "autoUsage":
      return "Auto";
    case "totalUsage":
      return isZh ? "总" : "All";
    case "monthlyQuota":
      return isZh ? "月" : "Mo";
    default: {
      const full = t(bar.labelKey);
      return full.length > 5 ? full.slice(0, 4) : full;
    }
  }
}

function formatShortReset(iso: string | undefined, now: number): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const totalMinutes = Math.max(0, Math.ceil((ts - now) / 60_000));
  if (totalMinutes === 0) return "0m";
  const totalHours = Math.floor(totalMinutes / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function CompactAccountList({
  accounts,
  visibleProviders,
  filter,
  appearance,
  revealAccountNames = true,
  onEdit,
  onReauthorize,
  onSwitchDesktop,
  onLaunchDesktop,
  onStats,
  switchingAccountId,
  launchingProvider = null,
}: Props) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language === "zh-CN";
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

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

    const sorted = accounts
      .map((acc, index) => ({ acc, index }))
      .filter(
        ({ acc }) =>
          visible.has(acc.provider) && (filter !== "in_use" || acc.isCurrent),
      )
      .sort((left, right) => {
        const providerDiff =
          PROVIDER_ORDER.indexOf(left.acc.provider) -
          PROVIDER_ORDER.indexOf(right.acc.provider);
        if (providerDiff !== 0) return providerDiff;
        const tierDiff =
          availabilityTier(left.acc) - availabilityTier(right.acc);
        if (tierDiff !== 0) return tierDiff;
        if (availabilityTier(left.acc) <= 1) {
          const quotaDiff =
            effectiveQuota(right.acc) - effectiveQuota(left.acc);
          if (quotaDiff !== 0) return quotaDiff;
        }
        return left.index - right.index;
      })
      .map(({ acc }) => acc);

    return sorted;
  }, [accounts, visibleProviders, filter]);

  const groupedByProvider = useMemo(() => {
    return PROVIDER_ORDER.map((provider) => ({
      provider,
      items: orderedAccounts.filter((acc) => acc.provider === provider),
    })).filter((group) => group.items.length > 0);
  }, [orderedAccounts]);

  const showGroupHeaders =
    filter !== "ungrouped" && groupedByProvider.length > 1;

  const renderRow = (acc: AccountRecord) => {
    const theme = PROVIDER_THEMES[acc.provider];
    const availability = getAccountAvailability(acc);
    const expanded = expandedId === acc.id;
    const { label } = resolveAccountPrefix(acc.name, acc.email);
    const displayName = revealAccountNames ? label : maskAccountLabel(label);
    const visibleBars = acc.bars.filter(
      (bar) => !appearance[acc.provider]?.includes(bar.labelKey),
    );
    const summaryBars = visibleBars.slice(0, 3);
    const singleReset = acc.bars.length === 1 ? acc.resetTimeIso : undefined;
    const canLaunch =
      Boolean(onLaunchDesktop) && supportsDesktopLaunch(acc.provider);
    const canSwitch =
      Boolean(onSwitchDesktop) &&
      !acc.isCurrent &&
      (acc.provider === "codex" || acc.provider === "antigravity") &&
      (acc.provider === "codex" || !acc.authExpired);
    const switching = switchingAccountId === acc.id;
    const launching = launchingProvider === acc.provider;

    return (
      <div
        key={acc.id}
        className={`mini-account-card status-${availability}${acc.isCurrent ? " is-current" : ""}${expanded ? " is-expanded" : ""}`}
        style={{ "--mini-accent": theme.accent } as CSSProperties}
      >
        <div
          className="mini-account-row"
          role="button"
          tabIndex={0}
          aria-expanded={expanded}
          onClick={() => setExpandedId(expanded ? null : acc.id)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setExpandedId(expanded ? null : acc.id);
            }
          }}
        >
          <div className="mini-account-identity">
            <span className="mini-account-icon">
              <ProviderIcon provider={acc.provider} size={16} />
            </span>
            <span className="mini-account-name" title={displayName}>
              {displayName}
            </span>
            {acc.isCurrent && (
              <span
                className="mini-active-dot"
                title={t("inUseBadge")}
                aria-label={t("inUseBadge")}
              />
            )}
          </div>

          <div className="mini-account-right">
            {acc.authExpired ? (
              <button
                type="button"
                className="mini-badge is-expired"
                onClick={(event) => {
                  event.stopPropagation();
                  onReauthorize(acc);
                }}
              >
                {t("loginExpired")}
              </button>
            ) : acc.stale || visibleBars.length === 0 ? (
              <span className="mini-badge is-stale">{t("staleBadge")}</span>
            ) : (
              <div className="mini-quotas">
                {summaryBars.map((bar) => {
                  const pct = Math.min(100, Math.max(0, bar.remainingPct));
                  const tone = pct <= 0 ? "zero" : pct <= 50 ? "mid" : "high";
                  return (
                    <span
                      key={bar.labelKey}
                      className={`mini-quota-pill ${tone}`}
                      title={`${t(bar.labelKey)} ${bar.remainingPct}%`}
                    >
                      <span className="mini-quota-label">
                        {compactQuotaLabel(bar, isZh, t)}
                      </span>
                      <span className="mini-quota-pct">
                        {bar.remainingPct}%
                      </span>
                      <span
                        className="mini-quota-ring"
                        aria-hidden="true"
                        style={{
                          background: `conic-gradient(var(--quota-color) ${pct}%, var(--quota-track) 0)`,
                        }}
                      />
                    </span>
                  );
                })}
              </div>
            )}

            {canSwitch && (
              <div
                className="mini-hover-actions"
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  className="mini-icon-btn"
                  title={t(
                    acc.provider === "codex"
                      ? "codexSwitch.hint"
                      : "antigravitySwitch.hint",
                  )}
                  aria-label={t(
                    acc.provider === "codex"
                      ? "codexSwitch.action"
                      : "antigravitySwitch.action",
                  )}
                  disabled={Boolean(switchingAccountId)}
                  onClick={() => onSwitchDesktop?.(acc)}
                >
                  {switching ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <ArrowLeftRight size={12} />
                  )}
                </button>
              </div>
            )}

            <ChevronDown
              size={13}
              className={`mini-expand-chevron${expanded ? " is-open" : ""}`}
              aria-hidden="true"
            />
          </div>
        </div>

        {expanded && (
          <div className="mini-account-drawer">
            {visibleBars.length > 0 && (
              <div className="mini-drawer-quotas">
                {visibleBars.map((bar) => {
                  const pct = Math.min(100, Math.max(0, bar.remainingPct));
                  const tone = pct <= 0 ? "zero" : pct <= 50 ? "mid" : "high";
                  const resetText = formatShortReset(
                    bar.resetTimeIso ?? singleReset,
                    now,
                  );
                  return (
                    <div
                      key={bar.labelKey}
                      className={`mini-drawer-quota-row ${tone}`}
                    >
                      <div className="mini-drawer-quota-head">
                        <span className="mini-drawer-quota-name">
                          {t(bar.labelKey)}
                        </span>
                        <span className="mini-drawer-quota-meta">
                          {resetText && (
                            <span className="mini-drawer-reset">
                              {resetText}
                            </span>
                          )}
                          <strong>{bar.remainingPct}%</strong>
                        </span>
                      </div>
                      <div className="mini-drawer-bar-track" aria-hidden="true">
                        <div
                          className="mini-drawer-bar-fill"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="mini-drawer-footer">
              <span className="mini-drawer-plan">
                {t(`tab_${acc.provider}`)}
                {acc.plan ? ` · ${acc.plan}` : ""}
              </span>
              <div className="mini-drawer-actions">
                {acc.authExpired && (
                  <button
                    type="button"
                    className="mini-drawer-btn"
                    onClick={() => onReauthorize(acc)}
                    title={t("signInAgainHint")}
                  >
                    <RotateCw size={12} />
                  </button>
                )}
                {canLaunch && (
                  <button
                    type="button"
                    className="mini-drawer-btn"
                    disabled={Boolean(launchingProvider)}
                    onClick={() => onLaunchDesktop?.(acc)}
                    title={t("desktopClient.launchHint")}
                  >
                    {launching ? (
                      <Loader2 size={12} className="spin" />
                    ) : (
                      <Play size={12} />
                    )}
                  </button>
                )}
                {canSwitch && (
                  <button
                    type="button"
                    className="mini-drawer-btn"
                    disabled={Boolean(switchingAccountId)}
                    onClick={() => onSwitchDesktop?.(acc)}
                    title={t(
                      acc.provider === "codex"
                        ? "codexSwitch.hint"
                        : "antigravitySwitch.hint",
                    )}
                  >
                    <ArrowLeftRight size={12} />
                  </button>
                )}
                {onStats && (
                  <button
                    type="button"
                    className="mini-drawer-btn"
                    onClick={() => onStats(acc)}
                    title={t("quotaStats.open")}
                  >
                    <LineChart size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="mini-drawer-btn"
                  onClick={() => onEdit(acc)}
                  title={t("editAccount")}
                >
                  <Pencil size={12} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  if (!showGroupHeaders) {
    return (
      <div className="mini-accounts-list">{orderedAccounts.map(renderRow)}</div>
    );
  }

  return (
    <div className="mini-accounts-groups">
      {groupedByProvider.map(({ provider, items }) => (
        <section key={provider} className="mini-accounts-group">
          <h3 className="mini-group-heading">
            {t(`tab_${provider}`)}
            <span>{items.length}</span>
          </h3>
          <div className="mini-accounts-list">{items.map(renderRow)}</div>
        </section>
      ))}
    </div>
  );
}
