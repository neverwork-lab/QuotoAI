import { CURRENCY_SYMBOLS, PROVIDER_ORDER } from "../types/account";
import type {
  AccountRecord,
  BillingInfo,
  CurrencyCode,
  ProviderKind,
  QuotaBar,
} from "../types/account";

export type FilterTab = "all" | "ungrouped" | "in_use" | ProviderKind;
export type AvailabilityStatus =
  "all" | "available" | "exhausted" | "expired" | "unknown";

export function getAccountAvailability(
  acc: AccountRecord,
): Exclude<AvailabilityStatus, "all"> {
  if (acc.authExpired) return "expired";
  if (acc.stale) return "unknown";
  const remaining = getEffectiveRemainingPct(acc);
  if (remaining === null) return "unknown";
  return remaining <= 0 ? "exhausted" : "available";
}

/**
 * Computes the effective remaining percentage for an account based on how its
 * provider gates usage:
 * - Antigravity has independent model pools (Gemini vs Claude/GPT): within each
 *   pool the tightest window gates that pool (min), while the account remains
 *   usable as long as any pool has quota left (max across pools).
 * - Other providers share a single pool where any 0% window blocks usage (min).
 */
export function getEffectiveRemainingPct(
  acc: Pick<AccountRecord, "provider" | "bars">,
  barsOverride?: QuotaBar[],
): number | null {
  const bars =
    barsOverride && barsOverride.length > 0 ? barsOverride : acc.bars;
  if (bars.length === 0) return null;

  if (acc.provider === "antigravity") {
    const geminiBars = bars.filter((b) => b.labelKey.startsWith("agGemini"));
    const claudeBars = bars.filter((b) => b.labelKey.startsWith("agClaude"));
    const otherBars = bars.filter(
      (b) =>
        !b.labelKey.startsWith("agGemini") &&
        !b.labelKey.startsWith("agClaude"),
    );
    const poolMins: number[] = [];
    if (geminiBars.length > 0) {
      poolMins.push(Math.min(...geminiBars.map((b) => b.remainingPct)));
    }
    if (claudeBars.length > 0) {
      poolMins.push(Math.min(...claudeBars.map((b) => b.remainingPct)));
    }
    if (otherBars.length > 0) {
      poolMins.push(Math.min(...otherBars.map((b) => b.remainingPct)));
    }
    return poolMins.length > 0 ? Math.max(...poolMins) : null;
  }

  return Math.min(...bars.map((b) => b.remainingPct));
}

export function isFilterTab(value: unknown): value is FilterTab {
  return (
    value === "all" ||
    value === "ungrouped" ||
    value === "in_use" ||
    (typeof value === "string" &&
      (PROVIDER_ORDER as readonly string[]).includes(value))
  );
}

/** Currencies the overview total can be shown in (must have an FX rate). */
export type SpendDisplayCurrency = Exclude<CurrencyCode, "NONE" | "CUSTOM">;

/** Approximate CNY per 1 USD for overview estimates (late 2026). */
export const CNY_PER_USD = 6.7;

/**
 * Approximate units-per-USD for converting billed amounts into a USD monthly
 * estimate. Values are indicative (late 2026); the overview is a rough total,
 * not a live FX quote.
 */
const USD_PER_UNIT: Partial<Record<CurrencyCode, number>> = {
  USD: 1,
  CNY: 1 / CNY_PER_USD,
  EUR: 1.08,
  GBP: 1.27,
  JPY: 1 / 155,
  HKD: 1 / 7.8,
  TWD: 1 / 32,
  SGD: 0.74,
  KRW: 1 / 1450,
  INR: 1 / 84,
  AUD: 0.63,
  CAD: 0.7,
  TRY: 1 / 36,
  BRL: 0.17,
  PLN: 0.25,
  MXN: 0.05,
  IDR: 1 / 16200,
  VND: 1 / 25500,
  PHP: 1 / 58,
  THB: 1 / 35,
  NGN: 1 / 1550,
};

/** Display order for the spend dropdown; USD first as the default view. */
export const SPEND_DISPLAY_CURRENCIES: SpendDisplayCurrency[] = [
  "USD",
  "CNY",
  "EUR",
  "GBP",
  "JPY",
  "HKD",
  "TWD",
  "SGD",
  "KRW",
  "INR",
  "AUD",
  "CAD",
  "TRY",
  "BRL",
  "PLN",
  "MXN",
  "IDR",
  "VND",
  "PHP",
  "THB",
  "NGN",
];

const ZERO_DECIMAL_CURRENCIES = new Set<SpendDisplayCurrency>([
  "JPY",
  "KRW",
  "VND",
  "IDR",
]);

/** Providers that support an in-app login flow. */
export function hasOAuth(provider: ProviderKind): boolean {
  return (
    provider === "codex" ||
    provider === "copilot" ||
    provider === "antigravity" ||
    provider === "cursor"
  );
}

export function isFreePlan(plan: string): boolean {
  const lower = plan.trim().toLowerCase();
  return (
    lower === "free" ||
    lower === "free trial" ||
    lower === "hobby" ||
    lower === "trial"
  );
}

function isQuotaGroupHealthy(bars: QuotaBar[]): boolean {
  return bars.length > 0 && bars.every((bar) => bar.remainingPct > 0);
}

/**
 * Group quota windows the way the product bills them.
 * Antigravity has two independent pools (Gemini vs Claude/GPT); other
 * providers treat all bars as one pool (5h + weekly together).
 */
export function quotaGroupsForAccount(acc: AccountRecord): QuotaBar[][] {
  if (acc.bars.length === 0) return [];
  if (acc.provider === "antigravity") {
    const gemini: QuotaBar[] = [];
    const claude: QuotaBar[] = [];
    const other: QuotaBar[][] = [];
    for (const bar of acc.bars) {
      if (bar.labelKey.startsWith("agGemini")) gemini.push(bar);
      else if (bar.labelKey.startsWith("agClaude")) claude.push(bar);
      else other.push([bar]);
    }
    return [
      ...(gemini.length > 0 ? [gemini] : []),
      ...(claude.length > 0 ? [claude] : []),
      ...other,
    ];
  }
  return [acc.bars];
}

function hasHealthyQuotaGroup(acc: AccountRecord): boolean {
  return quotaGroupsForAccount(acc).some(isQuotaGroupHealthy);
}

/** True when at least one billing pool still has every window remaining. */
export function isAccountAvailable(acc: AccountRecord): boolean {
  if (acc.stale || acc.authExpired || acc.bars.length === 0) return false;
  return hasHealthyQuotaGroup(acc);
}

/** True when every billing pool is blocked by at least one depleted window. */
export function isAccountExhausted(acc: AccountRecord): boolean {
  if (acc.stale || acc.bars.length === 0) return false;
  return !hasHealthyQuotaGroup(acc);
}

/** Normalize a billing amount to an estimated monthly USD figure. */
export function monthlyUsdFromBilling(billing: BillingInfo): number {
  if (billing.amount <= 0) return 0;
  const rate = USD_PER_UNIT[billing.currency];
  if (rate == null) return 0;
  const amountUsd = billing.amount * rate;
  if (billing.cycle === "monthly") return amountUsd;
  if (billing.cycle === "quarterly") return amountUsd / 3;
  if (billing.cycle === "yearly") return amountUsd / 12;
  return 0;
}

export function convertUsdToDisplay(
  monthlyUsd: number,
  currency: SpendDisplayCurrency,
): number {
  const usdPerUnit = USD_PER_UNIT[currency];
  if (usdPerUnit == null || usdPerUnit === 0) return monthlyUsd;
  return monthlyUsd / usdPerUnit;
}

export function formatMonthlySpend(
  monthlyUsd: number,
  currency: SpendDisplayCurrency,
): string {
  const amount = convertUsdToDisplay(monthlyUsd, currency);
  const symbol = CURRENCY_SYMBOLS[currency] ?? "";
  const digits = ZERO_DECIMAL_CURRENCIES.has(currency) ? 0 : 2;
  return `${symbol}${amount.toFixed(digits)}`;
}

/** Dropdown option text: code + converted amount, e.g. `CNY ¥244.35`. */
export function formatMonthlySpendOption(
  monthlyUsd: number,
  currency: SpendDisplayCurrency,
): string {
  return `${currency}  ${formatMonthlySpend(monthlyUsd, currency)}`;
}

export function sanitizeSpendDisplayCurrency(
  value: unknown,
): SpendDisplayCurrency | undefined {
  if (typeof value !== "string") return undefined;
  return SPEND_DISPLAY_CURRENCIES.includes(value as SpendDisplayCurrency)
    ? (value as SpendDisplayCurrency)
    : undefined;
}

export function summarizeAccounts(
  accounts: AccountRecord[],
  filter: FilterTab,
) {
  const stats = (() => {
    const total = accounts.length;
    const available = accounts.filter(isAccountAvailable).length;
    const exhausted = accounts.filter(isAccountExhausted).length;
    const inUse = accounts.filter((account) => account.isCurrent).length;
    const monthlyUsd = accounts.reduce((sum, acc) => {
      if (isFreePlan(acc.plan)) return sum;
      return sum + monthlyUsdFromBilling(acc.billing);
    }, 0);
    return {
      total,
      available,
      inUse,
      exhausted,
      /** Estimated monthly spend in USD; convert for display with formatMonthlySpend. */
      monthlyUsd,
    };
  })();

  const providerCounts = (() => {
    const counts: Record<ProviderKind, number> = {
      codex: 0,
      antigravity: 0,
      claude: 0,
      cursor: 0,
      copilot: 0,
      muse: 0,
    };
    for (const acc of accounts) counts[acc.provider] += 1;
    return counts;
  })();

  const visibleProviders = (() => {
    if (filter === "in_use") {
      return PROVIDER_ORDER.filter((provider) =>
        accounts.some(
          (account) => account.provider === provider && account.isCurrent,
        ),
      );
    }
    if (filter !== "all" && filter !== "ungrouped")
      return providerCounts[filter] ? [filter] : [];
    return PROVIDER_ORDER.filter((p) => providerCounts[p] > 0);
  })();

  return { stats, providerCounts, visibleProviders };
}
