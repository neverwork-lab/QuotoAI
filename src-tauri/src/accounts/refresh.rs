//! Quota refresh, background keep-alive, and transient retry logic.

use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::AppState;
use crate::domain::{AccountRecord, ProviderKind};
use crate::error::{AppError, Result};
use crate::providers;

use super::discovery::{
    discover_local, prefer_stored_secret_for_local_session, resolve_local_id, should_add_local,
    sync_live_current_flags,
};
use super::{DISCOVERABLE_PROVIDERS, dedup_accounts};

#[tauri::command]
pub async fn refresh_all_quotas(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<AccountRecord>> {
    // A refresh is a read/modify/write operation. Hold the store guard until the
    // changes are saved so queued edits and imports see the latest data.
    let vault = state.vault.lock().await;
    let http = state.http_client();
    let mut accounts = vault.load_accounts()?;
    dedup_accounts(&mut accounts);

    // Include providers with no saved accounts so their first login is detected.
    for provider in DISCOVERABLE_PROVIDERS {
        if let Ok((mut live, mut secret)) = discover_local(&http, provider).await {
            resolve_local_id(&vault, &mut live, &secret)?;
            if let Some(saved) = accounts.iter().find(|account| account.id == live.id) {
                if provider != ProviderKind::Codex && !saved.email.eq_ignore_ascii_case(&live.email)
                {
                    continue;
                }
                prefer_stored_secret_for_local_session(&vault, &live, &mut secret)?;
                vault.set_secret(&live.id, secret)?;
            } else if should_add_local(&vault, &accounts, &live)? {
                vault.set_secret(&live.id, secret)?;
                accounts.push(live);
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
            providers::antigravity::resolve_userinfo(&http, account, &mut secret).await;
            if account.id != previous_id && !occupied.insert(account.id.clone()) {
                *account = previous;
            }
        }
        refresh_account_quota(&http, account, &mut secret).await;
        if account.provider == ProviderKind::Antigravity && !account.auth_expired {
            providers::antigravity::resolve_userinfo(&http, account, &mut secret).await;
        } else if account.provider == ProviderKind::Codex {
            providers::codex::backfill_display_name(account, &secret);
        }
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
pub async fn refresh_single_account_quota(
    app: AppHandle,
    account_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<AccountRecord>> {
    let vault = state.vault.lock().await;
    let mut accounts = vault.load_accounts()?;
    dedup_accounts(&mut accounts);

    let Some(idx) = accounts.iter().position(|account| account.id == account_id) else {
        return Err(AppError::NotFound(account_id));
    };

    let mut previous_id = None;
    let http = state.http_client();
    let mut occupied: std::collections::HashSet<_> =
        accounts.iter().map(|account| account.id.clone()).collect();
    {
        let account = &mut accounts[idx];
        let Some(mut secret) = vault.get_secret(&account.id)? else {
            account.stale = true;
            account.auth_expired = true;
            account.last_error = Some("Missing stored credential".into());
            vault.save_accounts(&accounts)?;
            crate::tray::sync_accounts(&app, &accounts);
            return Ok(accounts);
        };
        let old_id = account.id.clone();
        if account.provider == ProviderKind::Antigravity && account.email == "antigravity@gmail.com"
        {
            let previous = account.clone();
            providers::antigravity::resolve_userinfo(&http, account, &mut secret).await;
            if account.id != old_id && !occupied.insert(account.id.clone()) {
                *account = previous;
            }
        }
        refresh_account_quota(&http, account, &mut secret).await;
        if account.provider == ProviderKind::Antigravity && !account.auth_expired {
            providers::antigravity::resolve_userinfo(&http, account, &mut secret).await;
        } else if account.provider == ProviderKind::Codex {
            providers::codex::backfill_display_name(account, &secret);
        }
        if account.id != old_id {
            previous_id = Some(old_id);
        }
        vault.set_secret(&account.id, secret)?;
    }

    let refreshed_id = accounts[idx].id.clone();
    dedup_accounts(&mut accounts);
    sync_live_current_flags(&vault, &mut accounts);
    vault.save_accounts(&accounts)?;
    if let Some(id) = previous_id
        && !accounts.iter().any(|account| account.id == id)
    {
        vault.delete_secret(&id)?;
    }
    if let Some(account) = accounts.iter().find(|account| account.id == refreshed_id)
        && !account.stale
        && !account.bars.is_empty()
    {
        let history = state.quota_history.lock().await;
        if let Err(err) = history.append_account_bars(&account.id, &account.bars) {
            log::warn!("failed to append quota history for {}: {err}", account.id);
        }
    }
    crate::tray::sync_accounts(&app, &accounts);
    Ok(accounts)
}

/// Runs a background keep-alive pass to proactively refresh expiring tokens
/// and persist rotated refresh tokens even while the app is minimized to tray.
pub async fn run_background_keep_alive(
    app: &AppHandle,
    state: &AppState,
) -> Result<(usize, usize)> {
    let vault = state.vault.lock().await;
    let http = state.http_client();
    let mut accounts = vault.load_accounts()?;
    if accounts.is_empty() {
        return Ok((0, 0));
    }
    dedup_accounts(&mut accounts);

    // Pick up any freshly re-authorized local sessions before refreshing.
    let mut locally_refreshed = std::collections::HashSet::new();
    for provider in DISCOVERABLE_PROVIDERS {
        if !accounts.iter().any(|account| account.provider == provider) {
            continue;
        }
        if let Ok((mut live, mut secret)) = discover_local(&http, provider).await {
            resolve_local_id(&vault, &mut live, &secret)?;
            if accounts.iter().any(|account| account.id == live.id) {
                prefer_stored_secret_for_local_session(&vault, &live, &mut secret)?;
                vault.set_secret(&live.id, secret)?;
                locally_refreshed.insert(live.id);
            }
        }
    }

    let mut refreshed_count = 0usize;
    let mut expired_count = 0usize;
    let mut previous_ids = Vec::new();
    let mut occupied: std::collections::HashSet<_> =
        accounts.iter().map(|account| account.id.clone()).collect();

    for account in &mut accounts {
        // Avoid hammering revoked refresh tokens unless a fresh local session appeared.
        if account.auth_expired && !locally_refreshed.contains(&account.id) {
            expired_count += 1;
            continue;
        }
        let Some(mut secret) = vault.get_secret(&account.id)? else {
            account.stale = true;
            account.auth_expired = true;
            account.last_error = Some("Missing stored credential".into());
            expired_count += 1;
            continue;
        };
        let previous_id = account.id.clone();
        if account.provider == ProviderKind::Antigravity && account.email == "antigravity@gmail.com"
        {
            let previous = account.clone();
            providers::antigravity::resolve_userinfo(&http, account, &mut secret).await;
            if account.id != previous_id && !occupied.insert(account.id.clone()) {
                *account = previous;
            }
        }
        refresh_account_quota(&http, account, &mut secret).await;
        if account.provider == ProviderKind::Antigravity && !account.auth_expired {
            providers::antigravity::resolve_userinfo(&http, account, &mut secret).await;
        } else if account.provider == ProviderKind::Codex {
            providers::codex::backfill_display_name(account, &secret);
        }
        if account.id != previous_id {
            previous_ids.push(previous_id);
        }
        vault.set_secret(&account.id, secret)?;
        if account.auth_expired {
            expired_count += 1;
        } else {
            refreshed_count += 1;
        }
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
    crate::tray::sync_accounts(app, &accounts);
    Ok((refreshed_count, expired_count))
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
                // Preserve user-specified Pro sub-tiers (e.g. "Pro 100" / "Pro 200" / "Pro 500")
                // when the provider only reports generic "Pro".
                let keep_specific_pro = plan.eq_ignore_ascii_case("pro")
                    && account.plan.trim().to_ascii_lowercase().starts_with("pro ");
                if !keep_specific_pro {
                    account.plan = plan;
                }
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
            if account.provider == ProviderKind::Antigravity
                && let Some(plan) = providers::antigravity::fetch_membership(http, secret).await
                && (!plan.is_empty() || account.plan.eq_ignore_ascii_case("free"))
            {
                account.plan = plan;
            }
            account.stale = true;
            account.auth_expired |= matches!(err, AppError::AuthExpired(_));
            account.last_error = Some(err.to_string());
        }
    }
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
