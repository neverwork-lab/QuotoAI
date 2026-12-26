import { describe, expect, it } from "vitest";
import {
  formatPrice,
  getPlanTier,
  shouldShowQuotaCountdown,
} from "./cardHelpers";

const mockT = (key: string) =>
  ({
    cycle_monthly: "mo",
    cycle_yearly: "yr",
    cycle_quarterly: "qtr",
    cycle_one_time: "once",
  })[key] ?? key;

describe("cardHelpers", () => {
  it("classifies plan tiers accurately", () => {
    expect(getPlanTier("Enterprise")).toBe("supreme");
    expect(getPlanTier("Claude Max 20x")).toBe("supreme");
    expect(getPlanTier("Pro+ 5x")).toBe("ultra");
    expect(getPlanTier("Super")).toBe("ultra");
    expect(getPlanTier("AI Pro")).toBe("pro");
    expect(getPlanTier("Premium")).toBe("pro");
    expect(getPlanTier("Plus")).toBe("plus");
    expect(getPlanTier("Free")).toBe("free");
  });

  it("formats paid prices and hides free/empty billing", () => {
    expect(
      formatPrice(
        {
          plan: "Free",
          billing: { currency: "USD", amount: 20, cycle: "monthly" },
        },
        mockT,
      ),
    ).toBeNull();
    expect(
      formatPrice(
        {
          plan: "Plus",
          billing: { currency: "USD", amount: 20, cycle: "monthly" },
        },
        mockT,
      ),
    ).toBe("$20/mo");
    expect(
      formatPrice(
        {
          plan: "Pro",
          billing: { currency: "CNY", amount: 113, cycle: "yearly" },
        },
        mockT,
      ),
    ).toBe("¥113/yr");
    expect(
      formatPrice(
        {
          plan: "Custom",
          billing: {
            currency: "CUSTOM",
            customCurrencySymbol: "CHF",
            amount: 50,
            cycle: "one_time",
          },
        },
        mockT,
      ),
    ).toBe("CHF50 (once)");
  });

  it("hides countdown at 100% in modern cards only", () => {
    expect(
      shouldShowQuotaCountdown(
        { labelKey: "agGemini5h", remainingPct: 100 },
        "modern",
      ),
    ).toBe(false);
    expect(
      shouldShowQuotaCountdown(
        { labelKey: "windowWeekly", remainingPct: 100 },
        "modern",
      ),
    ).toBe(false);
    expect(
      shouldShowQuotaCountdown(
        { labelKey: "windowPrimary", remainingPct: 100 },
        "modern",
      ),
    ).toBe(false);
    expect(
      shouldShowQuotaCountdown(
        { labelKey: "agGemini5h", remainingPct: 99 },
        "modern",
      ),
    ).toBe(true);
    expect(
      shouldShowQuotaCountdown(
        { labelKey: "agGemini5h", remainingPct: 100 },
        "classic",
      ),
    ).toBe(true);
  });
});
