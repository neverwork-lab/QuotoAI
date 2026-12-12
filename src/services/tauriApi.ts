import { invoke } from "@tauri-apps/api/core";
import {
  AccountMetaPatch,
  AccountRecord,
  OAuthPendingSession,
  ProviderKind,
  SwitchResult,
} from "../types/account";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function loadAccounts(): Promise<AccountRecord[]> {
  return invoke<AccountRecord[]>("load_accounts");
}

export async function scanLocalAccounts(): Promise<AccountRecord[]> {
  return invoke<AccountRecord[]>("scan_local_accounts");
}

export async function refreshAllQuotas(): Promise<AccountRecord[]> {
  return invoke<AccountRecord[]>("refresh_all_quotas");
}

export async function importLocalAccount(provider: ProviderKind): Promise<AccountRecord> {
  return invoke<AccountRecord>("import_local_account", { provider });
}

export async function startOAuthLogin(
  provider: ProviderKind,
  mode?: "oauth" | "device-code",
): Promise<OAuthPendingSession> {
  return invoke<OAuthPendingSession>("start_oauth_login", { provider, mode });
}

export async function pollOAuthLogin(sessionId: string): Promise<OAuthPendingSession> {
  return invoke<OAuthPendingSession>("poll_oauth_login", { sessionId });
}

export async function cancelOAuthLogin(sessionId: string): Promise<void> {
  return invoke<void>("cancel_oauth_login", { sessionId });
}

export async function switchAccount(accountId: string): Promise<SwitchResult> {
  return invoke<SwitchResult>("switch_account", { accountId });
}

export async function restartProviderClient(provider: ProviderKind): Promise<boolean> {
  return invoke<boolean>("restart_provider_client", { provider });
}

export async function updateAccountMeta(patch: AccountMetaPatch): Promise<AccountRecord> {
  return invoke<AccountRecord>("update_account_meta", { patch });
}

export async function deleteAccount(accountId: string): Promise<void> {
  return invoke<void>("delete_account", { accountId });
}
