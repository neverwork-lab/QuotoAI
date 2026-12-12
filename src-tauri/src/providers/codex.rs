use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::{SwitchBackup, decode_jwt_claims, format_reset_timestamp};

pub const CODEX_OAUTH_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const WHAM_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const OPENAI_TOKEN_URL: &str = "https://auth.openai.com/oauth/token";

pub fn auth_json_path() -> Result<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Invalid("Unable to resolve home directory".into()))?;
    Ok(home.join(".codex").join("auth.json"))
}

pub fn build_oauth_authorize_url(redirect_uri: &str, state: &str, challenge: &str) -> String {
    format!(
        "https://auth.openai.com/oauth/authorize?response_type=code&client_id={}&redirect_uri={}&scope=openid%20profile%20email%20offline_access&code_challenge={}&code_challenge_method=S256&state={}&id_token_add_organizations=true&codex_cli_simplified_flow=true",
        CODEX_OAUTH_CLIENT_ID,
        urlencoding_encode(redirect_uri),
        challenge,
        state
    )
}

fn urlencoding_encode(input: &str) -> String {
    url::form_urlencoded::byte_serialize(input.as_bytes()).collect()
}

pub async fn exchange_code(
    http: &reqwest::Client,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<(AccountRecord, Value)> {
    let resp = http
        .post(OPENAI_TOKEN_URL)
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", CODEX_OAUTH_CLIENT_ID),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("code_verifier", code_verifier),
        ])
        .send()
        .await?;

    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "codex/oauth/token".into(),
            status: resp.status().as_u16(),
        });
    }

    let tokens: Value = resp.json().await?;
    let credential = serde_json::json!({
        "tokens": tokens,
        "last_refresh": chrono::Utc::now().to_rfc3339(),
    });
    account_from_credential(&credential, false)
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let path = auth_json_path()?;
    if !path.exists() {
        return Err(AppError::NotFound(format!(
            "Codex auth.json not found at {}",
            path.display()
        )));
    }
    let raw = fs::read_to_string(&path)?;
    let credential: Value = serde_json::from_str(&raw)?;
    account_from_credential(&credential, true)
}

pub fn account_from_credential(credential: &Value, is_current: bool) -> Result<(AccountRecord, Value)> {
    let id_token = credential["tokens"]["id_token"]
        .as_str()
        .ok_or_else(|| AppError::Invalid("Missing tokens.id_token in Codex credential".into()))?;
    let claims = decode_jwt_claims(id_token)?;
    let email = claims["email"].as_str().unwrap_or("codex@example.com").to_owned();
    let plan_raw = claims["https://api.openai.com/auth"]["chatgpt_plan_type"]
        .as_str()
        .unwrap_or("plus");
    let plan = capitalize_plan(plan_raw);
    let subject = claims["https://api.openai.com/auth"]["chatgpt_user_id"]
        .as_str()
        .or_else(|| claims["sub"].as_str())
        .unwrap_or(&email);
    let org_id = credential["tokens"]["account_id"]
        .as_str()
        .unwrap_or("default");

    let is_free = plan.eq_ignore_ascii_case("free");
    let id = format!("codex-{}-{}", sanitize_id(subject), sanitize_id(org_id));
    let account = AccountRecord {
        id,
        provider: ProviderKind::Codex,
        name: email.split('@').next().unwrap_or("Codex").to_owned(),
        email,
        plan,
        billing: BillingInfo {
            currency: if is_free {
                CurrencyCode::NONE
            } else {
                CurrencyCode::USD
            },
            custom_currency_symbol: None,
            amount: if is_free { 0.0 } else { 20.0 },
            cycle: BillingCycle::Monthly,
            custom_cycle_label: None,
        },
        renewal_date: String::new(),
        is_current,
        bars: vec![QuotaBar {
            label_key: "windowPrimary".into(),
            remaining_pct: 100,
        }],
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
    let mut updated_secret: Option<Value> = None;
    let access_token = secret["tokens"]["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("codex".into()))?;

    let mut req = http.get(WHAM_USAGE_URL).bearer_auth(access_token);
    if let Some(account_id) = secret["tokens"]["account_id"].as_str() {
        req = req.header("ChatGPT-Account-Id", account_id);
    }

    let resp = req.send().await?;
    if resp.status().as_u16() == 401 {
        // Attempt token refresh if refresh_token is present
        if let Some(refresh_token) = secret["tokens"]["refresh_token"].as_str() {
            if let Ok(new_secret) = refresh_access_token(http, secret, refresh_token).await {
                let new_access = new_secret["tokens"]["access_token"]
                    .as_str()
                    .ok_or_else(|| AppError::AuthExpired("codex".into()))?;
                let retry = http.get(WHAM_USAGE_URL).bearer_auth(new_access).send().await?;
                if retry.status().is_success() {
                    let body: Value = retry.json().await?;
                    updated_secret = Some(new_secret);
                    let (bars, iso, label) = parse_wham_usage(&body);
                    return Ok((bars, iso, label, updated_secret));
                }
            }
        }
        return Err(AppError::AuthExpired("codex".into()));
    }

    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "codex/wham/usage".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let (bars, iso, label) = parse_wham_usage(&body);
    Ok((bars, iso, label, updated_secret))
}

async fn refresh_access_token(
    http: &reqwest::Client,
    existing: &Value,
    refresh_token: &str,
) -> Result<Value> {
    let resp = http
        .post(OPENAI_TOKEN_URL)
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", CODEX_OAUTH_CLIENT_ID),
            ("refresh_token", refresh_token),
        ])
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(AppError::AuthExpired("codex".into()));
    }
    let refreshed: Value = resp.json().await?;
    let mut merged = existing.clone();
    if let Some(obj) = merged["tokens"].as_object_mut() {
        if let Some(at) = refreshed["access_token"].as_str() {
            obj.insert("access_token".into(), Value::String(at.into()));
        }
        if let Some(rt) = refreshed["refresh_token"].as_str() {
            obj.insert("refresh_token".into(), Value::String(rt.into()));
        }
        if let Some(it) = refreshed["id_token"].as_str() {
            obj.insert("id_token".into(), Value::String(it.into()));
        }
    }
    Ok(merged)
}

pub fn parse_wham_usage(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let primary = &body["rate_limit"]["primary_window"];
    let secondary = &body["rate_limit"]["secondary_window"];

    let mut bars = Vec::new();
    let has_secondary = secondary.is_object();

    if primary.is_object() {
        let used = primary["used_percent"].as_u64().unwrap_or(0).min(100) as u8;
        let label_key = if !has_secondary {
            "windowPrimary"
        } else if let Some(secs) = primary["limit_window_seconds"].as_u64() {
            if secs <= 21_600 {
                "window5h"
            } else if secs >= 500_000 {
                "windowWeekly"
            } else {
                "windowPrimary"
            }
        } else {
            "window5h"
        };
        bars.push(QuotaBar {
            label_key: label_key.into(),
            remaining_pct: 100u8.saturating_sub(used),
        });
    }

    if has_secondary {
        let used = secondary["used_percent"].as_u64().unwrap_or(0).min(100) as u8;
        bars.push(QuotaBar {
            label_key: "windowWeekly".into(),
            remaining_pct: 100u8.saturating_sub(used),
        });
    }

    let reset_ts = primary["reset_at"]
        .as_i64()
        .or_else(|| secondary["reset_at"].as_i64());
    let (iso, label) = format_reset_timestamp(reset_ts);

    (bars, iso, label)
}

pub fn apply_switch(secret: &Value) -> Result<SwitchBackup> {
    let target = auth_json_path()?;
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
    let target = auth_json_path()?;
    if !target.exists() {
        return Ok(false);
    }
    let disk: Value = serde_json::from_str(&fs::read_to_string(target)?)?;
    Ok(disk["tokens"]["access_token"] == secret["tokens"]["access_token"])
}

fn capitalize_plan(raw: &str) -> String {
    let mut chars = raw.chars();
    match chars.next() {
        None => "Plus".into(),
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

fn sanitize_id(input: &str) -> String {
    input
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wham_usage_response() {
        let body = serde_json::json!({
            "rate_limit": {
                "primary_window": { "used_percent": 100, "reset_at": 1797050000 },
                "secondary_window": { "used_percent": 64, "reset_at": 1797400000 }
            }
        });
        let (bars, iso, label) = parse_wham_usage(&body);
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].remaining_pct, 0);
        assert_eq!(bars[1].remaining_pct, 36);
        assert!(iso.is_some());
        assert!(!label.is_empty());
    }

    #[test]
    fn parses_free_account_single_window_without_fabricating_weekly() {
        let body = serde_json::json!({
            "rate_limit": {
                "primary_window": { "used_percent": 30, "reset_at": 1797050000 },
                "secondary_window": null
            }
        });
        let (bars, _, _) = parse_wham_usage(&body);
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].label_key, "windowPrimary");
        assert_eq!(bars[0].remaining_pct, 70);
    }
}
