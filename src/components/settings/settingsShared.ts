import {
  isConfigurableQuota,
  QUOTA_OPTIONS,
} from "../../dashboard/cardAppearance";
import {
  DEFAULT_BILLING,
  PROVIDER_ORDER,
  type AccountRecord,
  type ProviderKind,
} from "../../types/account";

export type SettingsTab = "general" | "auth" | "card" | "tray";

export const AUTO_REFRESH_INTERVALS = [15, 30, 60, 120] as const;

export type SettingsNavId =
  | "general"
  | "auth"
  | "card-theme"
  | "card-common"
  | "tray-common"
  | `card:${ProviderKind}`
  | `tray:${ProviderKind}`;

export const SETTINGS_PROVIDERS: readonly ProviderKind[] =
  PROVIDER_ORDER.filter((provider) => provider !== "muse");

export const SETTINGS_NAV_ITEMS: readonly SettingsNavId[] = [
  "general",
  "auth",
  "card-theme",
  "card-common",
  ...SETTINGS_PROVIDERS.map((provider) => `card:${provider}` as const),
  "tray-common",
  ...SETTINGS_PROVIDERS.map((provider) => `tray:${provider}` as const),
];

export function navFromTab(tab: SettingsTab): SettingsNavId {
  if (tab === "tray") return "tray-common";
  if (tab === "card") return "card-common";
  if (tab === "auth") return "auth";
  return "general";
}

export function parseCardProvider(nav: SettingsNavId): ProviderKind | null {
  if (!nav.startsWith("card:")) return null;
  const candidate = nav.slice(5);
  return candidate === "theme" || candidate === "common"
    ? null
    : (candidate as ProviderKind);
}

export function parseTrayProvider(nav: SettingsNavId): ProviderKind | null {
  if (!nav.startsWith("tray:")) return null;
  const candidate = nav.slice(5);
  return candidate === "common" ? null : (candidate as ProviderKind);
}

export function isAntigravityMissingWeekly(
  account: AccountRecord | undefined,
): boolean {
  return Boolean(
    account &&
    account.provider === "antigravity" &&
    !account.authExpired &&
    account.bars.some(
      (bar) => bar.labelKey === "agGemini5h" || bar.labelKey === "agClaude5h",
    ) &&
    !account.bars.some(
      (bar) =>
        bar.labelKey === "agGeminiWeekly" || bar.labelKey === "agClaudeWeekly",
    ),
  );
}

export function collectQuotaKeys(
  targetProvider: ProviderKind,
  accounts: AccountRecord[],
): string[] {
  return Array.from(
    new Set([
      ...QUOTA_OPTIONS[targetProvider],
      ...accounts
        .filter((account) => account.provider === targetProvider)
        .flatMap((account) => account.bars.map((bar) => bar.labelKey))
        .filter((key) => isConfigurableQuota(targetProvider, key)),
    ]),
  );
}

export function exampleAccount(
  provider: ProviderKind,
  keys: readonly string[],
  now: number,
  name: string,
  options?: {
    isCurrent?: boolean;
    exhausted?: boolean;
    email?: string;
  },
): AccountRecord {
  const defaultEmail =
    provider === "codex"
      ? "codex.demo@example.com"
      : provider === "antigravity"
        ? "ag.demo@gmail.com"
        : provider === "claude"
          ? "claude.demo@example.com"
          : provider === "cursor"
            ? "grok.demo@example.com"
            : provider === "copilot"
              ? "copilot.demo@github.com"
              : "muse.demo@example.com";
  return {
    id: `preview-${provider}-${name}`,
    provider,
    name,
    email: options?.email ?? defaultEmail,
    plan: DEFAULT_BILLING[provider].plan,
    billing: {
      currency: "USD",
      amount: DEFAULT_BILLING[provider].amount,
      cycle: "monthly",
    },
    renewalDate: new Date(now + 15 * 86400000).toISOString().slice(0, 10),
    isCurrent: options?.isCurrent ?? false,
    bars: keys.map((labelKey, index) => ({
      labelKey,
      remainingPct: options?.exhausted
        ? index === keys.length - 1
          ? 0
          : 65
        : [88, 64, 92, 42][index % 4],
      resetTimeIso: new Date(
        now + (labelKey.toLowerCase().endsWith("5h") ? 2 : 96) * 3600000,
      ).toISOString(),
    })),
    resetTimeLabel: "",
    stale: false,
  };
}

export function buildTrayPreviewAccounts(
  targetProvider: ProviderKind | null,
  now: number,
): AccountRecord[] {
  if (targetProvider) {
    const keys = QUOTA_OPTIONS[targetProvider];
    return [
      exampleAccount(targetProvider, keys, now, `${targetProvider}-1`, {
        isCurrent: true,
        email: `${targetProvider}.active@example.com`,
      }),
      exampleAccount(targetProvider, keys, now, `${targetProvider}-2`, {
        isCurrent: false,
        exhausted: true,
        email: `${targetProvider}.backup@example.com`,
      }),
    ];
  }
  return [
    exampleAccount("codex", ["window5h", "windowWeekly"], now, "codex-1", {
      isCurrent: true,
      email: "alex@example.com",
    }),
    exampleAccount("codex", ["window5h", "windowWeekly"], now, "codex-2", {
      isCurrent: false,
      exhausted: true,
      email: "dev.codex@example.com",
    }),
    exampleAccount(
      "antigravity",
      ["agGemini5h", "agGeminiWeekly"],
      now,
      "antigravity-1",
      {
        isCurrent: true,
        email: "team@gmail.com",
      },
    ),
    exampleAccount("claude", ["window5h", "windowWeekly"], now, "claude-1", {
      isCurrent: false,
      email: "claude.pro@example.com",
    }),
  ];
}
