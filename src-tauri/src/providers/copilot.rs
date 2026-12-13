//! GitHub Copilot device authorization, local session import, and quota snapshots.

use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{
    AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar,
};
use crate::error::{AppError, Result};

/// Official GitHub CLI / Copilot OAuth App public client ID.
pub const GITHUB_COPILOT_CLIENT_ID: &str = "Iv1.b507a08c87ecfe98";
const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const COPILOT_USER_URL: &str = "https://api.github.com/copilot_internal/user";

pub fn hosts_json_path() -> Result<PathBuf> {
    let config = dirs::config_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| AppError::Invalid("Unable to resolve config directory".into()))?;
    Ok(config.join("github-copilot").join("hosts.json"))
}

/// Values used by the browser prompt and the background device-code poller.
pub struct DeviceAuthorization {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub interval_secs: u64,
    pub expires_in_secs: u64,
}

/// Provider responses that let the caller continue, slow down, or finish polling.
pub enum DevicePoll {
    Pending,
    SlowDown,
    Authorized(String),
}

pub async fn start_device_flow(http: &reqwest::Client) -> Result<DeviceAuthorization> {
    let resp = http
        .post(DEVICE_CODE_URL)
        .header("Accept", "application/json")
        .form(&[
            ("client_id", GITHUB_COPILOT_CLIENT_ID),
            ("scope", "read:user"),
        ])
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "github/login/device/code".into(),
            status: resp.status().as_u16(),
        });
    }
    let body: Value = resp.json().await?;
    let device_code = body["device_code"]
        .as_str()
        .ok_or_else(|| AppError::OAuth("Missing device_code".into()))?
        .to_owned();
    let user_code = body["user_code"]
        .as_str()
        .ok_or_else(|| AppError::OAuth("Missing user_code".into()))?
        .to_owned();
    let verification_uri = body["verification_uri"]
        .as_str()
        .unwrap_or("https://github.com/login/device")
        .to_owned();
    Ok(DeviceAuthorization {
        device_code,
        user_code,
        verification_uri,
        interval_secs: body["interval"].as_u64().unwrap_or(5).max(5),
        expires_in_secs: body["expires_in"].as_u64().unwrap_or(900).min(900),
    })
}

pub async fn poll_device_token(http: &reqwest::Client, device_code: &str) -> Result<DevicePoll> {
    let resp = http
        .post(ACCESS_TOKEN_URL)
        .header("Accept", "application/json")
        .form(&[
            ("client_id", GITHUB_COPILOT_CLIENT_ID),
            ("device_code", device_code),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .send()
        .await?;
    let body: Value = resp.json().await?;
    if let Some(token) = body["access_token"].as_str() {
        return Ok(DevicePoll::Authorized(token.to_owned()));
    }
    match body["error"].as_str() {
        Some("authorization_pending") => Ok(DevicePoll::Pending),
        Some("slow_down") => Ok(DevicePoll::SlowDown),
        Some(err) => Err(AppError::OAuth(format!("GitHub device flow error: {err}"))),
        None => Err(AppError::OAuth(
            "Unexpected GitHub device flow response".into(),
        )),
    }
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let path = hosts_json_path()?;
    if !path.exists() {
        return Err(AppError::NotFound(format!(
            "GitHub Copilot hosts.json not found at {}",
            path.display()
        )));
    }
    let raw = fs::read_to_string(&path)?;
    let hosts: Value = serde_json::from_str(&raw)?;
    let entry = &hosts["github.com"];
    let token = entry["oauth_token"]
        .as_str()
        .ok_or_else(|| AppError::Invalid("Missing github.com.oauth_token in hosts.json".into()))?;
    let user = entry["user"].as_str().unwrap_or("octocat");
    Ok(build_account(user, token, true))
}

pub fn build_account(
    username: &str,
    oauth_token: &str,
    is_current: bool,
) -> (AccountRecord, Value) {
    let secret = serde_json::json!({
        "github.com": {
            "user": username,
            "oauth_token": oauth_token
        }
    });
    let id = format!(
        "copilot-{}",
        username
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
    );
    let account = AccountRecord {
        id,
        provider: ProviderKind::Copilot,
        name: username.to_owned(),
        email: format!("{username}@github.com"),
        plan: "Pro".into(),
        billing: BillingInfo {
            currency: CurrencyCode::USD,
            custom_currency_symbol: None,
            amount: 10.0,
            cycle: BillingCycle::Monthly,
            custom_cycle_label: None,
        },
        renewal_date: chrono::Local::now()
            .date_naive()
            .checked_add_days(chrono::Days::new(30))
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| "2027-01-30".into()),
        is_current,
        bars: vec![
            QuotaBar {
                label_key: "premiumRequests".into(),
                remaining_pct: 100,
                reset_time_iso: None,
            },
            QuotaBar {
                label_key: "chatCompletions".into(),
                remaining_pct: 100,
                reset_time_iso: None,
            },
        ],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        auth_expired: false,
        last_error: None,
    };
    (account, secret)
}

pub async fn fetch_quota(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<(Vec<QuotaBar>, Option<String>, String, Option<Value>)> {
    let token = secret["github.com"]["oauth_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("copilot".into()))?;

    let resp = http
        .get(COPILOT_USER_URL)
        .header("User-Agent", "quotoai/0.1")
        .bearer_auth(token)
        .send()
        .await?;

    if resp.status().as_u16() == 401 {
        return Err(AppError::AuthExpired("copilot".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "github/copilot_internal/user".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let (bars, iso, label) = parse_copilot_quota(&body);
    Ok((bars, iso, label, None))
}

/// The service already reports remaining percentages. Missing windows are omitted.
pub fn parse_copilot_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let snapshots = &body["quota_snapshots"];
    let reset_date = body["quota_reset_date"].as_str().map(ToOwned::to_owned);
    let bars = [
        ("premium_interactions", "premiumRequests"),
        ("chat", "chatCompletions"),
    ]
    .into_iter()
    .filter_map(|(window, label)| {
        let remaining = snapshots[window]["percent_remaining"].as_f64()?;
        Some(QuotaBar {
            label_key: label.into(),
            remaining_pct: remaining.round().clamp(0.0, 100.0) as u8,
            reset_time_iso: reset_date.clone(),
        })
    })
    .collect();
    (bars, reset_date.clone(), reset_date.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_copilot_quota_snapshots() {
        let body = serde_json::json!({
            "quota_reset_date": "2027-01-01",
            "quota_snapshots": {
                "premium_interactions": { "percent_remaining": 74.2 },
                "chat": { "percent_remaining": 100.0 }
            }
        });
        let (bars, iso, label) = parse_copilot_quota(&body);
        assert_eq!(bars[0].remaining_pct, 74);
        assert_eq!(bars[1].remaining_pct, 100);
        assert_eq!(bars[1].reset_time_iso.as_deref(), Some("2027-01-01"));
        assert_eq!(iso.as_deref(), Some("2027-01-01"));
        assert_eq!(label, "2027-01-01");
    }
}
