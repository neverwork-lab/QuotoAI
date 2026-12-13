//! Shared runtime state for account, quota, and authorization commands.

use tokio::sync::Mutex;

use crate::error::Result;
use crate::oauth::OAuthSessionManager;
use crate::{providers, vault::Vault};

/// Single application state shared by command handlers and login tasks.
pub struct AppState {
    /// Serializes changes spanning the registry and encrypted credential file.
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
