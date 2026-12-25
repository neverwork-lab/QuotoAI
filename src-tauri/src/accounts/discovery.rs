//! Local session discovery, identity resolution, reauthorization matching, and live flag sync.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::AppState;
use crate::domain::{AccountRecord, ProviderKind};
use crate::error::{AppError, Result};
use crate::{providers, vault::Vault};

use super::refresh::refresh_account_quota;
use super::{DISCOVERABLE_PROVIDERS, dedup_accounts, upsert};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalScanResult {
    accounts: Vec<AccountRecord>,
    /// Sessions found by this scan. Includes accounts that were already saved.
    discovered_count: usize,
}

#[tauri::command]
pub async fn scan_local_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<LocalScanResult> {
    let vault = state.vault.lock().await;
    let http = state.http_client();
    let result = scan(&http, &vault).await?;
    crate::tray::sync_accounts(&app, &result.accounts);
    Ok(result)
}

async fn scan(http: &reqwest::Client, vault: &Vault) -> Result<LocalScanResult> {
    let mut accounts = vault.load_accounts()?;
    dedup_accounts(&mut accounts);
    let mut discovered_count = 0;
    for provider in DISCOVERABLE_PROVIDERS {
        if let Ok((mut account, mut secret)) = discover_local(http, provider).await {
            resolve_local_id(vault, &mut account, &secret)?;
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

pub(super) fn should_add_local(
    vault: &Vault,
    accounts: &[AccountRecord],
    live: &AccountRecord,
) -> Result<bool> {
    let placeholder = match live.provider {
        ProviderKind::Antigravity => "antigravity@gmail.com",
        ProviderKind::Codex => "codex@example.com",
        ProviderKind::Claude => "claude@example.com",
        ProviderKind::Cursor => "cursor@example.com",
        ProviderKind::Copilot => "octocat@github.com",
        ProviderKind::Muse => return Ok(false),
    };
    Ok(!live.email.trim().is_empty()
        && !live.email.eq_ignore_ascii_case(placeholder)
        && !accounts.iter().any(|a| {
            a.id == live.id
                || (live.provider != ProviderKind::Codex
                    && a.provider == live.provider
                    && a.email.eq_ignore_ascii_case(&live.email))
        })
        && !vault.ignored_local_ids()?.contains(&live.id))
}

#[tauri::command]
pub async fn import_local_account(
    app: AppHandle,
    provider: ProviderKind,
    state: State<'_, AppState>,
) -> Result<AccountRecord> {
    let vault = state.vault.lock().await;
    let http = state.http_client();
    let (mut account, mut secret) = discover_local(&http, provider).await?;
    resolve_local_id(&vault, &mut account, &secret)?;
    prefer_stored_secret_for_local_session(&vault, &account, &mut secret)?;
    refresh_account_quota(&http, &mut account, &mut secret).await;
    save_import(&vault, &mut account, secret)?;
    if let Ok(all_accounts) = vault.load_accounts() {
        crate::tray::sync_accounts(&app, &all_accounts);
    }
    Ok(account)
}

pub(super) async fn discover_local(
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
pub(super) fn resolve_local_id(
    vault: &Vault,
    account: &mut AccountRecord,
    secret: &Value,
) -> Result<()> {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use sha2::{Digest, Sha256};

    if account.provider == ProviderKind::Antigravity {
        // Keep existing vault keys and settings, including legacy shortened IDs.
        let records = vault.load_accounts()?;
        if let Some(index) = antigravity_index(vault, &records, &account.email, secret) {
            let existing = &records[index];
            if existing.email.eq_ignore_ascii_case(&account.email)
                || account.email == "antigravity@gmail.com"
            {
                account.id = existing.id.clone();
                account.email = existing.email.clone();
            }
        }
        return Ok(());
    }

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

    if let Some(existing) = vault.get_secret(&account.id)?
        && providers::codex::credential_identity(&existing)
            .ok()
            .as_ref()
            != Some(&identity)
    {
        account.id = alternate;
    }
    Ok(())
}

/// Retains newer Codex and independent Antigravity credentials across local scans.
pub(super) fn prefer_stored_secret_for_local_session(
    vault: &Vault,
    account: &AccountRecord,
    live: &mut Value,
) -> Result<()> {
    let Some(mut stored) = vault.get_secret(&account.id)? else {
        return Ok(());
    };
    match account.provider {
        ProviderKind::Codex => {
            let stored_exp = providers::codex::access_token_exp(&stored).unwrap_or(0);
            let live_exp = providers::codex::access_token_exp(live).unwrap_or(0);
            let stored_newer_by_jwt = stored_exp > live_exp;
            let stored_newer_by_ts = stored_exp == live_exp
                && codex_refresh_time(&stored).is_some()
                && codex_refresh_time(live).is_some()
                && codex_refresh_time(&stored) > codex_refresh_time(live);
            if stored_newer_by_jwt || stored_newer_by_ts {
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

pub(super) fn preserve_antigravity_quota_grant(stored: &Value, next: &mut Value) {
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

pub(super) fn refresh_antigravity_token_fields_if_newer(stored: &mut Value, live: &Value) -> bool {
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
    resolve_local_id(vault, candidate, secret)?;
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

pub(super) fn save_reauthorized_account(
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
    resolve_local_id(vault, account, &secret)?;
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

/// Synchronizes each account's `is_current` badge against the actual live local client credentials.
// Use one session snapshot. The generated ID is a truncated email and can collide.
pub(super) fn antigravity_index(
    vault: &Vault,
    accounts: &[AccountRecord],
    email: &str,
    secret: &Value,
) -> Option<usize> {
    let token = secret["token"]["refresh_token"]
        .as_str()
        .filter(|t| !t.is_empty());
    let known = !email.is_empty() && !email.eq_ignore_ascii_case("antigravity@gmail.com");
    let mut by_email = None;
    for (i, account) in accounts.iter().enumerate() {
        if account.provider != ProviderKind::Antigravity {
            continue;
        }
        let same_email = known && account.email.eq_ignore_ascii_case(email);
        if same_email && by_email.is_none() {
            by_email = Some(i);
        }
        if known && !same_email && account.email != "antigravity@gmail.com" {
            continue;
        }
        if token.is_some()
            && vault
                .get_secret(&account.id)
                .ok()
                .flatten()
                .is_some_and(|s| s["token"]["refresh_token"].as_str() == token)
        {
            return Some(i);
        }
    }
    by_email
}

pub(super) fn sync_live_current_flags(vault: &Vault, accounts: &mut [AccountRecord]) -> bool {
    let mut changed = false;
    for provider in DISCOVERABLE_PROVIDERS {
        let has_provider = accounts.iter().any(|a| a.provider == provider);
        if !has_provider {
            continue;
        }
        let current = providers::import_local(provider)
            .ok()
            .and_then(|(mut record, secret)| {
                if provider == ProviderKind::Antigravity {
                    return antigravity_index(vault, accounts, &record.email, &secret);
                }
                resolve_local_id(vault, &mut record, &secret).ok()?;
                accounts
                    .iter()
                    .position(|a| a.provider == provider && a.id == record.id)
            });
        for (index, acc) in accounts.iter_mut().enumerate() {
            if acc.provider != provider {
                continue;
            }
            let should_be_current = current == Some(index);
            if acc.is_current != should_be_current {
                acc.is_current = should_be_current;
                changed = true;
            }
        }
    }
    changed
}
