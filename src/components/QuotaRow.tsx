import { useTranslation } from "react-i18next";
import type { QuotaBar } from "../types/account";

interface Props {
  bar: QuotaBar;
  iso?: string;
  now: number;
  accent: string;
}

export function QuotaRow({ bar, iso, now, accent }: Props) {
  const { t, i18n } = useTranslation();
  const label = t(bar.labelKey);
  const remaining = t("remainingPct", { pct: bar.remainingPct });
  const tone =
    bar.remainingPct <= 0 ? "zero" : bar.remainingPct <= 50 ? "mid" : "high";
  const barColor =
    tone === "zero" ? "var(--red)" : tone === "mid" ? "var(--amber)" : accent;

  const timestamp = iso ? Date.parse(iso) : NaN;
  let detail = "";
  let compact = "";
  let terse = "";
  let exact = "";

  if (iso && Number.isFinite(timestamp)) {
    // A calendar date alone gives no exact cutoff for a countdown.
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      detail = t("quotaResetOnDate", { date: iso });
      compact = iso;
      terse = iso;
    } else {
      const totalMinutes = Math.max(0, Math.ceil((timestamp - now) / 60_000));
      const totalHours = Math.floor(totalMinutes / 60);
      const days = Math.floor(totalHours / 24);
      const hours = totalHours % 24;
      const minutes = totalMinutes % 60;
      let duration = t("quotaMinutes", { minutes });
      terse = `${minutes}m`;
      if (days > 0) {
        duration = t("quotaDaysHours", { days, hours });
        terse = `${days}d${hours}h`;
      } else if (hours > 0) {
        duration = t("quotaHoursMinutes", { hours, minutes });
        terse = `${hours}h${minutes}m`;
      }
      detail = t("quotaResetAfter", { duration });
      compact = t("quotaResetAfter", { duration: terse });
      exact = new Date(timestamp).toLocaleString(i18n.language, {
        dateStyle: "medium",
        timeStyle: "short",
      });
    }
  }

  const hoverText = [label, remaining, detail, exact]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="quota-row" title={hoverText}>
      <div className="quota-label-line">
        <span className="quota-window">
          <span className="quota-name">{label}</span>
          {detail && (
            <time className="quota-reset" dateTime={iso}>
              <span aria-hidden="true">·</span>
              <span className="quota-reset-full">{detail}</span>
              <span className="quota-reset-compact">{compact}</span>
              <span className="quota-reset-terse">{terse}</span>
            </time>
          )}
        </span>
        <span className={`quota-pct ${tone}`}>
          {bar.remainingPct}%
          <span className="quota-remaining-label">{t("quotaRemaining")}</span>
        </span>
      </div>
      <div className="progress-track">
        <div
          className="progress-fill"
          style={{ width: `${bar.remainingPct}%`, background: barColor }}
        />
      </div>
    </div>
  );
}
