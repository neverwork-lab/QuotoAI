// Keep Rust command names and IPC argument shapes in one place.
import { invoke } from "@tauri-apps/api/core";
import type { CardAppearance } from "../dashboard/cardAppearance";
import {
  AccountMetaPatch,
  AccountRecord,
  OAuthPendingSession,
  ProviderKind,
} from "../types/account";

export interface AppPreferences {
  cardAppearance?: CardAppearance;
  dismissedUpdateVersion?: string | null;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function loadPreferences(): Promise<AppPreferences | null> {
  return invoke<AppPreferences | null>("load_preferences");
}

export async function savePreferences(
  preferences: AppPreferences,
): Promise<void> {
  return invoke<void>("save_preferences", { preferences });
}

export async function loadAccounts(): Promise<AccountRecord[]> {
  return invoke<AccountRecord[]>("load_accounts");
}

interface LocalScanResult {
  accounts: AccountRecord[];
  /** Sessions found in this scan, including accounts already managed by QuotoAI. */
  discoveredCount: number;
}

export async function scanLocalAccounts(): Promise<LocalScanResult> {
  return invoke<LocalScanResult>("scan_local_accounts");
}

export type DesktopSwitchStatus = "switched" | "reauthorize" | "unconfirmed";

export function switchAntigravityAccount(accountId: string) {
  return invoke<{
    accounts: AccountRecord[];
    status: DesktopSwitchStatus | "desktopLoginRequired";
  }>("switch_antigravity_account", { accountId });
}

export function switchCodexAccount(accountId: string) {
  return invoke<{
    accounts: AccountRecord[];
    status: DesktopSwitchStatus;
  }>("switch_codex_account", { accountId });
}

export async function refreshAllQuotas(): Promise<AccountRecord[]> {
  return invoke<AccountRecord[]>("refresh_all_quotas");
}

export async function importLocalAccount(
  provider: ProviderKind,
): Promise<AccountRecord> {
  return invoke<AccountRecord>("import_local_account", { provider });
}

export async function startOAuthLogin(
  provider: ProviderKind,
  mode?: "oauth" | "device-code",
  expectedAccountId?: string,
): Promise<OAuthPendingSession> {
  return invoke<OAuthPendingSession>("start_oauth_login", {
    provider,
    mode,
    expectedAccountId,
  });
}

export async function startLocalReauthorization(
  accountId: string,
): Promise<OAuthPendingSession> {
  return invoke<OAuthPendingSession>("start_local_reauthorization", {
    accountId,
  });
}

export async function pollOAuthLogin(
  sessionId: string,
): Promise<OAuthPendingSession> {
  return invoke<OAuthPendingSession>("poll_oauth_login", { sessionId });
}

export async function cancelOAuthLogin(sessionId: string): Promise<void> {
  return invoke<void>("cancel_oauth_login", { sessionId });
}

export async function updateAccountMeta(
  patch: AccountMetaPatch,
): Promise<AccountRecord> {
  return invoke<AccountRecord>("update_account_meta", { patch });
}

export async function deleteAccount(accountId: string): Promise<void> {
  return invoke<void>("delete_account", { accountId });
}
