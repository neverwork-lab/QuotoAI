import { useTranslation } from "react-i18next";
import type { QuotaBar } from "../types/account";
import type { QuotaAppearance } from "../dashboard/cardAppearance";
import { shouldShowQuotaCountdown } from "./cards/cardHelpers";

interface Props {
  bar: QuotaBar;
  iso?: string;
  now: number;
  appearance?: QuotaAppearance;
  labelOverride?: string;
  variant?: "modern" | "classic";
}

export function QuotaRow({
  bar,
  iso,
  now,
  appearance,
  labelOverride,
  variant = "modern",
}: Props) {
  const { t, i18n } = useTranslation();
  const label = labelOverride ?? t(bar.labelKey);
  const remaining = t("remainingPct", { pct: bar.remainingPct });
  const tone =
    bar.remainingPct <= 0 ? "zero" : bar.remainingPct <= 50 ? "mid" : "high";
  const progress = appearance?.progress ?? "bar";
  const percentage = Math.min(100, Math.max(0, bar.remainingPct));

  const showCountdown = shouldShowQuotaCountdown(bar, variant);
  const timestamp = showCountdown && iso ? Date.parse(iso) : NaN;
  let detail = "";
  let terse = "";
  let exact = "";

  if (iso && Number.isFinite(timestamp)) {
    // A calendar date alone gives no exact cutoff for a countdown.
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      detail = t("quotaResetOnDate", { date: iso });
      terse = detail;
    } else {
      const totalSeconds = Math.max(0, Math.floor((timestamp - now) / 1000));
      const days = Math.floor(totalSeconds / 86_400);
      const hours = Math.floor((totalSeconds % 86_400) / 3_600);
      const minutes = Math.floor((totalSeconds % 3_600) / 60);
      const seconds = totalSeconds % 60;
      const pad2 = (n: number) => String(n).padStart(2, "0");
      const hms = `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
      const duration =
        days > 0 ? t("quotaCountdownDays", { days, time: hms }) : hms;
      detail =
        totalSeconds === 0
          ? t("quotaResetPending")
          : t("quotaResetAfter", { duration });
      terse =
        totalSeconds === 0
          ? t("quotaResetPending")
          : days > 0
            ? `${days}d ${hours}h`
            : hours > 0
              ? `${hours}h ${minutes}m`
              : `${Math.max(1, minutes)}m`;
      exact = new Date(timestamp).toLocaleString(i18n.language, {
        dateStyle: "medium",
        timeStyle: "short",
      });
    }
  }

  const preferCompact = appearance?.reset === "compact";
  const hoverText = [label, remaining, detail, exact]
    .filter(Boolean)
    .join(" · ");

  if (variant === "classic") {
    let classicTerse = terse;
    if (iso && Number.isFinite(timestamp) && !/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const totalMinutes = Math.max(0, Math.ceil((timestamp - now) / 60_000));
      const totalHours = Math.floor(totalMinutes / 60);
      const days = Math.floor(totalHours / 24);
      const hours = totalHours % 24;
      const minutes = totalMinutes % 60;
      if (days > 0) {
        classicTerse = `${days}d${hours}h${minutes > 0 ? `${minutes}m` : ""}`;
      } else if (hours > 0) {
        classicTerse = minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
      } else {
        classicTerse = `${minutes}m`;
      }
    }
    return (
      <div className={`quota-row quota-row--classic ${tone}`} title={hoverText}>
        <div className="quota-label-line">
          <span className="quota-window">
            <span className="quota-name">{label}</span>
            {classicTerse && (
              <time
                className={`quota-reset${preferCompact ? " prefer-compact" : ""}`}
                dateTime={iso}
              >
                <span aria-hidden="true">· </span>
                {classicTerse}
              </time>
            )}
          </span>
          <span className="quota-pct">
            <span>
              {bar.remainingPct}%
              <span className="quota-remaining-label">
                {t("quotaRemaining")}
              </span>
            </span>
            {progress === "ring" && (
              <span
                className="progress-ring"
                aria-hidden="true"
                style={{
                  background: `conic-gradient(var(--quota-color) ${percentage}%, var(--quota-track) 0)`,
                }}
              />
            )}
          </span>
        </div>
        {progress === "bar" && (
          <div className="progress-track" aria-hidden="true">
            <div
              className="progress-fill"
              style={{ width: `${percentage}%` }}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`quota-row ${tone}`} title={hoverText}>
      <div className="quota-row-main">
        <span className="quota-name">{label}</span>
        {detail && (
          <time
            className={`quota-reset${preferCompact ? " prefer-compact" : ""}`}
            dateTime={iso}
          >
            <span className="quota-reset-full">{detail}</span>
            <span className="quota-reset-compact">{terse}</span>
          </time>
        )}
        <span className="quota-tile-value">
          <span className="quota-pct">
            {bar.remainingPct}
            <span className="quota-unit">%</span>
          </span>
          {progress === "ring" && (
            <span
              className="progress-ring"
              aria-hidden="true"
              style={{
                background: `conic-gradient(var(--quota-color) ${percentage}%, var(--quota-track) 0)`,
              }}
            />
          )}
        </span>
      </div>
      {progress === "bar" && (
        <div className="progress-track" aria-hidden="true">
          <div className="progress-fill" style={{ width: `${percentage}%` }} />
        </div>
      )}
    </div>
  );
}
