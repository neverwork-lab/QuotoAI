import { getPlanTier, type PlanTier } from "../components/cards/cardHelpers";
import type { AccountRecord, ProviderKind, QuotaBar } from "../types/account";
import { getEffectiveRemainingPct } from "./accountSummary";

export type PoolFilterKey = "all" | "gemini" | "claude";

export type SortOrder = "desc" | "asc";

export type SortMetricKey =
  | "effective"
  | "window5h"
  | "windowWeekly"
  | "weeklyTokens"
  | "fastRequests"
  | "monthlyQuota"
  | "premiumRequests"
  | "chatCompletions"
  | "fastestReset"
  | "planTier";

export interface ProviderSortPreference {
  pool: PoolFilterKey;
  sortBy: SortMetricKey;
  sortOrder: SortOrder;
  plan: string;
}

export type ProviderSortPrefsMap = Partial<
  Record<ProviderKind, ProviderSortPreference>
>;

export interface PoolOption {
  key: PoolFilterKey;
  labelKey: string;
}

export interface SortOption {
  key: SortMetricKey;
  labelKey: string;
}

export interface ProviderSortConfig {
  pools: PoolOption[];
  sorts: SortOption[];
  sortPresentation: "select" | "pills";
}

export interface PlanOptionSummary {
  plan: string;
  count: number;
}

export const PROVIDER_SORT_PREFS_STORAGE_KEY = "quotoai.providerSortPrefs.v1";

const PLAN_TIER_RANK: Record<PlanTier, number> = {
  supreme: 4,
  ultra: 3,
  pro: 2,
  plus: 1,
  free: 0,
};

const ANTIGRAVITY_POOLS: PoolOption[] = [
  { key: "all", labelKey: "sortBar_pool_all" },
  { key: "gemini", labelKey: "sortBar_pool_gemini" },
  { key: "claude", labelKey: "sortBar_pool_claude" },
];

const WINDOW_5H_WEEKLY_SORTS: SortOption[] = [
  { key: "effective", labelKey: "sortBar_sort_effective" },
  { key: "window5h", labelKey: "sortBar_sort_5h" },
  { key: "windowWeekly", labelKey: "sortBar_sort_weekly" },
  { key: "fastestReset", labelKey: "sortBar_sort_fastestReset" },
  { key: "planTier", labelKey: "sortBar_sort_planTier" },
];

export function getProviderSortConfig(
  provider: ProviderKind,
): ProviderSortConfig {
  switch (provider) {
    case "antigravity":
      return {
        pools: ANTIGRAVITY_POOLS,
        sorts: WINDOW_5H_WEEKLY_SORTS,
        sortPresentation: "select",
      };
    case "codex":
    case "claude":
      return {
        pools: [],
        sorts: WINDOW_5H_WEEKLY_SORTS,
        sortPresentation: "pills",
      };
    case "muse":
      return {
        pools: [],
        sorts: [
          { key: "effective", labelKey: "sortBar_sort_effective" },
          { key: "window5h", labelKey: "sortBar_sort_5h" },
          { key: "weeklyTokens", labelKey: "sortBar_sort_weeklyTokens" },
          { key: "fastestReset", labelKey: "sortBar_sort_fastestReset" },
          { key: "planTier", labelKey: "sortBar_sort_planTier" },
        ],
        sortPresentation: "pills",
      };
    case "cursor":
      return {
        pools: [],
        sorts: [
          { key: "effective", labelKey: "sortBar_sort_effective" },
          { key: "fastRequests", labelKey: "sortBar_sort_fastRequests" },
          { key: "monthlyQuota", labelKey: "sortBar_sort_monthlyQuota" },
          { key: "planTier", labelKey: "sortBar_sort_planTier" },
        ],
        sortPresentation: "pills",
      };
    case "copilot":
      return {
        pools: [],
        sorts: [
          { key: "effective", labelKey: "sortBar_sort_effective" },
          { key: "premiumRequests", labelKey: "sortBar_sort_premiumRequests" },
          { key: "chatCompletions", labelKey: "sortBar_sort_chatCompletions" },
          { key: "planTier", labelKey: "sortBar_sort_planTier" },
        ],
        sortPresentation: "pills",
      };
  }
}

export function getDefaultProviderSortPreference(): ProviderSortPreference {
  return {
    pool: "all",
    sortBy: "effective",
    sortOrder: "desc",
    plan: "all",
  };
}

export function normalizeProviderSortPreference(
  provider: ProviderKind,
  raw?: Partial<ProviderSortPreference> | null,
): ProviderSortPreference {
  const config = getProviderSortConfig(provider);
  const validPools = new Set(config.pools.map((item) => item.key));
  const validSorts = new Set(config.sorts.map((item) => item.key));
  const pool =
    raw?.pool && validPools.has(raw.pool) ? raw.pool : ("all" as PoolFilterKey);
  const sortBy =
    raw?.sortBy && validSorts.has(raw.sortBy) ? raw.sortBy : "effective";
  const sortOrder: SortOrder = raw?.sortOrder === "asc" ? "asc" : "desc";
  const plan =
    typeof raw?.plan === "string" && raw.plan.trim().length > 0
      ? raw.plan.trim()
      : "all";
  return { pool, sortBy, sortOrder, plan };
}

export function readProviderSortPrefs(): ProviderSortPrefsMap {
  try {
    const raw = window.localStorage.getItem(PROVIDER_SORT_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const result: ProviderSortPrefsMap = {};
    for (const [provider, value] of Object.entries(parsed)) {
      if (
        provider === "codex" ||
        provider === "antigravity" ||
        provider === "claude" ||
        provider === "cursor" ||
        provider === "copilot" ||
        provider === "muse"
      ) {
        result[provider] = normalizeProviderSortPreference(
          provider,
          value as Partial<ProviderSortPreference>,
        );
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function writeProviderSortPrefs(prefs: ProviderSortPrefsMap): void {
  try {
    window.localStorage.setItem(
      PROVIDER_SORT_PREFS_STORAGE_KEY,
      JSON.stringify(prefs),
    );
  } catch {
    // Ignore storage write errors in restricted webviews.
  }
}

function normalizePlanLabel(plan: string): string {
  const trimmed = plan.trim();
  return trimmed.length > 0 ? trimmed : "Free";
}

export function collectPlanOptions(
  accounts: AccountRecord[],
): PlanOptionSummary[] {
  const counts = new Map<string, number>();
  for (const acc of accounts) {
    const label = normalizePlanLabel(acc.plan);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([plan, count]) => ({ plan, count }))
    .sort((left, right) => {
      const rankDiff =
        PLAN_TIER_RANK[getPlanTier(right.plan)] -
        PLAN_TIER_RANK[getPlanTier(left.plan)];
      if (rankDiff !== 0) return rankDiff;
      return left.plan.localeCompare(right.plan);
    });
}

function selectBarsForPool(
  acc: Pick<AccountRecord, "provider" | "bars">,
  pool: PoolFilterKey,
): QuotaBar[] {
  if (acc.provider !== "antigravity" || pool === "all") {
    return acc.bars;
  }
  const prefix = pool === "gemini" ? "agGemini" : "agClaude";
  return acc.bars.filter((bar) => bar.labelKey.startsWith(prefix));
}

function getPoolEffectivePct(
  acc: Pick<AccountRecord, "provider" | "bars">,
  pool: PoolFilterKey,
): number {
  if (acc.provider === "antigravity" && pool !== "all") {
    const poolBars = selectBarsForPool(acc, pool);
    if (poolBars.length === 0) return -1;
    return Math.min(...poolBars.map((bar) => bar.remainingPct));
  }
  return getEffectiveRemainingPct(acc) ?? -1;
}

function matchMetricBar(
  bars: QuotaBar[],
  sortBy: SortMetricKey,
): QuotaBar | undefined {
  switch (sortBy) {
    case "window5h":
      return bars.find(
        (bar) =>
          bar.labelKey === "window5h" ||
          bar.labelKey === "agGemini5h" ||
          bar.labelKey === "agClaude5h",
      );
    case "windowWeekly":
      return bars.find(
        (bar) =>
          bar.labelKey === "windowWeekly" ||
          bar.labelKey === "agGeminiWeekly" ||
          bar.labelKey === "agClaudeWeekly",
      );
    case "weeklyTokens":
    case "fastRequests":
    case "monthlyQuota":
    case "premiumRequests":
    case "chatCompletions":
      return bars.find((bar) => bar.labelKey === sortBy);
    default:
      return undefined;
  }
}

function getMetricPct(
  acc: Pick<AccountRecord, "provider" | "bars">,
  pool: PoolFilterKey,
  sortBy: SortMetricKey,
): number {
  const bars = selectBarsForPool(acc, pool);
  if (bars.length === 0) return -1;
  if (acc.provider === "antigravity" && pool === "all") {
    const matched = bars.filter((bar) =>
      sortBy === "window5h"
        ? bar.labelKey === "agGemini5h" || bar.labelKey === "agClaude5h"
        : sortBy === "windowWeekly"
          ? bar.labelKey === "agGeminiWeekly" ||
            bar.labelKey === "agClaudeWeekly"
          : bar.labelKey === sortBy,
    );
    if (matched.length === 0) return -1;
    return Math.max(...matched.map((bar) => bar.remainingPct));
  }
  const bar = matchMetricBar(bars, sortBy);
  return bar ? bar.remainingPct : -1;
}

function getEarliestResetMs(
  acc: Pick<AccountRecord, "provider" | "bars" | "resetTimeIso">,
  pool: PoolFilterKey,
): number {
  const bars = selectBarsForPool(acc, pool);
  let earliest = Number.POSITIVE_INFINITY;
  for (const bar of bars) {
    if (!bar.resetTimeIso) continue;
    const ms = Date.parse(bar.resetTimeIso);
    if (Number.isFinite(ms) && ms < earliest) {
      earliest = ms;
    }
  }
  if (
    earliest === Number.POSITIVE_INFINITY &&
    pool === "all" &&
    acc.resetTimeIso
  ) {
    const ms = Date.parse(acc.resetTimeIso);
    if (Number.isFinite(ms)) earliest = ms;
  }
  return earliest;
}

export function filterAndSortAvailableAccounts(
  accounts: AccountRecord[],
  provider: ProviderKind,
  rawPref?: Partial<ProviderSortPreference> | null,
): AccountRecord[] {
  const pref = normalizeProviderSortPreference(provider, rawPref);
  const availablePlans = new Set(
    accounts.map((acc) => normalizePlanLabel(acc.plan)),
  );
  const activePlan =
    pref.plan !== "all" && availablePlans.has(pref.plan) ? pref.plan : "all";

  const filtered =
    activePlan === "all"
      ? accounts
      : accounts.filter((acc) => normalizePlanLabel(acc.plan) === activePlan);

  const isDefaultView =
    pref.pool === "all" &&
    pref.sortBy === "effective" &&
    pref.sortOrder === "desc";
  const dir = pref.sortOrder === "asc" ? -1 : 1;

  const compareNumeric = (leftVal: number, rightVal: number): number => {
    const leftMissing = leftVal < 0 || !Number.isFinite(leftVal);
    const rightMissing = rightVal < 0 || !Number.isFinite(rightVal);
    if (leftMissing && rightMissing) return 0;
    if (leftMissing) return 1;
    if (rightMissing) return -1;
    return (rightVal - leftVal) * dir;
  };

  return filtered
    .map((acc, index) => ({ acc, index }))
    .sort((left, right) => {
      if (isDefaultView) {
        const currentDiff =
          Number(right.acc.isCurrent) - Number(left.acc.isCurrent);
        if (currentDiff !== 0) return currentDiff;
      }

      const comparePoolSort = (pool: PoolFilterKey): number => {
        if (pref.sortBy === "fastestReset") {
          const leftMs = getEarliestResetMs(left.acc, pool);
          const rightMs = getEarliestResetMs(right.acc, pool);
          const leftMissing = !Number.isFinite(leftMs);
          const rightMissing = !Number.isFinite(rightMs);
          if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
          if (!leftMissing && leftMs !== rightMs) {
            return (leftMs - rightMs) * dir;
          }
          return 0;
        }
        if (pref.sortBy !== "effective" && pref.sortBy !== "planTier") {
          return compareNumeric(
            getMetricPct(left.acc, pool, pref.sortBy),
            getMetricPct(right.acc, pool, pref.sortBy),
          );
        }
        return compareNumeric(
          getPoolEffectivePct(left.acc, pool),
          getPoolEffectivePct(right.acc, pool),
        );
      };

      if (pref.sortBy === "planTier") {
        const tierDiff =
          (PLAN_TIER_RANK[getPlanTier(right.acc.plan)] -
            PLAN_TIER_RANK[getPlanTier(left.acc.plan)]) *
          dir;
        if (tierDiff !== 0) return tierDiff;
      }

      // For Antigravity in "all" pool mode, prioritize top-to-bottom:
      // Gemini first, then Claude / GPT as tie-breaker.
      if (provider === "antigravity" && pref.pool === "all") {
        const geminiDiff = comparePoolSort("gemini");
        if (geminiDiff !== 0) return geminiDiff;
        const claudeDiff = comparePoolSort("claude");
        if (claudeDiff !== 0) return claudeDiff;

        const geminiEffectiveDiff = compareNumeric(
          getPoolEffectivePct(left.acc, "gemini"),
          getPoolEffectivePct(right.acc, "gemini"),
        );
        if (geminiEffectiveDiff !== 0) return geminiEffectiveDiff;
        const claudeEffectiveDiff = compareNumeric(
          getPoolEffectivePct(left.acc, "claude"),
          getPoolEffectivePct(right.acc, "claude"),
        );
        if (claudeEffectiveDiff !== 0) return claudeEffectiveDiff;
      } else {
        const primaryDiff = comparePoolSort(pref.pool);
        if (primaryDiff !== 0) return primaryDiff;

        const effectiveDiff = compareNumeric(
          getPoolEffectivePct(left.acc, pref.pool),
          getPoolEffectivePct(right.acc, pref.pool),
        );
        if (effectiveDiff !== 0) return effectiveDiff;
      }

      return left.index - right.index;
    })
    .map(({ acc }) => acc);
}
