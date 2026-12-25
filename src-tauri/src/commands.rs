//! Shared runtime state for account, quota, and authorization commands.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use tokio::sync::{Mutex, Notify, RwLock};

use crate::error::Result;
use crate::keep_alive::AutoRefreshStatus;
use crate::oauth::OAuthSessionManager;
use crate::proxy::{self, NetworkProxyConfig};
use crate::quota_history::QuotaHistory;
use crate::vault::{PreferencesStore, Vault};

/// Single application state shared by command handlers and login tasks.
pub struct AppState {
    /// Serializes changes spanning the registry and encrypted credential file.
    pub vault: Mutex<Vault>,
    pub preferences: Mutex<PreferencesStore>,
    /// Local SQLite snapshots of remaining-% for trend charts (in the vault dir).
    pub quota_history: Mutex<QuotaHistory>,
    http: std::sync::RwLock<reqwest::Client>,
    pub oauth_sessions: OAuthSessionManager,
    pub keep_alive_notify: Arc<Notify>,
    pub keep_alive_run_now: Arc<AtomicBool>,
    pub keep_alive_status: Arc<RwLock<AutoRefreshStatus>>,
    pub close_to_tray: Arc<AtomicBool>,
}

impl AppState {
    pub fn new() -> Result<Self> {
        let vault = Vault::open_default()?;
        let pref_store = vault.preferences_store();
        let initial_prefs = pref_store.load().ok().flatten();
        let initial_close_to_tray = initial_prefs
            .as_ref()
            .and_then(|prefs| {
                prefs
                    .get("closeAction")
                    .and_then(|value| value.as_str())
                    .map(|action| action != "quit")
            })
            .unwrap_or(true);
        let initial_proxy = proxy::parse_from_preferences(initial_prefs.as_ref());
        let http_client = proxy::build_http_client(&initial_proxy)
            .or_else(|_| proxy::build_http_client(&NetworkProxyConfig::default()))?;
        let preferences = Mutex::new(pref_store);
        let quota_history = QuotaHistory::open_in(vault.dir())?;
        Ok(Self {
            vault: Mutex::new(vault),
            preferences,
            quota_history: Mutex::new(quota_history),
            http: std::sync::RwLock::new(http_client),
            oauth_sessions: OAuthSessionManager::default(),
            keep_alive_notify: Arc::new(Notify::new()),
            keep_alive_run_now: Arc::new(AtomicBool::new(false)),
            keep_alive_status: Arc::new(RwLock::new(AutoRefreshStatus::default())),
            close_to_tray: Arc::new(AtomicBool::new(initial_close_to_tray)),
        })
    }

    pub fn http_client(&self) -> reqwest::Client {
        self.http
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn apply_proxy(&self, config: &NetworkProxyConfig) -> Result<()> {
        let next = proxy::build_http_client(config)?;
        let mut guard = self
            .http
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = next;
        Ok(())
    }
}
