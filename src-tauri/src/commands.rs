//! Shared runtime state for account, quota, and authorization commands.

use tokio::sync::Mutex;

use crate::error::Result;
use crate::oauth::OAuthSessionManager;
use crate::quota_history::QuotaHistory;
use crate::{providers, vault::Vault};

/// Single application state shared by command handlers and login tasks.
pub struct AppState {
    /// Serializes changes spanning the registry and encrypted credential file.
    pub vault: Mutex<Vault>,
    /// Local SQLite snapshots of remaining-% for trend charts (in the vault dir).
    pub quota_history: Mutex<QuotaHistory>,
    pub http: reqwest::Client,
    pub oauth_sessions: OAuthSessionManager,
}

impl AppState {
    pub fn new() -> Result<Self> {
        let vault = Vault::open_default()?;
        let quota_history = QuotaHistory::open_in(vault.dir())?;
        Ok(Self {
            vault: Mutex::new(vault),
            quota_history: Mutex::new(quota_history),
            http: providers::build_http_client()?,
            oauth_sessions: OAuthSessionManager::default(),
        })
    }
}
