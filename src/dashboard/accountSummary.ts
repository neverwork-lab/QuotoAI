import { PROVIDER_ORDER } from "../types/account";
import type { AccountRecord, ProviderKind, QuotaBar } from "../types/account";

export type FilterTab = "all" | "in_use" | ProviderKind;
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
    value === "in_use" ||
    (typeof value === "string" &&
      (PROVIDER_ORDER as readonly string[]).includes(value))
  );
}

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

function isAccountAvailable(acc: AccountRecord): boolean {
  return getAccountAvailability(acc) === "available";
}

export function summarizeAccounts(
  accounts: AccountRecord[],
  filter: FilterTab,
) {
  const stats = (() => {
    const total = accounts.length;
    const available = accounts.filter(isAccountAvailable).length;
    const inUse = accounts.filter((account) => account.isCurrent).length;
    // Count recurring USD charges. Other currencies need an exchange rate.
    const monthlyUsd = accounts.reduce((sum, acc) => {
      if (isFreePlan(acc.plan) || acc.billing.currency !== "USD") return sum;
      if (acc.billing.cycle === "monthly") return sum + acc.billing.amount;
      if (acc.billing.cycle === "quarterly")
        return sum + acc.billing.amount / 3;
      if (acc.billing.cycle === "yearly") return sum + acc.billing.amount / 12;
      return sum;
    }, 0);
    return {
      total,
      available,
      inUse,
      exhausted: accounts.filter(
        (account) => getAccountAvailability(account) === "exhausted",
      ).length,
      monthlyUsd: monthlyUsd.toFixed(2),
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
    if (filter !== "all") return providerCounts[filter] ? [filter] : [];
    return PROVIDER_ORDER.filter((p) => providerCounts[p] > 0);
  })();

  return { stats, providerCounts, visibleProviders };
}
