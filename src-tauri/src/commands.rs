//! Shared runtime state for account, quota, and authorization commands.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use tokio::sync::{Mutex, Notify, RwLock};

use crate::error::Result;
use crate::keep_alive::AutoRefreshStatus;
use crate::oauth::OAuthSessionManager;
use crate::{
    providers,
    vault::{PreferencesStore, Vault},
};

/// Single application state shared by command handlers and login tasks.
pub struct AppState {
    /// Serializes changes spanning the registry and encrypted credential file.
    pub vault: Mutex<Vault>,
    pub preferences: Mutex<PreferencesStore>,
    pub http: reqwest::Client,
    pub oauth_sessions: OAuthSessionManager,
    pub keep_alive_notify: Arc<Notify>,
    pub keep_alive_run_now: Arc<AtomicBool>,
    pub keep_alive_status: Arc<RwLock<AutoRefreshStatus>>,
}

impl AppState {
    pub fn new() -> Result<Self> {
        let vault = Vault::open_default()?;
        let preferences = Mutex::new(vault.preferences_store());
        Ok(Self {
            vault: Mutex::new(vault),
            preferences,
            http: providers::build_http_client()?,
            oauth_sessions: OAuthSessionManager::default(),
            keep_alive_notify: Arc::new(Notify::new()),
            keep_alive_run_now: Arc::new(AtomicBool::new(false)),
            keep_alive_status: Arc::new(RwLock::new(AutoRefreshStatus::default())),
        })
    }
}
