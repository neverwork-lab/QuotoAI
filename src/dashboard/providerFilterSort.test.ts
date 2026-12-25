import { describe, expect, it } from "vitest";
import type { AccountRecord } from "../types/account";
import {
  collectPlanOptions,
  filterAndSortAvailableAccounts,
  getProviderSortConfig,
  normalizeProviderSortPreference,
} from "./providerFilterSort";

function makeAccount(
  partial: Partial<AccountRecord> & Pick<AccountRecord, "id" | "provider">,
): AccountRecord {
  return {
    name: partial.id,
    email: `${partial.id}@example.com`,
    plan: "Pro",
    billing: { currency: "USD", amount: 20, cycle: "monthly" },
    renewalDate: "2027-01-01",
    isCurrent: false,
    bars: [],
    resetTimeLabel: "",
    stale: false,
    ...partial,
  };
}

describe("providerFilterSort", () => {
  it("exposes pool pills for antigravity and direct sort pills for single-pool providers", () => {
    const ag = getProviderSortConfig("antigravity");
    expect(ag.pools.map((p) => p.key)).toEqual(["all", "gemini", "claude"]);
    expect(ag.sortPresentation).toBe("select");

    const codex = getProviderSortConfig("codex");
    expect(codex.pools).toEqual([]);
    expect(codex.sortPresentation).toBe("pills");
    expect(codex.sorts.map((s) => s.key)).toContain("window5h");
    expect(codex.sorts.map((s) => s.key)).toContain("windowWeekly");
  });

  it("sorts antigravity accounts by selected pool and sinks accounts missing that pool", () => {
    const accounts: AccountRecord[] = [
      makeAccount({
        id: "gemini-low-claude-full",
        provider: "antigravity",
        isCurrent: true,
        bars: [
          { labelKey: "agGemini5h", remainingPct: 1 },
          { labelKey: "agGeminiWeekly", remainingPct: 75 },
          { labelKey: "agClaude5h", remainingPct: 100 },
          { labelKey: "agClaudeWeekly", remainingPct: 100 },
        ],
      }),
      makeAccount({
        id: "gemini-high-no-claude",
        provider: "antigravity",
        bars: [
          { labelKey: "agGemini5h", remainingPct: 95 },
          { labelKey: "agGeminiWeekly", remainingPct: 80 },
        ],
      }),
      makeAccount({
        id: "gemini-mid-claude-mid",
        provider: "antigravity",
        bars: [
          { labelKey: "agGemini5h", remainingPct: 60 },
          { labelKey: "agGeminiWeekly", remainingPct: 70 },
          { labelKey: "agClaude5h", remainingPct: 50 },
          { labelKey: "agClaudeWeekly", remainingPct: 50 },
        ],
      }),
    ];

    const byGemini = filterAndSortAvailableAccounts(accounts, "antigravity", {
      pool: "gemini",
      sortBy: "effective",
      plan: "all",
    });
    expect(byGemini.map((a) => a.id)).toEqual([
      "gemini-high-no-claude",
      "gemini-mid-claude-mid",
      "gemini-low-claude-full",
    ]);

    const byClaude = filterAndSortAvailableAccounts(accounts, "antigravity", {
      pool: "claude",
      sortBy: "effective",
      plan: "all",
    });
    expect(byClaude.map((a) => a.id)).toEqual([
      "gemini-low-claude-full",
      "gemini-mid-claude-mid",
      "gemini-high-no-claude",
    ]);

    const allBy5h = filterAndSortAvailableAccounts(accounts, "antigravity", {
      pool: "all",
      sortBy: "window5h",
      sortOrder: "desc",
      plan: "all",
    });
    expect(allBy5h.map((a) => a.id)).toEqual([
      "gemini-high-no-claude",
      "gemini-mid-claude-mid",
      "gemini-low-claude-full",
    ]);
  });

  it("filters by plan and ranks plan options from highest tier to lowest", () => {
    const accounts: AccountRecord[] = [
      makeAccount({ id: "a", provider: "antigravity", plan: "Free" }),
      makeAccount({ id: "b", provider: "antigravity", plan: "AI Pro" }),
      makeAccount({ id: "c", provider: "antigravity", plan: "AI Plus" }),
      makeAccount({ id: "d", provider: "antigravity", plan: "AI Pro" }),
    ];

    expect(collectPlanOptions(accounts)).toEqual([
      { plan: "AI Pro", count: 2 },
      { plan: "AI Plus", count: 1 },
      { plan: "Free", count: 1 },
    ]);

    const onlyPro = filterAndSortAvailableAccounts(accounts, "antigravity", {
      pool: "all",
      sortBy: "effective",
      plan: "AI Pro",
    });
    expect(onlyPro.map((a) => a.id)).toEqual(["b", "d"]);

    const byPlanTier = filterAndSortAvailableAccounts(accounts, "antigravity", {
      pool: "all",
      sortBy: "planTier",
      plan: "all",
    });
    expect(byPlanTier.map((a) => a.plan)).toEqual([
      "AI Pro",
      "AI Pro",
      "AI Plus",
      "Free",
    ]);
  });

  it("sorts codex accounts by 5h, weekly, and fastest reset", () => {
    const accounts: AccountRecord[] = [
      makeAccount({
        id: "slow-reset-high-weekly",
        provider: "codex",
        bars: [
          {
            labelKey: "window5h",
            remainingPct: 20,
            resetTimeIso: "2026-12-25T18:00:00Z",
          },
          { labelKey: "windowWeekly", remainingPct: 95 },
        ],
      }),
      makeAccount({
        id: "fast-reset-high-5h",
        provider: "codex",
        bars: [
          {
            labelKey: "window5h",
            remainingPct: 90,
            resetTimeIso: "2026-12-25T14:30:00Z",
          },
          { labelKey: "windowWeekly", remainingPct: 40 },
        ],
      }),
    ];

    expect(
      filterAndSortAvailableAccounts(accounts, "codex", {
        sortBy: "window5h",
      }).map((a) => a.id),
    ).toEqual(["fast-reset-high-5h", "slow-reset-high-weekly"]);

    expect(
      filterAndSortAvailableAccounts(accounts, "codex", {
        sortBy: "windowWeekly",
      }).map((a) => a.id),
    ).toEqual(["slow-reset-high-weekly", "fast-reset-high-5h"]);

    expect(
      filterAndSortAvailableAccounts(accounts, "codex", {
        sortBy: "fastestReset",
      }).map((a) => a.id),
    ).toEqual(["fast-reset-high-5h", "slow-reset-high-weekly"]);
  });

  it("supports ascending order while keeping missing metrics at the end", () => {
    const accounts: AccountRecord[] = [
      makeAccount({
        id: "high",
        provider: "codex",
        bars: [{ labelKey: "window5h", remainingPct: 90 }],
      }),
      makeAccount({
        id: "missing",
        provider: "codex",
        bars: [{ labelKey: "windowWeekly", remainingPct: 80 }],
      }),
      makeAccount({
        id: "low",
        provider: "codex",
        bars: [{ labelKey: "window5h", remainingPct: 10 }],
      }),
    ];

    expect(
      filterAndSortAvailableAccounts(accounts, "codex", {
        sortBy: "window5h",
        sortOrder: "asc",
      }).map((a) => a.id),
    ).toEqual(["low", "high", "missing"]);
  });

  it("normalizes invalid preferences back to provider defaults", () => {
    expect(
      normalizeProviderSortPreference("codex", {
        pool: "gemini",
        sortBy: "fastRequests",
        plan: "  ",
      }),
    ).toEqual({
      pool: "all",
      sortBy: "effective",
      sortOrder: "desc",
      plan: "all",
    });
  });
});
