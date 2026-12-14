//! Provider login workflows and their completion through the account registry.

use std::time::Duration;
use tokio::time::Instant;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::accounts::{persist_authorized_account, reauthorization_matches, refresh_account_quota};
use crate::commands::AppState;
use crate::domain::{AccountRecord, OAuthPendingSession, ProviderKind};
use crate::error::{AppError, Result};
use crate::{oauth, providers};

/// Starts a background login and returns the session the frontend can poll.
#[tauri::command]
pub async fn start_oauth_login(
    app: AppHandle,
    provider: ProviderKind,
    mode: Option<String>,
    expected_account_id: Option<String>,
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
            let flow = providers::copilot::start_device_flow(&state.http).await?;
            let deadline = Instant::now() + Duration::from_secs(flow.expires_in_secs);
            let session = OAuthPendingSession {
                session_id: session_id.clone(),
                provider,
                mode: "device-code".into(),
                auth_url: flow.verification_uri.clone(),
                user_code: Some(flow.user_code),
                status: "pending".into(),
                error: None,
                account: None,
            };
            state.oauth_sessions.insert(session.clone()).await;
            if let Err(err) = app.opener().open_url(&flow.verification_uri, None::<&str>) {
                state.oauth_sessions.cancel(&session_id).await;
                return Err(AppError::OAuth(err.to_string()));
            }

            let http = state.http.clone();
            let sessions = state.oauth_sessions.clone();
            let app_handle = app.clone();
            let sid = session_id.clone();

            tauri::async_runtime::spawn(async move {
                use providers::copilot::DevicePoll;
                // The provider can ask the worker to wait longer between polls.
                let mut interval = flow.interval_secs;
                while Instant::now() < deadline {
                    let next_poll = Instant::now() + Duration::from_secs(interval.min(900));
                    tokio::time::sleep_until(next_poll.min(deadline)).await;
                    if Instant::now() >= deadline {
                        break;
                    }
                    if !sessions.is_pending(&sid).await {
                        return;
                    }
                    match providers::copilot::poll_device_token(&http, &flow.device_code).await {
                        Ok(DevicePoll::Authorized(token)) => {
                            let Some(username) = fetch_github_login(&http, &token).await else {
                                sessions
                                    .update(&sid, |s| {
                                        s.status = "failed".into();
                                        s.error = Some(
                                            "Could not verify the GitHub account identity".into(),
                                        );
                                    })
                                    .await;
                                return;
                            };
                            let (mut acc, mut sec) =
                                providers::copilot::build_account(&username, &token, false);
                            refresh_account_quota(&http, &mut acc, &mut sec).await;
                            finish_login(
                                &app_handle,
                                &sessions,
                                &sid,
                                acc,
                                sec,
                                expected_account_id.as_deref(),
                            )
                            .await;
                            return;
                        }
                        Ok(DevicePoll::Pending) => continue,
                        Ok(DevicePoll::SlowDown) => interval = interval.saturating_add(5),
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

            let cleanup = state.oauth_sessions.clone();
            tauri::async_runtime::spawn(async move { cleanup.forget_after(session_id).await });
            Ok(session)
        }
        ProviderKind::Cursor => {
            let deep = providers::cursor::start_deep_login()?;
            let session = OAuthPendingSession {
                session_id: session_id.clone(),
                provider,
                mode: "oauth".into(),
                auth_url: deep.login_url.clone(),
                user_code: None,
                status: "pending".into(),
                error: None,
                account: None,
            };
            state.oauth_sessions.insert(session.clone()).await;
            if let Err(err) = app.opener().open_url(&deep.login_url, None::<&str>) {
                state.oauth_sessions.cancel(&session_id).await;
                return Err(AppError::OAuth(err.to_string()));
            }

            let http = state.http.clone();
            let sessions = state.oauth_sessions.clone();
            let app_handle = app.clone();
            let sid = session_id.clone();
            let uuid = deep.uuid;
            let verifier = deep.verifier;
            let expected = expected_account_id.clone();

            tauri::async_runtime::spawn(async move {
                use providers::cursor::DeepPoll;
                let mut delay = Duration::from_secs(1);
                for _ in 0..150 {
                    if !sessions.is_pending(&sid).await {
                        return;
                    }
                    tokio::time::sleep(delay).await;
                    if !sessions.is_pending(&sid).await {
                        return;
                    }
                    match providers::cursor::poll_deep_login_once(&http, &uuid, &verifier).await {
                        Ok(DeepPoll::Pending) => {
                            delay = (delay.mul_f32(1.2)).min(Duration::from_secs(10));
                        }
                        Ok(DeepPoll::Ready(mut acc, mut sec)) => {
                            refresh_account_quota(&http, &mut acc, &mut sec).await;
                            finish_login(
                                &app_handle,
                                &sessions,
                                &sid,
                                acc,
                                sec,
                                expected.as_deref(),
                            )
                            .await;
                            return;
                        }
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
                        s.error = Some(
                            "Cursor authorization timed out. Complete sign-in in the browser and try again."
                                .into(),
                        );
                    })
                    .await;
            });

            let cleanup = state.oauth_sessions.clone();
            tauri::async_runtime::spawn(async move { cleanup.forget_after(session_id).await });
            Ok(session)
        }
        ProviderKind::Codex | ProviderKind::Antigravity => {
            if requested_mode == "device-code" {
                return Err(AppError::OAuth(
                    "Codex device code requires OpenAI CLI enrollment; please use OAuth Loopback or Import Active Session.".into(),
                ));
            }
            let google_client = if provider == ProviderKind::Antigravity {
                let vault = state.vault.lock().await;
                Some(providers::antigravity::browser::DesktopClient::configured(&vault)?
                    .ok_or_else(|| AppError::OAuth("Google OAuth is not configured. Set QUOTOAI_GOOGLE_OAUTH_CLIENT_ID and QUOTOAI_GOOGLE_OAUTH_CLIENT_SECRET, or use Import Active Session after signing in to Antigravity.".into()))?)
            } else {
                None
            };
            // High loopback ports avoid clashing with common system / CLI listeners.
            // Antigravity's public Google client requires fixed port 51121.
            // Codex: release 51455, debug 51456 so both profiles can run side-by-side.
            let preferred_port = match provider {
                ProviderKind::Codex => Some(if crate::profile::is_dev_profile() {
                    oauth::CODEX_OAUTH_PORT_DEV
                } else {
                    oauth::CODEX_OAUTH_PORT_RELEASE
                }),
                ProviderKind::Antigravity => Some(oauth::ANTIGRAVITY_OAUTH_PORT),
                _ => None,
            };
            let (listener, port) = oauth::bind_loopback_listener(preferred_port).await?;
            if google_client.is_some() && port != oauth::ANTIGRAVITY_OAUTH_PORT {
                return Err(AppError::OAuth(format!(
                    "Google authorization callback port {} is in use",
                    oauth::ANTIGRAVITY_OAUTH_PORT
                )));
            }
            let callback_path = if google_client.is_some() {
                "/oauth-callback"
            } else {
                "/auth/callback"
            };
            let redirect_uri = format!("http://localhost:{port}{callback_path}");
            let (verifier, challenge) = oauth::generate_pkce()?;
            let oauth_state = oauth::generate_state()?;
            let auth_url = match &google_client {
                Some(client) => client.authorize_url(&redirect_uri, &oauth_state, &challenge)?,
                None => providers::codex::build_oauth_authorize_url(
                    &redirect_uri,
                    &oauth_state,
                    &challenge,
                ),
            };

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
            if let Err(err) = app.opener().open_url(&auth_url, None::<&str>) {
                state.oauth_sessions.cancel(&session_id).await;
                return Err(AppError::OAuth(err.to_string()));
            }

            let http = state.http.clone();
            let sessions = state.oauth_sessions.clone();
            let app_handle = app.clone();
            let sid = session_id.clone();

            tauri::async_runtime::spawn(async move {
                // Cancelling the UI session also releases the loopback listener.
                let callback = tokio::select! {
                    result = oauth::wait_for_loopback_code(
                        listener,
                        &oauth_state,
                        app_handle.config().product_name.as_deref().unwrap_or("QuotoAI"),
                        crate::profile::deep_link_scheme(),
                        callback_path,
                    ) => result,
                    _ = async {
                        while sessions.is_pending(&sid).await {
                            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                        }
                    } => return,
                };
                match callback {
                    Ok(code) => {
                        let credentials = match google_client {
                            Some(client) => {
                                client
                                    .exchange_code(&http, &code, &redirect_uri, &verifier)
                                    .await
                            }
                            None => {
                                providers::codex::exchange_code(
                                    &http,
                                    &code,
                                    &redirect_uri,
                                    &verifier,
                                )
                                .await
                            }
                        };
                        match credentials {
                            Ok((mut acc, mut sec)) => {
                                refresh_account_quota(&http, &mut acc, &mut sec).await;
                                finish_login(
                                    &app_handle,
                                    &sessions,
                                    &sid,
                                    acc,
                                    sec,
                                    expected_account_id.as_deref(),
                                )
                                .await;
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

            let cleanup = state.oauth_sessions.clone();
            tauri::async_runtime::spawn(async move { cleanup.forget_after(session_id).await });
            Ok(session)
        }
        _ => Err(AppError::OAuth(format!(
            "For {}, please sign in via the official client once and click 'Import Active Session' to capture its encrypted credentials.",
            provider.as_str()
        ))),
    }
}

/// Waits for the requested account to finish signing in through its provider client.
#[tauri::command]
pub async fn start_local_reauthorization(
    app: AppHandle,
    account_id: String,
    state: State<'_, AppState>,
) -> Result<OAuthPendingSession> {
    let provider = {
        let vault = state.vault.lock().await;
        vault
            .load_accounts()?
            .into_iter()
            .find(|account| account.id == account_id)
            .ok_or_else(|| AppError::NotFound(account_id.clone()))?
            .provider
    };
    if !matches!(provider, ProviderKind::Claude) {
        return Err(AppError::Invalid(
            "This provider requires browser authorization from QuotoAI".into(),
        ));
    }
    let session = OAuthPendingSession {
        session_id: uuid::Uuid::new_v4().to_string(),
        provider,
        mode: "local".into(),
        auth_url: String::new(),
        user_code: None,
        status: "pending".into(),
        error: None,
        account: None,
    };
    let sessions = state.oauth_sessions.clone();
    sessions.insert(session.clone()).await;
    let sid = session.session_id.clone();
    tauri::async_runtime::spawn(async move {
        let result = tokio::time::timeout(
            Duration::from_secs(300),
            wait_for_local_sign_in(&app, &sessions, &sid, provider, &account_id),
        )
        .await;
        let error = match result {
            Ok(Ok(())) => None,
            Ok(Err(err)) => Some(err.to_string()),
            Err(_) => Some("Timed out waiting for sign-in to this account".into()),
        };
        if let Some(error) = error {
            sessions
                .update(&sid, |session| {
                    session.status = "failed".into();
                    session.error = Some(error);
                })
                .await;
            crate::tray::reveal_main_window(&app);
        }
        sessions.forget_after(sid).await;
    });
    Ok(session)
}

async fn wait_for_local_sign_in(
    app: &AppHandle,
    sessions: &oauth::OAuthSessionManager,
    sid: &str,
    provider: ProviderKind,
    expected_id: &str,
) -> Result<()> {
    let state = app.state::<AppState>();
    let mut last_checked = None;
    let mut ticks = tokio::time::interval(Duration::from_secs(5));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        ticks.tick().await;
        if !sessions.is_pending(sid).await {
            return Ok(());
        }
        let Ok((mut account, mut secret)) = providers::import_local(provider) else {
            continue;
        };
        if last_checked.as_ref() == Some(&secret) {
            continue;
        }
        last_checked = Some(secret.clone());
        if provider == ProviderKind::Antigravity {
            providers::antigravity::resolve_userinfo(&state.http, &mut account, &mut secret).await;
        }
        let same_account = {
            let vault = state.vault.lock().await;
            reauthorization_matches(&vault, expected_id, &mut account, &secret)?
        };
        if !same_account {
            continue;
        }
        account.bars.clear();
        refresh_account_quota(&state.http, &mut account, &mut secret).await;
        if account.stale {
            // Keep waiting for the local client credential to change. Clearing
            // last_checked on every transient failure would hammer the provider.
            continue;
        }
        finish_login(app, sessions, sid, account, secret, Some(expected_id)).await;
        return Ok(());
    }
}

#[tauri::command]
pub async fn poll_oauth_login(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<OAuthPendingSession> {
    state
        .oauth_sessions
        .poll(&session_id)
        .await
        .ok_or_else(|| AppError::NotFound(format!("OAuth session {session_id}")))
}

#[tauri::command]
pub async fn cancel_oauth_login(session_id: String, state: State<'_, AppState>) -> Result<()> {
    state.oauth_sessions.cancel(&session_id).await;
    Ok(())
}

async fn fetch_github_login(http: &reqwest::Client, token: &str) -> Option<String> {
    let resp = http
        .get("https://api.github.com/user")
        .header("User-Agent", "quotoai/0.1")
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    let val: serde_json::Value = resp.error_for_status().ok()?.json().await.ok()?;
    val["login"].as_str().map(ToOwned::to_owned)
}
/// Reveals the window only after an active session has saved the account.
async fn finish_login(
    app: &AppHandle,
    sessions: &oauth::OAuthSessionManager,
    id: &str,
    account: AccountRecord,
    secret: serde_json::Value,
    expected_account_id: Option<&str>,
) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    match persist_authorized_account(&state, id, account, secret, expected_account_id).await {
        Ok(true) => crate::tray::reveal_main_window(app),
        Ok(false) => {}
        Err(err) => {
            sessions
                .update(id, |session| {
                    session.status = "failed".into();
                    session.error = Some(err.to_string());
                })
                .await
        }
    }
}
