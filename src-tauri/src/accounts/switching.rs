//! Desktop client account switching (Antigravity & Codex on Windows).

use serde::Serialize;
#[cfg(windows)]
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::AppState;
use crate::domain::AccountRecord;
#[cfg(windows)]
use crate::domain::ProviderKind;
use crate::error::{AppError, Result};
#[cfg(windows)]
use crate::{providers, vault::Vault};

#[cfg(windows)]
use super::discovery::{
    antigravity_index, preserve_antigravity_quota_grant, refresh_antigravity_token_fields_if_newer,
    sync_live_current_flags,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSwitchResult {
    accounts: Vec<AccountRecord>,
    status: &'static str,
}

// Shared by both windows. Reject a second request before it queues behind the vault.
#[cfg(windows)]
static AG_SWITCH: tokio::sync::Mutex<u64> = tokio::sync::Mutex::const_new(0);

#[cfg(windows)]
fn switch_log(app: &AppHandle, generation: u64, event: &str) {
    use std::io::Write;
    use tauri::Manager;
    let Ok(dir) = app.path().app_log_dir() else {
        return;
    };
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join("antigravity-switch.log");
    let reset = path.metadata().is_ok_and(|m| m.len() >= 128 * 1024);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(!reset)
        .truncate(reset)
        .open(path)
    {
        let _ = writeln!(
            file,
            "{} app_pid={} switch={} {}",
            chrono::Utc::now().to_rfc3339(),
            std::process::id(),
            generation,
            event
        );
    }
}

#[cfg(windows)]
fn monitor_antigravity(
    app: AppHandle,
    generation: u64,
    target: String,
    stamp: Option<std::time::SystemTime>,
) {
    use tauri::{Emitter, Manager};
    tauri::async_runtime::spawn(async move {
        let start = tokio::time::Instant::now();
        let mut last_stamp = stamp;
        for delay in [10, 30, 60, 120, 300] {
            tokio::time::sleep_until(start + std::time::Duration::from_secs(delay)).await;
            let state = app.state::<AppState>();
            let vault = state.vault.lock().await;
            let Ok(active) = AG_SWITCH.try_lock() else {
                return;
            };
            if *active != generation {
                return;
            }
            let next_stamp = providers::antigravity::desktop::relaunch_stamp();
            if next_stamp != last_stamp {
                switch_log(&app, generation, "powertools_relaunch_log_changed");
                last_stamp = next_stamp;
            }
            let Ok(mut accounts) = vault.load_accounts() else {
                continue;
            };
            if !accounts.iter().any(|a| a.id == target) {
                return;
            }
            let Ok((identity, secret)) = providers::antigravity::import_local() else {
                switch_log(&app, generation, "session_unavailable");
                continue;
            };
            let current = antigravity_index(&vault, &accounts, &identity.email, &secret);
            if current.is_none() && identity.email == "antigravity@gmail.com" {
                continue;
            }
            if current.is_some_and(|i| accounts[i].id == target) {
                switch_log(
                    &app,
                    generation,
                    &format!("check={delay}s account=unchanged"),
                );
                continue;
            }
            switch_log(&app, generation, &format!("check={delay}s account=changed"));
            for (i, account) in accounts.iter_mut().enumerate() {
                if account.provider == ProviderKind::Antigravity {
                    account.is_current = current == Some(i);
                }
            }
            if vault.save_accounts(&accounts).is_ok() {
                crate::tray::sync_accounts(&app, &accounts);
            }
            let _ = app.emit("antigravity-login-changed", ());
            return;
        }
    });
}

#[tauri::command]
pub async fn switch_antigravity_account(
    window: tauri::WebviewWindow,
    app: AppHandle,
    account_id: String,
    state: State<'_, AppState>,
) -> Result<DesktopSwitchResult> {
    #[cfg(not(windows))]
    {
        let _ = (&app, account_id, state, window);
        Err(AppError::Invalid(
            "Antigravity switching is available on Windows".into(),
        ))
    }
    #[cfg(windows)]
    {
        use providers::antigravity::desktop;

        let mut generation = AG_SWITCH.try_lock().map_err(|_| {
            AppError::Invalid("Antigravity 正在切换账号，请等待当前切换完成".into())
        })?;

        let stamp = desktop::relaunch_stamp();
        // The IDE may briefly remove its session while changing accounts.
        let mut session = providers::antigravity::import_local();
        for delay in [200, 400, 800, 1200] {
            if !matches!(session, Err(AppError::NotFound(_))) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            session = providers::antigravity::import_local();
        }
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
        let (identity, live_secret) = match session {
            Ok(snapshot) => snapshot,
            Err(AppError::NotFound(_)) => {
                return Ok(DesktopSwitchResult {
                    accounts,
                    status: "desktopLoginRequired",
                });
            }
            Err(error) => return Err(error),
        };
        if antigravity_index(&vault, &accounts, &identity.email, &live_secret)
            .is_some_and(|i| accounts[i].id == account_id)
            && desktop::profile_matches(&target_email)
        {
            sync_live_current_flags(&vault, &mut accounts);
            let current = accounts.iter().any(|a| a.id == account_id && a.is_current);
            vault.save_accounts(&accounts)?;
            crate::tray::sync_accounts(&app, &accounts);
            return Ok(DesktopSwitchResult {
                accounts,
                status: if current { "switched" } else { "unconfirmed" },
            });
        }
        persist_antigravity_live_backup(&vault, &mut accounts, &live_secret)?;
        let (credential_identity, _) = providers::antigravity::account_from_bundle(&saved, false)?;
        if credential_identity.email != "antigravity@gmail.com"
            && target_email != "antigravity@gmail.com"
            && !credential_identity
                .email
                .eq_ignore_ascii_case(&target_email)
        {
            return Err(AppError::Invalid(
                "Antigravity 授权与目标账号不一致，请重新授权".into(),
            ));
        }
        let expected_email = if credential_identity.email == "antigravity@gmail.com" {
            target_email
        } else {
            credential_identity.email
        };
        let http = state.http_client();
        let grant = match desktop::prepare_grant(&http, &saved, &expected_email).await {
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
        *generation = generation.wrapping_add(1);
        switch_log(&app, *generation, &format!("source={}", window.label()));
        let (confirmed, pid) = desktop::switch(&grant, &live_secret, stamp)
            .await
            .inspect_err(|_| {
                switch_log(
                    &app,
                    *generation,
                    if desktop::relaunch_stamp() != stamp {
                        "cancelled_relaunch_detected"
                    } else {
                        "switch_failed"
                    },
                );
            })?;
        if confirmed
            && let Some(target) = accounts.iter_mut().find(|account| account.id == account_id)
        {
            target.auth_expired = false;
            target.stale = false;
            target.last_error = None;
        }
        // Always re-read live identity so the UI matches the IDE, including unconfirmed cases.
        sync_live_current_flags(&vault, &mut accounts);
        vault.save_accounts(&accounts)?;
        crate::tray::sync_accounts(&app, &accounts);
        let confirmed = confirmed && accounts.iter().any(|a| a.id == account_id && a.is_current);
        switch_log(
            &app,
            *generation,
            &format!("desktop_pid={pid} confirmed={confirmed}"),
        );
        if confirmed {
            monitor_antigravity(app.clone(), *generation, account_id, stamp);
        }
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
        let http = state.http_client();
        let grant = match providers::codex::prepare_credential(&http, &saved, &expected_email).await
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
pub(super) fn persist_antigravity_live_backup(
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
        let matches_identity = if identity.email.eq_ignore_ascii_case("antigravity@gmail.com") {
            matches_token
        } else {
            account.email.eq_ignore_ascii_case(&identity.email)
        };
        if !matches_identity {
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
