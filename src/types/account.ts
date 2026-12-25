export type ProviderKind =
  "codex" | "antigravity" | "claude" | "cursor" | "copilot" | "muse";

export type CurrencyCode =
  | "NONE"
  | "USD"
  | "CNY"
  | "EUR"
  | "GBP"
  | "JPY"
  | "HKD"
  | "TWD"
  | "SGD"
  | "KRW"
  | "INR"
  | "AUD"
  | "CAD"
  | "TRY"
  | "BRL"
  | "PLN"
  | "MXN"
  | "IDR"
  | "VND"
  | "PHP"
  | "THB"
  | "NGN"
  | "CUSTOM";
export type BillingCycle =
  "monthly" | "quarterly" | "yearly" | "one_time" | "custom";

export const PROVIDER_ORDER: ProviderKind[] = [
  "codex",
  "antigravity",
  "claude",
  "cursor",
  "copilot",
  "muse",
];

export interface ProviderTheme {
  accent: string;
  softBg: string;
  border: string;
  badgeText: string;
  shortTag: string;
}

export const PROVIDER_THEMES: Record<ProviderKind, ProviderTheme> = {
  codex: {
    accent: "#10A37F",
    softBg: "rgba(16, 163, 127, 0.12)",
    border: "rgba(16, 163, 127, 0.50)",
    badgeText: "#34D399",
    shortTag: "OPENAI",
  },
  antigravity: {
    accent: "#4285F4",
    softBg: "rgba(66, 133, 244, 0.12)",
    border: "rgba(66, 133, 244, 0.50)",
    badgeText: "#60A5FA",
    shortTag: "GOOGLE",
  },
  claude: {
    accent: "#D97757",
    softBg: "rgba(217, 119, 87, 0.13)",
    border: "rgba(217, 119, 87, 0.52)",
    badgeText: "#F09A7E",
    shortTag: "ANTHROPIC",
  },
  cursor: {
    accent: "#8B5CF6",
    softBg: "rgba(139, 92, 246, 0.13)",
    border: "rgba(139, 92, 246, 0.50)",
    badgeText: "#A78BFA",
    shortTag: "GROK",
  },
  copilot: {
    accent: "#38BDF8",
    softBg: "rgba(56, 189, 248, 0.12)",
    border: "rgba(56, 189, 248, 0.50)",
    badgeText: "#7DD3FC",
    shortTag: "GITHUB",
  },
  muse: {
    accent: "#EC4899",
    softBg: "rgba(236, 72, 153, 0.12)",
    border: "rgba(236, 72, 153, 0.50)",
    badgeText: "#F472B6",
    shortTag: "META",
  },
};

export const PLAN_OPTIONS: Record<ProviderKind, string[]> = {
  codex: [
    "Free",
    "Plus",
    "Pro",
    "Pro 100",
    "Pro 200",
    "Pro 500",
    "Team",
    "Enterprise",
  ],
  antigravity: ["Free", "AI Plus", "AI Pro", "AI Ultra", "Workspace"],
  claude: ["Free", "Pro", "Max 5x", "Max 20x", "Team"],
  cursor: ["Free", "Plus", "Premium", "Super", "Ultra"],
  copilot: ["Free", "Pro", "Pro+", "Business", "Enterprise"],
  muse: ["Free", "Plus", "Power", "Maximum"],
};

export const DEFAULT_BILLING: Record<
  ProviderKind,
  { plan: string; amount: number }
> = {
  codex: { plan: "Plus", amount: 20 },
  antigravity: { plan: "AI Plus", amount: 19.99 },
  claude: { plan: "Pro", amount: 20 },
  cursor: { plan: "Premium", amount: 30 },
  copilot: { plan: "Pro", amount: 10 },
  muse: { plan: "Power", amount: 20 },
};

/** Official web pages that show plan usage / quota for each provider. */
export const PROVIDER_USAGE_DASHBOARD_URLS: Partial<
  Record<ProviderKind, string>
> = {
  codex: "https://chatgpt.com/settings/usage?tab=overview",
  antigravity: "https://one.google.com/ai",
  claude: "https://claude.ai/settings/usage",
  cursor: "https://cursor.com/dashboard?tab=usage",
  copilot: "https://github.com/settings/copilot",
};

export const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  CNY: "¥",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  HKD: "HK$",
  TWD: "NT$",
  SGD: "S$",
  KRW: "₩",
  INR: "₹",
  AUD: "A$",
  CAD: "C$",
  TRY: "₺",
  BRL: "R$",
  PLN: "zł",
  MXN: "MX$",
  IDR: "Rp",
  VND: "₫",
  PHP: "₱",
  THB: "฿",
  NGN: "₦",
};

export const PROVIDER_CURRENCIES: Record<
  ProviderKind,
  Exclude<CurrencyCode, "NONE" | "CUSTOM">[]
> = {
  codex: [
    "USD",
    "CNY",
    "EUR",
    "GBP",
    "JPY",
    "TRY",
    "INR",
    "NGN",
    "BRL",
    "AUD",
    "CAD",
    "SGD",
    "HKD",
    "TWD",
    "KRW",
    "PLN",
    "MXN",
    "IDR",
    "VND",
    "PHP",
    "THB",
  ],
  antigravity: [
    "USD",
    "CNY",
    "EUR",
    "GBP",
    "JPY",
    "TRY",
    "INR",
    "TWD",
    "HKD",
    "SGD",
    "KRW",
    "BRL",
    "AUD",
    "CAD",
    "THB",
    "PHP",
    "IDR",
    "VND",
  ],
  claude: [
    "USD",
    "CNY",
    "EUR",
    "GBP",
    "JPY",
    "AUD",
    "CAD",
    "SGD",
    "HKD",
    "INR",
    "BRL",
  ],
  cursor: ["USD", "CNY", "EUR", "GBP"],
  copilot: ["USD", "CNY", "EUR", "GBP"],
  muse: ["USD", "CNY", "EUR", "GBP", "CAD", "AUD"],
};

export interface BillingInfo {
  currency: CurrencyCode;
  customCurrencySymbol?: string;
  amount: number;
  cycle: BillingCycle;
  customCycleLabel?: string;
}

export interface QuotaBar {
  labelKey: string;
  remainingPct: number;
  resetTimeIso?: string;
}

/** Account metadata shared by the dashboard and Rust IPC responses. */
export interface AccountRecord {
  id: string;
  provider: ProviderKind;
  name: string;
  email: string;
  plan: string;
  billing: BillingInfo;
  renewalDate: string;
  isCurrent: boolean;
  bars: QuotaBar[];
  resetTimeIso?: string;
  resetTimeLabel: string;
  stale: boolean;
  authExpired?: boolean;
  lastError?: string;
}

/** Editable fields sent to Rust. Quota and active-account state sync separately. */
export interface AccountMetaPatch {
  id: string;
  name: string;
  email: string;
  plan: string;
  billing: BillingInfo;
  renewalDate: string;
}

export interface OAuthPendingSession {
  sessionId: string;
  provider: ProviderKind;
  mode: "oauth" | "device-code" | "local";
  authUrl: string;
  userCode?: string;
  status: "pending" | "completed" | "failed" | "cancelled";
  error?: string;
  account?: AccountRecord;
}
