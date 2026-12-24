import { RefreshCw, ShieldCheck, ShieldOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  FOREGROUND_INTERVAL_OPTIONS,
  type QuotaRefreshPreferences,
} from "../../dashboard/quotaRefreshPrefs";
import type {
  AutoRefreshAuthConfig,
  AutoRefreshStatus,
} from "../../services/tauriApi";
import type { AccountRecord } from "../../types/account";
import { AUTO_REFRESH_INTERVALS } from "./settingsShared";

interface Props {
  titleId: string;
  accounts: AccountRecord[];
  refreshDraft: QuotaRefreshPreferences;
  onChangeRefresh: (
    updater: (prev: QuotaRefreshPreferences) => QuotaRefreshPreferences,
  ) => void;
  authDraft: AutoRefreshAuthConfig;
  onChangeAuth: (
    updater: (prev: AutoRefreshAuthConfig) => AutoRefreshAuthConfig,
  ) => void;
  autoRefreshStatus: AutoRefreshStatus | null;
  runningKeepAlive: boolean;
  onRunKeepAliveNow?: () => void | Promise<void>;
}

export function AuthKeepAliveSection({
  titleId,
  accounts,
  refreshDraft,
  onChangeRefresh,
  authDraft,
  onChangeAuth,
  autoRefreshStatus,
  runningKeepAlive,
  onRunKeepAliveNow,
}: Props) {
  const { t } = useTranslation();

  return (
    <div
      className="card-settings-body"
      id={`${titleId}-tabpanel-auth`}
      role="tabpanel"
      aria-labelledby={`${titleId}-nav-auth`}
    >
      <h2>{t("settingsOther.title")}</h2>
      <p className="card-style-hint">{t("settingsOther.hint")}</p>
      <div className="settings-foreground-row">
        <label htmlFor={`${titleId}-foreground-interval`}>
          {t("settingsOther.foregroundInterval")}
        </label>
        <select
          id={`${titleId}-foreground-interval`}
          className="settings-select"
          value={refreshDraft.foregroundIntervalSec}
          onChange={(event) => {
            const value = Number(event.currentTarget.value);
            onChangeRefresh((previous) => ({
              ...previous,
              foregroundIntervalSec:
                FOREGROUND_INTERVAL_OPTIONS.find(
                  (option) => option === value,
                ) ?? previous.foregroundIntervalSec,
            }));
          }}
        >
          {FOREGROUND_INTERVAL_OPTIONS.map((value) => (
            <option key={value} value={value}>
              {t(`settingsOther.interval_${value}`)}
            </option>
          ))}
        </select>
      </div>

      <h2 className="settings-provider-heading">{t("autoRefresh.title")}</h2>
      <p className="card-style-hint">{t("autoRefresh.hint")}</p>

      <div className="auth-keepalive-grid">
        <div className="auth-keepalive-controls">
          <label className="auth-toggle-card">
            <div className="auth-toggle-copy">
              <span className="auth-toggle-title">
                {t("autoRefresh.enableLabel")}
              </span>
              <span className="auth-toggle-desc">
                {t("autoRefresh.enableDesc")}
              </span>
            </div>
            <input
              type="checkbox"
              className="auth-toggle-switch"
              checked={authDraft.enabled}
              onChange={(event) => {
                const enabled = event.currentTarget.checked;
                onChangeAuth((prev) => ({ ...prev, enabled }));
              }}
            />
          </label>

          <fieldset
            className="auth-interval-fieldset"
            disabled={!authDraft.enabled}
          >
            <legend>{t("autoRefresh.intervalTitle")}</legend>
            <div className="card-style-option-grid">
              {AUTO_REFRESH_INTERVALS.map((minutes) => (
                <label key={minutes} className="card-style-option">
                  <input
                    type="radio"
                    name="auto-refresh-interval"
                    value={minutes}
                    checked={authDraft.intervalMinutes === minutes}
                    onChange={() =>
                      onChangeAuth((prev) => ({
                        ...prev,
                        intervalMinutes: minutes,
                      }))
                    }
                  />
                  <span>{t(`autoRefresh.interval_${minutes}`)}</span>
                  <small>{t(`autoRefresh.interval_${minutes}Hint`)}</small>
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <aside className="auth-status-panel">
          <div className="auth-status-head">
            <span
              className={`auth-status-pill${authDraft.enabled ? " is-active" : ""}`}
            >
              {authDraft.enabled ? (
                <ShieldCheck size={14} aria-hidden="true" />
              ) : (
                <ShieldOff size={14} aria-hidden="true" />
              )}
              {t(
                authDraft.enabled
                  ? "autoRefresh.statusActive"
                  : "autoRefresh.statusPaused",
              )}
            </span>
          </div>

          <div className="auth-status-metrics">
            <div className="auth-status-metric">
              <span className="auth-status-metric-label">
                {t("autoRefresh.protectedCount")}
              </span>
              <span className="auth-status-metric-value is-good">
                {accounts.filter((a) => !a.authExpired).length}
              </span>
            </div>
            <div className="auth-status-metric">
              <span className="auth-status-metric-label">
                {t("autoRefresh.expiredCount")}
              </span>
              <span
                className={`auth-status-metric-value${accounts.some((a) => a.authExpired) ? " is-warn" : ""}`}
              >
                {accounts.filter((a) => a.authExpired).length}
              </span>
            </div>
          </div>

          <div className="auth-status-meta">
            <span>{t("autoRefresh.lastRun")}</span>
            <strong>
              {autoRefreshStatus?.lastRunAt
                ? new Date(autoRefreshStatus.lastRunAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })
                : t("autoRefresh.neverRun")}
            </strong>
          </div>

          {onRunKeepAliveNow && (
            <button
              type="button"
              className="icon-btn auth-run-now-btn"
              disabled={runningKeepAlive}
              onClick={() => void onRunKeepAliveNow()}
            >
              <RefreshCw
                size={13}
                className={runningKeepAlive ? "spin" : ""}
                aria-hidden="true"
              />
              {t(
                runningKeepAlive
                  ? "autoRefresh.runningNow"
                  : "autoRefresh.runNow",
              )}
            </button>
          )}

          {accounts.some((a) => a.authExpired) && (
            <p className="auth-expired-note">{t("autoRefresh.expiredTip")}</p>
          )}
        </aside>
      </div>
    </div>
  );
}
