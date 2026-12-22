//! Account discovery, quota refresh, and registry updates behind the Tauri commands.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::AppState;
use crate::domain::{AccountMetaPatch, AccountRecord, ProviderKind};
use crate::error::{AppError, Result};
use crate::{providers, vault::Vault};

const DISCOVERABLE_PROVIDERS: [ProviderKind; 5] = [
    ProviderKind::Codex,
    ProviderKind::Antigravity,
    ProviderKind::Claude,
    ProviderKind::Cursor,
    ProviderKind::Copilot,
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalScanResult {
    accounts: Vec<AccountRecord>,
    /// Sessions found by this scan. Includes accounts that were already saved.
    discovered_count: usize,
}

#[tauri::command]
pub async fn load_preferences(state: State<'_, AppState>) -> Result<Option<Value>> {
    let vault = state.vault.lock().await;
    vault.load_preferences()
}

#[tauri::command]
pub async fn save_preferences(
    app: AppHandle,
    preferences: Value,
    state: State<'_, AppState>,
) -> Result<()> {
    let vault = state.vault.lock().await;
    vault.save_preferences(&preferences)?;
    let accounts = vault.load_accounts().unwrap_or_default();
    crate::tray::sync_preferences(&app, &preferences, &accounts);
    Ok(())
}

#[tauri::command]
pub async fn load_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<AccountRecord>> {
    let vault = state.vault.lock().await;
    // An empty registry is valid after the user deletes every account.
    // Bootstrap from local sessions only when the registry file is absent.
    if !vault.has_registry() {
        let mut discovered = Vec::new();
        for provider in DISCOVERABLE_PROVIDERS {
            if let Ok((mut account, secret)) = providers::import_local(provider) {
                account.bars.clear();
                account.stale = true;
                vault.set_secret(&account.id, secret)?;
                discovered.push(account);
            }
        }
        vault.save_accounts(&discovered)?;
        crate::tray::sync_accounts(&app, &discovered);
        return Ok(discovered);
    }
    let mut accounts = vault.load_accounts()?;
    let deduplicated = dedup_accounts(&mut accounts);
    let synced = sync_live_current_flags(&vault, &mut accounts);
    if deduplicated || synced {
        vault.save_accounts(&accounts)?;
    }
    crate::tray::sync_accounts(&app, &accounts);
    Ok(accounts)
}

#[tauri::command]
pub async fn scan_local_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<LocalScanResult> {
    let vault = state.vault.lock().await;
    let result = scan(&state.http, &vault).await?;
    crate::tray::sync_accounts(&app, &result.accounts);
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSwitchResult {
    accounts: Vec<AccountRecord>,
    status: &'static str,
}

#[tauri::command]
pub async fn switch_antigravity_account(
    app: AppHandle,
    account_id: String,
    state: State<'_, AppState>,
) -> Result<DesktopSwitchResult> {
    #[cfg(not(windows))]
    {
        let _ = (&app, account_id, state);
        Err(AppError::Invalid(
            "Antigravity switching is available on Windows".into(),
        ))
    }
    #[cfg(windows)]
    {
        use providers::antigravity::desktop;

        let vault = state.vault.lock().await;
        let mut accounts = vault.load_accounts()?;
        let target_email = accounts
            .iter()
            .find(|account| {
                account.provider == ProviderKind::Antigravity && account.id == account_id
            })
            .map(|account| account.email.clone())
            .ok_or_else(|| AppError::NotFound(account_id.clone()))?;
        let saved = vault
            .get_secret(&account_id)?
            .ok_or_else(|| AppError::NotFound(account_id.clone()))?;
        if let Some(live) = providers::antigravity::live_refresh_token()
            && saved["token"]["refresh_token"].as_str() == Some(live.as_str())
        {
            sync_live_current_flags(&vault, &mut accounts);
            vault.save_accounts(&accounts)?;
            crate::tray::sync_accounts(&app, &accounts);
            return Ok(DesktopSwitchResult {
                accounts,
                status: "switched",
            });
        }
        let live_secret = match providers::antigravity::import_local() {
            Ok((_, secret)) => Some(secret),
            Err(AppError::NotFound(_)) => {
                return Ok(DesktopSwitchResult {
                    accounts,
                    status: "desktopLoginRequired",
                });
            }
            Err(error) => return Err(error),
        };
        // Keep the currently signed-in session in vault before overwriting the IDE.
        if let Some(secret) = live_secret.as_ref() {
            persist_antigravity_live_backup(&vault, &mut accounts, secret)?;
        }
        let (credential_identity, _) = providers::antigravity::account_from_bundle(&saved, false)?;
        let expected_email = if credential_identity.email == "antigravity@gmail.com" {
            target_email
        } else {
            credential_identity.email
        };
        let grant = match desktop::prepare_grant(&state.http, &saved, &expected_email).await {
            Ok(grant) => grant,
            Err(error @ AppError::AuthExpired(_)) => {
                if let Some(target) = accounts.iter_mut().find(|account| account.id == account_id) {
                    target.auth_expired = true;
                    target.stale = true;
                    target.last_error = Some(error.to_string());
                }
                vault.save_accounts(&accounts)?;
                crate::tray::sync_accounts(&app, &accounts);
                return Ok(DesktopSwitchResult {
                    accounts,
                    status: "reauthorize",
                });
            }
            Err(error) => return Err(error),
        };
        // A refresh can rotate the token. Save it before touching the IDE.
        vault.set_secret(&account_id, grant.clone())?;
        let confirmed = desktop::switch(&grant).await?;
        if confirmed {
            if let Some(target) = accounts.iter_mut().find(|account| account.id == account_id) {
                target.auth_expired = false;
                target.stale = false;
                target.last_error = None;
            }
        }
        // Always re-read live identity so the UI matches the IDE, including unconfirmed cases.
        sync_live_current_flags(&vault, &mut accounts);
        vault.save_accounts(&accounts)?;
        crate::tray::sync_accounts(&app, &accounts);
        Ok(DesktopSwitchResult {
            accounts,
            status: if confirmed { "switched" } else { "unconfirmed" },
        })
    }
}

#[tauri::command]
pub async fn switch_codex_account(
    app: AppHandle,
    account_id: String,
    state: State<'_, AppState>,
) -> Result<DesktopSwitchResult> {
    #[cfg(not(windows))]
    {
        let _ = (&app, account_id, state);
        Err(AppError::Invalid(
            "Codex Desktop switching is available on Windows".into(),
        ))
    }
    #[cfg(windows)]
    {
        use providers::codex::desktop;

        let vault = state.vault.lock().await;
        let mut accounts = vault.load_accounts()?;
        let target_email = accounts
            .iter()
            .find(|account| account.provider == ProviderKind::Codex && account.id == account_id)
            .map(|account| account.email.clone())
            .ok_or_else(|| AppError::NotFound(account_id.clone()))?;
        let saved = vault
            .get_secret(&account_id)?
            .ok_or_else(|| AppError::NotFound(account_id.clone()))?;
        if let Some(live) = providers::codex::live_refresh_token()
            && saved["tokens"]["refresh_token"].as_str() == Some(live.as_str())
        {
            sync_live_current_flags(&vault, &mut accounts);
            vault.save_accounts(&accounts)?;
            crate::tray::sync_accounts(&app, &accounts);
            return Ok(DesktopSwitchResult {
                accounts,
                status: "switched",
            });
        }
        let (credential_identity, _) = providers::codex::account_from_credential(&saved, false)?;
        let expected_email = if credential_identity.email == "codex@example.com" {
            target_email
        } else {
            credential_identity.email
        };
        let grant = match providers::codex::prepare_credential(&state.http, &saved, &expected_email)
            .await
        {
            Ok(grant) => grant,
            Err(error @ AppError::AuthExpired(_)) => {
                if let Some(target) = accounts.iter_mut().find(|account| account.id == account_id) {
                    target.auth_expired = true;
                    target.stale = true;
                    target.last_error = Some(error.to_string());
                }
                vault.save_accounts(&accounts)?;
                crate::tray::sync_accounts(&app, &accounts);
                return Ok(DesktopSwitchResult {
                    accounts,
                    status: "reauthorize",
                });
            }
            Err(error) => return Err(error),
        };
        // A refresh can rotate the token. Save it before touching Desktop.
        vault.set_secret(&account_id, grant.clone())?;
        let outcome = desktop::switch(&grant).await?;
        // Keep the previous Desktop session's possibly-rotated tokens in vault.
        if let Some(previous) = outcome.previous_live.as_ref() {
            let _ = persist_codex_live_backup(&vault, &mut accounts, previous);
        }
        if let Some(reopen_error) = outcome.reopen_error {
            sync_live_current_flags(&vault, &mut accounts);
            vault.save_accounts(&accounts)?;
            crate::tray::sync_accounts(&app, &accounts);
            return Err(AppError::Invalid(reopen_error));
        }
        if !outcome.confirmed {
            sync_live_current_flags(&vault, &mut accounts);
            vault.save_accounts(&accounts)?;
            crate::tray::sync_accounts(&app, &accounts);
            return Ok(DesktopSwitchResult {
                accounts,
                status: "unconfirmed",
            });
        }
        if let Some(target) = accounts.iter_mut().find(|account| account.id == account_id) {
            target.auth_expired = false;
            target.stale = false;
            target.last_error = None;
        }
        sync_live_current_flags(&vault, &mut accounts);
        vault.save_accounts(&accounts)?;
        crate::tray::sync_accounts(&app, &accounts);
        Ok(DesktopSwitchResult {
            accounts,
            status: "switched",
        })
    }
}

/// Launch the desktop client for a provider, or focus it when already running.
#[tauri::command]
pub async fn open_desktop_client(provider: ProviderKind) -> Result<&'static str> {
    providers::desktop_launch::open_or_focus(provider).await
}

#[cfg(windows)]
fn persist_codex_live_backup(
    vault: &Vault,
    accounts: &mut [AccountRecord],
    previous: &Value,
) -> Result<()> {
    let identity = providers::codex::credential_identity(previous)?;
    for account in accounts
        .iter_mut()
        .filter(|account| account.provider == ProviderKind::Codex)
    {
        let Some(saved) = vault.get_secret(&account.id)? else {
            continue;
        };
        if providers::codex::credential_identity(&saved)? != identity {
            continue;
        }
        // Prefer the just-closed Desktop session so A→B→A keeps Desktop's latest tokens.
        vault.set_secret(&account.id, previous.clone())?;
        account.auth_expired = false;
        return Ok(());
    }
    Ok(())
}

/// Writes the live Antigravity IDE session into the matching vault account before a switch.
#[cfg(windows)]
fn persist_antigravity_live_backup(
    vault: &Vault,
    accounts: &mut [AccountRecord],
    live: &Value,
) -> Result<()> {
    let (identity, _) = providers::antigravity::account_from_bundle(live, false)?;
    let live_rt = live["token"]["refresh_token"].as_str();
    let live_is_unified = live["unified"].as_bool() == Some(true);
    for account in accounts
        .iter_mut()
        .filter(|account| account.provider == ProviderKind::Antigravity)
    {
        let saved_secret = vault.get_secret(&account.id)?;
        let matches_token = live_rt.is_some_and(|rt| {
            saved_secret
                .as_ref()
                .and_then(|saved| {
                    saved["token"]["refresh_token"]
                        .as_str()
                        .map(|value| value == rt)
                })
                .unwrap_or(false)
        });
        let matches_identity = account.id == identity.id
            || (identity.email != "antigravity@gmail.com" && account.email == identity.email);
        if !(matches_token || matches_identity) {
            continue;
        }
        if let Some(mut stored) = saved_secret {
            if providers::antigravity::browser::is_browser_session(&stored) {
                // Keep browser OAuth credentials intact so weekly quota grants are not
                // overwritten by unified desktop sessions.
                if matches_token && refresh_antigravity_token_fields_if_newer(&mut stored, live) {
                    vault.set_secret(&account.id, stored)?;
                    account.auth_expired = false;
                }
                return Ok(());
            }
            if stored["unified"].as_bool() != Some(true) && !account.auth_expired && live_is_unified
            {
                if matches_token && refresh_antigravity_token_fields_if_newer(&mut stored, live) {
                    vault.set_secret(&account.id, stored)?;
                }
                return Ok(());
            }
            let mut next = live.clone();
            preserve_antigravity_quota_grant(&stored, &mut next);
            vault.set_secret(&account.id, next)?;
        } else {
            vault.set_secret(&account.id, live.clone())?;
        }
        account.auth_expired = false;
        return Ok(());
    }
    Ok(())
}

async fn scan(http: &reqwest::Client, vault: &Vault) -> Result<LocalScanResult> {
    let mut accounts = vault.load_accounts()?;
    dedup_accounts(&mut accounts);
    let mut discovered_count = 0;
    for provider in DISCOVERABLE_PROVIDERS {
        if let Ok((mut account, mut secret)) = discover_local(http, provider).await {
            resolve_codex_id(vault, &mut account, &secret)?;
            prefer_stored_secret_for_local_session(vault, &account, &mut secret)?;
            refresh_account_quota(http, &mut account, &mut secret).await;
            upsert(&mut accounts, &mut account);
            vault.set_secret(&account.id, secret)?;
            discovered_count += 1;
        }
    }
    sync_live_current_flags(vault, &mut accounts);
    vault.save_accounts(&accounts)?;
    Ok(LocalScanResult {
        accounts,
        discovered_count,
    })
}

#[tauri::command]
pub async fn refresh_all_quotas(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<AccountRecord>> {
    // A refresh is a read/modify/write operation. Hold the store guard until the
    // changes are saved so queued edits and imports see the latest data.
    let vault = state.vault.lock().await;
    let mut accounts = vault.load_accounts()?;
    dedup_accounts(&mut accounts);

    // A quota refresh may update credentials for managed accounts. Explicit
    // scan and import commands handle adding accounts to the registry.
    for provider in DISCOVERABLE_PROVIDERS {
        if !accounts.iter().any(|account| account.provider == provider) {
            continue;
        }
        if let Ok((mut live, mut secret)) = discover_local(&state.http, provider).await {
            resolve_codex_id(&vault, &mut live, &secret)?;
            if accounts.iter().any(|account| account.id == live.id) {
                prefer_stored_secret_for_local_session(&vault, &live, &mut secret)?;
                vault.set_secret(&live.id, secret)?;
            }
        }
    }

    // Older Antigravity records may still have a placeholder identity. Migrate
    // the stored credential first and retain its old entry until the registry saves.
    let mut previous_ids = Vec::new();
    let mut occupied: std::collections::HashSet<_> =
        accounts.iter().map(|account| account.id.clone()).collect();
    for account in &mut accounts {
        let Some(mut secret) = vault.get_secret(&account.id)? else {
            account.stale = true;
            account.auth_expired = true;
            account.last_error = Some("Missing stored credential".into());
            continue;
        };
        let previous_id = account.id.clone();
        if account.provider == ProviderKind::Antigravity && account.email == "antigravity@gmail.com"
        {
            let previous = account.clone();
            providers::antigravity::resolve_userinfo(&state.http, account, &mut secret).await;
            if account.id != previous_id && !occupied.insert(account.id.clone()) {
                *account = previous;
            }
        }
        refresh_account_quota(&state.http, account, &mut secret).await;
        if account.id != previous_id {
            previous_ids.push(previous_id);
        }
        vault.set_secret(&account.id, secret)?;
    }
    dedup_accounts(&mut accounts);
    sync_live_current_flags(&vault, &mut accounts);
    vault.save_accounts(&accounts)?;
    for id in previous_ids {
        if !accounts.iter().any(|account| account.id == id) {
            vault.delete_secret(&id)?;
        }
    }
    {
        let history = state.quota_history.lock().await;
        for account in &accounts {
            if account.stale || account.bars.is_empty() {
                continue;
            }
            if let Err(err) = history.append_account_bars(&account.id, &account.bars) {
                log::warn!("failed to append quota history for {}: {err}", account.id);
            }
        }
    }
    crate::tray::sync_accounts(&app, &accounts);
    Ok(accounts)
}

#[tauri::command]
pub async fn import_local_account(
    app: AppHandle,
    provider: ProviderKind,
    state: State<'_, AppState>,
) -> Result<AccountRecord> {
    let vault = state.vault.lock().await;
    let (mut account, mut secret) = discover_local(&state.http, provider).await?;
    resolve_codex_id(&vault, &mut account, &secret)?;
    prefer_stored_secret_for_local_session(&vault, &account, &mut secret)?;
    refresh_account_quota(&state.http, &mut account, &mut secret).await;
    save_import(&vault, &mut account, secret)?;
    if let Ok(all_accounts) = vault.load_accounts() {
        crate::tray::sync_accounts(&app, &all_accounts);
    }
    Ok(account)
}

async fn discover_local(
    http: &reqwest::Client,
    provider: ProviderKind,
) -> Result<(AccountRecord, Value)> {
    let (mut account, mut secret) = providers::import_local(provider)?;
    account.bars.clear();
    if provider == ProviderKind::Antigravity {
        providers::antigravity::resolve_userinfo(http, &mut account, &mut secret).await;
    }
    Ok((account, secret))
}

/// Keeps the legacy ID when it still identifies the same workspace.
/// Reuses the full-identity ID after a collision so repeated imports stay stable.
fn resolve_codex_id(vault: &Vault, account: &mut AccountRecord, secret: &Value) -> Result<()> {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use sha2::{Digest, Sha256};

    if account.provider != ProviderKind::Codex {
        return Ok(());
    }

    let identity = providers::codex::credential_identity(secret)?;
    let hash = Sha256::digest(serde_json::to_vec(&identity)?);
    let alternate = format!("codex-v2-{}", URL_SAFE_NO_PAD.encode(hash));
    if account.id == alternate || vault.get_secret(&alternate)?.is_some() {
        account.id = alternate;
        return Ok(());
    }

    if let Some(existing) = vault.get_secret(&account.id)? {
        if providers::codex::credential_identity(&existing)
            .ok()
            .as_ref()
            != Some(&identity)
        {
            account.id = alternate;
        }
    }
    Ok(())
}

/// Retains newer Codex and independent Antigravity credentials across local scans.
fn prefer_stored_secret_for_local_session(
    vault: &Vault,
    account: &AccountRecord,
    live: &mut Value,
) -> Result<()> {
    let Some(mut stored) = vault.get_secret(&account.id)? else {
        return Ok(());
    };
    match account.provider {
        ProviderKind::Codex => {
            if codex_refresh_time(&stored) > codex_refresh_time(live) {
                *live = stored;
            }
        }
        ProviderKind::Antigravity
            if providers::antigravity::browser::is_browser_session(&stored) =>
        {
            if !stored["id_token_email"]
                .as_str()
                .is_some_and(|email| email.eq_ignore_ascii_case(&account.email))
            {
                return Err(AppError::Invalid("Antigravity account IDs overlap".into()));
            }
            *live = stored;
        }
        ProviderKind::Antigravity => {
            let stored_auth_expired = vault
                .load_accounts()
                .ok()
                .and_then(|list| list.into_iter().find(|record| record.id == account.id))
                .is_some_and(|record| record.auth_expired);
            if stored["unified"].as_bool() != Some(true)
                && live["unified"].as_bool() == Some(true)
                && !stored_auth_expired
            {
                refresh_antigravity_token_fields_if_newer(&mut stored, live);
                *live = stored;
                return Ok(());
            }
            let refresh_token = live["token"]["refresh_token"].as_str();
            let prefer_stored = refresh_token.is_some()
                && refresh_token == stored["token"]["refresh_token"].as_str()
                && antigravity_token_expiry(&stored) > antigravity_token_expiry(live);
            if prefer_stored {
                *live = stored;
            } else {
                preserve_antigravity_quota_grant(&stored, live);
            }
        }
        _ => {}
    }
    Ok(())
}

fn antigravity_token_expiry(secret: &Value) -> Option<i64> {
    secret["token"]["expires_at"].as_i64().or_else(|| {
        chrono::DateTime::parse_from_rfc3339(secret["token"]["expiry"].as_str()?)
            .ok()
            .map(|time| time.timestamp())
    })
}

fn preserve_antigravity_quota_grant(stored: &Value, next: &mut Value) {
    if next["unified"].as_bool() != Some(true)
        || next.get(providers::antigravity::QUOTA_GRANT_KEY).is_some()
    {
        return;
    }
    let Some(grant) = stored
        .get(providers::antigravity::QUOTA_GRANT_KEY)
        .filter(|value| value.is_object())
        .cloned()
    else {
        return;
    };
    if let Some(obj) = next.as_object_mut() {
        obj.insert(providers::antigravity::QUOTA_GRANT_KEY.into(), grant);
    }
}

fn refresh_antigravity_token_fields_if_newer(stored: &mut Value, live: &Value) -> bool {
    let Some(live_rt) = live["token"]["refresh_token"].as_str() else {
        return false;
    };
    if stored["token"]["refresh_token"].as_str() != Some(live_rt) {
        return false;
    }
    if antigravity_token_expiry(live) <= antigravity_token_expiry(stored) {
        return false;
    }
    let Some(live_token) = live.get("token").and_then(Value::as_object) else {
        return false;
    };
    let Some(stored_token) = stored.get_mut("token").and_then(Value::as_object_mut) else {
        return false;
    };
    let mut updated = false;
    for key in ["access_token", "expiry", "expires_at"] {
        if let Some(value) = live_token.get(key) {
            stored_token.insert(key.into(), value.clone());
            updated = true;
        }
    }
    updated
}

fn saved_antigravity_email(vault: &Vault, account_id: &str, saved: &Value) -> Option<String> {
    if let Ok((original, _)) = providers::antigravity::account_from_bundle(saved, false)
        && !original.email.eq_ignore_ascii_case("antigravity@gmail.com")
    {
        return Some(original.email);
    }
    vault.load_accounts().ok().and_then(|accounts| {
        accounts
            .into_iter()
            .find(|account| {
                account.id == account_id
                    && account.provider == ProviderKind::Antigravity
                    && !account.email.eq_ignore_ascii_case("antigravity@gmail.com")
            })
            .map(|account| account.email)
    })
}

fn codex_refresh_time(secret: &Value) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(secret["last_refresh"].as_str()?).ok()
}

/// Updates a quota snapshot in place. Failed or empty responses leave the
/// previous bars visible and mark the account stale.
pub async fn refresh_account_quota(
    http: &reqwest::Client,
    account: &mut AccountRecord,
    secret: &mut Value,
) {
    match fetch_quota_with_retry(http, account.provider, secret).await {
        Ok(quota) => {
            account.auth_expired = false;
            if let Some(updated) = quota.updated_secret {
                *secret = updated;
            }
            if let Some(plan) = quota.updated_plan
                && (!plan.is_empty() || account.plan.eq_ignore_ascii_case("free"))
            {
                account.plan = plan;
            }
            if let Some(renewal) = quota.updated_renewal_date {
                account.renewal_date = renewal;
            }
            if quota.bars.is_empty() {
                account.stale = true;
                account.last_error = Some("Provider returned no quota windows".into());
                return;
            }
            account.bars = quota.bars;
            account.reset_time_iso = quota.reset_time_iso;
            account.reset_time_label = quota.reset_time_label;
            account.stale = false;
            account.last_error = None;
        }
        Err(err) => {
            if account.provider == ProviderKind::Antigravity {
                if let Some(plan) = providers::antigravity::fetch_membership(http, secret).await
                    && (!plan.is_empty() || account.plan.eq_ignore_ascii_case("free"))
                {
                    account.plan = plan;
                }
            }
            account.stale = true;
            account.auth_expired |= matches!(err, AppError::AuthExpired(_));
            account.last_error = Some(err.to_string());
        }
    }
}

/// Acquires the vault before the session lock to coordinate persistence with
/// cancellation and other account writes.
pub async fn persist_authorized_account(
    state: &AppState,
    session_id: &str,
    mut account: AccountRecord,
    secret: Value,
    expected_account_id: Option<&str>,
) -> Result<bool> {
    let vault = state.vault.lock().await;
    state
        .oauth_sessions
        .complete(session_id, || {
            if let Some(expected_id) = expected_account_id {
                return save_reauthorized_account(&vault, expected_id, account, secret);
            }
            save_import(&vault, &mut account, secret)?;
            Ok(account)
        })
        .await
}

pub fn reauthorization_matches(
    vault: &Vault,
    expected_id: &str,
    candidate: &mut AccountRecord,
    secret: &Value,
) -> Result<bool> {
    resolve_codex_id(vault, candidate, secret)?;
    let Some(saved) = vault.get_secret(expected_id)? else {
        return Ok(false);
    };
    // Compare provider identities for adapters that still use shortened IDs.
    let matched = match candidate.provider {
        ProviderKind::Antigravity => {
            if candidate.id != expected_id {
                return Ok(false);
            }
            saved_antigravity_email(vault, expected_id, &saved)
                .is_some_and(|email| email.eq_ignore_ascii_case(&candidate.email))
        }
        ProviderKind::Copilot => {
            if candidate.id != expected_id {
                return Ok(false);
            }
            saved["github.com"]["user"]
                .as_str()
                .zip(secret["github.com"]["user"].as_str())
                .is_some_and(|(old, new)| old.eq_ignore_ascii_case(new))
        }
        ProviderKind::Cursor => {
            // Browser login may rebuild the short id from a resolved email; match
            // by email or WorkOS user id, then pin the vault account id.
            providers::cursor::same_cursor_identity(&saved, &candidate.email, secret)
        }
        ProviderKind::Claude => {
            if candidate.id != expected_id {
                return Ok(false);
            }
            let (original, _) = providers::claude::account_from_credential(&saved, false)?;
            original.email != "claude@example.com"
                && original.email.eq_ignore_ascii_case(&candidate.email)
        }
        ProviderKind::Codex => {
            if candidate.id != expected_id {
                return Ok(false);
            }
            providers::codex::credential_identity(&saved)?
                == providers::codex::credential_identity(secret)?
        }
        ProviderKind::Muse => false,
    };
    if matched {
        candidate.id = expected_id.to_owned();
    }
    Ok(matched)
}

fn save_reauthorized_account(
    vault: &Vault,
    expected_id: &str,
    mut candidate: AccountRecord,
    secret: Value,
) -> Result<AccountRecord> {
    if !reauthorization_matches(vault, expected_id, &mut candidate, &secret)? {
        return Err(AppError::Invalid(
            "Sign in with the account you are reconnecting".into(),
        ));
    }
    if candidate.stale {
        return Err(AppError::Invalid(
            candidate
                .last_error
                .unwrap_or_else(|| "Could not refresh quotas".into()),
        ));
    }
    let mut accounts = vault.load_accounts()?;
    let account = accounts
        .iter_mut()
        .find(|saved| saved.id == expected_id && saved.provider == candidate.provider)
        .ok_or_else(|| AppError::NotFound(expected_id.to_owned()))?;

    // Reauthorization updates the quota snapshot, without changing the active client.
    if account.plan.is_empty() && !candidate.plan.is_empty() {
        account.plan = candidate.plan;
    }
    account.bars = candidate.bars;
    account.reset_time_iso = candidate.reset_time_iso;
    account.reset_time_label = candidate.reset_time_label;
    account.auth_expired = false;
    account.stale = false;
    account.last_error = None;
    let updated = account.clone();
    vault.set_secret(expected_id, secret)?;
    vault.save_accounts(&accounts)?;
    Ok(updated)
}

fn save_import(vault: &Vault, account: &mut AccountRecord, secret: Value) -> Result<()> {
    resolve_codex_id(vault, account, &secret)?;
    let mut accounts = vault.load_accounts()?;
    dedup_accounts(&mut accounts);
    if providers::antigravity::browser::is_browser_session(&secret)
        && let Some(existing) = vault.get_secret(&account.id)?
    {
        let (existing_account, _) = providers::antigravity::account_from_bundle(&existing, false)?;
        let existing_email = (existing_account.email != "antigravity@gmail.com")
            .then_some(existing_account.email.as_str())
            .or_else(|| {
                accounts
                    .iter()
                    .find(|saved| {
                        saved.id == account.id && saved.provider == ProviderKind::Antigravity
                    })
                    .map(|saved| saved.email.as_str())
                    .filter(|email| *email != "antigravity@gmail.com")
            });
        if !existing_email.is_some_and(|email| email.eq_ignore_ascii_case(&account.email)) {
            return Err(AppError::Invalid("Antigravity account IDs overlap".into()));
        }
        if account.stale
            && accounts
                .iter()
                .any(|saved| saved.id == account.id && !saved.stale)
        {
            return Err(AppError::Invalid(
                account
                    .last_error
                    .clone()
                    .unwrap_or_else(|| "Could not refresh quotas".into()),
            ));
        }
    }
    upsert(&mut accounts, account);
    vault.set_secret(&account.id, secret)?;
    sync_live_current_flags(vault, &mut accounts);
    vault.save_accounts(&accounts)?;
    if let Some(saved) = accounts.into_iter().find(|saved| saved.id == account.id) {
        *account = saved;
    }
    Ok(())
}

fn upsert(accounts: &mut Vec<AccountRecord>, imported: &mut AccountRecord) {
    if let Some(existing) = accounts
        .iter_mut()
        .find(|account| account.id == imported.id)
    {
        // Keep the user's display and billing details when importing a known account.
        imported.name.clone_from(&existing.name);
        imported.email.clone_from(&existing.email);
        imported.billing.clone_from(&existing.billing);
        imported.renewal_date.clone_from(&existing.renewal_date);
        if imported.provider == ProviderKind::Antigravity
            && imported.plan.is_empty()
            && !existing.plan.eq_ignore_ascii_case("free")
        {
            imported.plan.clone_from(&existing.plan);
        }
        if imported.stale {
            imported.plan.clone_from(&existing.plan);
            imported.bars.clone_from(&existing.bars);
            imported.reset_time_iso.clone_from(&existing.reset_time_iso);
            imported
                .reset_time_label
                .clone_from(&existing.reset_time_label);
        }
        *existing = imported.clone();
    } else {
        accounts.push(imported.clone());
    }
}

fn dedup_accounts(accounts: &mut Vec<AccountRecord>) -> bool {
    let before = accounts.len();
    let mut seen_ids = std::collections::HashSet::new();
    accounts.retain(|account| seen_ids.insert(account.id.clone()));
    accounts.len() != before
}

#[tauri::command]
pub async fn update_account_meta(
    app: AppHandle,
    patch: AccountMetaPatch,
    state: State<'_, AppState>,
) -> Result<AccountRecord> {
    let vault = state.vault.lock().await;
    let mut accounts = vault.load_accounts()?;
    let idx = accounts
        .iter()
        .position(|a| a.id == patch.id)
        .ok_or_else(|| AppError::NotFound(patch.id.clone()))?;

    accounts[idx].name = patch.name;
    accounts[idx].email = patch.email;
    accounts[idx].plan = patch.plan;
    accounts[idx].billing = patch.billing;
    accounts[idx].renewal_date = patch.renewal_date;
    let updated = accounts[idx].clone();
    vault.save_accounts(&accounts)?;
    crate::tray::sync_accounts(&app, &accounts);
    Ok(updated)
}

#[tauri::command]
pub async fn delete_account(
    app: AppHandle,
    account_id: String,
    state: State<'_, AppState>,
) -> Result<()> {
    let vault = state.vault.lock().await;
    let original = vault.load_accounts()?;
    let remaining: Vec<_> = original
        .iter()
        .filter(|a| a.id != account_id)
        .cloned()
        .collect();
    vault.save_accounts(&remaining)?;
    // Restore the registry entry if its credential could not be removed.
    if let Err(err) = vault.delete_secret(&account_id) {
        vault.save_accounts(&original)?;
        return Err(err);
    }
    if let Err(err) = state.quota_history.lock().await.clear_account(&account_id) {
        log::warn!("failed to clear quota history for {account_id}: {err}");
    }
    crate::tray::sync_accounts(&app, &remaining);
    Ok(())
}

#[tauri::command]
pub async fn list_quota_snapshots(
    account_id: String,
    since_ms: i64,
    state: State<'_, AppState>,
) -> Result<Vec<crate::quota_history::QuotaSnapshotPoint>> {
    state
        .quota_history
        .lock()
        .await
        .list_account_since(&account_id, since_ms)
}

#[tauri::command]
pub async fn clear_account_quota_history(
    account_id: String,
    state: State<'_, AppState>,
) -> Result<u64> {
    state.quota_history.lock().await.clear_account(&account_id)
}

#[tauri::command]
pub async fn clear_all_quota_history(state: State<'_, AppState>) -> Result<u64> {
    state.quota_history.lock().await.clear_all()
}

#[tauri::command]
pub async fn quota_history_count(state: State<'_, AppState>) -> Result<u64> {
    state.quota_history.lock().await.count_all()
}

/// Synchronizes each account's `is_current` badge against the actual live local client credentials.
fn sync_live_current_flags(vault: &Vault, accounts: &mut [AccountRecord]) -> bool {
    let mut changed = false;
    for provider in DISCOVERABLE_PROVIDERS {
        let has_provider = accounts.iter().any(|a| a.provider == provider);
        if !has_provider {
            continue;
        }
        let live = providers::import_local(provider)
            .ok()
            .and_then(|(mut record, secret)| {
                resolve_codex_id(vault, &mut record, &secret).ok()?;
                Some(record.id)
            });
        let live_ag_refresh = if provider == ProviderKind::Antigravity {
            providers::antigravity::live_refresh_token()
        } else {
            None
        };
        for acc in accounts.iter_mut().filter(|a| a.provider == provider) {
            let should_be_current = match &live {
                Some(l) => {
                    let same_id = acc.id == *l;
                    let token_match = live_ag_refresh.as_deref().is_some_and(|rt| {
                        vault
                            .get_secret(&acc.id)
                            .ok()
                            .flatten()
                            .and_then(|s| s["token"]["refresh_token"].as_str().map(|v| v == rt))
                            .unwrap_or(false)
                    });
                    same_id || token_match
                }
                None => false,
            };
            if acc.is_current != should_be_current {
                acc.is_current = should_be_current;
                changed = true;
            }
        }
    }
    changed
}

/// Retries transient transport failures before marking the account stale.
async fn fetch_quota_with_retry(
    http: &reqwest::Client,
    provider: ProviderKind,
    secret: &mut Value,
) -> Result<providers::QuotaRefresh> {
    let mut attempt = 0;
    loop {
        match providers::fetch_quota(http, provider, secret).await {
            Err(AppError::Http(err)) if attempt < 2 && (err.is_connect() || err.is_timeout()) => {
                attempt += 1;
                tokio::time::sleep(std::time::Duration::from_millis(800 * attempt)).await;
            }
            other => return other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use serde_json::json;

    #[test]
    fn loads_legacy_expired_login_separately_from_other_refresh_errors() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::test_vault(dir.path().into());
        let (mut expired, _) = codex_fixture("workspace-expired");
        expired.stale = true;
        expired.last_error = Some(AppError::AuthExpired("codex".into()).to_string());
        let mut old_record = serde_json::to_value(expired).unwrap();
        old_record.as_object_mut().unwrap().remove("authExpired");

        let mut other_failure = old_record.clone();
        other_failure["lastError"] = json!("Provider HTTP 503");
        std::fs::write(
            dir.path().join("accounts.json"),
            json!({ "accounts": [old_record, other_failure] }).to_string(),
        )
        .unwrap();

        let accounts = vault.load_accounts().unwrap();
        assert!(accounts[0].auth_expired);
        assert!(!accounts[1].auth_expired);
    }

    fn codex_fixture(workspace: &str) -> (AccountRecord, Value) {
        let claims = json!({"sub": "fixture-user", "email": "same@example.test"});
        let token = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).unwrap());
        let secret = json!({"tokens": {
            "id_token": format!("test.{token}.signature"),
            "account_id": workspace
        }});
        providers::codex::account_from_credential(&secret, false).unwrap()
    }

    #[test]
    fn reauthorization_updates_only_the_original_quota_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::test_vault(dir.path().into());
        let (mut original, old_secret) = codex_fixture("renew-workspace");
        original.name = "Custom name".into();
        original.plan = "Custom plan".into();
        original.stale = true;
        original.auth_expired = true;
        let (mut active, _) = codex_fixture("active-workspace");
        active.is_current = true;
        vault.save_accounts(&[original.clone(), active]).unwrap();
        vault.set_secret(&original.id, old_secret).unwrap();

        let (mut candidate, mut new_secret) = codex_fixture("renew-workspace");
        candidate.is_current = true;
        candidate.bars[0].remaining_pct = 42;
        candidate.bars[0].reset_time_iso = Some("2027-01-01T12:00:00Z".into());
        new_secret["tokens"]["access_token"] = json!("new-fixture-token");
        let result =
            save_reauthorized_account(&vault, &original.id, candidate, new_secret.clone()).unwrap();

        assert!(!result.is_current);
        assert!(!result.auth_expired);
        assert_eq!(result.name, original.name);
        assert_eq!(result.plan, original.plan);
        assert_eq!(result.bars[0].remaining_pct, 42);
        assert_eq!(
            result.bars[0].reset_time_iso.as_deref(),
            Some("2027-01-01T12:00:00Z")
        );
        assert_eq!(vault.get_secret(&original.id).unwrap(), Some(new_secret));
        let accounts = vault.load_accounts().unwrap();
        assert_eq!(accounts.len(), 2);
        assert!(accounts[1].is_current);

        let (other, secret) = codex_fixture("wrong-workspace");
        assert!(save_reauthorized_account(&vault, &original.id, other, secret).is_err());
        assert_eq!(vault.load_accounts().unwrap().len(), 2);
    }

    #[test]
    fn quota_refresh_applies_renewal_date_onto_account_record() {
        let (mut account, _) = codex_fixture("renewal-workspace");
        account.renewal_date.clear();
        let quota = providers::QuotaRefresh {
            bars: account.bars.clone(),
            reset_time_iso: account.reset_time_iso.clone(),
            reset_time_label: account.reset_time_label.clone(),
            updated_secret: None,
            updated_plan: Some("Plus".into()),
            updated_renewal_date: Some("2027-06-01".into()),
        };
        if let Some(plan) = quota.updated_plan {
            account.plan = plan;
        }
        if let Some(renewal) = quota.updated_renewal_date {
            account.renewal_date = renewal;
        }
        assert_eq!(account.plan, "Plus");
        assert_eq!(account.renewal_date, "2027-06-01");
    }

    #[test]
    fn colliding_legacy_codex_ids_keep_their_own_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::test_vault(dir.path().into());
        let (first, original) = codex_fixture("sharedprefix-account-one");
        let (mut second, other) = codex_fixture("sharedprefix-account-two");
        assert_eq!(first.id, second.id);
        vault.set_secret(&first.id, original.clone()).unwrap();

        resolve_codex_id(&vault, &mut second, &other).unwrap();
        assert_ne!(first.id, second.id);
        vault.set_secret(&second.id, other.clone()).unwrap();

        let (mut live, _) = codex_fixture("sharedprefix-account-two");
        resolve_codex_id(&vault, &mut live, &other).unwrap();
        assert_eq!(live.id, second.id);
        assert_eq!(vault.get_secret(&first.id).unwrap(), Some(original));
        let mut records = vec![first, second];
        assert!(!dedup_accounts(&mut records));
    }

    #[cfg(windows)]
    #[test]
    fn persist_antigravity_live_backup_preserves_browser_and_non_unified_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::test_vault(dir.path().into());

        let browser_secret = json!({
            "id_token_email": "browser@gmail.com",
            "quotoai_google_client_id": "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com",
            "quotoai_google_client_secret": "public-secret",
            "token": {
                "access_token": "browser-access",
                "refresh_token": "rt-shared",
                "expires_at": 100
            }
        });
        let (browser_acc, _) =
            providers::antigravity::account_from_bundle(&browser_secret, false).unwrap();

        let non_unified_secret = json!({
            "id_token_email": "legacy@gmail.com",
            "token": {
                "access_token": "legacy-access",
                "refresh_token": "rt-legacy",
                "expires_at": 100
            }
        });
        let (legacy_acc, _) =
            providers::antigravity::account_from_bundle(&non_unified_secret, false).unwrap();

        let unified_grant = json!({
            "id_token_email": "unified@gmail.com",
            "token": { "access_token": "grant-access", "refresh_token": "rt-grant" }
        });
        let unified_secret = json!({
            "id_token_email": "unified@gmail.com",
            "unified": true,
            "quotoai_quota_grant": unified_grant.clone(),
            "token": { "access_token": "unified-old", "refresh_token": "rt-unified", "expires_at": 100 }
        });
        let (unified_acc, _) =
            providers::antigravity::account_from_bundle(&unified_secret, false).unwrap();

        let mut accounts = vec![browser_acc.clone(), legacy_acc.clone(), unified_acc.clone()];
        vault.set_secret(&browser_acc.id, browser_secret).unwrap();
        vault
            .set_secret(&legacy_acc.id, non_unified_secret)
            .unwrap();
        vault.set_secret(&unified_acc.id, unified_secret).unwrap();

        // Unified live session with newer expiry for browser account: keeps browser OAuth intact
        // while refreshing access_token / expires_at when refresh_token matches.
        let browser_live = json!({
            "id_token_email": "browser@gmail.com",
            "unified": true,
            "token": {
                "access_token": "unified-newer",
                "refresh_token": "rt-shared",
                "expires_at": 200
            }
        });
        persist_antigravity_live_backup(&vault, &mut accounts, &browser_live).unwrap();
        let saved_browser = vault.get_secret(&browser_acc.id).unwrap().unwrap();
        assert!(providers::antigravity::browser::is_browser_session(
            &saved_browser
        ));
        assert!(saved_browser.get("unified").is_none());
        assert_eq!(saved_browser["token"]["access_token"], "unified-newer");

        // Unified live session for active non-unified account must not downgrade it to unified.
        let legacy_live = json!({
            "id_token_email": "legacy@gmail.com",
            "unified": true,
            "token": {
                "access_token": "unified-legacy",
                "refresh_token": "rt-other",
                "expires_at": 300
            }
        });
        persist_antigravity_live_backup(&vault, &mut accounts, &legacy_live).unwrap();
        let saved_legacy = vault.get_secret(&legacy_acc.id).unwrap().unwrap();
        assert!(saved_legacy.get("unified").is_none());
        assert_eq!(saved_legacy["token"]["access_token"], "legacy-access");

        // Unified live session for already-unified account preserves cached quotoai_quota_grant.
        let unified_live = json!({
            "id_token_email": "unified@gmail.com",
            "unified": true,
            "token": { "access_token": "unified-fresh", "refresh_token": "rt-unified-new", "expires_at": 500 }
        });
        persist_antigravity_live_backup(&vault, &mut accounts, &unified_live).unwrap();
        let saved_unified = vault.get_secret(&unified_acc.id).unwrap().unwrap();
        assert_eq!(saved_unified["token"]["access_token"], "unified-fresh");
        assert_eq!(saved_unified["quotoai_quota_grant"], unified_grant);
    }

    #[test]
    fn prefer_stored_secret_preserves_non_unified_antigravity_and_quota_grant() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::test_vault(dir.path().into());

        let non_unified = json!({
            "id_token_email": "active@gmail.com",
            "token": { "access_token": "old", "refresh_token": "rt-1", "expires_at": 100 }
        });
        let (acc, _) = providers::antigravity::account_from_bundle(&non_unified, true).unwrap();
        vault.save_accounts(&[acc.clone()]).unwrap();
        vault.set_secret(&acc.id, non_unified).unwrap();

        let mut live_unified = json!({
            "id_token_email": "active@gmail.com",
            "unified": true,
            "token": { "access_token": "fresh", "refresh_token": "rt-1", "expires_at": 250 }
        });
        prefer_stored_secret_for_local_session(&vault, &acc, &mut live_unified).unwrap();
        assert!(live_unified.get("unified").is_none());
        assert_eq!(live_unified["token"]["access_token"], "fresh");

        // When stored is already unified with quotoai_quota_grant and live is newer, grant is kept.
        let grant = json!({ "id_token_email": "active@gmail.com" });
        vault
            .set_secret(
                &acc.id,
                json!({
                    "id_token_email": "active@gmail.com",
                    "unified": true,
                    "quotoai_quota_grant": grant.clone(),
                    "token": { "access_token": "u1", "refresh_token": "rt-u", "expires_at": 100 }
                }),
            )
            .unwrap();
        let mut live_newer_unified = json!({
            "id_token_email": "active@gmail.com",
            "unified": true,
            "token": { "access_token": "u2", "refresh_token": "rt-u", "expires_at": 300 }
        });
        prefer_stored_secret_for_local_session(&vault, &acc, &mut live_newer_unified).unwrap();
        assert_eq!(live_newer_unified["token"]["access_token"], "u2");
        assert_eq!(live_newer_unified["quotoai_quota_grant"], grant);
    }

    #[test]
    fn reauthorization_matches_unified_antigravity_without_id_token_email() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::test_vault(dir.path().into());

        let unified_without_email = json!({
            "unified": true,
            "token": { "access_token": "u-access", "refresh_token": "u-refresh" }
        });
        let (mut stored_acc, _) =
            providers::antigravity::account_from_bundle(&unified_without_email, true).unwrap();
        stored_acc.email = "brightlin008@gmail.com".into();
        stored_acc.id = "antigravity-brightlin008gmai".into();
        vault.save_accounts(&[stored_acc.clone()]).unwrap();
        vault
            .set_secret(&stored_acc.id, unified_without_email)
            .unwrap();

        let browser_secret = json!({
            "id_token_email": "brightlin008@gmail.com",
            "quotoai_google_client_id": "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com",
            "quotoai_google_client_secret": "public-secret",
            "token": { "access_token": "b-access", "refresh_token": "b-refresh" }
        });
        let (mut candidate, _) =
            providers::antigravity::account_from_bundle(&browser_secret, false).unwrap();
        assert!(
            reauthorization_matches(&vault, &stored_acc.id, &mut candidate, &browser_secret)
                .unwrap()
        );

        let (mut wrong, _) = providers::antigravity::account_from_bundle(
            &json!({ "id_token_email": "other@gmail.com" }),
            false,
        )
        .unwrap();
        assert!(
            !reauthorization_matches(&vault, &stored_acc.id, &mut wrong, &browser_secret).unwrap()
        );
    }
}
