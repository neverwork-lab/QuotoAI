import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUOTA_REFRESH,
  isRefreshPressureError,
  sanitizeQuotaRefresh,
} from "./quotaRefreshPrefs";

describe("quotaRefreshPrefs", () => {
  it("falls back to defaults for missing or invalid values", () => {
    expect(sanitizeQuotaRefresh(null)).toEqual(DEFAULT_QUOTA_REFRESH);
    expect(
      sanitizeQuotaRefresh({
        foregroundIntervalSec: 999,
        backgroundEnabled: false,
        backgroundIntervalSec: 180,
      }),
    ).toEqual({
      ...DEFAULT_QUOTA_REFRESH,
      backgroundEnabled: false,
      backgroundIntervalSec: 180,
    });
  });

  it("detects refresh-pressure errors", () => {
    expect(isRefreshPressureError("HTTP 429 Too Many Requests")).toBe(true);
    expect(isRefreshPressureError("Auth expired")).toBe(true);
    expect(isRefreshPressureError("network timeout")).toBe(false);
  });
});
