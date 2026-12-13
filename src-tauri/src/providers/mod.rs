//! Dispatches provider-specific operations and normalizes their results.

pub mod antigravity;
pub mod claude;
pub mod codex;
pub mod copilot;
pub mod cursor;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::domain::{AccountRecord, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};

pub fn build_http_client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()?)
}

/// Parses account claims from an existing credential. Signature validation is
/// outside this helper's scope.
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

pub fn import_local(provider: ProviderKind) -> Result<(AccountRecord, Value)> {
    match provider {
        ProviderKind::Codex => codex::import_local(),
        ProviderKind::Antigravity => antigravity::import_local(),
        ProviderKind::Claude => claude::import_local(),
        ProviderKind::Cursor => cursor::import_local(),
        ProviderKind::Copilot => copilot::import_local(),
        ProviderKind::Muse => Err(AppError::Invalid("Muse integration is unavailable".into())),
    }
}

/// Normalized quota data returned by a provider adapter.
/// The account service decides how to present an empty set of quota windows.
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
    secret: &mut Value,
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
        ProviderKind::Muse => Err(AppError::Invalid("Muse integration is unavailable".into())),
    }
}
