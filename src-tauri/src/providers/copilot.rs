use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::SwitchBackup;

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

pub async fn start_device_flow(http: &reqwest::Client) -> Result<(String, String, String, u64)> {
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
    let interval = body["interval"].as_u64().unwrap_or(5);
    Ok((device_code, user_code, verification_uri, interval))
}

pub async fn poll_device_token(
    http: &reqwest::Client,
    device_code: &str,
) -> Result<Option<String>> {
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
        return Ok(Some(token.to_owned()));
    }
    match body["error"].as_str() {
        Some("authorization_pending") | Some("slow_down") => Ok(None),
        Some(err) => Err(AppError::OAuth(format!("GitHub device flow error: {err}"))),
        None => Ok(None),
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

pub fn build_account(username: &str, oauth_token: &str, is_current: bool) -> (AccountRecord, Value) {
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
            },
            QuotaBar {
                label_key: "chatCompletions".into(),
                remaining_pct: 100,
            },
        ],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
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
        .header("User-Agent", "ai-accounts-manager/0.1")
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

pub fn parse_copilot_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let snapshots = &body["quota_snapshots"];
    let premium = &snapshots["premium_interactions"];
    let chat = &snapshots["chat"];

    let rem_premium = premium["percent_remaining"]
        .as_f64()
        .unwrap_or(100.0)
        .round()
        .clamp(0.0, 100.0) as u8;
    let rem_chat = chat["percent_remaining"]
        .as_f64()
        .unwrap_or(100.0)
        .round()
        .clamp(0.0, 100.0) as u8;

    let reset_date = body["quota_reset_date"]
        .as_str()
        .map(ToOwned::to_owned);

    (
        vec![
            QuotaBar {
                label_key: "premiumRequests".into(),
                remaining_pct: rem_premium,
            },
            QuotaBar {
                label_key: "chatCompletions".into(),
                remaining_pct: rem_chat,
            },
        ],
        reset_date.clone(),
        reset_date.unwrap_or_default(),
    )
}

pub fn apply_switch(secret: &Value) -> Result<SwitchBackup> {
    let target = hosts_json_path()?;
    let previous_bytes = if target.exists() {
        Some(fs::read(&target)?)
    } else {
        None
    };
    let bytes = serde_json::to_vec_pretty(secret)?;
    crate::vault::atomic_write(&target, &bytes)?;
    Ok(SwitchBackup::File {
        target,
        previous_bytes,
    })
}

pub fn verify_switch(secret: &Value) -> Result<bool> {
    let target = hosts_json_path()?;
    if !target.exists() {
        return Ok(false);
    }
    let disk: Value = serde_json::from_str(&fs::read_to_string(target)?)?;
    Ok(disk["github.com"]["oauth_token"] == secret["github.com"]["oauth_token"])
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
        assert_eq!(iso.as_deref(), Some("2027-01-01"));
        assert_eq!(label, "2027-01-01");
    }
}
