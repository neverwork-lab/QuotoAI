//! Backend errors and their representation at the Tauri command boundary.

use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("HTTP request error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("Provider HTTP {status} from {endpoint}")]
    ProviderHttp { endpoint: String, status: u16 },

    #[error("Authentication required or token expired for {0}")]
    AuthExpired(String),

    #[error("Account not found: {0}")]
    NotFound(String),

    #[error("Invalid credential or state: {0}")]
    Invalid(String),

    #[error("Encryption error: {0}")]
    Crypto(String),

    #[error("OAuth flow error: {0}")]
    OAuth(String),

    #[error("Google authorization belongs to a different OAuth client")]
    GoogleOAuthClientMismatch,

    #[cfg(windows)]
    #[error(
        "Antigravity could not restore its previous credential. Check the IDE sign-in before retrying"
    )]
    AntigravityRollbackFailed,
}

// Tauri sends a readable string to the frontend while Rust callers can match variants.
impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, AppError>;
