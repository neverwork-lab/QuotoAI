import { useLayoutEffect, useRef, type CSSProperties } from "react";
import {
  ArrowLeftRight,
  LayoutDashboard,
  Loader2,
  Play,
  Power,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  isTrayAccountNameVisible,
  isTrayQuotaVisible,
  isTrayResetTimeVisible,
  resolveTrayGridColumns,
  resolveTrayPopoverWidth,
  resolveTrayProgressStyle,
  resolveTrayScope,
  selectTrayAccounts,
  type TrayAppearance,
} from "../dashboard/trayAppearance";
import { supportsDesktopLaunch } from "../services/tauriApi";
import {
  PROVIDER_THEMES,
  type AccountRecord,
  type ProviderKind,
} from "../types/account";
import { ProviderIcon } from "./ProviderIcon";
import "./trayPopover.scss";

interface Props {
  accounts: AccountRecord[];
  appearance: TrayAppearance;
  now: number;
  isDev?: boolean;
  refreshing?: boolean;
  preview?: boolean;
  canSwitchDesktop?: boolean;
  canLaunchDesktop?: boolean;
  switchingAccountId?: string | null;
  launchingProvider?: ProviderKind | null;
  onRefresh?: () => void;
  onOpenSettings?: () => void;
  onOpenMain?: () => void;
  onQuit?: () => void;
  onSwitchDesktop?: (account: AccountRecord) => void;
  onLaunchDesktop?: (account: AccountRecord) => void;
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

function switchI18nKeyFor(provider: AccountRecord["provider"]): string | null {
  if (provider === "codex") return "codexSwitch";
  if (provider === "antigravity") return "antigravitySwitch";
  return null;
}

export function TrayPopoverCard({
  accounts,
  appearance,
  now,
  isDev,
  refreshing,
  preview,
  canSwitchDesktop,
  canLaunchDesktop,
  switchingAccountId,
  launchingProvider = null,
  onRefresh,
  onOpenSettings,
  onOpenMain,
  onQuit,
  onSwitchDesktop,
  onLaunchDesktop,
}: Props) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const scope = resolveTrayScope(appearance);
  const progressStyle = resolveTrayProgressStyle(appearance);
  const showAccountName = isTrayAccountNameVisible(appearance);
  const showResetTime = isTrayResetTimeVisible(appearance);
  const items = selectTrayAccounts(accounts, appearance);
  const columns = resolveTrayGridColumns(items.length);
  const shellWidth = preview
    ? Math.max(0, resolveTrayPopoverWidth(columns) - 16)
    : undefined;

  // Same equal-height rule as the main dashboard cards.
  useLayoutEffect(() => {
    const grid = listRef.current;
    if (!grid) return;

    let frame = 0;
    let lastApplied = "";

    const syncEqualHeight = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const cards = [
          ...grid.querySelectorAll<HTMLElement>(".tray-popover-account"),
        ];
        if (cards.length === 0) {
          lastApplied = "";
          grid.style.removeProperty("--equal-tray-card-height");
          return;
        }

        grid.classList.add("is-measuring");
        const tallest = Math.ceil(
          cards.reduce((max, card) => Math.max(max, card.offsetHeight), 0),
        );
        grid.classList.remove("is-measuring");

        const next = tallest > 0 ? `${tallest}px` : "";
        if (next === lastApplied) return;
        lastApplied = next;
        if (next) {
          grid.style.setProperty("--equal-tray-card-height", next);
        } else {
          grid.style.removeProperty("--equal-tray-card-height");
        }
      });
    };

    syncEqualHeight();
    const resizeObserver = new ResizeObserver(syncEqualHeight);
    resizeObserver.observe(grid);
    window.addEventListener("resize", syncEqualHeight);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      window.removeEventListener("resize", syncEqualHeight);
      grid.classList.remove("is-measuring");
      grid.style.removeProperty("--equal-tray-card-height");
    };
  }, [
    items,
    appearance,
    now,
    columns,
    switchingAccountId,
    launchingProvider,
    canLaunchDesktop,
    canSwitchDesktop,
  ]);

  return (
    <section
      className={`tray-popover-shell${preview ? " is-preview" : ""}`}
      aria-label={t("trayPopover.ariaLabel")}
      style={
        {
          "--tray-cols": columns,
          ...(shellWidth ? { width: shellWidth } : null),
        } as CSSProperties
      }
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

      <div className="tray-popover-list" ref={listRef}>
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
            const switchKey = switchI18nKeyFor(account.provider);
            const showLaunch =
              Boolean(canLaunchDesktop && onLaunchDesktop) &&
              !preview &&
              supportsDesktopLaunch(account.provider);
            const showSwitch =
              Boolean(canSwitchDesktop && switchKey && onSwitchDesktop) &&
              !preview &&
              !account.isCurrent &&
              (account.provider === "codex" || !account.authExpired);
            const switching = switchingAccountId === account.id;
            const launching = launchingProvider === account.provider;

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
                  {account.isCurrent && (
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

                {(showLaunch || showSwitch) && (
                  <div className="tray-popover-account-actions">
                    {showLaunch && (
                      <button
                        type="button"
                        className="tray-popover-switch-btn"
                        aria-label={t("desktopClient.launch")}
                        aria-busy={launching}
                        title={t(
                          launching
                            ? "desktopClient.launching"
                            : "desktopClient.launchHint",
                        )}
                        disabled={Boolean(launchingProvider)}
                        onClick={() => onLaunchDesktop?.(account)}
                      >
                        {launching ? (
                          <Loader2
                            size={12}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Play size={12} aria-hidden="true" />
                        )}
                        <span>
                          {t(
                            launching
                              ? "desktopClient.launching"
                              : "desktopClient.launch",
                          )}
                        </span>
                      </button>
                    )}
                    {showSwitch && switchKey && (
                      <button
                        type="button"
                        className="tray-popover-switch-btn"
                        aria-label={t(`${switchKey}.action`)}
                        aria-busy={switching}
                        title={t(
                          switching
                            ? `${switchKey}.switching`
                            : `${switchKey}.hint`,
                        )}
                        disabled={Boolean(switchingAccountId)}
                        onClick={() => onSwitchDesktop?.(account)}
                      >
                        {switching ? (
                          <Loader2
                            size={12}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <ArrowLeftRight size={12} aria-hidden="true" />
                        )}
                        <span>
                          {t(
                            switching
                              ? `${switchKey}.switching`
                              : `${switchKey}.action`,
                          )}
                        </span>
                      </button>
                    )}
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
