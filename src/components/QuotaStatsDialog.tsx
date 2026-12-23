import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Trash2 } from "lucide-react";
import type { AccountRecord } from "../types/account";
import {
  buildQuotaSeries,
  DEFAULT_QUOTA_HISTORY_RANGE,
  listLabelKeys,
  QUOTA_HISTORY_RANGES,
  rangeSinceMs,
  resetMarkers,
  splitSeriesAtResets,
  usesTimeAxis,
  type QuotaHistoryRange,
  type QuotaSeriesPoint,
  type QuotaSnapshotPoint,
} from "../dashboard/quotaHistory";
import { formatErrorMessage } from "../dashboard/errorFormatting";
import * as api from "../services/tauriApi";
import { Dialog } from "./Dialog";
import "./quotaStats.scss";

const SERIES_COLORS = [
  "#34d399",
  "#60a5fa",
  "#f59e0b",
  "#a78bfa",
  "#f472b6",
  "#2dd4bf",
];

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

function formatAxisTime(ms: number, range: QuotaHistoryRange, locale: string) {
  const date = new Date(ms);
  if (usesTimeAxis(range)) {
    return date.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(range === "week" ? { weekday: "short" as const } : {}),
  });
}

function formatHoverTime(ms: number, range: QuotaHistoryRange, locale: string) {
  const date = new Date(ms);
  if (usesTimeAxis(range)) {
    return date.toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }
  return date.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function nearestSeriesPoint(
  series: QuotaSeriesPoint[],
  atMs: number,
): QuotaSeriesPoint | null {
  if (series.length === 0) return null;
  let best = series[0];
  let bestDist = Math.abs(series[0].recordedAt - atMs);
  for (let i = 1; i < series.length; i += 1) {
    const point = series[i];
    const dist = Math.abs(point.recordedAt - atMs);
    if (dist < bestDist) {
      best = point;
      bestDist = dist;
    }
  }
  return best;
}

interface ChartHover {
  svgX: number;
  svgY: number;
  atMs: number;
  values: Array<{
    labelKey: string;
    remainingPct: number;
    color: string;
    cx: number;
    cy: number;
  }>;
}

function QuotaTrendChart({
  points,
  range,
  locale,
  emptyLabel,
  resetLabel,
  toggleHint,
  hiddenSeries,
  onToggleSeries,
  labelForKey,
}: {
  points: QuotaSnapshotPoint[];
  range: QuotaHistoryRange;
  locale: string;
  emptyLabel: string;
  resetLabel: string;
  toggleHint: string;
  hiddenSeries: ReadonlySet<string>;
  onToggleSeries?: (labelKey: string) => void;
  labelForKey: (key: string) => string;
}) {
  const width = 640;
  const height = 260;
  const pad = { top: 16, right: 16, bottom: 34, left: 40 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<ChartHover | null>(null);

  const labelKeys = useMemo(() => listLabelKeys(points), [points]);
  const since = useMemo(() => rangeSinceMs(range), [range]);
  const until = Date.now();
  const span = Math.max(1, until - since);

  const seriesByKey = useMemo(() => {
    const map = new Map<string, QuotaSeriesPoint[]>();
    for (const labelKey of labelKeys) {
      map.set(labelKey, buildQuotaSeries(points, labelKey));
    }
    return map;
  }, [labelKeys, points]);

  useEffect(() => {
    setHover(null);
  }, [points, range]);

  const xFor = (ms: number) =>
    pad.left + ((Math.min(until, Math.max(since, ms)) - since) / span) * plotW;
  const yFor = (pct: number) => pad.top + ((100 - pct) / 100) * plotH;

  const clientToSvg = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const local = point.matrixTransform(matrix.inverse());
    return { x: local.x, y: local.y };
  };

  const updateHover = (clientX: number, clientY: number) => {
    const local = clientToSvg(clientX, clientY);
    if (!local) {
      setHover(null);
      return;
    }
    const { x, y } = local;
    if (
      x < pad.left ||
      x > pad.left + plotW ||
      y < pad.top ||
      y > pad.top + plotH
    ) {
      setHover(null);
      return;
    }

    const atMs = since + ((x - pad.left) / plotW) * span;
    const values: ChartHover["values"] = [];
    let snapMs = atMs;
    let snapDist = Number.POSITIVE_INFINITY;
    for (const [colorIndex, labelKey] of labelKeys.entries()) {
      if (hiddenSeries.has(labelKey)) continue;
      const nearest = nearestSeriesPoint(seriesByKey.get(labelKey) ?? [], atMs);
      if (!nearest) continue;
      const dist = Math.abs(nearest.recordedAt - atMs);
      if (dist < snapDist) {
        snapDist = dist;
        snapMs = nearest.recordedAt;
      }
      const color = SERIES_COLORS[colorIndex % SERIES_COLORS.length];
      values.push({
        labelKey,
        remainingPct: nearest.remainingPct,
        color,
        cx: xFor(nearest.recordedAt),
        cy: yFor(nearest.remainingPct),
      });
    }
    if (values.length === 0) {
      setHover(null);
      return;
    }

    setHover({
      svgX: xFor(snapMs),
      svgY: y,
      atMs: snapMs,
      values,
    });
  };

  if (points.length === 0) {
    return (
      <div className="quota-stats-empty" role="status">
        {emptyLabel}
      </div>
    );
  }

  const yTicks = [0, 25, 50, 75, 100];
  const xTicks = [0, 0.5, 1].map((ratio) => since + span * ratio);
  const tooltipLeftPct = hover
    ? Math.min(72, Math.max(4, (hover.svgX / width) * 100))
    : 0;

  return (
    <div className="quota-stats-chart-wrap">
      <div className="quota-stats-chart-stage">
        <svg
          ref={svgRef}
          className="quota-stats-chart"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={emptyLabel}
          onPointerMove={(event) => {
            updateHover(event.clientX, event.clientY);
          }}
          onPointerLeave={() => setHover(null)}
        >
          {yTicks.map((tick) => (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={yFor(tick)}
                y2={yFor(tick)}
                className="quota-stats-grid"
              />
              <text
                x={pad.left - 8}
                y={yFor(tick) + 3}
                textAnchor="end"
                className="quota-stats-axis"
              >
                {tick}%
              </text>
            </g>
          ))}
          {xTicks.map((ms) => (
            <text
              key={ms}
              x={xFor(ms)}
              y={height - 10}
              textAnchor="middle"
              className="quota-stats-axis"
            >
              {formatAxisTime(ms, range, locale)}
            </text>
          ))}

          {labelKeys.map((labelKey, colorIndex) => {
            if (hiddenSeries.has(labelKey)) return null;
            const series = seriesByKey.get(labelKey) ?? [];
            const segments = splitSeriesAtResets(series);
            const markers = resetMarkers(series);
            const color = SERIES_COLORS[colorIndex % SERIES_COLORS.length];
            return (
              <g key={labelKey}>
                {markers.map((at) => (
                  <line
                    key={`${labelKey}-${at}`}
                    x1={xFor(at)}
                    x2={xFor(at)}
                    y1={pad.top}
                    y2={pad.top + plotH}
                    className="quota-stats-reset-mark"
                  >
                    <title>{resetLabel}</title>
                  </line>
                ))}
                {segments.map((segment, segmentIndex) => {
                  if (segment.length === 0) return null;
                  if (segment.length === 1) {
                    const point = segment[0];
                    return (
                      <circle
                        key={`${labelKey}-pt-${segmentIndex}`}
                        cx={xFor(point.recordedAt)}
                        cy={yFor(point.remainingPct)}
                        r={3}
                        fill={color}
                      />
                    );
                  }
                  const d = segment
                    .map((point, index) => {
                      const command = index === 0 ? "M" : "L";
                      return `${command}${xFor(point.recordedAt)} ${yFor(point.remainingPct)}`;
                    })
                    .join(" ");
                  return (
                    <path
                      key={`${labelKey}-seg-${segmentIndex}`}
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  );
                })}
              </g>
            );
          })}

          {hover && (
            <g className="quota-stats-crosshair" pointerEvents="none">
              <line
                x1={hover.svgX}
                x2={hover.svgX}
                y1={pad.top}
                y2={pad.top + plotH}
                className="quota-stats-crosshair-line"
              />
              <line
                x1={pad.left}
                x2={pad.left + plotW}
                y1={hover.svgY}
                y2={hover.svgY}
                className="quota-stats-crosshair-line"
              />
              <line
                x1={hover.svgX - 7}
                x2={hover.svgX + 7}
                y1={hover.svgY}
                y2={hover.svgY}
                className="quota-stats-crosshair-plus"
              />
              <line
                x1={hover.svgX}
                x2={hover.svgX}
                y1={hover.svgY - 7}
                y2={hover.svgY + 7}
                className="quota-stats-crosshair-plus"
              />
              {hover.values.map((value) => (
                <circle
                  key={value.labelKey}
                  cx={value.cx}
                  cy={value.cy}
                  r={4}
                  fill={value.color}
                  stroke="rgba(0, 0, 0, 0.55)"
                  strokeWidth={1.5}
                />
              ))}
            </g>
          )}
        </svg>

        {hover && (
          <div
            className="quota-stats-tooltip"
            style={{ left: `${tooltipLeftPct}%` }}
            role="status"
          >
            <div className="quota-stats-tooltip-time">
              {formatHoverTime(hover.atMs, range, locale)}
            </div>
            <ul>
              {hover.values.map((value) => (
                <li key={value.labelKey}>
                  <span
                    className="quota-stats-legend-swatch"
                    style={{ background: value.color }}
                  />
                  <span>{labelForKey(value.labelKey)}</span>
                  <strong>{Math.round(value.remainingPct)}%</strong>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <ul className="quota-stats-legend" aria-label={toggleHint}>
        {labelKeys.map((labelKey, colorIndex) => {
          const color = SERIES_COLORS[colorIndex % SERIES_COLORS.length];
          const hidden = hiddenSeries.has(labelKey);
          return (
            <li key={labelKey}>
              <button
                type="button"
                className={`quota-stats-legend-btn${hidden ? " is-hidden" : ""}`}
                aria-pressed={!hidden}
                title={toggleHint}
                onClick={() => onToggleSeries?.(labelKey)}
              >
                <span
                  className="quota-stats-legend-swatch"
                  style={
                    hidden
                      ? { background: "transparent", borderColor: color }
                      : { background: color, borderColor: color }
                  }
                />
                <span>{labelForKey(labelKey)}</span>
              </button>
            </li>
          );
        })}
        <li className="quota-stats-legend-reset">
          <span className="quota-stats-legend-reset-mark" aria-hidden="true" />
          {resetLabel}
        </li>
      </ul>
    </div>
  );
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
