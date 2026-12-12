use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::{SwitchBackup, decode_jwt_claims};

const KEYRING_SERVICE: &str = "Antigravity";
const KEYRING_USER: &str = "oauth_token";
const KEYRING_PREFIX: &str = "go-keyring-base64:";
const CLOUDCODE_QUOTA_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";

pub fn encode_keyring_value(bundle: &Value) -> Result<String> {
    let json = serde_json::to_string(bundle)?;
    if cfg!(target_os = "macos") {
        Ok(format!("{KEYRING_PREFIX}{}", STANDARD.encode(json)))
    } else {
        Ok(json)
    }
}

pub fn decode_keyring_value(raw: &str) -> Result<Value> {
    let trimmed = raw.trim();
    if let Some(encoded) = trimmed.strip_prefix(KEYRING_PREFIX) {
        let bytes = STANDARD
            .decode(encoded)
            .map_err(|e| AppError::Invalid(format!("Invalid base64 keyring value: {e}")))?;
        Ok(serde_json::from_slice(&bytes)?)
    } else {
        Ok(serde_json::from_str(trimmed)?)
    }
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| AppError::Invalid(format!("Keyring init failed: {e}")))?;
    let raw = entry
        .get_password()
        .map_err(|_| AppError::NotFound("No active Antigravity OAuth session found in OS keyring".into()))?;
    let bundle = decode_keyring_value(&raw)?;
    account_from_bundle(&bundle, true)
}

pub fn account_from_bundle(bundle: &Value, is_current: bool) -> Result<(AccountRecord, Value)> {
    let mut email = "antigravity@gmail.com".to_owned();
    if let Some(id_token) = bundle["id_token"].as_str() {
        if let Ok(claims) = decode_jwt_claims(id_token) {
            if let Some(e) = claims["email"].as_str() {
                email = e.to_owned();
            }
        }
    }

    let id = format!(
        "antigravity-{}",
        email
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
    );

    let account = AccountRecord {
        id,
        provider: ProviderKind::Antigravity,
        name: email.split('@').next().unwrap_or("Antigravity").to_owned(),
        email,
        plan: "AI Plus".into(),
        billing: BillingInfo {
            currency: CurrencyCode::USD,
            custom_currency_symbol: None,
            amount: 19.99,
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
                label_key: "geminiPro".into(),
                remaining_pct: 100,
            },
            QuotaBar {
                label_key: "geminiFlash".into(),
                remaining_pct: 100,
            },
        ],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        last_error: None,
    };

    Ok((account, bundle.clone()))
}

pub async fn fetch_quota(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<(Vec<QuotaBar>, Option<String>, String, Option<Value>)> {
    let access_token = secret["token"]["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("antigravity".into()))?;

    let resp = http
        .post(CLOUDCODE_QUOTA_URL)
        .header("User-Agent", "antigravity/1.0")
        .bearer_auth(access_token)
        .json(&serde_json::json!({}))
        .send()
        .await?;

    if resp.status().as_u16() == 401 {
        return Err(AppError::AuthExpired("antigravity".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "antigravity/retrieveUserQuotaSummary".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let (bars, iso, label) = parse_cloudcode_quota(&body);
    Ok((bars, iso, label, None))
}

pub fn parse_cloudcode_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let groups = body["groups"].as_array().cloned().unwrap_or_default();
    let mut pro_pct: u8 = 100;
    let mut flash_pct: u8 = 100;
    let mut reset_iso: Option<String> = None;

    for g in &groups {
        let name = g["displayName"].as_str().unwrap_or("").to_lowercase();
        if let Some(buckets) = g["buckets"].as_array() {
            if let Some(first) = buckets.first() {
                let frac = first["remainingFraction"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0);
                let pct = (frac * 100.0).round() as u8;
                if name.contains("pro") {
                    pro_pct = pct;
                } else if name.contains("flash") {
                    flash_pct = pct;
                }
                if reset_iso.is_none() {
                    reset_iso = first["resetTime"].as_str().map(ToOwned::to_owned);
                }
            }
        }
    }

    let label = reset_iso
        .as_deref()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| {
            dt.with_timezone(&chrono::Local)
                .format("%m-%d %H:%M")
                .to_string()
        })
        .unwrap_or_default();

    (
        vec![
            QuotaBar {
                label_key: "geminiPro".into(),
                remaining_pct: pro_pct,
            },
            QuotaBar {
                label_key: "geminiFlash".into(),
                remaining_pct: flash_pct,
            },
        ],
        reset_iso,
        label,
    )
}

pub fn apply_switch(secret: &Value) -> Result<SwitchBackup> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| AppError::Invalid(format!("Keyring init failed: {e}")))?;
    let previous_keyring = entry.get_password().ok();
    let encoded = encode_keyring_value(secret)?;
    entry
        .set_password(&encoded)
        .map_err(|e| AppError::Invalid(format!("Failed to write Antigravity keyring: {e}")))?;

    Ok(SwitchBackup::KeyringAndFile {
        service: KEYRING_SERVICE.into(),
        user: KEYRING_USER.into(),
        previous_keyring,
        fallback_path: None,
        previous_file_bytes: None,
    })
}

pub fn verify_switch(secret: &Value) -> Result<bool> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| AppError::Invalid(format!("Keyring init failed: {e}")))?;
    let Ok(raw) = entry.get_password() else {
        return Ok(false);
    };
    let disk = decode_keyring_value(&raw)?;
    Ok(disk["token"]["access_token"] == secret["token"]["access_token"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_keyring_value_and_parses_cloudcode_quota() {
        let bundle = serde_json::json!({
            "token": { "access_token": "ya29.abc", "refresh_token": "1//xyz" },
            "auth_method": "consumer"
        });
        let encoded = encode_keyring_value(&bundle).unwrap();
        let decoded = decode_keyring_value(&encoded).unwrap();
        assert_eq!(decoded["token"]["access_token"], "ya29.abc");

        let quota_json = serde_json::json!({
            "groups": [
                {
                    "displayName": "Gemini Pro",
                    "buckets": [{ "window": "5h", "remainingFraction": 0.0, "resetTime": "2026-12-12T05:00:00Z" }]
                },
                {
                    "displayName": "Gemini Flash",
                    "buckets": [{ "window": "5h", "remainingFraction": 0.45, "resetTime": "2026-12-12T05:00:00Z" }]
                }
            ]
        });
        let (bars, iso, _) = parse_cloudcode_quota(&quota_json);
        assert_eq!(bars[0].remaining_pct, 0);
        assert_eq!(bars[1].remaining_pct, 45);
        assert!(iso.is_some());
    }
}
