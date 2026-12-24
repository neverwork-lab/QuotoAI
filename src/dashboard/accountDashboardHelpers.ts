import { DEFAULT_BILLING } from "../types/account";
import type { AccountRecord, ProviderKind, QuotaBar } from "../types/account";
import { hasOAuth, isFilterTab, type FilterTab } from "./accountSummary";

export const FILTER_STORAGE_KEY = "quotoai.activeFilter.v1";

export interface ErrorNotice {
  title: string;
  message: string;
}

export interface PendingUiAuth {
  provider: ProviderKind;
  mode: "oauth" | "device-code" | "local";
  sessionId?: string;
  userCode?: string;
}

export function readStoredFilter(): FilterTab {
  try {
    const saved = window.localStorage.getItem(FILTER_STORAGE_KEY);
    if (isFilterTab(saved)) return saved;
  } catch {
    // Ignore storage read errors in restricted webviews.
  }
  return "all";
}

export function writeStoredFilter(next: FilterTab): void {
  try {
    window.localStorage.setItem(FILTER_STORAGE_KEY, next);
  } catch {
    // Ignore storage write errors in restricted webviews.
  }
}

export function getDefaultBars(provider: ProviderKind): QuotaBar[] {
  switch (provider) {
    case "antigravity":
      return [
        { labelKey: "agGemini5h", remainingPct: 100 },
        { labelKey: "agGeminiWeekly", remainingPct: 100 },
      ];
    case "cursor":
      return [
        { labelKey: "fastRequests", remainingPct: 100 },
        { labelKey: "monthlyQuota", remainingPct: 100 },
      ];
    case "copilot":
      return [
        { labelKey: "premiumRequests", remainingPct: 100 },
        { labelKey: "chatCompletions", remainingPct: 100 },
      ];
    case "muse":
      return [
        { labelKey: "window5h", remainingPct: 100 },
        { labelKey: "weeklyTokens", remainingPct: 100 },
      ];
    default:
      return [
        { labelKey: "window5h", remainingPct: 100 },
        { labelKey: "windowWeekly", remainingPct: 100 },
      ];
  }
}

export function resolveReauthorizeMode(
  provider: ProviderKind,
): PendingUiAuth["mode"] {
  if (!hasOAuth(provider)) return "local";
  return provider === "copilot" ? "device-code" : "oauth";
}

export function resolveSwitchI18nKey(
  provider: ProviderKind,
): "codexSwitch" | "antigravitySwitch" | null {
  if (provider === "codex") return "codexSwitch";
  if (provider === "antigravity") return "antigravitySwitch";
  return null;
}

export function buildSimulatedAccount(
  provider: ProviderKind,
  existingCount: number,
  labelPrefix: string,
  nowMs = Date.now(),
): AccountRecord {
  const nextIndex = existingCount + 1;
  const padded = String(nextIndex).padStart(2, "0");
  const defaults = DEFAULT_BILLING[provider];
  return {
    id: `${provider}-${nowMs}`,
    provider,
    name: `${labelPrefix} 账号 ${padded}`,
    email: `${provider}.${padded}@example.com`,
    plan: defaults.plan,
    billing: {
      currency: "USD",
      amount: defaults.amount,
      cycle: "monthly",
    },
    renewalDate: "2027-01-30",
    isCurrent: existingCount === 0,
    bars: getDefaultBars(provider),
    resetTimeLabel: "",
    stale: false,
  };
}
