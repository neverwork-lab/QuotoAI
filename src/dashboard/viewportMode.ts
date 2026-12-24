import type { AccountRecord, ProviderKind } from "../types/account";
import {
  getAccountAvailability,
  type AvailabilityStatus,
  type FilterTab,
} from "./accountSummary";

export type ViewportMode = "full" | "compact" | "mini";

export function resolveViewportMode(
  width: number,
  height: number,
): ViewportMode {
  if (width < 500 || height < 310) return "mini";
  if (width < 840) return "compact";
  return "full";
}

export interface AccountFilterProjection {
  normalizedSearch: string;
  availabilityCounts: Record<AvailabilityStatus, number>;
  statusProviderCounts: Record<ProviderKind, number>;
  statusAccounts: AccountRecord[];
  inUseCount: number;
  visibleAccountCount: number;
}

export function projectFilteredAccounts(
  accounts: AccountRecord[],
  options: {
    searchQuery: string;
    availability: AvailabilityStatus;
    filter: FilterTab;
    visibleProviders: ProviderKind[];
    providerCounts: Record<ProviderKind, number>;
    translateProvider: (provider: ProviderKind) => string;
  },
): AccountFilterProjection {
  const {
    searchQuery,
    availability,
    filter,
    visibleProviders,
    providerCounts,
    translateProvider,
  } = options;
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const searchedAccounts = normalizedSearch
    ? accounts.filter((account) =>
        [
          account.name,
          account.email,
          account.plan,
          account.provider,
          translateProvider(account.provider),
        ]
          .filter(Boolean)
          .some((value) =>
            value.toLocaleLowerCase().includes(normalizedSearch),
          ),
      )
    : accounts;

  const availabilityCounts: Record<AvailabilityStatus, number> = {
    all: 0,
    available: 0,
    exhausted: 0,
    expired: 0,
    unknown: 0,
  };
  for (const account of searchedAccounts) {
    if (
      !visibleProviders.includes(account.provider) ||
      (filter === "in_use" && !account.isCurrent)
    ) {
      continue;
    }
    availabilityCounts.all += 1;
    availabilityCounts[getAccountAvailability(account)] += 1;
  }

  const statusAccounts =
    availability === "all"
      ? searchedAccounts
      : searchedAccounts.filter(
          (account) => getAccountAvailability(account) === availability,
        );

  const statusProviderCounts = { ...providerCounts };
  for (const provider of Object.keys(statusProviderCounts) as ProviderKind[]) {
    statusProviderCounts[provider] = 0;
  }
  for (const account of statusAccounts) {
    statusProviderCounts[account.provider] += 1;
  }

  const inUseCount = statusAccounts.filter(
    (account) => account.isCurrent,
  ).length;
  const visibleAccountCount = statusAccounts.filter(
    (account) =>
      visibleProviders.includes(account.provider) &&
      (filter !== "in_use" || account.isCurrent),
  ).length;

  return {
    normalizedSearch,
    availabilityCounts,
    statusProviderCounts,
    statusAccounts,
    inUseCount,
    visibleAccountCount,
  };
}
