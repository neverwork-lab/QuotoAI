import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import type { AccountRecord, QuotaBar } from "../../types/account";
import type { CardAppearance } from "../../dashboard/cardAppearance";
import { ProviderIcon } from "../ProviderIcon";
import { QuotaRow } from "../QuotaRow";
import { AccountRenewal } from "./AccountRenewal";

interface ClassicAccountCardProps {
  acc: AccountRecord;
  now: number;
  appearance: CardAppearance;
  theme: { accent: string; softBg: string; border: string };
  preview?: boolean;
  displayAddress: string;
  mailboxBrand?: string | null;
  identityHint: string;
  showPlan: boolean;
  priceLabel: string | null;
  showRenewal: boolean;
  hasFooterActions: boolean;
  visibleBars: QuotaBar[];
  singleWindowReset?: string;
  onReauthorize?: (account: AccountRecord) => void;
  footerActions: ReactNode;
  usageDialog: ReactNode;
}

export function ClassicAccountCard({
  acc,
  now,
  appearance,
  theme,
  preview,
  displayAddress,
  mailboxBrand,
  identityHint,
  showPlan,
  priceLabel,
  showRenewal,
  hasFooterActions,
  visibleBars,
  singleWindowReset,
  onReauthorize,
  footerActions,
  usageDialog,
}: ClassicAccountCardProps) {
  const { t } = useTranslation();

  return (
    <article
      className={`account-card account-card--classic${acc.isCurrent ? " is-current" : ""}`}
      style={
        {
          "--provider-accent": theme.accent,
          "--provider-soft": theme.softBg,
          ...(acc.isCurrent
            ? {
                "--current-accent": theme.accent,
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
              {t(`tab_${acc.provider}`)}
              {acc.isCurrent && (
                <span
                  className="account-current-badge"
                  title={t("inUseHint")}
                  aria-label={t("inUseHint")}
                >
                  <Check size={15} strokeWidth={2.75} aria-hidden="true" />
                </span>
              )}
            </div>
            <div className="card-identity-account" title={identityHint}>
              <span className="card-account-prefix">{displayAddress}</span>
              {mailboxBrand && (
                <span className="account-identity-badge">{mailboxBrand}</span>
              )}
            </div>
          </div>

          {(showPlan || priceLabel) && (
            <div className="card-membership">
              {showPlan && (
                <span className="account-plan-badge" title={acc.plan}>
                  {acc.plan}
                </span>
              )}
              {priceLabel && (
                <span className="card-price" title={priceLabel}>
                  {priceLabel}
                </span>
              )}
            </div>
          )}
        </div>

        {acc.authExpired ? (
          <button
            type="button"
            className="stale-badge auth-expired-badge"
            title={t("signInAgainHint")}
            disabled={preview}
            onClick={() => onReauthorize?.(acc)}
          >
            {t("loginExpired")}
          </button>
        ) : acc.stale ? (
          <span className="stale-badge" title={acc.lastError}>
            {acc.provider === "antigravity" &&
            acc.lastError === "Provider returned no quota windows"
              ? t("missingQuotaWindows")
              : t("staleBadge")}
          </span>
        ) : null}

        <div className="classic-quotas">
          {visibleBars.map((bar) => (
            <QuotaRow
              key={bar.labelKey}
              bar={bar}
              iso={bar.resetTimeIso ?? singleWindowReset}
              now={now}
              appearance={appearance.quotaStyle?.[acc.provider]}
              variant="classic"
            />
          ))}
        </div>
      </div>

      {(showRenewal || hasFooterActions) && (
        <div className="card-bottom">
          {showRenewal ? (
            <AccountRenewal
              date={acc.renewalDate}
              label={t("expiresOnLabel")}
              title={t("expiresOn", { date: acc.renewalDate })}
            />
          ) : (
            <span className="account-renewal-spacer" aria-hidden="true" />
          )}
          {hasFooterActions && footerActions}
        </div>
      )}

      {usageDialog}
    </article>
  );
}
