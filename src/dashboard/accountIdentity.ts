const APPLE_DOMAINS = new Set([
  "privaterelay.appleid.com",
  "private.icloud.com",
  "icloud.com",
  "me.com",
  "mac.com",
]);

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

const OUTLOOK_DOMAINS = new Set([
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "outlook.cn",
  "hotmail.co.uk",
]);

const KNOWN_BRANDS: Record<string, string> = {
  "yahoo.com": "Yahoo",
  "yahoo.co.jp": "Yahoo",
  "qq.com": "QQ",
  "163.com": "163",
  "126.com": "126",
  "foxmail.com": "Foxmail",
  "proton.me": "Proton",
  "protonmail.com": "Proton",
  "icloud.com.cn": "iCloud",
};

/** Friendly mailbox brand for card prefix; null when unknown / missing. */
export function resolveMailboxBrand(email: string): string | null {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain) return null;
  if (APPLE_DOMAINS.has(domain)) return "Apple";
  if (GMAIL_DOMAINS.has(domain)) return "Gmail";
  if (OUTLOOK_DOMAINS.has(domain)) return "Outlook";
  if (KNOWN_BRANDS[domain]) return KNOWN_BRANDS[domain];
  const base = domain.split(".")[0];
  if (!base || base.length < 2) return null;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** Short account line under the provider name. */
export function resolveAccountPrefix(
  name: string,
  email: string,
): { label: string; brand: string | null } {
  const brand = resolveMailboxBrand(email);
  const trimmedName = name.trim();
  const local = email.trim().split("@")[0]?.trim() || "";
  const label = trimmedName || local || email.trim() || "—";
  return { label, brand };
}

/** Keep first/last characters; replace the middle with asterisks. */
export function maskAccountLabel(value: string): string {
  const text = value.trim();
  if (text.length <= 1) return text ? "*" : text;
  if (text.length === 2) return `${text[0]}*`;
  return `${text[0]}${"*".repeat(text.length - 2)}${text[text.length - 1]}`;
}
