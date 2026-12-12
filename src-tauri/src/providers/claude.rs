use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::{SwitchBackup, format_reset_timestamp};

const CLAUDE_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";

pub fn credentials_path() -> Result<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Invalid("Unable to resolve home directory".into()))?;
    Ok(home.join(".claude").join(".credentials.json"))
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let path = credentials_path()?;
    if !path.exists() {
        return Err(AppError::NotFound(format!(
            "Claude Code credentials not found at {}",
            path.display()
        )));
    }
    let raw = fs::read_to_string(&path)?;
    let credential: Value = serde_json::from_str(&raw)?;
    account_from_credential(&credential, true)
}

pub fn account_from_credential(credential: &Value, is_current: bool) -> Result<(AccountRecord, Value)> {
    let oauth = &credential["claudeAiOauth"];
    let _token = oauth["accessToken"]
        .as_str()
        .ok_or_else(|| AppError::Invalid("Missing claudeAiOauth.accessToken".into()))?;
    let email = credential["email"]
        .as_str()
        .or_else(|| oauth["email"].as_str())
        .unwrap_or("claude@example.com")
        .to_owned();
    let sub_type = oauth["subscriptionType"].as_str().unwrap_or("Pro");

    let id = format!(
        "claude-{}",
        email
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
    );

    let account = AccountRecord {
        id,
        provider: ProviderKind::Claude,
        name: email.split('@').next().unwrap_or("Claude Code").to_owned(),
        email,
        plan: sub_type.to_owned(),
        billing: BillingInfo {
            currency: CurrencyCode::USD,
            custom_currency_symbol: None,
            amount: 20.0,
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
                label_key: "window5h".into(),
                remaining_pct: 100,
            },
            QuotaBar {
                label_key: "windowWeekly".into(),
                remaining_pct: 100,
            },
        ],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        last_error: None,
    };
    Ok((account, credential.clone()))
}

pub async fn fetch_quota(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<(Vec<QuotaBar>, Option<String>, String, Option<Value>)> {
    let access_token = secret["claudeAiOauth"]["accessToken"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("claude".into()))?;

    let resp = http
        .get(CLAUDE_USAGE_URL)
        .bearer_auth(access_token)
        .header("anthropic-beta", "oauth-2025-04-20")
        .send()
        .await?;

    if resp.status().as_u16() == 401 {
        return Err(AppError::AuthExpired("claude".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "claude/oauth/usage".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let (bars, iso, label) = parse_claude_usage(&body);
    Ok((bars, iso, label, None))
}

pub fn parse_claude_usage(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let used_5h = body["five_hour"]["utilization"].as_f64().unwrap_or(0.0);
    let used_wk = body["seven_day"]["utilization"].as_f64().unwrap_or(0.0);

    let rem_5h = 100u8.saturating_sub(used_5h.round().clamp(0.0, 100.0) as u8);
    let rem_wk = 100u8.saturating_sub(used_wk.round().clamp(0.0, 100.0) as u8);

    let reset_iso = body["five_hour"]["resets_at"]
        .as_str()
        .or_else(|| body["seven_day"]["resets_at"].as_str())
        .map(ToOwned::to_owned);

    let label = reset_iso
        .as_deref()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| {
            dt.with_timezone(&chrono::Local)
                .format("%m-%d %H:%M")
                .to_string()
        })
        .unwrap_or_else(|| format_reset_timestamp(None).1);

    (
        vec![
            QuotaBar {
                label_key: "window5h".into(),
                remaining_pct: rem_5h,
            },
            QuotaBar {
                label_key: "windowWeekly".into(),
                remaining_pct: rem_wk,
            },
        ],
        reset_iso,
        label,
    )
}

pub fn apply_switch(secret: &Value) -> Result<SwitchBackup> {
    let target = credentials_path()?;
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
    let target = credentials_path()?;
    if !target.exists() {
        return Ok(false);
    }
    let disk: Value = serde_json::from_str(&fs::read_to_string(target)?)?;
    Ok(disk["claudeAiOauth"]["accessToken"] == secret["claudeAiOauth"]["accessToken"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_usage_windows() {
        let body = serde_json::json!({
            "five_hour": { "utilization": 38.0, "resets_at": "2026-12-12T07:10:00Z" },
            "seven_day": { "utilization": 22.0, "resets_at": "2026-12-18T00:00:00Z" }
        });
        let (bars, iso, _) = parse_claude_usage(&body);
        assert_eq!(bars[0].remaining_pct, 62);
        assert_eq!(bars[1].remaining_pct, 78);
        assert!(iso.is_some());
    }
}
