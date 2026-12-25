import { openUrl } from "@tauri-apps/plugin-opener";
import { isFreePlan } from "../../dashboard/accountSummary";
import {
  CURRENCY_SYMBOLS,
  type AccountRecord,
  type QuotaBar,
} from "../../types/account";

const SHORT_5H_QUOTA_KEYS = new Set(["window5h", "agGemini5h", "agClaude5h"]);

export function shouldShowQuotaCountdown(
  bar: Pick<QuotaBar, "labelKey" | "remainingPct">,
  variant: "modern" | "classic",
): boolean {
  if (
    variant === "modern" &&
    bar.remainingPct >= 100 &&
    SHORT_5H_QUOTA_KEYS.has(bar.labelKey)
  ) {
    return false;
  }
  return true;
}

export type PlanTier = "supreme" | "ultra" | "pro" | "plus" | "free";

export async function openUsageDashboard(url: string) {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function getPlanTier(plan: string): PlanTier {
  const lower = plan.trim().toLowerCase();
  if (
    lower.includes("500") ||
    lower.includes("ultra") ||
    lower.includes("20x") ||
    lower.includes("maximum") ||
    lower.includes("enterprise")
  ) {
    return "supreme";
  }
  if (
    lower.includes("200") ||
    lower.includes("5x") ||
    lower.includes("pro+") ||
    lower.includes("super")
  ) {
    return "ultra";
  }
  if (
    lower.includes("100") ||
    lower.includes("pro") ||
    lower.includes("max") ||
    lower.includes("power") ||
    lower.includes("premium")
  ) {
    return "pro";
  }
  if (
    lower.includes("plus") ||
    lower.includes("team") ||
    lower.includes("business") ||
    lower.includes("workspace")
  ) {
    return "plus";
  }
  return "free";
}

export function formatPrice(
  acc: Pick<AccountRecord, "plan" | "billing">,
  t: (key: string) => string,
): string | null {
  if (isFreePlan(acc.plan)) return null;
  if (acc.billing.amount <= 0 && acc.billing.currency === "NONE") return null;
  const sym =
    acc.billing.currency === "NONE"
      ? ""
      : acc.billing.currency === "CUSTOM"
        ? acc.billing.customCurrencySymbol || "$"
        : CURRENCY_SYMBOLS[acc.billing.currency] || "";
  const cycleStr =
    acc.billing.cycle === "one_time"
      ? ` (${t("cycle_one_time")})`
      : acc.billing.cycle === "custom"
        ? `/${acc.billing.customCycleLabel || "?"}`
        : `/${t(`cycle_${acc.billing.cycle}`)}`;
  return `${sym}${acc.billing.amount}${cycleStr}`;
}
