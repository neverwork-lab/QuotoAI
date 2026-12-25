//! Account discovery, quota refresh, desktop switching, and registry updates behind the Tauri commands.

mod discovery;
mod refresh;
mod switching;
#[cfg(test)]
mod tests;

pub use discovery::*;
pub use refresh::*;
pub use switching::*;

use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::AppState;
use crate::domain::{AccountMetaPatch, AccountRecord, ProviderKind};
use crate::error::{AppError, Result};
use crate::providers;

use discovery::sync_live_current_flags;

pub(super) const DISCOVERABLE_PROVIDERS: [ProviderKind; 5] = [
    ProviderKind::Codex,
    ProviderKind::Antigravity,
    ProviderKind::Claude,
    ProviderKind::Cursor,
    ProviderKind::Copilot,
];

#[tauri::command]
pub async fn load_preferences(state: State<'_, AppState>) -> Result<Option<Value>> {
    state.preferences.lock().await.load()
}

#[tauri::command]
pub async fn save_preferences(
    app: AppHandle,
    preferences: Value,
    state: State<'_, AppState>,
) -> Result<()> {
    let close_to_tray = preferences
        .get("closeAction")
        .and_then(Value::as_str)
        .map(|action| action != "quit")
        .unwrap_or(true);
    let proxy_config = crate::proxy::parse_from_preferences(Some(&preferences));
    state.apply_proxy(&proxy_config)?;
    state
        .close_to_tray
        .store(close_to_tray, std::sync::atomic::Ordering::Relaxed);
    state.preferences.lock().await.save(&preferences)?;
    crate::tray::sync_preferences(&app, &preferences);
    crate::keep_alive::notify_config_changed(&state);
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

/// Launch the desktop client for a provider, or focus it when already running.
#[tauri::command]
pub async fn open_desktop_client(provider: ProviderKind) -> Result<&'static str> {
    providers::desktop_launch::open_or_focus(provider).await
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
    let ignored = original
        .iter()
        .find(|a| a.id == account_id)
        .map(|a| a.id.as_str());
    vault.save_registry(&remaining, ignored)?;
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

pub(super) fn upsert(accounts: &mut Vec<AccountRecord>, imported: &mut AccountRecord) {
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

pub(super) fn dedup_accounts(accounts: &mut Vec<AccountRecord>) -> bool {
    let before = accounts.len();
    let mut seen_ids = std::collections::HashSet::new();
    accounts.retain(|account| seen_ids.insert(account.id.clone()));
    accounts.len() != before
}
