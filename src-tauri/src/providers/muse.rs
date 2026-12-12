use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::SwitchBackup;

const MUSE_USAGE_URL: &str = "https://api.muse.ai/v1/usage";

pub fn credentials_path() -> Result<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Invalid("Unable to resolve home directory".into()))?;
    Ok(home.join(".muse").join("credentials.json"))
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let path = credentials_path()?;
    if !path.exists() {
        return Err(AppError::NotFound(format!(
            "Meta Muse credentials not found at {}",
            path.display()
        )));
    }
    let raw = fs::read_to_string(&path)?;
    let cred: Value = serde_json::from_str(&raw)?;
    account_from_credential(&cred, true)
}

pub fn account_from_credential(cred: &Value, is_current: bool) -> Result<(AccountRecord, Value)> {
    let _token = cred["access_token"]
        .as_str()
        .ok_or_else(|| AppError::Invalid("Missing access_token in Muse credentials".into()))?;
    let email = cred["email"].as_str().unwrap_or("muse@example.com").to_owned();
    let plan = cred["plan"].as_str().unwrap_or("Power").to_owned();

    let id = format!(
        "muse-{}",
        email
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
    );

    let account = AccountRecord {
        id,
        provider: ProviderKind::Muse,
        name: email.split('@').next().unwrap_or("Muse").to_owned(),
        email,
        plan,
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
                label_key: "weeklyTokens".into(),
                remaining_pct: 100,
            },
        ],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        last_error: None,
    };

    Ok((account, cred.clone()))
}

pub async fn fetch_quota(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<(Vec<QuotaBar>, Option<String>, String, Option<Value>)> {
    let token = secret["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("muse".into()))?;

    let resp = http.get(MUSE_USAGE_URL).bearer_auth(token).send().await?;
    if resp.status().as_u16() == 401 {
        return Err(AppError::AuthExpired("muse".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "muse/v1/usage".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let (bars, iso, label) = parse_muse_usage(&body);
    Ok((bars, iso, label, None))
}

pub fn parse_muse_usage(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let rem_5h = body["rolling_5h_remaining_pct"]
        .as_u64()
        .unwrap_or(100)
        .min(100) as u8;
    let rem_wk = body["weekly_tokens_remaining_pct"]
        .as_u64()
        .unwrap_or(100)
        .min(100) as u8;
    let reset_iso = body["reset_at"].as_str().map(ToOwned::to_owned);
    (
        vec![
            QuotaBar {
                label_key: "window5h".into(),
                remaining_pct: rem_5h,
            },
            QuotaBar {
                label_key: "weeklyTokens".into(),
                remaining_pct: rem_wk,
            },
        ],
        reset_iso.clone(),
        reset_iso.unwrap_or_default(),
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
    Ok(disk["access_token"] == secret["access_token"])
}
