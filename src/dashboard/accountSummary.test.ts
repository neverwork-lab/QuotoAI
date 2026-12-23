import { describe, expect, it } from "vitest";
import {
  formatMonthlySpend,
  formatMonthlySpendOption,
  getAccountAvailability,
  hasOAuth,
  isAccountAvailable,
  isAccountExhausted,
  isFreePlan,
  monthlyUsdFromBilling,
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

describe("quota availability helpers", () => {
  it("treats Codex 5h+weekly as one pool, Antigravity Gemini/Claude as two", () => {
    const weeklyExhausted = stubAccount({
      id: "1",
      provider: "codex",
      bars: [
        { labelKey: "window5h", remainingPct: 27 },
        { labelKey: "windowWeekly", remainingPct: 0 },
      ],
    });
    const fiveHourExhausted = stubAccount({
      id: "2",
      provider: "codex",
      bars: [
        { labelKey: "window5h", remainingPct: 0 },
        { labelKey: "windowWeekly", remainingPct: 22 },
      ],
    });
    const healthy = stubAccount({
      id: "3",
      provider: "codex",
      bars: [
        { labelKey: "window5h", remainingPct: 69 },
        { labelKey: "windowWeekly", remainingPct: 95 },
      ],
    });
    const antigravityClaudeOk = stubAccount({
      id: "4",
      provider: "antigravity",
      bars: [
        { labelKey: "agGemini5h", remainingPct: 100 },
        { labelKey: "agGeminiWeekly", remainingPct: 0 },
        { labelKey: "agClaude5h", remainingPct: 100 },
        { labelKey: "agClaudeWeekly", remainingPct: 54 },
      ],
    });
    const antigravityAllBlocked = stubAccount({
      id: "5",
      provider: "antigravity",
      bars: [
        { labelKey: "agGemini5h", remainingPct: 100 },
        { labelKey: "agGeminiWeekly", remainingPct: 0 },
        { labelKey: "agClaude5h", remainingPct: 0 },
        { labelKey: "agClaudeWeekly", remainingPct: 54 },
      ],
    });
    const authExpired = stubAccount({
      id: "6",
      provider: "codex",
      authExpired: true,
      bars: [
        { labelKey: "window5h", remainingPct: 92 },
        { labelKey: "windowWeekly", remainingPct: 72 },
      ],
    });

    expect(isAccountAvailable(weeklyExhausted)).toBe(false);
    expect(isAccountExhausted(weeklyExhausted)).toBe(true);
    expect(isAccountAvailable(fiveHourExhausted)).toBe(false);
    expect(isAccountExhausted(fiveHourExhausted)).toBe(true);
    expect(isAccountAvailable(healthy)).toBe(true);
    expect(isAccountExhausted(healthy)).toBe(false);
    expect(isAccountAvailable(antigravityClaudeOk)).toBe(true);
    expect(isAccountExhausted(antigravityClaudeOk)).toBe(false);
    expect(isAccountAvailable(antigravityAllBlocked)).toBe(false);
    expect(isAccountExhausted(antigravityAllBlocked)).toBe(true);
    expect(isAccountAvailable(authExpired)).toBe(false);
    expect(isAccountExhausted(authExpired)).toBe(false);
  });
});

describe("monthlyUsdFromBilling", () => {
  it("converts CNY and yearly cycles into estimated monthly USD", () => {
    expect(
      monthlyUsdFromBilling({
        currency: "CNY",
        amount: 113,
        cycle: "monthly",
      }),
    ).toBeCloseTo(113 / 6.7, 5);
    expect(
      monthlyUsdFromBilling({
        currency: "CNY",
        amount: 20,
        cycle: "yearly",
      }),
    ).toBeCloseTo(20 / 6.7 / 12, 5);
    expect(
      monthlyUsdFromBilling({
        currency: "USD",
        amount: 2.49,
        cycle: "monthly",
      }),
    ).toBeCloseTo(2.49, 5);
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

  it("counts available accounts across every quota bar and mixed-currency spend", () => {
    const accounts = [
      stubAccount({
        id: "1",
        provider: "codex",
        plan: "Plus",
        bars: [
          { labelKey: "window5h", remainingPct: 27 },
          { labelKey: "windowWeekly", remainingPct: 0 },
        ],
        billing: { currency: "CNY", amount: 113, cycle: "monthly" },
      }),
      stubAccount({
        id: "2",
        provider: "codex",
        plan: "Plus",
        bars: [
          { labelKey: "window5h", remainingPct: 0 },
          { labelKey: "windowWeekly", remainingPct: 22 },
        ],
        billing: { currency: "CNY", amount: 113, cycle: "monthly" },
      }),
      stubAccount({
        id: "3",
        provider: "codex",
        plan: "Plus",
        bars: [
          { labelKey: "window5h", remainingPct: 69 },
          { labelKey: "windowWeekly", remainingPct: 95 },
        ],
        billing: { currency: "CNY", amount: 113, cycle: "monthly" },
      }),
      stubAccount({
        id: "4",
        provider: "antigravity",
        plan: "AI Pro",
        bars: [
          { labelKey: "agGemini5h", remainingPct: 100 },
          { labelKey: "agGeminiWeekly", remainingPct: 0 },
          { labelKey: "agClaude5h", remainingPct: 100 },
          { labelKey: "agClaudeWeekly", remainingPct: 54 },
        ],
        billing: { currency: "CNY", amount: 20, cycle: "yearly" },
      }),
      stubAccount({
        id: "5",
        provider: "antigravity",
        plan: "AI Plus",
        bars: [{ labelKey: "agGeminiWeekly", remainingPct: 0 }],
        billing: { currency: "USD", amount: 2.49, cycle: "monthly" },
      }),
    ];
    const { stats, visibleProviders } = summarizeAccounts(accounts, "all");
    expect(stats.total).toBe(5);
    // Codex healthy + Antigravity with Claude/GPT pool still open.
    expect(stats.available).toBe(2);
    expect(stats.exhausted).toBe(3);
    expect(stats.inUse).toBe(0);
    const expected = 113 / 6.7 + 113 / 6.7 + 113 / 6.7 + 20 / 6.7 / 12 + 2.49;
    expect(stats.monthlyUsd).toBeCloseTo(expected, 2);
    expect(formatMonthlySpend(stats.monthlyUsd, "USD")).toBe(
      `$${expected.toFixed(2)}`,
    );
    expect(formatMonthlySpendOption(stats.monthlyUsd, "CNY")).toMatch(
      /^CNY\s+¥/,
    );
    expect(formatMonthlySpendOption(stats.monthlyUsd, "EUR")).toMatch(
      /^EUR\s+€/,
    );
    expect(visibleProviders).toEqual(["codex", "antigravity"]);
    expect(isFreePlan("Free")).toBe(true);
  });

  it("still includes stale paid accounts in monthly spend", () => {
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
    const { stats } = summarizeAccounts(accounts, "all");
    expect(stats.available).toBe(2);
    expect(stats.exhausted).toBe(0);
    expect(stats.monthlyUsd).toBeCloseTo(40, 5);
    expect(formatMonthlySpend(stats.monthlyUsd, "USD")).toBe("$40.00");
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
