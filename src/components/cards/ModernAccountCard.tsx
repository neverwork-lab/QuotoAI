import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, RefreshCw } from "lucide-react";
import type { AccountRecord, QuotaBar } from "../../types/account";
import type { AvailabilityStatus } from "../../dashboard/accountSummary";
import type { CardAppearance } from "../../dashboard/cardAppearance";
import type { PlanTier } from "./cardHelpers";
import { ProviderIcon } from "../ProviderIcon";
import { QuotaRow } from "../QuotaRow";
import { AccountRenewal } from "./AccountRenewal";

interface ModernAccountCardProps {
  acc: AccountRecord;
  now: number;
  appearance: CardAppearance;
  theme: { accent: string; softBg: string; border: string };
  preview?: boolean;
  refreshing?: boolean;
  onRefresh?: (account: AccountRecord) => void;
  displayPrefix: string;
  displayAddress: string;
  identityHint: string;
  showPlan: boolean;
  planTier: PlanTier;
  priceLabel: string | null;
  showRenewal: boolean;
  hasFooterActions: boolean;
  visibleBars: QuotaBar[];
  singleWindowReset?: string;
  availabilityStatus: Exclude<AvailabilityStatus, "all">;
  heroPct: number | null;
  isExpired: boolean;
  isExhausted: boolean;
  isLowQuota: boolean;
  quotaDenied: boolean;
  missingWeekly: boolean;
  onReauthorize?: (account: AccountRecord) => void;
  footerActions: ReactNode;
  usageDialog: ReactNode;
}

export function ModernAccountCard({
  acc,
  now,
  appearance,
  theme,
  preview,
  refreshing = false,
  onRefresh,
  displayPrefix,
  displayAddress,
  identityHint,
  showPlan,
  planTier,
  priceLabel,
  showRenewal,
  hasFooterActions,
  visibleBars,
  singleWindowReset,
  availabilityStatus,
  heroPct,
  isExpired,
  isExhausted,
  isLowQuota,
  quotaDenied,
  missingWeekly,
  onReauthorize,
  footerActions,
  usageDialog,
}: ModernAccountCardProps) {
  const { t } = useTranslation();

  const renderAntigravityPools = () => {
    const geminiBars = visibleBars.filter((b) =>
      b.labelKey.startsWith("agGemini"),
    );
    const claudeBars = visibleBars.filter((b) =>
      b.labelKey.startsWith("agClaude"),
    );
    const otherBars = visibleBars.filter(
      (b) =>
        !b.labelKey.startsWith("agGemini") &&
        !b.labelKey.startsWith("agClaude"),
    );
    const shortWindowLabel = (key: string) =>
      key.endsWith("5h")
        ? t("window5h")
        : key.endsWith("Weekly")
          ? t("windowWeekly")
          : undefined;
    const groups = [
      { id: "gemini", title: "Gemini", accent: "#60a5fa", bars: geminiBars },
      {
        id: "claude",
        title: "Claude / GPT",
        accent: "#f09a7e",
        bars: claudeBars,
      },
    ].filter((g) => g.bars.length > 0);

    return (
      <div
        className={`quota-model-groups${groups.length === 1 && otherBars.length === 0 ? " is-single-pool" : ""}`}
      >
        {groups.map((group) => (
          <section
            key={group.id}
            className="quota-pool"
            style={{ "--model-accent": group.accent } as CSSProperties}
          >
            <div className="quota-model-header">
              <span className="quota-model-dot" aria-hidden="true" />
              <span className="quota-model-title">{group.title}</span>
            </div>
            <div className="card-quotas">
              {group.bars.map((bar) => (
                <QuotaRow
                  key={bar.labelKey}
                  bar={bar}
                  iso={bar.resetTimeIso ?? singleWindowReset}
                  now={now}
                  appearance={appearance.quotaStyle?.[acc.provider]}
                  labelOverride={shortWindowLabel(bar.labelKey)}
                />
              ))}
            </div>
          </section>
        ))}
        {otherBars.length > 0 && (
          <div className="card-quotas">
            {otherBars.map((bar) => (
              <QuotaRow
                key={bar.labelKey}
                bar={bar}
                iso={bar.resetTimeIso ?? singleWindowReset}
                now={now}
                appearance={appearance.quotaStyle?.[acc.provider]}
              />
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <article
      data-availability={availabilityStatus}
      className={`account-card account-card--modern${acc.isCurrent ? " is-current" : ""}${isExpired ? " is-expired" : isExhausted ? " is-exhausted" : isLowQuota ? " is-low-quota" : ""}`}
      style={
        {
          "--provider-accent": theme.accent,
          "--provider-soft": theme.softBg,
          ...(acc.isCurrent
            ? {
                "--current-accent":
                  availabilityStatus === "exhausted"
                    ? "#e17c86"
                    : isLowQuota
                      ? "#e6a563"
                      : theme.accent,
                "--current-soft": theme.softBg,
                "--current-border": theme.border,
              }
            : null),
        } as CSSProperties
      }
      aria-current={acc.isCurrent ? "true" : undefined}
    >
      <div className="card-body">
        <div className="card-header">
          <div className="provider-badge">
            <ProviderIcon provider={acc.provider} size={22} />
          </div>

          <div className="card-identity">
            <div className="card-identity-provider">
              <span className="card-provider-title" title={identityHint}>
                {displayPrefix}
              </span>
              {showPlan && (
                <span
                  className={`account-plan-badge plan-tier--${planTier}`}
                  title={acc.plan}
                >
                  {acc.provider === "codex"
                    ? acc.plan.replace(/^pro[ _-]?(100|200|500)$/i, "Pro$1")
                    : acc.plan}
                </span>
              )}
              {acc.isCurrent && (
                <span
                  className="account-current-badge"
                  title={t("inUseHint")}
                  aria-label={t("inUseHint")}
                >
                  <Check size={12} strokeWidth={3} aria-hidden="true" />
                </span>
              )}
            </div>
            <div className="card-identity-account" title={identityHint}>
              <span className="card-account-address">{displayAddress}</span>
            </div>
          </div>

          <div className="card-hero-status">
            <div className="card-hero-status-row">
              {!isExpired && (
                <span
                  className={`card-status-label status-${availabilityStatus}`}
                >
                  {t(`availability_${availabilityStatus}`)}
                </span>
              )}
              {!preview && onRefresh && (
                <button
                  type="button"
                  className={`card-refresh-btn${refreshing ? " is-refreshing" : ""}`}
                  title={t("refreshAccountQuota")}
                  aria-label={t("refreshAccountQuota")}
                  aria-busy={refreshing}
                  disabled={refreshing}
                  onClick={() => onRefresh(acc)}
                >
                  <RefreshCw
                    size={12}
                    className={refreshing ? "spin" : undefined}
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>
            {isExpired ? (
              <button
                type="button"
                className="stale-badge auth-expired-badge"
                title={t("signInAgainHint")}
                disabled={preview}
                onClick={() => onReauthorize?.(acc)}
              >
                {t("loginExpired")}
              </button>
            ) : (quotaDenied || missingWeekly) && onReauthorize ? (
              <button
                type="button"
                className="stale-badge auth-expired-badge"
                disabled={preview}
                title={t("cardStyle.antigravityReauthorizeWeekly")}
                onClick={() => onReauthorize(acc)}
              >
                {t(quotaDenied ? "quotaDenied" : "weeklyUnavailable")}
              </button>
            ) : acc.stale ? (
              <span className="stale-badge" title={acc.lastError}>
                {acc.provider === "antigravity" &&
                acc.lastError === "Provider returned no quota windows"
                  ? t("missingQuotaWindows")
                  : t("staleBadge")}
              </span>
            ) : null}
          </div>
        </div>

        {!isExpired && !quotaDenied && acc.stale && heroPct !== null && (
          <span
            className="stale-badge stale-badge--inline"
            title={acc.lastError}
          >
            {acc.provider === "antigravity" &&
            acc.lastError === "Provider returned no quota windows"
              ? t("missingQuotaWindows")
              : t("staleBadge")}
          </span>
        )}

        {acc.provider === "antigravity" ? (
          renderAntigravityPools()
        ) : (
          <div className="card-quotas">
            {visibleBars.map((bar) => (
              <QuotaRow
                key={bar.labelKey}
                bar={bar}
                iso={bar.resetTimeIso ?? singleWindowReset}
                now={now}
                appearance={appearance.quotaStyle?.[acc.provider]}
              />
            ))}
          </div>
        )}
      </div>

      {(showRenewal || priceLabel || hasFooterActions) && (
        <div className="card-bottom">
          <div className="card-footer-meta">
            {showRenewal && (
              <AccountRenewal
                date={acc.renewalDate}
                label={t("expiresOnLabel")}
                title={t("expiresOn", { date: acc.renewalDate })}
              />
            )}
            {priceLabel && (
              <span className="card-price" title={priceLabel}>
                {priceLabel}
              </span>
            )}
          </div>
          {hasFooterActions && footerActions}
        </div>
      )}

      {usageDialog}
    </article>
  );
}
