import type { ProviderKind } from "../types/account";

export const CARD_ACTIONS = [
  "launch",
  "open",
  "stats",
  "edit",
  "delete",
] as const;
export const CARD_MEMBERSHIP = ["plan", "price", "renewal"] as const;
export const QUOTA_OPTIONS: Record<ProviderKind, readonly string[]> = {
  codex: ["window5h", "windowWeekly", "windowPrimary"],
  antigravity: ["agGemini5h", "agGeminiWeekly", "agClaude5h", "agClaudeWeekly"],
  claude: ["window5h", "windowWeekly"],
  cursor: ["autoUsage", "totalUsage", "monthlyQuota", "fastRequests"],
  copilot: ["premiumRequests", "chatCompletions"],
  muse: ["window5h", "weeklyTokens"],
};

export function isConfigurableQuota(
  provider: ProviderKind,
  key: string,
): boolean {
  return provider !== "antigravity" || QUOTA_OPTIONS.antigravity.includes(key);
}

export function isQuotaVisible(
  provider: ProviderKind,
  key: string,
  appearance: CardAppearance,
): boolean {
  return (
    isConfigurableQuota(provider, key) && !appearance[provider]?.includes(key)
  );
}

export type CardSection = "actions" | "membership" | ProviderKind;
export const RESET_FORMATS = ["full", "compact"] as const;
export const PROGRESS_STYLES = ["bar", "ring", "none"] as const;
export interface QuotaAppearance {
  reset?: (typeof RESET_FORMATS)[number];
  progress?: (typeof PROGRESS_STYLES)[number];
}
export type CardAppearance = Partial<Record<CardSection, string[]>> & {
  quotaStyle?: Partial<Record<ProviderKind, QuotaAppearance>>;
};

const LEGACY_STORAGE_KEY = "quotoai.cardAppearance.v1";

export function sanitizeCardAppearance(saved: unknown): CardAppearance {
  if (!saved || typeof saved !== "object") return {};
  const appearance: CardAppearance = {};
  for (const section of [
    "actions",
    "membership",
    ...Object.keys(QUOTA_OPTIONS),
  ] as CardSection[]) {
    const hidden: unknown = (saved as Record<string, unknown>)[section];
    if (Array.isArray(hidden)) {
      appearance[section] = hidden.filter(
        (item): item is string =>
          typeof item === "string" &&
          (section !== "antigravity" || isConfigurableQuota(section, item)),
      );
    }
  }
  const styles: unknown = (saved as Record<string, unknown>).quotaStyle;
  if (styles && typeof styles === "object") {
    appearance.quotaStyle = {};
    for (const provider of Object.keys(QUOTA_OPTIONS) as ProviderKind[]) {
      const style: unknown = (styles as Record<string, unknown>)[provider];
      if (!style || typeof style !== "object") continue;
      const { reset, progress } = style as Record<string, unknown>;
      appearance.quotaStyle[provider] = {
        reset: RESET_FORMATS.find((value) => value === reset),
        progress: PROGRESS_STYLES.find((value) => value === progress),
      };
    }
  }
  return appearance;
}

export function readLegacyCardAppearance(): CardAppearance | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeCardAppearance(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function clearLegacyCardAppearance() {
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage cleanup errors in restricted webviews.
  }
}
