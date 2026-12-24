import { describe, expect, it } from "vitest";
import { DEMO_ACCOUNTS } from "../data/demoAccounts";
import { summarizeAccounts } from "./accountSummary";
import { projectFilteredAccounts, resolveViewportMode } from "./viewportMode";

describe("resolveViewportMode", () => {
  it("switches to mini when width < 500 or height < 310", () => {
    expect(resolveViewportMode(499, 600)).toBe("mini");
    expect(resolveViewportMode(900, 309)).toBe("mini");
    expect(resolveViewportMode(360, 360)).toBe("mini");
  });

  it("switches to compact when width is between 500 and 839 and height >= 310", () => {
    expect(resolveViewportMode(500, 310)).toBe("compact");
    expect(resolveViewportMode(839, 700)).toBe("compact");
  });

  it("uses full mode when width >= 840 and height >= 310", () => {
    expect(resolveViewportMode(840, 310)).toBe("full");
    expect(resolveViewportMode(1440, 900)).toBe("full");
  });
});

describe("projectFilteredAccounts", () => {
  it("filters by search query and counts availability accurately", () => {
    const { providerCounts, visibleProviders } = summarizeAccounts(
      DEMO_ACCOUNTS,
      "all",
    );
    const projection = projectFilteredAccounts(DEMO_ACCOUNTS, {
      searchQuery: "codex",
      availability: "all",
      filter: "all",
      visibleProviders,
      providerCounts,
      translateProvider: (p) => p,
    });
    expect(projection.normalizedSearch).toBe("codex");
    expect(
      projection.statusAccounts.every((acc) => acc.provider === "codex"),
    ).toBe(true);
    expect(projection.availabilityCounts.all).toBe(
      projection.statusAccounts.length,
    );
    expect(projection.visibleAccountCount).toBe(
      projection.statusAccounts.length,
    );
  });

  it("filters by availability status while keeping provider counts synced", () => {
    const { providerCounts, visibleProviders } = summarizeAccounts(
      DEMO_ACCOUNTS,
      "all",
    );
    const projection = projectFilteredAccounts(DEMO_ACCOUNTS, {
      searchQuery: "",
      availability: "available",
      filter: "all",
      visibleProviders,
      providerCounts,
      translateProvider: (p) => p,
    });
    expect(projection.visibleAccountCount).toBe(
      projection.availabilityCounts.available,
    );
    const totalProviderSum = Object.values(
      projection.statusProviderCounts,
    ).reduce((sum, count) => sum + count, 0);
    expect(totalProviderSum).toBe(projection.statusAccounts.length);
  });
});
