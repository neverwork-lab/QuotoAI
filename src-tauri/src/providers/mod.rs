//! Dispatches provider-specific operations and normalizes their results.

pub mod antigravity;
pub mod claude;
pub mod codex;
pub mod copilot;
pub mod cursor;
#[cfg(windows)]
pub mod desktop_launch;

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
    /// YYYY-MM-DD subscription renewal / billing-period end when the provider exposes one.
    pub updated_renewal_date: Option<String>,
}

/// Formats an ISO-8601 timestamp or bare calendar date as `YYYY-MM-DD` in local time.
pub fn format_renewal_date(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Some(
            dt.with_timezone(&chrono::Local)
                .format("%Y-%m-%d")
                .to_string(),
        );
    }
    if let Some(secs) = trimmed.parse::<i64>().ok() {
        let secs = if secs > 1_000_000_000_000 {
            secs / 1000
        } else {
            secs
        };
        return chrono::DateTime::<chrono::Utc>::from_timestamp(secs, 0).map(|dt| {
            dt.with_timezone(&chrono::Local)
                .format("%Y-%m-%d")
                .to_string()
        });
    }
    if trimmed.len() >= 10
        && trimmed.as_bytes().get(4) == Some(&b'-')
        && trimmed.as_bytes().get(7) == Some(&b'-')
    {
        return Some(trimmed[..10].to_owned());
    }
    None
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
                updated_renewal_date: None,
            })
        }
        ProviderKind::Cursor => cursor::fetch_quota(http, secret).await,
        ProviderKind::Copilot => {
            let (bars, iso, label, sec) = copilot::fetch_quota(http, secret).await?;
            let updated_renewal_date = iso.as_deref().and_then(format_renewal_date);
            Ok(QuotaRefresh {
                bars,
                reset_time_iso: iso,
                reset_time_label: label,
                updated_secret: sec,
                updated_plan: None,
                updated_renewal_date,
            })
        }
        ProviderKind::Muse => Err(AppError::Invalid("Muse integration is unavailable".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::format_renewal_date;

    #[test]
    fn format_renewal_date_parses_rfc3339_and_calendar_prefix() {
        let rfc = format_renewal_date("2027-03-15T08:30:00.000Z").unwrap();
        assert!(rfc.starts_with("2027-03-"));
        assert_eq!(
            format_renewal_date("2027-04-01").as_deref(),
            Some("2027-04-01")
        );
        assert_eq!(
            format_renewal_date("2027-04-01T12:00:00+08:00")
                .as_deref()
                .map(|s| &s[..10]),
            Some("2027-04-01")
        );
    }

    #[test]
    fn format_renewal_date_parses_unix_seconds_and_millis() {
        // 2027-01-01T00:00:00Z
        let secs = format_renewal_date("1798761600").unwrap();
        assert!(secs.starts_with("2026-") || secs.starts_with("2027-"));
        let millis = format_renewal_date("1798761600000").unwrap();
        assert_eq!(secs, millis);
    }

    #[test]
    fn format_renewal_date_rejects_empty_and_garbage() {
        assert!(format_renewal_date("").is_none());
        assert!(format_renewal_date("   ").is_none());
        assert!(format_renewal_date("not-a-date").is_none());
    }
}
