import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { CircleDot, ExternalLink, Pencil, Trash2 } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CURRENCY_SYMBOLS,
  PROVIDER_THEMES,
  PROVIDER_USAGE_DASHBOARD_URLS,
} from "../types/account";
import type { AccountRecord } from "../types/account";
import { isFreePlan } from "../dashboard/accountSummary";
import { ProviderIcon } from "./ProviderIcon";
import { QuotaRow } from "./QuotaRow";
import { OpenUsageDialog } from "./OpenUsageDialog";

interface Props {
  acc: AccountRecord;
  now: number;
  onEdit: (account: AccountRecord) => void;
  onDelete: (account: AccountRecord) => void;
  onReauthorize: (account: AccountRecord) => void;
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
  onEdit,
  onDelete,
  onReauthorize,
}: Props) {
  const { t } = useTranslation();
  const [confirmUsage, setConfirmUsage] = useState(false);
  const theme = PROVIDER_THEMES[acc.provider];
  const usageUrl = PROVIDER_USAGE_DASHBOARD_URLS[acc.provider];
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

          <div className="card-header-actions">
            {usageUrl && !acc.authExpired && (
              <button
                className="card-icon-btn"
                type="button"
                title={t("openUsageDashboard")}
                aria-label={t("openUsageDashboard")}
                onClick={() => setConfirmUsage(true)}
              >
                <ExternalLink size={13} />
              </button>
            )}
            <button
              className="card-icon-btn"
              title={t("editAccount")}
              onClick={() => onEdit(acc)}
            >
              <Pencil size={13} />
            </button>
            <button
              className="card-icon-btn danger"
              title={t("deleteAccount")}
              onClick={() => onDelete(acc)}
            >
              <Trash2 size={13} />
            </button>
          </div>
          <div className="account-meta">
            {(() => {
              const parts: string[] = [];
              const free = isFreePlan(acc.plan);
              if (acc.plan) parts.push(acc.plan);
              if (
                !free &&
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
              if (!free && acc.renewalDate) {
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
            onClick={() => onReauthorize(acc)}
          >
            {t("loginExpired")}
          </button>
        ) : acc.stale ? (
          <span className="stale-badge" title={acc.lastError}>
            {t("staleBadge")}
          </span>
        ) : null}
        {acc.bars.map((bar) => (
          <QuotaRow
            key={bar.labelKey}
            bar={bar}
            iso={bar.resetTimeIso ?? singleWindowReset}
            now={now}
            accent={theme.accent}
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
