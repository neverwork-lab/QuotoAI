//! Background session keep-alive scheduler that proactively refreshes tokens
//! and quotas even when the main window is hidden in the system tray.

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::commands::AppState;
use crate::error::Result;

const DEFAULT_ENABLED: bool = true;
const DEFAULT_INTERVAL_MINUTES: u64 = 30;
const MIN_INTERVAL_MINUTES: u64 = 5;
const MAX_INTERVAL_MINUTES: u64 = 720;
const STARTUP_DELAY_SECS: u64 = 45;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AutoRefreshConfig {
    pub enabled: bool,
    pub interval_minutes: u64,
}

impl Default for AutoRefreshConfig {
    fn default() -> Self {
        Self {
            enabled: DEFAULT_ENABLED,
            interval_minutes: DEFAULT_INTERVAL_MINUTES,
        }
    }
}

impl AutoRefreshConfig {
    pub fn from_preferences(preferences: Option<&Value>) -> Self {
        let Some(section) = preferences.and_then(|prefs| prefs.get("autoRefreshAuth")) else {
            return Self::default();
        };
        let enabled = section
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(DEFAULT_ENABLED);
        let interval_minutes = section
            .get("intervalMinutes")
            .and_then(Value::as_u64)
            .unwrap_or(DEFAULT_INTERVAL_MINUTES)
            .clamp(MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES);
        Self {
            enabled,
            interval_minutes,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoRefreshStatus {
    pub enabled: bool,
    pub interval_minutes: u64,
    pub last_run_at: Option<String>,
    pub refreshed_count: usize,
    pub expired_count: usize,
}

impl Default for AutoRefreshStatus {
    fn default() -> Self {
        Self {
            enabled: DEFAULT_ENABLED,
            interval_minutes: DEFAULT_INTERVAL_MINUTES,
            last_run_at: None,
            refreshed_count: 0,
            expired_count: 0,
        }
    }
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Sync initial config into status on startup.
        let initial_config = read_config(&app).await;
        if let Some(state) = app.try_state::<AppState>() {
            let mut status = state.keep_alive_status.write().await;
            status.enabled = initial_config.enabled;
            status.interval_minutes = initial_config.interval_minutes;
        }

        // Wait briefly so the initial window load handles the first fetch cleanly.
        tokio::time::sleep(Duration::from_secs(STARTUP_DELAY_SECS)).await;

        loop {
            let config = read_config(&app).await;
            if let Some(state) = app.try_state::<AppState>() {
                let mut status = state.keep_alive_status.write().await;
                status.enabled = config.enabled;
                status.interval_minutes = config.interval_minutes;
            }

            let Some(state) = app.try_state::<AppState>() else {
                break;
            };

            let run_now = state.keep_alive_run_now.swap(false, Ordering::AcqRel);
            if !run_now {
                if config.enabled {
                    let wait = Duration::from_secs(config.interval_minutes * 60);
                    tokio::select! {
                        _ = tokio::time::sleep(wait) => {}
                        _ = state.keep_alive_notify.notified() => {
                            if !state.keep_alive_run_now.swap(false, Ordering::AcqRel) {
                                // Only preferences changed; re-evaluate schedule.
                                continue;
                            }
                        }
                    }
                } else {
                    state.keep_alive_notify.notified().await;
                    if !state.keep_alive_run_now.swap(false, Ordering::AcqRel) {
                        continue;
                    }
                }
            }

            // Re-check enabled flag right before running (unless explicitly forced).
            let latest_config = read_config(&app).await;
            if !latest_config.enabled && !run_now {
                continue;
            }

            if let Ok(status) = execute_keep_alive(&app, &state, latest_config).await {
                let _ = app.emit("auto-refresh-completed", &status);
            }
        }
    });
}

pub fn notify_config_changed(state: &AppState) {
    state.keep_alive_notify.notify_one();
}

pub fn trigger_immediate_refresh(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.keep_alive_run_now.store(true, Ordering::Release);
        state.keep_alive_notify.notify_one();
    }
}

async fn read_config(app: &AppHandle) -> AutoRefreshConfig {
    let Some(state) = app.try_state::<AppState>() else {
        return AutoRefreshConfig::default();
    };
    let vault = state.vault.lock().await;
    let prefs = vault.load_preferences().ok().flatten();
    AutoRefreshConfig::from_preferences(prefs.as_ref())
}

async fn execute_keep_alive(
    app: &AppHandle,
    state: &AppState,
    config: AutoRefreshConfig,
) -> Result<AutoRefreshStatus> {
    let (refreshed_count, expired_count) =
        crate::accounts::run_background_keep_alive(app, state).await?;
    let next = AutoRefreshStatus {
        enabled: config.enabled,
        interval_minutes: config.interval_minutes,
        last_run_at: Some(chrono::Utc::now().to_rfc3339()),
        refreshed_count,
        expired_count,
    };
    *state.keep_alive_status.write().await = next.clone();
    Ok(next)
}

#[tauri::command]
pub async fn get_auto_refresh_status(state: State<'_, AppState>) -> Result<AutoRefreshStatus> {
    let config = {
        let vault = state.vault.lock().await;
        let prefs = vault.load_preferences().ok().flatten();
        AutoRefreshConfig::from_preferences(prefs.as_ref())
    };
    let mut status = state.keep_alive_status.read().await.clone();
    status.enabled = config.enabled;
    status.interval_minutes = config.interval_minutes;
    Ok(status)
}

#[tauri::command]
pub async fn run_auto_refresh_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AutoRefreshStatus> {
    let config = {
        let vault = state.vault.lock().await;
        let prefs = vault.load_preferences().ok().flatten();
        AutoRefreshConfig::from_preferences(prefs.as_ref())
    };
    let status = execute_keep_alive(&app, &state, config).await?;
    let _ = app.emit("auto-refresh-completed", &status);
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn config_defaults_when_missing() {
        let cfg = AutoRefreshConfig::from_preferences(None);
        assert!(cfg.enabled);
        assert_eq!(cfg.interval_minutes, 30);
    }

    #[test]
    fn config_clamps_interval_bounds() {
        let low = json!({ "autoRefreshAuth": { "enabled": false, "intervalMinutes": 1 } });
        let cfg = AutoRefreshConfig::from_preferences(Some(&low));
        assert!(!cfg.enabled);
        assert_eq!(cfg.interval_minutes, 5);

        let high = json!({ "autoRefreshAuth": { "enabled": true, "intervalMinutes": 9999 } });
        let cfg = AutoRefreshConfig::from_preferences(Some(&high));
        assert!(cfg.enabled);
        assert_eq!(cfg.interval_minutes, 720);
    }
}
