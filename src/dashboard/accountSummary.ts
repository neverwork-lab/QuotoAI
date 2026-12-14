import { PROVIDER_ORDER } from "../types/account";
import type { AccountRecord, ProviderKind } from "../types/account";

export type FilterTab = "all" | "in_use" | ProviderKind;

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
  return !acc.stale && (acc.bars[0]?.remainingPct ?? 0) > 0;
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
        (account) => !account.stale && account.bars[0]?.remainingPct === 0,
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
