import {
  PROVIDER_ORDER,
  type AccountRecord,
  type ProviderKind,
} from "../types/account";
import { isConfigurableQuota, QUOTA_OPTIONS } from "./cardAppearance";

export const TRAY_SCOPES = ["all", "active"] as const;
export type TrayScope = (typeof TRAY_SCOPES)[number];

export const TRAY_LAYOUTS = ["grouped", "ungrouped"] as const;
export type TrayLayout = (typeof TRAY_LAYOUTS)[number];

export const TRAY_PROGRESS_STYLES = ["ring", "bar", "none"] as const;
export type TrayProgressStyle = (typeof TRAY_PROGRESS_STYLES)[number];

/** Native window clamps; keep in sync with src-tauri/src/tray.rs */
export const TRAY_POPOVER_MAX_WIDTH = 720;
export const TRAY_POPOVER_MAX_HEIGHT = 640;
export const TRAY_POPOVER_MIN_WIDTH = 280;

export interface TrayAppearance {
  scope?: TrayScope;
  layout?: TrayLayout;
  progressStyle?: TrayProgressStyle;
  showAccountName?: boolean;
  showResetTime?: boolean;
  hiddenProviders?: ProviderKind[];
  hiddenQuotas?: Partial<Record<ProviderKind, string[]>>;
}

const VALID_PROVIDERS = new Set<string>(PROVIDER_ORDER);

export function resolveTrayScope(appearance: TrayAppearance): TrayScope {
  return appearance.scope === "active" ? "active" : "all";
}

export function resolveTrayLayout(appearance: TrayAppearance): TrayLayout {
  return appearance.layout === "ungrouped" ? "ungrouped" : "grouped";
}

/** Prefer compact grids: 1 / 2×N / 3×N before scrolling. */
export function resolveTrayGridColumns(accountCount: number): number {
  if (accountCount <= 1) return 1;
  if (accountCount <= 6) return 2;
  return 3;
}

export function resolveTrayPopoverWidth(columns: number): number {
  if (columns <= 1) return TRAY_POPOVER_MIN_WIDTH;
  if (columns === 2) return 488;
  return TRAY_POPOVER_MAX_WIDTH;
}

export function resolveTrayProgressStyle(
  appearance: TrayAppearance,
): TrayProgressStyle {
  return TRAY_PROGRESS_STYLES.includes(
    appearance.progressStyle ?? ("" as TrayProgressStyle),
  )
    ? (appearance.progressStyle as TrayProgressStyle)
    : "ring";
}

export function isTrayAccountNameVisible(appearance: TrayAppearance): boolean {
  return appearance.showAccountName ?? true;
}

export function isTrayResetTimeVisible(appearance: TrayAppearance): boolean {
  return appearance.showResetTime ?? false;
}

export function isTrayProviderVisible(
  provider: ProviderKind,
  appearance: TrayAppearance,
): boolean {
  return !appearance.hiddenProviders?.includes(provider);
}

export function isTrayQuotaVisible(
  provider: ProviderKind,
  key: string,
  appearance: TrayAppearance,
): boolean {
  return (
    isConfigurableQuota(provider, key) &&
    !appearance.hiddenQuotas?.[provider]?.includes(key)
  );
}

export function selectTrayAccounts(
  accounts: AccountRecord[],
  appearance: TrayAppearance,
): AccountRecord[] {
  const scope = resolveTrayScope(appearance);
  const filtered = accounts.filter(
    (account) =>
      (scope === "all" || account.isCurrent) &&
      isTrayProviderVisible(account.provider, appearance),
  );
  return filtered.sort((left, right) => {
    const providerDiff =
      PROVIDER_ORDER.indexOf(left.provider) -
      PROVIDER_ORDER.indexOf(right.provider);
    if (providerDiff !== 0) return providerDiff;
    if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}

export function sanitizeTrayAppearance(saved: unknown): TrayAppearance {
  if (!saved || typeof saved !== "object") return {};
  const record = saved as Record<string, unknown>;
  const appearance: TrayAppearance = {};

  if (TRAY_SCOPES.includes(record.scope as TrayScope)) {
    appearance.scope = record.scope as TrayScope;
  }
  if (TRAY_LAYOUTS.includes(record.layout as TrayLayout)) {
    appearance.layout = record.layout as TrayLayout;
  }
  if (
    TRAY_PROGRESS_STYLES.includes(record.progressStyle as TrayProgressStyle)
  ) {
    appearance.progressStyle = record.progressStyle as TrayProgressStyle;
  }
  if (typeof record.showAccountName === "boolean") {
    appearance.showAccountName = record.showAccountName;
  }
  if (typeof record.showResetTime === "boolean") {
    appearance.showResetTime = record.showResetTime;
  }
  if (Array.isArray(record.hiddenProviders)) {
    const unique = Array.from(
      new Set(
        record.hiddenProviders.filter(
          (item): item is ProviderKind =>
            typeof item === "string" && VALID_PROVIDERS.has(item),
        ),
      ),
    );
    if (unique.length) appearance.hiddenProviders = unique;
  }
  if (record.hiddenQuotas && typeof record.hiddenQuotas === "object") {
    const hiddenQuotas: Partial<Record<ProviderKind, string[]>> = {};
    for (const provider of Object.keys(QUOTA_OPTIONS) as ProviderKind[]) {
      const value = (record.hiddenQuotas as Record<string, unknown>)[provider];
      if (!Array.isArray(value)) continue;
      const validKeys = Array.from(
        new Set(
          value.filter(
            (key): key is string =>
              typeof key === "string" && isConfigurableQuota(provider, key),
          ),
        ),
      );
      if (validKeys.length) {
        hiddenQuotas[provider] = validKeys;
      }
    }
    if (Object.keys(hiddenQuotas).length) {
      appearance.hiddenQuotas = hiddenQuotas;
    }
  }
  return appearance;
}

export function isTrayAppearanceEqual(
  left: TrayAppearance,
  right: TrayAppearance,
): boolean {
  if (resolveTrayScope(left) !== resolveTrayScope(right)) return false;
  if (resolveTrayLayout(left) !== resolveTrayLayout(right)) return false;
  if (resolveTrayProgressStyle(left) !== resolveTrayProgressStyle(right))
    return false;
  if (isTrayAccountNameVisible(left) !== isTrayAccountNameVisible(right))
    return false;
  if (isTrayResetTimeVisible(left) !== isTrayResetTimeVisible(right))
    return false;

  const leftProviders = PROVIDER_ORDER.filter(
    (provider) => !isTrayProviderVisible(provider, left),
  );
  const rightProviders = PROVIDER_ORDER.filter(
    (provider) => !isTrayProviderVisible(provider, right),
  );
  if (
    leftProviders.length !== rightProviders.length ||
    leftProviders.some((item, idx) => item !== rightProviders[idx])
  ) {
    return false;
  }

  for (const provider of PROVIDER_ORDER) {
    const leftHidden = [...(left.hiddenQuotas?.[provider] ?? [])].sort();
    const rightHidden = [...(right.hiddenQuotas?.[provider] ?? [])].sort();
    if (
      leftHidden.length !== rightHidden.length ||
      leftHidden.some((item, idx) => item !== rightHidden[idx])
    ) {
      return false;
    }
  }

  return true;
}
