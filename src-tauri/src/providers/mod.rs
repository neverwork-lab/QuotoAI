pub mod antigravity;
pub mod claude;
pub mod codex;
pub mod copilot;
pub mod cursor;
pub mod muse;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::domain::{AccountRecord, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};

/// Opaque backup handle used by `switcher.rs` to roll back on failure.
pub enum SwitchBackup {
    File {
        target: std::path::PathBuf,
        previous_bytes: Option<Vec<u8>>,
    },
    KeyringAndFile {
        service: String,
        user: String,
        previous_keyring: Option<String>,
        fallback_path: Option<std::path::PathBuf>,
        previous_file_bytes: Option<Vec<u8>>,
    },
    CursorSqlite {
        db_path: std::path::PathBuf,
        previous_values: Vec<(String, Option<String>)>,
    },
}

pub fn build_http_client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()?)
}

pub fn decode_jwt_claims(jwt: &str) -> Result<Value> {
    let payload = jwt
        .split('.')
        .nth(1)
        .ok_or_else(|| AppError::Invalid("Malformed JWT".into()))?;
    let bytes = URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .map_err(|_| AppError::Invalid("Invalid JWT base64 payload".into()))?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn format_reset_timestamp(ts_secs: Option<i64>) -> (Option<String>, String) {
    let Some(secs) = ts_secs else {
        return (None, String::new());
    };
    let Some(dt) = DateTime::<Utc>::from_timestamp(secs, 0) else {
        return (None, String::new());
    };
    let local = dt.with_timezone(&chrono::Local);
    (
        Some(dt.to_rfc3339()),
        local.format("%m-%d %H:%M").to_string(),
    )
}

pub fn import_local(
    provider: ProviderKind,
) -> Result<(AccountRecord, Value)> {
    match provider {
        ProviderKind::Codex => codex::import_local(),
        ProviderKind::Antigravity => antigravity::import_local(),
        ProviderKind::Claude => claude::import_local(),
        ProviderKind::Cursor => cursor::import_local(),
        ProviderKind::Copilot => copilot::import_local(),
        ProviderKind::Muse => muse::import_local(),
    }
}

pub struct LiveIdentity {
    pub id: String,
    pub email: String,
}

pub fn detect_live_identity(provider: ProviderKind) -> Option<LiveIdentity> {
    import_local(provider).ok().map(|(acc, _)| LiveIdentity {
        id: acc.id,
        email: acc.email,
    })
}

pub struct QuotaRefresh {
    pub bars: Vec<QuotaBar>,
    pub reset_time_iso: Option<String>,
    pub reset_time_label: String,
    pub updated_secret: Option<Value>,
    pub updated_plan: Option<String>,
}

pub async fn fetch_quota(
    http: &reqwest::Client,
    provider: ProviderKind,
    secret: &Value,
) -> Result<QuotaRefresh> {
    match provider {
        ProviderKind::Codex => codex::fetch_quota(http, secret).await,
        ProviderKind::Antigravity => antigravity::fetch_quota(http, secret).await,
        ProviderKind::Claude => {
            let (bars, iso, label, sec) = claude::fetch_quota(http, secret).await?;
            Ok(QuotaRefresh {
                bars,
                reset_time_iso: iso,
                reset_time_label: label,
                updated_secret: sec,
                updated_plan: None,
            })
        }
        ProviderKind::Cursor => cursor::fetch_quota(http, secret).await,
        ProviderKind::Copilot => {
            let (bars, iso, label, sec) = copilot::fetch_quota(http, secret).await?;
            Ok(QuotaRefresh {
                bars,
                reset_time_iso: iso,
                reset_time_label: label,
                updated_secret: sec,
                updated_plan: None,
            })
        }
        ProviderKind::Muse => {
            let (bars, iso, label, sec) = muse::fetch_quota(http, secret).await?;
            Ok(QuotaRefresh {
                bars,
                reset_time_iso: iso,
                reset_time_label: label,
                updated_secret: sec,
                updated_plan: None,
            })
        }
    }
}

pub fn apply_switch(provider: ProviderKind, secret: &Value) -> Result<SwitchBackup> {
    match provider {
        ProviderKind::Codex => codex::apply_switch(secret),
        ProviderKind::Antigravity => antigravity::apply_switch(secret),
        ProviderKind::Claude => claude::apply_switch(secret),
        ProviderKind::Cursor => cursor::apply_switch(secret),
        ProviderKind::Copilot => copilot::apply_switch(secret),
        ProviderKind::Muse => muse::apply_switch(secret),
    }
}

/// Restarts the provider's desktop client (if running) so a switched credential takes effect.
pub fn restart_client(provider: ProviderKind) -> bool {
    match provider {
        ProviderKind::Codex => codex::restart_desktop(),
        _ => false,
    }
}

/// Providers whose credential swap has been verified against the official client.
/// Others are quota-viewing only until their switch flow is verified end-to-end.
pub fn supports_switch(provider: ProviderKind) -> bool {
    matches!(provider, ProviderKind::Codex)
}

/// Whether the provider's desktop client is running (and would need a restart after a switch).
pub fn client_running(provider: ProviderKind) -> bool {
    match provider {
        ProviderKind::Codex => codex::desktop_running(),
        _ => false,
    }
}

pub fn verify_switch(provider: ProviderKind, secret: &Value) -> Result<bool> {
    match provider {
        ProviderKind::Codex => codex::verify_switch(secret),
        ProviderKind::Antigravity => antigravity::verify_switch(secret),
        ProviderKind::Claude => claude::verify_switch(secret),
        ProviderKind::Cursor => cursor::verify_switch(secret),
        ProviderKind::Copilot => copilot::verify_switch(secret),
        ProviderKind::Muse => muse::verify_switch(secret),
    }
}

pub fn rollback_switch(backup: SwitchBackup) -> Result<()> {
    match backup {
        SwitchBackup::File {
            target,
            previous_bytes,
        } => {
            if let Some(bytes) = previous_bytes {
                crate::vault::atomic_write(&target, &bytes)?;
            } else if target.exists() {
                std::fs::remove_file(&target)?;
            }
            Ok(())
        }
        SwitchBackup::KeyringAndFile {
            service,
            user,
            previous_keyring,
            fallback_path,
            previous_file_bytes,
        } => {
            if let Ok(entry) = keyring::Entry::new(&service, &user) {
                match previous_keyring {
                    Some(val) => {
                        let _ = entry.set_password(&val);
                    }
                    None => {
                        let _ = entry.delete_credential();
                    }
                }
            }
            if let Some(path) = fallback_path {
                if let Some(bytes) = previous_file_bytes {
                    crate::vault::atomic_write(&path, &bytes)?;
                }
            }
            Ok(())
        }
        SwitchBackup::CursorSqlite {
            db_path,
            previous_values,
        } => cursor::restore_sqlite_values(&db_path, &previous_values),
    }
}
