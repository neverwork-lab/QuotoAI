import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Trash2 } from "lucide-react";
import type { AccountRecord } from "../types/account";
import {
  DEFAULT_QUOTA_HISTORY_RANGE,
  QUOTA_HISTORY_RANGES,
  rangeSinceMs,
  type QuotaHistoryRange,
  type QuotaSnapshotPoint,
} from "../dashboard/quotaHistory";
import { formatErrorMessage } from "../dashboard/errorFormatting";
import * as api from "../services/tauriApi";
import { Dialog } from "./Dialog";
import { QuotaTrendChart } from "./QuotaTrendChart";
import "./quotaStats.scss";

interface Props {
  account: AccountRecord;
  simulation?: boolean;
  hiddenSeriesKeys?: readonly string[];
  onToggleSeries?: (labelKey: string) => void;
  onClose: () => void;
  onToast?: (message: string) => void;
}

function demoSnapshots(
  account: AccountRecord,
  sinceMs: number,
): QuotaSnapshotPoint[] {
  const now = Date.now();
  const keys =
    account.bars.length > 0
      ? account.bars.map((bar) => bar.labelKey)
      : ["window5h", "windowWeekly"];
  const points: QuotaSnapshotPoint[] = [];
  const step = Math.max(60_000, Math.floor((now - sinceMs) / 36));
  for (let i = 0; i < 36; i += 1) {
    const recordedAt = sinceMs + i * step;
    for (const [index, labelKey] of keys.entries()) {
      const base = 92 - i * (index === 0 ? 2.1 : 1.2);
      const remainingPct =
        i === 22
          ? 98 - index * 4
          : Math.max(4, Math.min(100, Math.round(base - index * 8)));
      points.push({ labelKey, remainingPct, recordedAt });
    }
  }
  return points;
}

export function QuotaStatsDialog({
  account,
  simulation = false,
  hiddenSeriesKeys = [],
  onToggleSeries,
  onClose,
  onToast,
}: Props) {
  const { t, i18n } = useTranslation();
  const hiddenSeries = useMemo(
    () => new Set(hiddenSeriesKeys),
    [hiddenSeriesKeys],
  );
  const [range, setRange] = useState<QuotaHistoryRange>(
    DEFAULT_QUOTA_HISTORY_RANGE,
  );
  const [points, setPoints] = useState<QuotaSnapshotPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const sinceMs = rangeSinceMs(range);

    const load = async () => {
      try {
        const next = simulation
          ? demoSnapshots(account, sinceMs)
          : await api.listQuotaSnapshots(account.id, sinceMs);
        if (!cancelled) setPoints(next);
      } catch (err) {
        if (!cancelled) {
          setPoints([]);
          setError(formatErrorMessage(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [account, range, simulation]);

  const handleClear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      if (!simulation) {
        await api.clearAccountQuotaHistory(account.id);
      }
      setPoints([]);
      setConfirmClear(false);
      onToast?.(t("quotaStats.clearedToast", { name: account.name }));
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setClearing(false);
    }
  };

  return (
    <Dialog onClose={onClose} width={720} className="quota-stats-dialog">
      {(titleId) => (
        <>
          <div className="modal-header">
            <h2 id={titleId} className="modal-title">
              {t("quotaStats.title", { name: account.name })}
            </h2>
          </div>
          <p className="modal-subtitle">{t("quotaStats.subtitle")}</p>

          <div className="quota-stats-toolbar" role="tablist">
            {QUOTA_HISTORY_RANGES.map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={range === value}
                className={range === value ? "is-active" : undefined}
                onClick={() => setRange(value)}
              >
                {t(`quotaStats.range_${value}`)}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="quota-stats-loading" role="status">
              <Loader2 size={18} className="spin" aria-hidden="true" />
              {t("quotaStats.loading")}
            </div>
          ) : (
            <QuotaTrendChart
              points={points}
              range={range}
              locale={i18n.language}
              emptyLabel={t("quotaStats.empty")}
              resetLabel={t("quotaStats.suspectedReset")}
              toggleHint={t("quotaStats.toggleSeriesHint")}
              hiddenSeries={hiddenSeries}
              onToggleSeries={onToggleSeries}
              labelForKey={(key) => t(key)}
            />
          )}

          {error && (
            <p className="quota-stats-error" role="alert">
              {error}
            </p>
          )}

          <div className="modal-actions quota-stats-actions">
            <button
              type="button"
              className="btn-secondary danger-text"
              disabled={loading || clearing || points.length === 0}
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 size={14} aria-hidden="true" />
              {t("quotaStats.clearAccount")}
            </button>
            <button className="btn-primary" type="button" onClick={onClose}>
              {t("quotaStats.close")}
            </button>
          </div>

          {confirmClear && (
            <div className="quota-stats-confirm" role="alertdialog">
              <p>{t("quotaStats.clearAccountConfirm")}</p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={clearing}
                  onClick={() => setConfirmClear(false)}
                >
                  {t("cancel")}
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={clearing}
                  onClick={() => void handleClear()}
                >
                  {clearing ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : null}
                  {t("quotaStats.clearAccount")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
