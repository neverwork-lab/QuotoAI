import { describe, expect, it } from "vitest";
import {
  buildQuotaSeries,
  listLabelKeys,
  rangeSinceMs,
  resetMarkers,
  splitSeriesAtResets,
} from "./quotaHistory";

describe("quotaHistory", () => {
  it("computes range windows", () => {
    const now = 1_700_000_000_000;
    const hour = 3_600_000;
    expect(rangeSinceMs("1h", now)).toBe(now - hour);
    expect(rangeSinceMs("2h", now)).toBe(now - 2 * hour);
    expect(rangeSinceMs("5h", now)).toBe(now - 5 * hour);
    expect(rangeSinceMs("12h", now)).toBe(now - 12 * hour);
    expect(rangeSinceMs("day", now)).toBe(now - 24 * hour);
    expect(rangeSinceMs("week", now)).toBe(now - 7 * 24 * hour);
    expect(rangeSinceMs("month", now)).toBe(now - 30 * 24 * hour);
  });

  it("lists label keys in first-seen order", () => {
    expect(
      listLabelKeys([
        { labelKey: "window5h", remainingPct: 80, recordedAt: 1 },
        { labelKey: "windowWeekly", remainingPct: 50, recordedAt: 1 },
        { labelKey: "window5h", remainingPct: 70, recordedAt: 2 },
      ]),
    ).toEqual(["window5h", "windowWeekly"]);
  });

  it("marks and splits on suspected resets without dropping points", () => {
    const series = buildQuotaSeries(
      [
        { labelKey: "window5h", remainingPct: 40, recordedAt: 1000 },
        { labelKey: "window5h", remainingPct: 20, recordedAt: 2000 },
        { labelKey: "window5h", remainingPct: 95, recordedAt: 3000 },
        { labelKey: "window5h", remainingPct: 80, recordedAt: 4000 },
        { labelKey: "other", remainingPct: 10, recordedAt: 2500 },
      ],
      "window5h",
    );

    expect(series).toHaveLength(4);
    expect(series[2].suspectedReset).toBe(true);
    expect(resetMarkers(series)).toEqual([3000]);

    const segments = splitSeriesAtResets(series);
    expect(segments).toHaveLength(2);
    expect(segments[0].map((p) => p.remainingPct)).toEqual([40, 20]);
    expect(segments[1].map((p) => p.remainingPct)).toEqual([95, 80]);
  });

  it("does not break on small recovery noise", () => {
    const series = buildQuotaSeries(
      [
        { labelKey: "window5h", remainingPct: 50, recordedAt: 1 },
        { labelKey: "window5h", remainingPct: 58, recordedAt: 2 },
      ],
      "window5h",
    );
    expect(series[1].suspectedReset).toBe(false);
    expect(splitSeriesAtResets(series)).toHaveLength(1);
  });
});
