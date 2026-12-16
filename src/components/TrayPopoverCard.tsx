import type { CSSProperties } from "react";
import {
  LayoutDashboard,
  Power,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  isTrayAccountNameVisible,
  isTrayQuotaVisible,
  isTrayResetTimeVisible,
  resolveTrayProgressStyle,
  resolveTrayScope,
  selectTrayAccounts,
  type TrayAppearance,
} from "../dashboard/trayAppearance";
import { PROVIDER_THEMES, type AccountRecord } from "../types/account";
import { ProviderIcon } from "./ProviderIcon";
import "./trayPopover.scss";

interface Props {
  accounts: AccountRecord[];
  appearance: TrayAppearance;
  now: number;
  isDev?: boolean;
  refreshing?: boolean;
  preview?: boolean;
  onRefresh?: () => void;
  onOpenSettings?: () => void;
  onOpenMain?: () => void;
  onQuit?: () => void;
}

function formatCompactReset(iso: string | undefined, now: number): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  const totalMinutes = Math.max(0, Math.ceil((timestamp - now) / 60_000));
  const totalHours = Math.floor(totalMinutes / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d${hours}h${minutes}m`;
  if (hours > 0) return `${hours}h${minutes}m`;
  return `${minutes}m`;
}

export function TrayPopoverCard({
  accounts,
  appearance,
  now,
  isDev,
  refreshing,
  preview,
  onRefresh,
  onOpenSettings,
  onOpenMain,
  onQuit,
}: Props) {
  const { t } = useTranslation();
  const scope = resolveTrayScope(appearance);
  const progressStyle = resolveTrayProgressStyle(appearance);
  const showAccountName = isTrayAccountNameVisible(appearance);
  const showResetTime = isTrayResetTimeVisible(appearance);
  const items = selectTrayAccounts(accounts, appearance);

  return (
    <section
      className={`tray-popover-shell${preview ? " is-preview" : ""}`}
      aria-label={t("trayPopover.ariaLabel")}
    >
      <header className="tray-popover-header">
        <div className="tray-popover-title-group">
          <span className="tray-popover-title">
            {t(
              scope === "all"
                ? "trayPopover.titleAll"
                : "trayPopover.titleActive",
            )}
          </span>
          {isDev && <span className="tray-popover-dev-badge">DEV</span>}
        </div>
        <div className="tray-popover-header-actions">
          <button
            type="button"
            className="tray-popover-icon-btn"
            title={t("refreshAll")}
            aria-label={t("refreshAll")}
            disabled={preview || refreshing}
            onClick={onRefresh}
          >
            <RefreshCw size={13} className={refreshing ? "spin" : ""} />
          </button>
          <button
            type="button"
            className="tray-popover-icon-btn"
            title={t("trayPopover.customize")}
            aria-label={t("trayPopover.customize")}
            disabled={preview}
            onClick={onOpenSettings}
          >
            <SlidersHorizontal size={13} />
          </button>
        </div>
      </header>

      <div className="tray-popover-list">
        {items.length === 0 ? (
          <div className="tray-popover-empty">
            {t(
              scope === "all"
                ? "trayPopover.emptyAll"
                : "trayPopover.emptyActive",
            )}
          </div>
        ) : (
          items.map((account) => {
            const theme = PROVIDER_THEMES[account.provider];
            const visibleBars = account.bars.filter((bar) =>
              isTrayQuotaVisible(account.provider, bar.labelKey, appearance),
            );
            const singleReset =
              account.bars.length === 1 ? account.resetTimeIso : undefined;

            return (
              <div
                key={account.id}
                className={`tray-popover-account${account.isCurrent ? " is-current" : ""}`}
                style={
                  account.isCurrent
                    ? ({ "--tray-accent": theme.accent } as CSSProperties)
                    : undefined
                }
              >
                <div className="tray-popover-account-head">
                  <div className="tray-popover-account-identity">
                    <ProviderIcon provider={account.provider} size={15} />
                    <span className="tray-popover-provider-name">
                      {t(`tab_${account.provider}`)}
                    </span>
                    {showAccountName && account.name && (
                      <span
                        className="tray-popover-account-name"
                        title={
                          account.email
                            ? `${account.name}\n${account.email}`
                            : account.name
                        }
                      >
                        · {account.name}
                      </span>
                    )}
                  </div>
                  {scope === "all" && account.isCurrent && (
                    <span
                      className="tray-popover-active-dot"
                      title={t("inUseBadge")}
                      aria-label={t("inUseBadge")}
                    />
                  )}
                </div>

                {account.authExpired ? (
                  <div className="tray-popover-status">{t("loginExpired")}</div>
                ) : visibleBars.length === 0 ? (
                  <div className="tray-popover-status">
                    {account.bars.length === 0
                      ? t("staleBadge")
                      : t("trayPopover.noVisibleQuotas")}
                  </div>
                ) : (
                  <div className="tray-popover-quotas">
                    {visibleBars.map((bar) => {
                      const pct = Math.min(100, Math.max(0, bar.remainingPct));
                      const tone =
                        pct <= 0 ? "zero" : pct <= 50 ? "mid" : "high";
                      const resetText = showResetTime
                        ? formatCompactReset(
                            bar.resetTimeIso ?? singleReset,
                            now,
                          )
                        : "";
                      return (
                        <div
                          key={bar.labelKey}
                          className={`tray-popover-quota-item ${tone}`}
                        >
                          <div className="tray-popover-quota-row">
                            <span className="tray-popover-quota-left">
                              <span className="tray-popover-quota-label">
                                {t(bar.labelKey)}
                              </span>
                              {resetText && (
                                <span className="tray-popover-quota-reset">
                                  · {resetText}
                                </span>
                              )}
                            </span>
                            <span className="tray-popover-quota-right">
                              <span className="tray-popover-quota-pct">
                                {bar.remainingPct}%
                              </span>
                              {progressStyle === "ring" && (
                                <span
                                  className="tray-popover-ring"
                                  aria-hidden="true"
                                  style={{
                                    background: `conic-gradient(var(--quota-color) ${pct}%, var(--quota-track) 0)`,
                                  }}
                                />
                              )}
                            </span>
                          </div>
                          {progressStyle === "bar" && (
                            <div
                              className="tray-popover-bar-track"
                              aria-hidden="true"
                            >
                              <div
                                className="tray-popover-bar-fill"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <footer className="tray-popover-footer">
        <button
          type="button"
          className="tray-popover-footer-btn"
          disabled={preview}
          onClick={onOpenMain}
        >
          <LayoutDashboard size={13} aria-hidden="true" />
          <span>{t("trayPopover.openMain")}</span>
        </button>
        <button
          type="button"
          className="tray-popover-footer-btn danger"
          disabled={preview}
          onClick={onQuit}
        >
          <Power size={13} aria-hidden="true" />
          <span>{t("trayPopover.quit")}</span>
        </button>
      </footer>
    </section>
  );
}
