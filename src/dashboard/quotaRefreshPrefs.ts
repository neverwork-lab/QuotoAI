export const FOREGROUND_INTERVAL_OPTIONS = [60, 120, 180, 300] as const;
export const BACKGROUND_INTERVAL_OPTIONS = [120, 180, 300, 600] as const;

export type ForegroundIntervalSec =
  (typeof FOREGROUND_INTERVAL_OPTIONS)[number];
export type BackgroundIntervalSec =
  (typeof BACKGROUND_INTERVAL_OPTIONS)[number];

export interface QuotaRefreshPreferences {
  foregroundIntervalSec: ForegroundIntervalSec;
  backgroundEnabled: boolean;
  backgroundIntervalSec: BackgroundIntervalSec;
}

export const DEFAULT_QUOTA_REFRESH: QuotaRefreshPreferences = {
  foregroundIntervalSec: 60,
  backgroundEnabled: true,
  backgroundIntervalSec: 180,
};

function pickOption<T extends number>(
  value: unknown,
  options: readonly T[],
  fallback: T,
): T {
  return options.find((option) => option === value) ?? fallback;
}

export function sanitizeQuotaRefresh(saved: unknown): QuotaRefreshPreferences {
  if (!saved || typeof saved !== "object") {
    return { ...DEFAULT_QUOTA_REFRESH };
  }
  const raw = saved as Record<string, unknown>;
  return {
    foregroundIntervalSec: pickOption(
      raw.foregroundIntervalSec,
      FOREGROUND_INTERVAL_OPTIONS,
      DEFAULT_QUOTA_REFRESH.foregroundIntervalSec,
    ),
    backgroundEnabled: raw.backgroundEnabled !== false,
    backgroundIntervalSec: pickOption(
      raw.backgroundIntervalSec,
      BACKGROUND_INTERVAL_OPTIONS,
      DEFAULT_QUOTA_REFRESH.backgroundIntervalSec,
    ),
  };
}

export function isQuotaRefreshEqual(
  left: QuotaRefreshPreferences,
  right: QuotaRefreshPreferences,
): boolean {
  return (
    left.foregroundIntervalSec === right.foregroundIntervalSec &&
    left.backgroundEnabled === right.backgroundEnabled &&
    left.backgroundIntervalSec === right.backgroundIntervalSec
  );
}

/** Detect provider/auth pressure that should slow automatic refresh. */
export function isRefreshPressureError(
  message: string | null | undefined,
): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes("429") ||
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("rate limit") ||
    lower.includes("too many") ||
    lower.includes("auth expired") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden")
  );
}
