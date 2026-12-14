//! Antigravity local session import and quota summaries grouped by model family.

pub(crate) mod browser;

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;

use crate::domain::{
    AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar,
};
use crate::error::{AppError, Result};
use crate::providers::{QuotaRefresh, decode_jwt_claims};

const KEYRING_SERVICE: &str = "gemini";
const KEYRING_USER: &str = "antigravity";
const KEYRING_PREFIX: &str = "go-keyring-base64:";
const CLOUDCODE_QUOTA_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const CLOUDCODE_PLAN_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
/// Fallback when the installed Antigravity version cannot be read.
/// The Cloud Code backend silently drops the Gemini quota group for stale client versions,
/// so the User-Agent must carry the real installed version (same approach as OrbitSwitch, MIT).
const FALLBACK_HUB_VERSION: &str = "44.9.1";

fn installed_version() -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(local) = dirs::data_local_dir() {
        candidates.push(
            local
                .join("Programs")
                .join("antigravity")
                .join("resources")
                .join("app.asar"),
        );
        candidates.push(
            local
                .join("Programs")
                .join("Antigravity")
                .join("resources")
                .join("app.asar"),
        );
        candidates.push(local.join("Programs").join("antigravity").join("version"));
    }
    candidates.push(PathBuf::from(
        "/Applications/Antigravity.app/Contents/Resources/app.asar",
    ));
    candidates.push(PathBuf::from(
        "/Applications/Antigravity.app/Contents/Resources/version",
    ));
    candidates.push(PathBuf::from("/opt/Antigravity/version"));
    candidates.push(PathBuf::from("/usr/share/antigravity/version"));
    candidates
        .into_iter()
        .filter_map(|p| {
            if p.extension().is_some_and(|extension| extension == "asar") {
                version_from_asar(&p)
            } else {
                fs::read_to_string(p).ok()
            }
        })
        .map(|s| s.trim().to_owned())
        .find(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || c == '.'))
}

fn version_from_asar(path: &std::path::Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut prefix = [0u8; 16];
    file.read_exact(&mut prefix).ok()?;
    let word = |i| u32::from_le_bytes(prefix[i..i + 4].try_into().unwrap());
    let header_size = word(4);
    let json_size = word(12);
    if word(0) != 4
        || !(8..=4 * 1024 * 1024).contains(&header_size)
        || word(8) != header_size - 4
        || json_size == 0
        || json_size > header_size - 8
    {
        return None;
    }
    let mut header = vec![0; json_size as usize];
    file.read_exact(&mut header).ok()?;
    let header: Value = serde_json::from_slice(&header).ok()?;
    let entry = &header["files"]["package.json"];
    let size = entry["size"].as_u64()?;
    if size == 0 || size > 64 * 1024 {
        return None;
    }
    let offset = entry["offset"]
        .as_str()?
        .parse::<u64>()
        .ok()?
        .checked_add(8 + u64::from(header_size))?;
    if offset.checked_add(size)? > file.seek(SeekFrom::End(0)).ok()? {
        return None;
    }
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut package = vec![0; size as usize];
    file.read_exact(&mut package).ok()?;
    let package: Value = serde_json::from_slice(&package).ok()?;
    let version = package["version"].as_str()?;
    (version.starts_with(|c: char| c.is_ascii_digit())
        && version
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'+')))
    .then(|| version.to_owned())
}

fn cloudcode_ua() -> String {
    format!(
        "QuotoAI/0.1.0 (antigravity/hub/{})",
        installed_version().unwrap_or_else(|| FALLBACK_HUB_VERSION.into())
    )
}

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

/// Accepts both wrapped and plain JSON values so older local sessions can be read.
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
    // Discovery can return a provisional identity. The account workflow can
    // resolve it once it has an HTTP client.
    let mut email = bundle["id_token_email"]
        .as_str()
        .filter(|e| e.contains('@'))
        .unwrap_or("antigravity@gmail.com")
        .to_owned();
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
                reset_time_iso: None,
            },
            QuotaBar {
                label_key: "geminiFlash".into(),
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

    Ok((account, bundle.clone()))
}

/// Resolves the real Google account email & display name via `/oauth2/v3/userinfo` when the
/// keyring bundle omits `id_token` and `id_token_email` (e.g. newer Antigravity builds).
pub async fn resolve_userinfo(http: &reqwest::Client, acc: &mut AccountRecord, secret: &mut Value) {
    if acc.email != "antigravity@gmail.com" && acc.name != "antigravity" {
        return;
    }
    let Some(access_token) = secret["token"]["access_token"].as_str() else {
        return;
    };
    let Ok(resp) = http
        .get("https://www.googleapis.com/oauth2/v3/userinfo")
        .bearer_auth(access_token)
        .send()
        .await
    else {
        return;
    };
    if !resp.status().is_success() {
        return;
    }
    let Ok(info) = resp.json::<Value>().await else {
        return;
    };
    if let Some(email) = info["email"].as_str().filter(|e| e.contains('@')) {
        acc.email = email.to_owned();
        acc.name = email.split('@').next().unwrap_or("Antigravity").to_owned();
        acc.id = format!(
            "antigravity-{}",
            email
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(16)
                .collect::<String>()
        );
        if let Some(obj) = secret.as_object_mut() {
            obj.insert("id_token_email".into(), Value::String(email.to_owned()));
        }
    }
}

/// Returns the live Antigravity refresh_token from OS keyring / fallback file for offline matching.
pub fn live_refresh_token() -> Option<String> {
    let raw = read_live_raw().ok()?;
    let bundle = decode_keyring_value(&raw).ok()?;
    bundle["token"]["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub async fn fetch_quota(http: &reqwest::Client, secret: &mut Value) -> Result<QuotaRefresh> {
    if let Some(updated) = browser::refresh_if_needed(http, secret).await? {
        *secret = updated;
    }
    let user_agent = cloudcode_ua();
    let access_token = secret["token"]["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("antigravity".into()))?;

    let resp = http
        .post(CLOUDCODE_QUOTA_URL)
        .header("User-Agent", &user_agent)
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
    let updated_plan = fetch_plan(http, access_token, &user_agent).await;

    Ok(QuotaRefresh {
        bars,
        reset_time_iso,
        reset_time_label,
        updated_secret: None,
        updated_plan,
        // Google One / Antigravity plan APIs do not expose a stable renewal date.
        updated_renewal_date: None,
    })
}

pub async fn fetch_membership(http: &reqwest::Client, secret: &Value) -> Option<String> {
    let access_token = secret["token"]["access_token"].as_str()?;
    fetch_plan(http, access_token, &cloudcode_ua()).await
}

async fn fetch_plan(
    http: &reqwest::Client,
    access_token: &str,
    user_agent: &str,
) -> Option<String> {
    let resp = http
        .post(CLOUDCODE_PLAN_URL)
        .header("User-Agent", user_agent)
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
    if id.contains("ultra") {
        Some("AI Ultra".into())
    } else if id.contains("plus") {
        Some("AI Plus".into())
    } else if id.contains("pro") {
        Some("AI Pro".into())
    } else {
        Some("Free".into())
    }
}

pub fn parse_cloudcode_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let groups = body["groups"].as_array().cloned().unwrap_or_default();
    let mut bars = Vec::new();
    let mut short_reset = None;
    let mut weekly_reset = None;

    for g in &groups {
        let raw_name = g["displayName"].as_str().unwrap_or("").trim();
        let lower = raw_name.to_ascii_lowercase();
        let (key5h, key_weekly) = if lower == "gemini models" {
            ("agGemini5h".to_owned(), "agGeminiWeekly".to_owned())
        } else if lower == "claude and gpt models" {
            ("agClaude5h".to_owned(), "agClaudeWeekly".to_owned())
        } else {
            (format!("{raw_name} 5h"), format!("{raw_name} weekly"))
        };

        let Some(buckets) = g["buckets"].as_array() else {
            continue;
        };
        // 5-hour window first, then weekly; unknown windows are skipped.
        for (window, key) in [("5h", key5h), ("weekly", key_weekly)] {
            if let Some(bucket) = buckets
                .iter()
                .find(|b| b["window"].as_str() == Some(window))
            {
                // proto3 JSON omits zero values, so a missing fraction means exhausted.
                let frac = bucket["remainingFraction"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .clamp(0.0, 1.0);
                let reset_time = bucket["resetTime"].as_str().and_then(|iso| {
                    chrono::DateTime::parse_from_rfc3339(iso)
                        .ok()
                        .map(|time| (iso, time))
                });
                bars.push(QuotaBar {
                    label_key: key,
                    remaining_pct: (frac * 100.0).round() as u8,
                    reset_time_iso: reset_time.as_ref().map(|(iso, _)| (*iso).to_owned()),
                });
                let reset = if window == "5h" {
                    &mut short_reset
                } else {
                    &mut weekly_reset
                };
                if reset.is_none() {
                    *reset = reset_time;
                }
            }
        }
    }

    // Preserve the account summary timestamp for compatibility with older clients.
    let Some((iso, time)) = short_reset.or(weekly_reset) else {
        return (bars, None, String::new());
    };
    let label = time
        .with_timezone(&chrono::Local)
        .format("%m-%d %H:%M")
        .to_string();
    (bars, Some(iso.to_owned()), label)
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
                    "displayName": "Gemini Models",
                    "buckets": [
                        { "window": "weekly", "remainingFraction": 0.00827215, "resetTime": "2026-12-15T05:00:00Z" },
                        { "window": "5h", "remainingFraction": 0.55549395, "resetTime": "2026-12-12T05:00:00Z" }
                    ]
                },
                {
                    "displayName": "Claude and GPT models",
                    "buckets": [
                        { "window": "weekly", "remainingFraction": 0.5 },
                        { "window": "5h" }
                    ]
                }
            ]
        });
        let (bars, iso, _) = parse_cloudcode_quota(&quota_json);
        assert_eq!(bars.len(), 4);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 56);
        assert_eq!(bars[1].label_key, "agGeminiWeekly");
        assert_eq!(bars[1].remaining_pct, 1);
        assert_eq!(
            bars[1].reset_time_iso.as_deref(),
            Some("2026-12-15T05:00:00Z")
        );
        assert_eq!(bars[2].label_key, "agClaude5h");
        assert_eq!(bars[2].remaining_pct, 0);
        assert!(bars[2].reset_time_iso.is_none());
        assert_eq!(bars[3].remaining_pct, 50);
        assert_eq!(iso.as_deref(), Some("2026-12-12T05:00:00Z"));
    }

    #[test]
    fn uses_weekly_reset_when_only_weekly_quota_is_reported() {
        let reset = "2026-12-19T12:30:00Z";
        let quota = serde_json::json!({
            "groups": [{
                "displayName": "Gemini Models",
                "buckets": [{ "window": "weekly", "remainingFraction": 0.32, "resetTime": reset }]
            }]
        });

        let (bars, iso, label) = parse_cloudcode_quota(&quota);
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].label_key, "agGeminiWeekly");
        assert_eq!(bars[0].remaining_pct, 32);
        assert_eq!(bars[0].reset_time_iso.as_deref(), Some(reset));
        assert_eq!(iso.as_deref(), Some(reset));
        assert!(!label.is_empty());
    }

    #[test]
    fn skips_invalid_short_window_reset() {
        let reset = "2026-12-19T12:30:00Z";
        let quota = serde_json::json!({
            "groups": [{
                "displayName": "Gemini Models",
                "buckets": [
                    { "window": "5h", "resetTime": "unavailable" },
                    { "window": "weekly", "resetTime": reset }
                ]
            }]
        });

        let (bars, iso, label) = parse_cloudcode_quota(&quota);
        assert!(bars[0].reset_time_iso.is_none());
        assert_eq!(iso.as_deref(), Some(reset));
        assert!(!label.is_empty());
    }
}
