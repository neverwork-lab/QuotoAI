export const QUOTA_HISTORY_RANGES = [
  "1h",
  "2h",
  "5h",
  "12h",
  "day",
  "week",
  "month",
] as const;

export type QuotaHistoryRange = (typeof QUOTA_HISTORY_RANGES)[number];

export const DEFAULT_QUOTA_HISTORY_RANGE: QuotaHistoryRange = "2h";

export interface QuotaSnapshotPoint {
  labelKey: string;
  remainingPct: number;
  resetTimeIso?: string | null;
  recordedAt: number;
}

export interface QuotaSeriesPoint {
  recordedAt: number;
  remainingPct: number;
  /** True when this point starts a new segment after a suspected quota reset. */
  suspectedReset: boolean;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const RANGE_MS: Record<QuotaHistoryRange, number> = {
  "1h": 1 * HOUR_MS,
  "2h": 2 * HOUR_MS,
  "5h": 5 * HOUR_MS,
  "12h": 12 * HOUR_MS,
  day: 1 * DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
};

/** Jump up by this many percentage points → treat as a reset and break the line. */
export const RESET_JUMP_THRESHOLD = 15;

export function rangeSinceMs(
  range: QuotaHistoryRange,
  now = Date.now(),
): number {
  return now - RANGE_MS[range];
}

export function usesTimeAxis(range: QuotaHistoryRange): boolean {
  return (
    range === "1h" ||
    range === "2h" ||
    range === "5h" ||
    range === "12h" ||
    range === "day"
  );
}

export function listLabelKeys(points: QuotaSnapshotPoint[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const point of points) {
    if (seen.has(point.labelKey)) continue;
    seen.add(point.labelKey);
    keys.push(point.labelKey);
  }
  return keys;
}

export function buildQuotaSeries(
  points: QuotaSnapshotPoint[],
  labelKey: string,
  jumpThreshold = RESET_JUMP_THRESHOLD,
): QuotaSeriesPoint[] {
  const series = points
    .filter((point) => point.labelKey === labelKey)
    .map((point) => ({
      recordedAt: point.recordedAt,
      remainingPct: Math.max(0, Math.min(100, point.remainingPct)),
      suspectedReset: false,
    }))
    .sort(
      (a, b) => a.recordedAt - b.recordedAt || a.remainingPct - b.remainingPct,
    );

  for (let i = 1; i < series.length; i += 1) {
    const prev = series[i - 1];
    const curr = series[i];
    if (curr.remainingPct - prev.remainingPct >= jumpThreshold) {
      curr.suspectedReset = true;
    }
  }
  return series;
}

/** Split a series into polyline segments so the chart line disconnects at resets. */
export function splitSeriesAtResets(
  series: QuotaSeriesPoint[],
): QuotaSeriesPoint[][] {
  if (series.length === 0) return [];
  const segments: QuotaSeriesPoint[][] = [];
  let current: QuotaSeriesPoint[] = [series[0]];
  for (let i = 1; i < series.length; i += 1) {
    const point = series[i];
    if (point.suspectedReset) {
      segments.push(current);
      current = [point];
    } else {
      current.push(point);
    }
  }
  segments.push(current);
  return segments;
}

export function resetMarkers(series: QuotaSeriesPoint[]): number[] {
  return series
    .filter((point) => point.suspectedReset)
    .map((point) => point.recordedAt);
}
