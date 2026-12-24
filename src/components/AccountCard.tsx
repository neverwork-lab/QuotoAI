/**
 * IRON RULE (see AGENTS.md):
 * Never overwrite or break existing homepage card themes (`modern`, `classic`, etc.).
 * Before changing card visuals/layout, confirm whether to add a new theme or
 * maintain one specific theme, and keep all changes strictly isolated to that theme.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight,
  ChartLine,
  Check,
  ExternalLink,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  Trash2,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CURRENCY_SYMBOLS,
  PROVIDER_THEMES,
  PROVIDER_USAGE_DASHBOARD_URLS,
} from "../types/account";
import type { AccountRecord, ProviderKind } from "../types/account";
import { supportsDesktopLaunch } from "../services/tauriApi";
import {
  maskAccountLabel,
  resolveAccountPrefix,
} from "../dashboard/accountIdentity";
import {
  getAccountAvailability,
  getEffectiveRemainingPct,
  isFreePlan,
} from "../dashboard/accountSummary";
import {
  isQuotaVisible,
  resolveCardTheme,
  type CardAppearance,
} from "../dashboard/cardAppearance";
import { ProviderIcon } from "./ProviderIcon";
import { QuotaRow } from "./QuotaRow";
import { OpenUsageDialog } from "./OpenUsageDialog";
import { Tooltip } from "./Tooltip";

function AccountRenewal({
  date,
  label,
  title,
}: {
  date: string;
  label: string;
  title: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const dateRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const dateEl = dateRef.current;
    if (!wrap || !dateEl) return;

    const sync = () => {
      // Show label first, then hide only if the date would ellipsis.
      wrap.dataset.compact = "0";
      const truncated = dateEl.scrollWidth > dateEl.clientWidth + 0.5;
      wrap.dataset.compact = truncated ? "1" : "0";
    };

    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(wrap);
    if (wrap.parentElement) observer.observe(wrap.parentElement);
    return () => observer.disconnect();
  }, [date, label]);

  return (
    <div
      ref={wrapRef}
      className="account-renewal"
      title={title}
      data-compact="0"
    >
      <span className="account-renewal-label">{label}</span>
      <span ref={dateRef} className="account-renewal-date">
        {date}
      </span>
    </div>
  );
}

interface Props {
  acc: AccountRecord;
  now: number;
  appearance: CardAppearance;
  revealAccountNames?: boolean;
  preview?: boolean;
  onEdit?: (account: AccountRecord) => void;
  onDelete?: (account: AccountRecord) => void;
  onReauthorize?: (account: AccountRecord) => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  onLaunchDesktop?: (account: AccountRecord) => void;
  onStats?: (account: AccountRecord) => void;
  switchingAccountId?: string | null;
  launchingProvider?: ProviderKind | null;
}

async function openUsageDashboard(url: string) {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function getPlanTier(
  plan: string,
): "supreme" | "ultra" | "pro" | "plus" | "free" {
  const lower = plan.trim().toLowerCase();
  if (
    lower.includes("500") ||
    lower.includes("ultra") ||
    lower.includes("20x") ||
    lower.includes("maximum") ||
    lower.includes("enterprise")
  ) {
    return "supreme";
  }
  if (lower.includes("200") || lower.includes("5x") || lower.includes("pro+")) {
    return "ultra";
  }
  if (
    lower.includes("100") ||
    lower.includes("pro") ||
    lower.includes("max") ||
    lower.includes("power")
  ) {
    return "pro";
  }
  if (
    lower.includes("plus") ||
    lower.includes("team") ||
    lower.includes("business") ||
    lower.includes("workspace")
  ) {
    return "plus";
  }
  return "free";
}

function formatPrice(
  acc: AccountRecord,
  t: (key: string) => string,
): string | null {
  if (isFreePlan(acc.plan)) return null;
  if (acc.billing.amount <= 0 && acc.billing.currency === "NONE") return null;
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
  return `${sym}${acc.billing.amount}${cycleStr}`;
}

export function AccountCard({
  acc,
  now,
  appearance,
  revealAccountNames = true,
  preview,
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
  const [confirmUsage, setConfirmUsage] = useState(false);
  const theme = PROVIDER_THEMES[acc.provider];
  const usageUrl = PROVIDER_USAGE_DASHBOARD_URLS[acc.provider];
  const showLaunch =
    Boolean(onLaunchDesktop) &&
    supportsDesktopLaunch(acc.provider) &&
    !appearance.actions?.includes("launch");
  const showOpen =
    Boolean(usageUrl) &&
    !acc.authExpired &&
    !appearance.actions?.includes("open");
  const showStats =
    (Boolean(onStats) || preview) && !appearance.actions?.includes("stats");
  const showEdit = !appearance.actions?.includes("edit");
  const showDelete = !appearance.actions?.includes("delete");
  const showPlan =
    Boolean(acc.plan) && !appearance.membership?.includes("plan");
  const showPrice =
    !appearance.membership?.includes("price") && Boolean(formatPrice(acc, t));
  const showRenewal =
    !isFreePlan(acc.plan) &&
    Boolean(acc.renewalDate) &&
    !appearance.membership?.includes("renewal");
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
  const launching = launchingProvider === acc.provider;
  const singleWindowReset =
    acc.bars.length === 1 ? acc.resetTimeIso : undefined;
  const hasFooterActions =
    showLaunch || showSwitch || showOpen || showStats || showEdit || showDelete;
  const priceLabel = showPrice ? formatPrice(acc, t) : null;
  const { label: accountPrefix, brand: mailboxBrand } = resolveAccountPrefix(
    acc.name,
    acc.email,
  );
  const displayPrefix = revealAccountNames
    ? accountPrefix
    : maskAccountLabel(accountPrefix);
  const accountAddress = acc.email?.trim() || acc.name;
  const displayAddress = revealAccountNames
    ? accountAddress
    : maskAccountLabel(accountAddress);
  const identityHint = revealAccountNames
    ? [acc.name, acc.email, mailboxBrand === "Apple" ? t("appleRelayHint") : ""]
        .filter(Boolean)
        .join("\n")
    : displayPrefix;
  const visibleBars = acc.bars.filter((bar) =>
    isQuotaVisible(acc.provider, bar.labelKey, appearance),
  );
  const heroPct = getEffectiveRemainingPct(acc);
  const availabilityStatus = getAccountAvailability(acc);
  const isExpired = Boolean(acc.authExpired);
  const isExhausted = availabilityStatus === "exhausted";
  const isLowQuota =
    availabilityStatus === "available" && heroPct !== null && heroPct <= 30;
  const planTier = getPlanTier(acc.plan);
  const quotaDenied =
    acc.provider === "antigravity" && acc.lastError?.includes("HTTP 403");
  const missingWeekly =
    acc.provider === "antigravity" &&
    !acc.stale &&
    acc.bars.length > 0 &&
    !acc.bars.some(
      (bar) =>
        bar.labelKey === "agGeminiWeekly" || bar.labelKey === "agClaudeWeekly",
    );

  const cardTheme = resolveCardTheme(appearance);

  if (cardTheme === "classic") {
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

            {(showPlan || showPrice) && (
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
            {hasFooterActions && (
              <div className="card-footer-actions">
                {showLaunch && (
                  <Tooltip
                    content={t(
                      launching
                        ? "desktopClient.launching"
                        : "desktopClient.launchHint",
                    )}
                  >
                    <button
                      type="button"
                      className="card-footer-btn account-launch-button"
                      aria-label={t("desktopClient.launch")}
                      aria-busy={launching}
                      disabled={preview || Boolean(launchingProvider)}
                      onClick={() => onLaunchDesktop?.(acc)}
                    >
                      {launching ? (
                        <Loader2
                          size={13}
                          className="spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Play size={13} aria-hidden="true" />
                      )}
                    </button>
                  </Tooltip>
                )}
                {showSwitch && switchI18nKey && (
                  <Tooltip
                    content={t(
                      switching
                        ? `${switchI18nKey}.switching`
                        : `${switchI18nKey}.action`,
                    )}
                  >
                    <button
                      type="button"
                      className="card-footer-btn account-switch-button"
                      aria-label={t(`${switchI18nKey}.action`)}
                      aria-busy={switching}
                      disabled={preview || Boolean(switchingAccountId)}
                      onClick={() => onSwitchDesktop?.(acc)}
                    >
                      {switching ? (
                        <Loader2
                          size={13}
                          className="spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <ArrowLeftRight size={13} aria-hidden="true" />
                      )}
                    </button>
                  </Tooltip>
                )}
                {showStats && (
                  <Tooltip content={t("quotaStats.open")}>
                    <button
                      className="card-footer-btn"
                      type="button"
                      aria-label={t("quotaStats.open")}
                      disabled={preview}
                      onClick={() => onStats?.(acc)}
                    >
                      <ChartLine size={13} aria-hidden="true" />
                    </button>
                  </Tooltip>
                )}
                {(showOpen || showEdit || showDelete) && (
                  <details
                    className="card-more-actions"
                    onBlur={(event) => {
                      if (
                        !event.currentTarget.contains(
                          event.relatedTarget as Node | null,
                        )
                      )
                        event.currentTarget.open = false;
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.currentTarget.open = false;
                        event.currentTarget.querySelector("summary")?.focus();
                      }
                    }}
                  >
                    <summary
                      className="card-footer-btn"
                      aria-label={t("moreActions")}
                      title={t("moreActions")}
                    >
                      <MoreHorizontal size={16} aria-hidden="true" />
                    </summary>
                    <div className="card-more-menu">
                      {showOpen && (
                        <button
                          type="button"
                          disabled={preview}
                          onClick={(event) => {
                            event.currentTarget
                              .closest("details")
                              ?.removeAttribute("open");
                            setConfirmUsage(true);
                          }}
                        >
                          <ExternalLink size={14} aria-hidden="true" />
                          {t("openUsageDashboard")}
                        </button>
                      )}
                      {showEdit && (
                        <button
                          type="button"
                          disabled={preview}
                          onClick={(event) => {
                            event.currentTarget
                              .closest("details")
                              ?.removeAttribute("open");
                            onEdit?.(acc);
                          }}
                        >
                          <Pencil size={14} aria-hidden="true" />
                          {t("editAccount")}
                        </button>
                      )}
                      {showDelete && (
                        <button
                          type="button"
                          className="danger"
                          disabled={preview}
                          onClick={(event) => {
                            event.currentTarget
                              .closest("details")
                              ?.removeAttribute("open");
                            onDelete?.(acc);
                          }}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          {t("deleteAccount")}
                        </button>
                      )}
                    </div>
                  </details>
                )}
              </div>
            )}
          </div>
        )}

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
            {!isExpired && (
              <span
                className={`card-status-label status-${availabilityStatus}`}
              >
                {t(`availability_${availabilityStatus}`)}
              </span>
            )}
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
          (() => {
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
              {
                id: "gemini",
                title: "Gemini",
                accent: "#60a5fa",
                bars: geminiBars,
              },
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
          })()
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
          {hasFooterActions && (
            <div className="card-footer-actions">
              {showLaunch && (
                <Tooltip
                  content={t(
                    launching
                      ? "desktopClient.launching"
                      : "desktopClient.launchHint",
                  )}
                >
                  <button
                    type="button"
                    className="card-footer-btn account-launch-button"
                    aria-label={t("desktopClient.launch")}
                    aria-busy={launching}
                    disabled={Boolean(launchingProvider)}
                    onClick={() => onLaunchDesktop?.(acc)}
                  >
                    {launching ? (
                      <Loader2 size={13} className="spin" aria-hidden="true" />
                    ) : (
                      <Play size={13} aria-hidden="true" />
                    )}
                  </button>
                </Tooltip>
              )}
              {showSwitch && switchI18nKey && (
                <Tooltip
                  content={t(
                    switching
                      ? `${switchI18nKey}.switching`
                      : `${switchI18nKey}.action`,
                  )}
                >
                  <button
                    type="button"
                    className="card-footer-btn account-switch-button"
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
                  </button>
                </Tooltip>
              )}
              {showStats && (
                <Tooltip content={t("quotaStats.open")}>
                  <button
                    className="card-footer-btn"
                    type="button"
                    aria-label={t("quotaStats.open")}
                    disabled={preview}
                    onClick={() => onStats?.(acc)}
                  >
                    <ChartLine size={13} aria-hidden="true" />
                  </button>
                </Tooltip>
              )}
              {(showOpen || showEdit || showDelete) && (
                <details
                  className="card-more-actions"
                  onBlur={(event) => {
                    if (
                      !event.currentTarget.contains(
                        event.relatedTarget as Node | null,
                      )
                    )
                      event.currentTarget.open = false;
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector("summary")?.focus();
                    }
                  }}
                >
                  <summary
                    className="card-footer-btn"
                    aria-label={t("moreActions")}
                    title={t("moreActions")}
                  >
                    <MoreHorizontal size={16} aria-hidden="true" />
                  </summary>
                  <div className="card-more-menu">
                    {showOpen && (
                      <button
                        type="button"
                        disabled={preview}
                        onClick={(event) => {
                          event.currentTarget
                            .closest("details")
                            ?.removeAttribute("open");
                          setConfirmUsage(true);
                        }}
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                        {t("openUsageDashboard")}
                      </button>
                    )}
                    {showEdit && (
                      <button
                        type="button"
                        disabled={preview}
                        onClick={(event) => {
                          event.currentTarget
                            .closest("details")
                            ?.removeAttribute("open");
                          onEdit?.(acc);
                        }}
                      >
                        <Pencil size={14} aria-hidden="true" />
                        {t("editAccount")}
                      </button>
                    )}
                    {showDelete && (
                      <button
                        type="button"
                        className="danger"
                        disabled={preview}
                        onClick={(event) => {
                          event.currentTarget
                            .closest("details")
                            ?.removeAttribute("open");
                          onDelete?.(acc);
                        }}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        {t("deleteAccount")}
                      </button>
                    )}
                  </div>
                </details>
              )}
            </div>
          )}
        </div>
      )}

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
