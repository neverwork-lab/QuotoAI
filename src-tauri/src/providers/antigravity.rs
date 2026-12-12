use std::fs;
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::{QuotaRefresh, SwitchBackup, decode_jwt_claims};

const KEYRING_SERVICE: &str = "gemini";
const KEYRING_USER: &str = "antigravity";
const KEYRING_PREFIX: &str = "go-keyring-base64:";
const CLOUDCODE_QUOTA_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const CLOUDCODE_PLAN_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const CLOUDCODE_UA: &str = "QuotoAI/0.1.0 (antigravity/hub/1.0.0)";

fn keyring_entry() -> Result<keyring::Entry> {
    #[cfg(target_os = "windows")]
    {
        let target = format!("{KEYRING_SERVICE}:{KEYRING_USER}");
        keyring::Entry::new_with_target(&target, KEYRING_SERVICE, KEYRING_USER)
            .map_err(|e| AppError::Invalid(format!("Keyring init failed: {e}")))
    }
    #[cfg(not(target_os = "windows"))]
    {
        keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
            .map_err(|e| AppError::Invalid(format!("Keyring init failed: {e}")))
    }
}

fn fallback_token_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".gemini").join("jetski-standalone-oauth-token"))
}

fn read_live_raw() -> Result<String> {
    if let Ok(entry) = keyring_entry() {
        // go-keyring on Windows stores raw UTF-8 bytes in the credential blob
        if let Ok(bytes) = entry.get_secret() {
            if let Ok(s) = String::from_utf8(bytes) {
                if !s.trim().is_empty() {
                    return Ok(s);
                }
            }
        }
        if let Ok(s) = entry.get_password() {
            if !s.trim().is_empty() {
                return Ok(s);
            }
        }
    }
    if let Some(path) = fallback_token_path() {
        if let Ok(s) = fs::read_to_string(path) {
            if !s.trim().is_empty() {
                return Ok(s);
            }
        }
    }
    Err(AppError::NotFound(
        "No active Antigravity OAuth session found in OS keyring or ~/.gemini".into(),
    ))
}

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
    let raw = read_live_raw()?;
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
        plan: "Free".into(),
        billing: BillingInfo {
            currency: CurrencyCode::NONE,
            custom_currency_symbol: None,
            amount: 0.0,
            cycle: BillingCycle::Monthly,
            custom_cycle_label: None,
        },
        renewal_date: String::new(),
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
) -> Result<QuotaRefresh> {
    let access_token = secret["token"]["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("antigravity".into()))?;

    let resp = http
        .post(CLOUDCODE_QUOTA_URL)
        .header("User-Agent", CLOUDCODE_UA)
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
    let (bars, reset_time_iso, reset_time_label) = parse_cloudcode_quota(&body);

    // Best-effort plan lookup via loadCodeAssist
    let updated_plan = fetch_plan(http, access_token).await;

    Ok(QuotaRefresh {
        bars,
        reset_time_iso,
        reset_time_label,
        updated_secret: None,
        updated_plan,
    })
}

async fn fetch_plan(http: &reqwest::Client, access_token: &str) -> Option<String> {
    let resp = http
        .post(CLOUDCODE_PLAN_URL)
        .header("User-Agent", CLOUDCODE_UA)
        .bearer_auth(access_token)
        .json(&serde_json::json!({ "metadata": { "ideType": "ANTIGRAVITY" } }))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let tier = body
        .get("paidTier")
        .filter(|v| !v.is_null())
        .or_else(|| body.get("currentTier").filter(|v| !v.is_null()))?;
    let id = tier["id"].as_str().unwrap_or("").to_ascii_lowercase();
    let name = tier["name"].as_str().unwrap_or("").trim();
    if id.contains("ultra") {
        Some(if name.is_empty() { "AI Ultra".into() } else { name.to_owned() })
    } else if id.contains("plus") {
        Some(if name.is_empty() { "AI Plus".into() } else { name.to_owned() })
    } else if id.contains("pro") {
        Some(if name.is_empty() { "AI Pro".into() } else { name.to_owned() })
    } else {
        Some("Free".into())
    }
}

pub fn parse_cloudcode_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let groups = body["groups"].as_array().cloned().unwrap_or_default();
    let mut bars = Vec::new();
    let mut reset_iso: Option<String> = None;

    for g in &groups {
        let raw_name = g["displayName"].as_str().unwrap_or("").trim();
        let lower = raw_name.to_ascii_lowercase();
        let label_key = if lower == "gemini models" {
            "Gemini".to_owned()
        } else if lower == "claude and gpt models" {
            "Claude / GPT".to_owned()
        } else if lower.contains("pro") {
            "geminiPro".to_owned()
        } else if lower.contains("flash") {
            "geminiFlash".to_owned()
        } else if !raw_name.is_empty() {
            raw_name.to_owned()
        } else {
            "windowPrimary".to_owned()
        };

        if let Some(buckets) = g["buckets"].as_array() {
            // Prefer 5h window first, otherwise first bucket
            let chosen = buckets
                .iter()
                .find(|b| b["window"].as_str() == Some("5h"))
                .or_else(|| buckets.first());
            if let Some(bucket) = chosen {
                let frac = bucket["remainingFraction"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .clamp(0.0, 1.0);
                let pct = (frac * 100.0).round() as u8;
                bars.push(QuotaBar {
                    label_key,
                    remaining_pct: pct,
                });
                if reset_iso.is_none() {
                    reset_iso = bucket["resetTime"].as_str().map(ToOwned::to_owned);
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

    (bars, reset_iso, label)
}

pub fn apply_switch(secret: &Value) -> Result<SwitchBackup> {
    let entry = keyring_entry()?;
    let previous_keyring = read_live_raw().ok();
    let encoded = encode_keyring_value(secret)?;

    #[cfg(target_os = "windows")]
    entry
        .set_secret(encoded.as_bytes())
        .map_err(|e| AppError::Invalid(format!("Failed to write Antigravity keyring: {e}")))?;
    #[cfg(not(target_os = "windows"))]
    entry
        .set_password(&encoded)
        .map_err(|e| AppError::Invalid(format!("Failed to write Antigravity keyring: {e}")))?;

    let fallback_path = fallback_token_path();
    let previous_file_bytes = fallback_path
        .as_ref()
        .and_then(|p| fs::read(p).ok());
    if let Some(path) = &fallback_path {
        if let Ok(json) = serde_json::to_string(secret) {
            let _ = crate::vault::atomic_write(path, json.as_bytes());
        }
    }

    Ok(SwitchBackup::KeyringAndFile {
        service: KEYRING_SERVICE.into(),
        user: KEYRING_USER.into(),
        previous_keyring,
        fallback_path,
        previous_file_bytes,
    })
}

pub fn verify_switch(secret: &Value) -> Result<bool> {
    let Ok(raw) = read_live_raw() else {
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
