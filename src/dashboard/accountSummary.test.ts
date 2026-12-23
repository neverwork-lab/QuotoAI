import { describe, expect, it } from "vitest";
import {
  getAccountAvailability,
  hasOAuth,
  isFreePlan,
  summarizeAccounts,
} from "./accountSummary";
import {
  PROVIDER_ORDER,
  PROVIDER_USAGE_DASHBOARD_URLS,
  type AccountRecord,
} from "../types/account";

function stubAccount(
  partial: Partial<AccountRecord> & Pick<AccountRecord, "id" | "provider">,
): AccountRecord {
  return {
    name: "acct",
    email: "a@example.com",
    plan: "Pro",
    billing: {
      currency: "USD",
      amount: 20,
      cycle: "monthly",
    },
    renewalDate: "",
    isCurrent: false,
    bars: [{ labelKey: "total", remainingPct: 50 }],
    resetTimeLabel: "",
    stale: false,
    ...partial,
  };
}

describe("hasOAuth", () => {
  it("includes browser login providers", () => {
    expect(hasOAuth("codex")).toBe(true);
    expect(hasOAuth("copilot")).toBe(true);
    expect(hasOAuth("antigravity")).toBe(true);
    expect(hasOAuth("cursor")).toBe(true);
  });

  it("excludes import-only providers", () => {
    expect(hasOAuth("claude")).toBe(false);
    expect(hasOAuth("muse")).toBe(false);
  });
});

describe("PROVIDER_USAGE_DASHBOARD_URLS", () => {
  it("maps each active provider to an https usage page", () => {
    for (const provider of PROVIDER_ORDER.filter((p) => p !== "muse")) {
      const url = PROVIDER_USAGE_DASHBOARD_URLS[provider];
      expect(url, provider).toBeTruthy();
      expect(url!.startsWith("https://"), provider).toBe(true);
    }
  });
});

describe("summarizeAccounts", () => {
  it("classifies real usability across shared and independent quota pools", () => {
    expect(
      getAccountAvailability(
        stubAccount({ id: "expired", provider: "codex", authExpired: true }),
      ),
    ).toBe("expired");
    expect(
      getAccountAvailability(
        stubAccount({ id: "stale", provider: "codex", stale: true }),
      ),
    ).toBe("unknown");
    expect(
      getAccountAvailability(
        stubAccount({
          id: "shared",
          provider: "codex",
          bars: [
            { labelKey: "fiveHour", remainingPct: 0 },
            { labelKey: "weekly", remainingPct: 50 },
          ],
        }),
      ),
    ).toBe("exhausted");
    expect(
      getAccountAvailability(
        stubAccount({
          id: "independent",
          provider: "antigravity",
          bars: [
            { labelKey: "agGeminiFiveHour", remainingPct: 0 },
            { labelKey: "agClaudeFiveHour", remainingPct: 50 },
          ],
        }),
      ),
    ).toBe("available");
  });

  it("counts available accounts and monthly USD spend", () => {
    const accounts = [
      stubAccount({
        id: "1",
        provider: "cursor",
        plan: "Pro",
        bars: [{ labelKey: "t", remainingPct: 10 }],
      }),
      stubAccount({
        id: "2",
        provider: "codex",
        plan: "Free",
        bars: [{ labelKey: "t", remainingPct: 100 }],
        billing: {
          currency: "USD",
          amount: 0,
          cycle: "monthly",
        },
      }),
      stubAccount({
        id: "3",
        provider: "cursor",
        stale: true,
        bars: [{ labelKey: "t", remainingPct: 80 }],
        billing: {
          currency: "USD",
          amount: 20,
          cycle: "monthly",
        },
      }),
    ];
    const { stats, visibleProviders } = summarizeAccounts(accounts, "all");
    expect(stats.total).toBe(3);
    expect(stats.available).toBe(2);
    expect(stats.inUse).toBe(0);
    // Stale paid accounts still contribute to monthly spend.
    expect(stats.monthlyUsd).toBe("40.00");
    expect(visibleProviders).toEqual(["codex", "cursor"]);
    expect(isFreePlan("Free")).toBe(true);
  });

  it("filters visible providers to in-use accounts", () => {
    const accounts = [
      stubAccount({ id: "1", provider: "codex", isCurrent: true }),
      stubAccount({ id: "2", provider: "codex", isCurrent: false }),
      stubAccount({ id: "3", provider: "cursor", isCurrent: false }),
      stubAccount({ id: "4", provider: "antigravity", isCurrent: true }),
    ];
    const { stats, visibleProviders } = summarizeAccounts(accounts, "in_use");
    expect(stats.inUse).toBe(2);
    expect(visibleProviders).toEqual(["codex", "antigravity"]);
  });
});
