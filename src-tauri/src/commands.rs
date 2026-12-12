use std::sync::Mutex;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::domain::{
    AccountMetaPatch, AccountRecord, OAuthPendingSession, ProviderKind, SwitchResult,
};
use crate::error::{AppError, Result};
use crate::oauth::{self, OAuthSessionManager};
use crate::providers;
use crate::vault::Vault;

pub struct AppState {
    pub vault: Mutex<Vault>,
    pub http: reqwest::Client,
    pub oauth_sessions: OAuthSessionManager,
}

impl AppState {
    pub fn new() -> Result<Self> {
        Ok(Self {
            vault: Mutex::new(Vault::open_default()?),
            http: providers::build_http_client()?,
            oauth_sessions: OAuthSessionManager::default(),
        })
    }
}

const ALL_PROVIDERS: [ProviderKind; 6] = [
    ProviderKind::Codex,
    ProviderKind::Antigravity,
    ProviderKind::Claude,
    ProviderKind::Cursor,
    ProviderKind::Copilot,
    ProviderKind::Muse,
];

#[tauri::command]
pub fn load_accounts(state: State<'_, AppState>) -> Result<Vec<AccountRecord>> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;

    // First launch (no accounts.json yet): automatically discover already signed-in local clients.
    if !vault.has_registry() {
        let mut discovered = Vec::new();
        for provider in ALL_PROVIDERS {
            if let Ok((acc, secret)) = providers::import_local(provider) {
                if vault.set_secret(&acc.id, secret).is_ok() {
                    discovered.push(acc);
                }
            }
        }
        vault.save_accounts(&discovered)?;
        return Ok(discovered);
    }

    let mut accounts = vault.load_accounts()?;
    let deduped = dedup_accounts(&mut accounts);
    let synced = sync_live_current_flags(&vault, &mut accounts);
    if deduped || synced {
        let _ = vault.save_accounts(&accounts);
    }
    Ok(accounts)
}

#[tauri::command]
pub async fn scan_local_accounts(state: State<'_, AppState>) -> Result<Vec<AccountRecord>> {
    let mut newly_found = Vec::new();
    for provider in ALL_PROVIDERS {
        if let Ok((mut acc, mut secret)) = providers::import_local(provider) {
            if provider == ProviderKind::Antigravity {
                providers::antigravity::resolve_userinfo(&state.http, &mut acc, &mut secret)
                    .await;
            }
            if let Ok(q) = providers::fetch_quota(&state.http, provider, &secret).await {
                acc.bars = q.bars;
                acc.reset_time_iso = q.reset_time_iso;
                acc.reset_time_label = q.reset_time_label;
                if let Some(plan) = q.updated_plan {
                    acc.plan = plan;
                }
            }
            newly_found.push((acc, secret));
        }
    }

    let vault = state
        .vault
        .lock()
        .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
    let mut accounts = vault.load_accounts()?;
    for (acc, secret) in newly_found {
        vault.set_secret(&acc.id, secret)?;
        if let Some(pos) = accounts.iter().position(|a| a.id == acc.id) {
            accounts[pos].bars = acc.bars;
            accounts[pos].reset_time_iso = acc.reset_time_iso;
            accounts[pos].reset_time_label = acc.reset_time_label;
            accounts[pos].plan = acc.plan;
            accounts[pos].is_current = true;
        } else {
            accounts.push(acc);
        }
    }
    dedup_accounts(&mut accounts);
    sync_live_current_flags(&vault, &mut accounts);
    vault.save_accounts(&accounts)?;
    Ok(accounts)
}

#[tauri::command]
pub async fn refresh_all_quotas(state: State<'_, AppState>) -> Result<Vec<AccountRecord>> {
    // 1. Refresh tokens only for accounts already managed by QuotoAI (never re-import deleted accounts).
    let mut live_discovered = Vec::new();
    for provider in ALL_PROVIDERS {
        if let Ok((mut acc, mut secret)) = providers::import_local(provider) {
            if provider == ProviderKind::Antigravity {
                providers::antigravity::resolve_userinfo(&state.http, &mut acc, &mut secret)
                    .await;
            }
            live_discovered.push((acc, secret));
        }
    }

    let accounts_and_secrets = {
        let vault = state
            .vault
            .lock()
            .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
        let accounts = vault.load_accounts()?;

        for (live_acc, live_secret) in live_discovered {
            let found = accounts.iter().position(|a| {
                a.id == live_acc.id
                    || (a.provider == live_acc.provider
                        && !live_acc.email.is_empty()
                        && a.email.eq_ignore_ascii_case(&live_acc.email))
            });
            if let Some(pos) = found {
                // Keep vault token fresh if the official client refreshed it externally
                let _ = vault.set_secret(&accounts[pos].id, live_secret);
            }
        }

        let mut pairs = Vec::with_capacity(accounts.len());
        for acc in accounts {
            let secret = vault.get_secret(&acc.id)?;
            pairs.push((acc, secret));
        }
        pairs
    };

    let mut updated_accounts = Vec::with_capacity(accounts_and_secrets.len());
    let mut updated_secrets = Vec::new();
    let mut replaced_ids = Vec::new();

    for (mut acc, secret_opt) in accounts_and_secrets {
        let Some(mut secret) = secret_opt else {
            acc.stale = true;
            acc.last_error = Some("Missing stored credential".into());
            updated_accounts.push(acc);
            continue;
        };

        if acc.provider == ProviderKind::Antigravity && acc.email == "antigravity@gmail.com" {
            let old_id = acc.id.clone();
            providers::antigravity::resolve_userinfo(&state.http, &mut acc, &mut secret).await;
            if acc.id != old_id {
                replaced_ids.push((old_id, acc.id.clone(), secret.clone()));
            }
        }

        match fetch_quota_with_retry(&state.http, acc.provider, &secret).await {
            Ok(q) => {
                acc.bars = q.bars;
                acc.reset_time_iso = q.reset_time_iso;
                acc.reset_time_label = q.reset_time_label;
                if let Some(plan) = q.updated_plan {
                    acc.plan = plan;
                }
                acc.stale = false;
                acc.last_error = None;
                if let Some(new_secret) = q.updated_secret {
                    updated_secrets.push((acc.id.clone(), new_secret));
                }
            }
            Err(err) => {
                acc.stale = true;
                acc.last_error = Some(err.to_string());
            }
        }
        updated_accounts.push(acc);
    }

    let vault = state
        .vault
        .lock()
        .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
    for (old_id, new_id, sec) in replaced_ids {
        let _ = vault.set_secret(&new_id, sec);
        let _ = vault.delete_secret(&old_id);
    }
    for (id, sec) in updated_secrets {
        let _ = vault.set_secret(&id, sec);
    }
    dedup_accounts(&mut updated_accounts);
    sync_live_current_flags(&vault, &mut updated_accounts);
    vault.save_accounts(&updated_accounts)?;
    Ok(updated_accounts)
}

#[tauri::command]
pub async fn import_local_account(
    provider: ProviderKind,
    state: State<'_, AppState>,
) -> Result<AccountRecord> {
    let (mut account, mut secret) = providers::import_local(provider)?;
    if provider == ProviderKind::Antigravity {
        providers::antigravity::resolve_userinfo(&state.http, &mut account, &mut secret).await;
    }

    // Best-effort immediate quota fetch
    if let Ok(q) = providers::fetch_quota(&state.http, provider, &secret).await {
        account.bars = q.bars;
        account.reset_time_iso = q.reset_time_iso;
        account.reset_time_label = q.reset_time_label;
        if let Some(plan) = q.updated_plan {
            account.plan = plan;
        }
    }

    let vault = state
        .vault
        .lock()
        .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
    let mut accounts = vault.load_accounts()?;
    for existing in &mut accounts {
        if existing.provider == provider {
            existing.is_current = existing.id == account.id;
        }
    }
    if let Some(pos) = accounts.iter().position(|a| a.id == account.id) {
        accounts[pos] = account.clone();
    } else {
        accounts.push(account.clone());
    }
    dedup_accounts(&mut accounts);
    vault.set_secret(&account.id, secret)?;
    vault.save_accounts(&accounts)?;
    Ok(account)
}

#[tauri::command]
pub async fn start_oauth_login(
    app: AppHandle,
    provider: ProviderKind,
    mode: Option<String>,
    state: State<'_, AppState>,
) -> Result<OAuthPendingSession> {
    let session_id = uuid::Uuid::new_v4().to_string();
    let requested_mode = mode.unwrap_or_else(|| {
        if provider == ProviderKind::Copilot {
            "device-code".into()
        } else {
            "oauth".into()
        }
    });

    match provider {
        ProviderKind::Copilot => {
            let (device_code, user_code, verification_uri, interval) =
                providers::copilot::start_device_flow(&state.http).await?;
            let session = OAuthPendingSession {
                session_id: session_id.clone(),
                provider,
                mode: "device-code".into(),
                auth_url: verification_uri.clone(),
                user_code: Some(user_code),
                status: "pending".into(),
                error: None,
                account: None,
            };
            state.oauth_sessions.insert(session.clone()).await;
            let _ = app.opener().open_url(&verification_uri, None::<&str>);

            let http = state.http.clone();
            let sessions = state.oauth_sessions.clone();
            let app_handle = app.clone();
            let sid = session_id.clone();

            tauri::async_runtime::spawn(async move {
                let wait_secs = interval.max(5);
                for _ in 0..60 {
                    tokio::time::sleep(std::time::Duration::from_secs(wait_secs)).await;
                    if let Some(cur) = sessions.get(&sid).await {
                        if cur.status != "pending" {
                            return;
                        }
                    }
                    match providers::copilot::poll_device_token(&http, &device_code).await {
                        Ok(Some(token)) => {
                            let username = fetch_github_login(&http, &token)
                                .await
                                .unwrap_or_else(|| "copilot-user".into());
                            let (mut acc, sec) =
                                providers::copilot::build_account(&username, &token, false);
                            if let Ok(q) =
                                providers::fetch_quota(&http, ProviderKind::Copilot, &sec).await
                            {
                                acc.bars = q.bars;
                                acc.reset_time_iso = q.reset_time_iso;
                                acc.reset_time_label = q.reset_time_label;
                            }
                            if let Some(st) = app_handle.try_state::<AppState>() {
                                if let Err(err) = persist_authorized_account(&st, &mut acc, sec) {
                                    sessions
                                        .update(&sid, |s| {
                                            s.status = "failed".into();
                                            s.error = Some(err.to_string());
                                        })
                                        .await;
                                    return;
                                }
                            }
                            sessions
                                .update(&sid, |s| {
                                    s.status = "completed".into();
                                    s.account = Some(acc);
                                })
                                .await;
                            crate::tray::reveal_main_window(&app_handle);
                            return;
                        }
                        Ok(None) => continue,
                        Err(err) => {
                            sessions
                                .update(&sid, |s| {
                                    s.status = "failed".into();
                                    s.error = Some(err.to_string());
                                })
                                .await;
                            return;
                        }
                    }
                }
                sessions
                    .update(&sid, |s| {
                        s.status = "failed".into();
                        s.error = Some("Device flow timed out".into());
                    })
                    .await;
            });

            Ok(session)
        }
        ProviderKind::Codex => {
            if requested_mode == "device-code" {
                return Err(AppError::OAuth(
                    "Codex device code requires OpenAI CLI enrollment; please use OAuth Loopback or Import Active Session.".into(),
                ));
            }
            let (listener, port) = oauth::bind_loopback_listener(Some(1455)).await?;
            let redirect_uri = format!("http://localhost:{port}/auth/callback");
            let (verifier, challenge) = oauth::generate_pkce()?;
            let oauth_state = oauth::generate_state()?;
            let auth_url =
                providers::codex::build_oauth_authorize_url(&redirect_uri, &oauth_state, &challenge);

            let session = OAuthPendingSession {
                session_id: session_id.clone(),
                provider,
                mode: "oauth".into(),
                auth_url: auth_url.clone(),
                user_code: None,
                status: "pending".into(),
                error: None,
                account: None,
            };
            state.oauth_sessions.insert(session.clone()).await;
            let _ = app.opener().open_url(&auth_url, None::<&str>);

            let http = state.http.clone();
            let sessions = state.oauth_sessions.clone();
            let app_handle = app.clone();
            let sid = session_id.clone();

            tauri::async_runtime::spawn(async move {
                match oauth::wait_for_loopback_code(listener, &oauth_state).await {
                    Ok(code) => {
                        match providers::codex::exchange_code(&http, &code, &redirect_uri, &verifier)
                            .await
                        {
                            Ok((mut acc, sec)) => {
                                if let Ok(q) =
                                    providers::fetch_quota(&http, ProviderKind::Codex, &sec).await
                                {
                                    acc.bars = q.bars;
                                    acc.reset_time_iso = q.reset_time_iso;
                                    acc.reset_time_label = q.reset_time_label;
                                    if let Some(plan) = q.updated_plan {
                                        acc.plan = plan;
                                    }
                                }
                                if let Some(st) = app_handle.try_state::<AppState>() {
                                    if let Err(err) = persist_authorized_account(&st, &mut acc, sec) {
                                        sessions
                                            .update(&sid, |s| {
                                                s.status = "failed".into();
                                                s.error = Some(err.to_string());
                                            })
                                            .await;
                                        return;
                                    }
                                }
                                sessions
                                    .update(&sid, |s| {
                                        s.status = "completed".into();
                                        s.account = Some(acc);
                                    })
                                    .await;
                                crate::tray::reveal_main_window(&app_handle);
                            }
                            Err(err) => {
                                sessions
                                    .update(&sid, |s| {
                                        s.status = "failed".into();
                                        s.error = Some(err.to_string());
                                    })
                                    .await;
                            }
                        }
                    }
                    Err(err) => {
                        sessions
                            .update(&sid, |s| {
                                s.status = "failed".into();
                                s.error = Some(err.to_string());
                            })
                            .await;
                    }
                }
            });

            Ok(session)
        }
        _ => Err(AppError::OAuth(format!(
            "For {}, please sign in via the official client once and click 'Import Active Session' to capture its encrypted credentials.",
            provider.as_str()
        ))),
    }
}

#[tauri::command]
pub async fn poll_oauth_login(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<OAuthPendingSession> {
    state
        .oauth_sessions
        .get(&session_id)
        .await
        .ok_or_else(|| AppError::NotFound(format!("OAuth session {session_id}")))
}

#[tauri::command]
pub async fn cancel_oauth_login(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<()> {
    state.oauth_sessions.cancel(&session_id).await;
    Ok(())
}

#[tauri::command]
pub async fn switch_account(
    account_id: String,
    state: State<'_, AppState>,
) -> Result<SwitchResult> {
    let mut result = {
        let vault = state
            .vault
            .lock()
            .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
        crate::switcher::switch_account(&vault, &account_id)?
    };

    // Desktop clients cache the session in memory. Never restart silently: report it so the UI can ask.
    let provider = result.provider;
    result.client_running = tokio::task::spawn_blocking(move || providers::client_running(provider))
        .await
        .unwrap_or(false);
    Ok(result)
}

/// Restarts the provider's desktop client after the user confirmed it.
#[tauri::command]
pub async fn restart_provider_client(provider: ProviderKind) -> Result<bool> {
    Ok(tokio::task::spawn_blocking(move || providers::restart_client(provider))
        .await
        .unwrap_or(false))
}

#[tauri::command]
pub fn update_account_meta(
    patch: AccountMetaPatch,
    state: State<'_, AppState>,
) -> Result<AccountRecord> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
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
    Ok(updated)
}

#[tauri::command]
pub fn delete_account(account_id: String, state: State<'_, AppState>) -> Result<()> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
    let mut accounts = vault.load_accounts()?;
    accounts.retain(|a| a.id != account_id);
    vault.save_accounts(&accounts)?;
    vault.delete_secret(&account_id)?;
    Ok(())
}

fn persist_authorized_account(
    state: &AppState,
    account: &mut AccountRecord,
    secret: serde_json::Value,
) -> Result<()> {
    let vault = state
        .vault
        .lock()
        .map_err(|_| AppError::Invalid("Vault lock poisoned".into()))?;
    let mut accounts = vault.load_accounts()?;
    account.is_current = false;
    if let Some(pos) = accounts.iter().position(|a| a.id == account.id) {
        accounts[pos] = account.clone();
    } else {
        accounts.push(account.clone());
    }
    sync_live_current_flags(&vault, &mut accounts);
    if let Some(updated) = accounts.iter().find(|a| a.id == account.id) {
        account.is_current = updated.is_current;
    }
    dedup_accounts(&mut accounts);
    vault.set_secret(&account.id, secret)?;
    vault.save_accounts(&accounts)?;
    Ok(())
}

/// Removes duplicate accounts sharing the same `id` or `(provider, email)` while keeping order stable.
fn dedup_accounts(accounts: &mut Vec<AccountRecord>) -> bool {
    let before = accounts.len();
    let mut seen_ids = std::collections::HashSet::new();
    let mut seen_emails = std::collections::HashSet::new();
    accounts.retain(|acc| {
        if !seen_ids.insert(acc.id.clone()) {
            return false;
        }
        if !acc.email.is_empty() && acc.email != "antigravity@gmail.com" {
            let key = (acc.provider, acc.email.to_ascii_lowercase());
            if !seen_emails.insert(key) {
                return false;
            }
        }
        true
    });
    accounts.len() != before
}

/// Synchronizes each account's `is_current` badge against the actual live local client credentials.
fn sync_live_current_flags(vault: &Vault, accounts: &mut [AccountRecord]) -> bool {
    let mut changed = false;
    for provider in [
        ProviderKind::Codex,
        ProviderKind::Antigravity,
        ProviderKind::Claude,
        ProviderKind::Cursor,
        ProviderKind::Copilot,
        ProviderKind::Muse,
    ] {
        let has_provider = accounts.iter().any(|a| a.provider == provider);
        if !has_provider {
            continue;
        }
        let live = providers::detect_live_identity(provider);
        let live_ag_refresh = if provider == ProviderKind::Antigravity {
            providers::antigravity::live_refresh_token()
        } else {
            None
        };
        for acc in accounts.iter_mut().filter(|a| a.provider == provider) {
            let should_be_current = match &live {
                Some(l) => {
                    let id_or_email = acc.id == l.id
                        || (!l.email.is_empty()
                            && l.email != "antigravity@gmail.com"
                            && acc.email.eq_ignore_ascii_case(&l.email));
                    let token_match = live_ag_refresh.as_deref().is_some_and(|rt| {
                        vault
                            .get_secret(&acc.id)
                            .ok()
                            .flatten()
                            .and_then(|s| s["token"]["refresh_token"].as_str().map(|v| v == rt))
                            .unwrap_or(false)
                    });
                    id_or_email || token_match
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

async fn fetch_github_login(http: &reqwest::Client, token: &str) -> Option<String> {
    let resp = http
        .get("https://api.github.com/user")
        .header("User-Agent", "quotoai/0.1")
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    let val: serde_json::Value = resp.json().await.ok()?;
    val["login"].as_str().map(ToOwned::to_owned)
}

/// Retries transient transport failures so a flaky network never leaves cards in a failed state.
async fn fetch_quota_with_retry(
    http: &reqwest::Client,
    provider: ProviderKind,
    secret: &serde_json::Value,
) -> Result<providers::QuotaRefresh> {
    let mut attempt = 0;
    loop {
        match providers::fetch_quota(http, provider, secret).await {
            Err(AppError::Http(_)) if attempt < 2 => {
                attempt += 1;
                tokio::time::sleep(std::time::Duration::from_millis(800 * attempt)).await;
            }
            other => return other,
        }
    }
}
