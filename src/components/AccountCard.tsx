import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight,
  CircleDot,
  ExternalLink,
  Loader2,
  Pencil,
  Trash2,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CURRENCY_SYMBOLS,
  PROVIDER_THEMES,
  PROVIDER_USAGE_DASHBOARD_URLS,
} from "../types/account";
import type { AccountRecord } from "../types/account";
import { isFreePlan } from "../dashboard/accountSummary";
import {
  isQuotaVisible,
  type CardAppearance,
} from "../dashboard/cardAppearance";
import { ProviderIcon } from "./ProviderIcon";
import { QuotaRow } from "./QuotaRow";
import { OpenUsageDialog } from "./OpenUsageDialog";

interface Props {
  acc: AccountRecord;
  now: number;
  appearance: CardAppearance;
  preview?: boolean;
  onEdit?: (account: AccountRecord) => void;
  onDelete?: (account: AccountRecord) => void;
  onReauthorize?: (account: AccountRecord) => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  switchingAccountId?: string | null;
}

async function openUsageDashboard(url: string) {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function AccountCard({
  acc,
  now,
  appearance,
  preview,
  onEdit,
  onDelete,
  onReauthorize,
  onSwitchDesktop,
  switchingAccountId,
}: Props) {
  const { t } = useTranslation();
  const [confirmUsage, setConfirmUsage] = useState(false);
  const theme = PROVIDER_THEMES[acc.provider];
  const usageUrl = PROVIDER_USAGE_DASHBOARD_URLS[acc.provider];
  const showOpen =
    usageUrl && !acc.authExpired && !appearance.actions?.includes("open");
  const showEdit = !appearance.actions?.includes("edit");
  const showDelete = !appearance.actions?.includes("delete");
  const switchI18nKey =
    acc.provider === "codex"
      ? "codexSwitch"
      : acc.provider === "antigravity"
        ? "antigravitySwitch"
        : null;
  // Codex keeps the switch entry available for reauthorization.
  const showSwitch =
    Boolean(switchI18nKey && onSwitchDesktop) &&
    !acc.isCurrent &&
    (acc.provider === "codex" || !acc.authExpired);
  const switching = switchingAccountId === acc.id;
  const emailDomain = acc.email.trim().toLowerCase().split("@")[1];
  const usesAppleRelay =
    acc.provider === "codex" &&
    (emailDomain === "privaterelay.appleid.com" ||
      emailDomain === "private.icloud.com");
  // A legacy account timestamp can only identify a window when there is one bar.
  const singleWindowReset =
    acc.bars.length === 1 ? acc.resetTimeIso : undefined;
  return (
    <article
      className={`account-card${acc.isCurrent ? " is-current" : ""}`}
      style={
        acc.isCurrent
          ? ({
              "--current-accent": theme.accent,
              "--current-soft": theme.softBg,
              "--current-border": theme.border,
            } as CSSProperties)
          : undefined
      }
      aria-current={acc.isCurrent ? "true" : undefined}
    >
      <div>
        <div className="card-header">
          <div className="card-title-group">
            <div className="provider-badge">
              <ProviderIcon provider={acc.provider} size={22} />
            </div>
            <div
              className="account-name"
              title={acc.email ? `${acc.name}\n${acc.email}` : acc.name}
            >
              <span>{acc.name}</span>
            </div>
            {acc.isCurrent && (
              <span
                className="account-current-badge"
                title={t("inUseHint")}
                aria-label={t("inUseHint")}
              >
                <CircleDot size={11} aria-hidden="true" />
                {t("inUseBadge")}
              </span>
            )}
            {usesAppleRelay && (
              <span
                className="account-identity-badge"
                title={`${t("appleRelayHint")}\n${acc.email}`}
                aria-label={t("appleRelayHint")}
              >
                Apple
              </span>
            )}
          </div>

          {(showSwitch || showOpen || showEdit || showDelete) && (
            <div className="card-header-actions">
              {showSwitch && switchI18nKey && (
                <button
                  type="button"
                  className="card-icon-btn account-switch-button"
                  title={t(`${switchI18nKey}.hint`)}
                  aria-label={t(`${switchI18nKey}.action`)}
                  aria-busy={switching}
                  disabled={Boolean(switchingAccountId)}
                  onClick={() => onSwitchDesktop?.(acc)}
                >
                  {switching ? (
                    <Loader2 size={13} className="spin" aria-hidden="true" />
                  ) : (
                    <ArrowLeftRight size={13} aria-hidden="true" />
                  )}
                  <span>
                    {t(
                      switching
                        ? `${switchI18nKey}.switching`
                        : `${switchI18nKey}.action`,
                    )}
                  </span>
                </button>
              )}
              {showOpen && (
                <button
                  className="card-icon-btn"
                  type="button"
                  title={t("openUsageDashboard")}
                  aria-label={t("openUsageDashboard")}
                  disabled={preview}
                  onClick={() => setConfirmUsage(true)}
                >
                  <ExternalLink size={13} />
                </button>
              )}
              {showEdit && (
                <button
                  className="card-icon-btn"
                  type="button"
                  title={t("editAccount")}
                  aria-label={t("editAccount")}
                  disabled={preview}
                  onClick={() => onEdit?.(acc)}
                >
                  <Pencil size={13} />
                </button>
              )}
              {showDelete && (
                <button
                  className="card-icon-btn danger"
                  type="button"
                  title={t("deleteAccount")}
                  aria-label={t("deleteAccount")}
                  disabled={preview}
                  onClick={() => onDelete?.(acc)}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          )}
          <div className="account-meta">
            {(() => {
              const parts: string[] = [];
              const free = isFreePlan(acc.plan);
              if (acc.plan && !appearance.membership?.includes("plan"))
                parts.push(acc.plan);
              if (
                !free &&
                !appearance.membership?.includes("price") &&
                (acc.billing.amount > 0 || acc.billing.currency !== "NONE")
              ) {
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
              if (
                !free &&
                acc.renewalDate &&
                !appearance.membership?.includes("renewal")
              ) {
                parts.push(t("expiresOn", { date: acc.renewalDate }));
              }
              return parts.map((text, idx) => (
                <span key={idx} title={text}>
                  {idx > 0 ? "· " : ""}
                  {text}
                </span>
              ));
            })()}
          </div>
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
        {acc.bars
          .filter((bar) =>
            isQuotaVisible(acc.provider, bar.labelKey, appearance),
          )
          .map((bar) => (
            <QuotaRow
              key={bar.labelKey}
              bar={bar}
              iso={bar.resetTimeIso ?? singleWindowReset}
              now={now}
              appearance={appearance.quotaStyle?.[acc.provider]}
            />
          ))}
      </div>
      {confirmUsage && usageUrl && (
        <OpenUsageDialog
          account={acc}
          onClose={() => setConfirmUsage(false)}
          onConfirm={() => {
            setConfirmUsage(false);
            void openUsageDashboard(usageUrl);
          }}
        />
      )}
    </article>
  );
}
