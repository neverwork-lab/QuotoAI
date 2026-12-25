// Keep Rust command names and IPC argument shapes in one place.
import { invoke } from "@tauri-apps/api/core";
import type { LanguagePreference } from "../i18n";
import type { FilterTab } from "../dashboard/accountSummary";
import type { CardAppearance } from "../dashboard/cardAppearance";
import type { NetworkProxyConfig } from "../dashboard/networkProxy";
import type { SpendDisplayCurrency } from "../dashboard/accountSummary";
import type { QuotaSnapshotPoint } from "../dashboard/quotaHistory";
import type { QuotaRefreshPreferences } from "../dashboard/quotaRefreshPrefs";
import type { TrayAppearance } from "../dashboard/trayAppearance";
import {
  AccountMetaPatch,
  AccountRecord,
  OAuthPendingSession,
  ProviderKind,
} from "../types/account";

export interface AutoRefreshAuthConfig {
  enabled: boolean;
  intervalMinutes: number;
}

export interface AutoRefreshStatus {
  enabled: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  refreshedCount: number;
  expiredCount: number;
}

export interface TokenTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface ProviderTokenUsage {
  provider: ProviderKind;
  lastHalfHour: TokenTotals;
  lastHour: TokenTotals;
  today: TokenTotals;
  total: TokenTotals;
  sessionCount: number;
}

export const DEFAULT_AUTO_REFRESH_AUTH: AutoRefreshAuthConfig = {
  enabled: true,
  intervalMinutes: 30,
};

export function sanitizeAutoRefreshAuth(
  raw?: Partial<AutoRefreshAuthConfig> | null,
): AutoRefreshAuthConfig {
  const enabled = raw?.enabled !== false;
  const parsed = Number(raw?.intervalMinutes);
  const intervalMinutes =
    Number.isFinite(parsed) && parsed >= 5 && parsed <= 720
      ? Math.round(parsed)
      : DEFAULT_AUTO_REFRESH_AUTH.intervalMinutes;
  return { enabled, intervalMinutes };
}

export type CloseAction = "tray" | "quit";

export interface AppPreferences {
  cardAppearance?: CardAppearance;
  trayAppearance?: TrayAppearance;
  autoRefreshAuth?: AutoRefreshAuthConfig;
  activeFilter?: FilterTab;
  dismissedUpdateVersion?: string | null;
  language?: LanguagePreference;
  /** When true, homepage shows the 4-card summary overview bar. */
  showOverviewBar?: boolean;
  /** Action taken when closing the main window. */
  closeAction?: CloseAction;
  /** Network proxy mode (system VPN, direct, or manual proxy URL). */
  networkProxy?: NetworkProxyConfig;
  /** When true, homepage cards show full account names. */
  revealAccountNames?: boolean;
  /** Currency used for the overview monthly-spend total. */
  spendDisplayCurrency?: SpendDisplayCurrency;
  /** Automatic quota refresh cadence (foreground / background). */
  quotaRefresh?: QuotaRefreshPreferences;
  /** Hidden quota trend chart series per provider. */
  quotaChartHiddenSeries?: Partial<Record<ProviderKind, string[]>>;
}

export interface TraySnapshot {
  accounts: AccountRecord[];
  preferences: AppPreferences | null;
  isDev: boolean;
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

export type DesktopLaunchStatus = "launched" | "focused";

export function openDesktopClient(provider: ProviderKind) {
  return invoke<DesktopLaunchStatus>("open_desktop_client", { provider });
}

/** Providers that have a desktop app QuotoAI can launch/focus. */
export function supportsDesktopLaunch(provider: ProviderKind): boolean {
  return (
    provider === "codex" ||
    provider === "antigravity" ||
    provider === "claude" ||
    provider === "cursor" ||
    provider === "copilot"
  );
}

export async function refreshAllQuotas(): Promise<AccountRecord[]> {
  return invoke<AccountRecord[]>("refresh_all_quotas");
}

export async function refreshSingleAccountQuota(
  accountId: string,
): Promise<AccountRecord[]> {
  return invoke<AccountRecord[]>("refresh_single_account_quota", {
    accountId,
  });
}

export async function listQuotaSnapshots(
  accountId: string,
  sinceMs: number,
): Promise<QuotaSnapshotPoint[]> {
  return invoke<QuotaSnapshotPoint[]>("list_quota_snapshots", {
    accountId,
    sinceMs,
  });
}

export async function clearAccountQuotaHistory(
  accountId: string,
): Promise<number> {
  return invoke<number>("clear_account_quota_history", { accountId });
}

export async function clearAllQuotaHistory(): Promise<number> {
  return invoke<number>("clear_all_quota_history");
}

export async function quotaHistoryCount(): Promise<number> {
  return invoke<number>("quota_history_count");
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

export async function getTraySnapshot(): Promise<TraySnapshot> {
  return invoke<TraySnapshot>("get_tray_snapshot");
}

export async function trayPopoverPointerEnter(): Promise<void> {
  return invoke<void>("tray_popover_pointer_enter");
}

export async function trayPopoverPointerLeave(): Promise<void> {
  return invoke<void>("tray_popover_pointer_leave");
}

export async function setTrayPopoverSize(
  width: number,
  height: number,
): Promise<void> {
  return invoke<void>("set_tray_popover_size", { width, height });
}

export async function hideTrayPopover(): Promise<void> {
  return invoke<void>("hide_tray_popover");
}

export async function trayOpenMainWindow(
  settingsTab?: "general" | "card" | "tray",
): Promise<void> {
  return invoke<void>("tray_open_main_window", {
    settingsTab: settingsTab ?? null,
  });
}

export async function trayQuitApp(): Promise<void> {
  return invoke<void>("tray_quit_app");
}

export async function getAutoRefreshStatus(): Promise<AutoRefreshStatus> {
  return invoke<AutoRefreshStatus>("get_auto_refresh_status");
}

export async function runAutoRefreshNow(): Promise<AutoRefreshStatus> {
  return invoke<AutoRefreshStatus>("run_auto_refresh_now");
}

export async function getAutostartEnabled(): Promise<boolean> {
  return invoke<boolean>("get_autostart_enabled");
}

export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  return invoke<boolean>("set_autostart_enabled", { enabled });
}

export async function getAlwaysOnTop(): Promise<boolean> {
  return invoke<boolean>("get_main_always_on_top");
}

export async function setAlwaysOnTop(enabled: boolean): Promise<boolean> {
  return invoke<boolean>("set_main_always_on_top", { enabled });
}

export async function getLocalTokenUsage(): Promise<ProviderTokenUsage[]> {
  return invoke<ProviderTokenUsage[]>("get_local_token_usage");
}

export interface ProxyCandidate {
  url: string;
  label: string;
  source: "system" | "local" | string;
}

export interface DetectedProxyReport {
  systemProxy: string | null;
  candidates: ProxyCandidate[];
}

export interface ProxyTestResult {
  ok: boolean;
  latencyMs: number;
  effectiveProxy: string | null;
  error: string | null;
}

export async function detectLocalProxies(): Promise<DetectedProxyReport> {
  return invoke<DetectedProxyReport>("detect_local_proxies");
}

export async function testNetworkProxy(
  config: NetworkProxyConfig,
): Promise<ProxyTestResult> {
  return invoke<ProxyTestResult>("test_network_proxy", { config });
}
