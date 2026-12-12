use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::{QuotaRefresh, SwitchBackup, decode_jwt_claims, format_reset_timestamp};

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
        .or_else(|| claims["https://api.openai.com/auth"]["chatgpt_account_id"].as_str())
        .unwrap_or("default");

    // Normalize stored credential to match Codex CLI's ~/.codex/auth.json schema
    let mut normalized = credential.clone();
    if let Some(root) = normalized.as_object_mut() {
        root.entry("auth_mode")
            .or_insert_with(|| Value::String("chatgpt".into()));
        root.entry("OPENAI_API_KEY").or_insert(Value::Null);
    }
    if let Some(tokens_obj) = normalized["tokens"].as_object_mut() {
        if !tokens_obj.contains_key("account_id") && org_id != "default" {
            tokens_obj.insert("account_id".into(), Value::String(org_id.to_owned()));
        }
    }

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
    Ok((account, normalized))
}

pub async fn fetch_quota(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<QuotaRefresh> {
    let access_token = secret["tokens"]["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("codex".into()))?;

    let mut req = http.get(WHAM_USAGE_URL).bearer_auth(access_token);
    if let Some(account_id) = secret["tokens"]["account_id"].as_str() {
        req = req.header("ChatGPT-Account-Id", account_id);
    }

    let resp = req.send().await?;
    if resp.status().as_u16() == 401 {
        if let Some(refresh_token) = secret["tokens"]["refresh_token"].as_str() {
            if let Ok(new_secret) = refresh_access_token(http, secret, refresh_token).await {
                let new_access = new_secret["tokens"]["access_token"]
                    .as_str()
                    .ok_or_else(|| AppError::AuthExpired("codex".into()))?;
                let mut retry_req = http.get(WHAM_USAGE_URL).bearer_auth(new_access);
                if let Some(account_id) = new_secret["tokens"]["account_id"].as_str() {
                    retry_req = retry_req.header("ChatGPT-Account-Id", account_id);
                }
                let retry = retry_req.send().await?;
                if retry.status().is_success() {
                    let body: Value = retry.json().await?;
                    let mut parsed = parse_wham_usage(&body);
                    parsed.updated_secret = Some(new_secret);
                    return Ok(parsed);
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
    Ok(parse_wham_usage(&body))
}

async fn refresh_access_token(
    http: &reqwest::Client,
    existing: &Value,
    refresh_token: &str,
) -> Result<Value> {
    let resp = http
        .post(OPENAI_TOKEN_URL)
        .json(&serde_json::json!({
            "grant_type": "refresh_token",
            "client_id": CODEX_OAUTH_CLIENT_ID,
            "refresh_token": refresh_token
        }))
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
    merged["last_refresh"] = Value::String(chrono::Utc::now().to_rfc3339());
    Ok(merged)
}

fn extract_reset_ts(win: &Value) -> Option<i64> {
    win["reset_at"]
        .as_i64()
        .or_else(|| win["resets_at"].as_i64())
        .or_else(|| {
            win["resets_at"]
                .as_str()
                .or_else(|| win["reset_at"].as_str())
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.timestamp())
        })
}

fn parse_window_bar(win: &Value, has_multiple: bool, default_key: &str) -> Option<QuotaBar> {
    let used = win["used_percent"].as_f64().filter(|n| n.is_finite())?;
    let remaining_pct = (100.0 - used).round().clamp(0.0, 100.0) as u8;
    let label_key = match win["limit_window_seconds"].as_u64().map(|s| s / 60) {
        Some(300) if has_multiple => "window5h".into(),
        Some(10080) if has_multiple => "windowWeekly".into(),
        Some(300) => "window5h".into(),
        Some(10080) => "windowWeekly".into(),
        _ if !has_multiple => "windowPrimary".into(),
        _ => default_key.into(),
    };
    Some(QuotaBar {
        label_key,
        remaining_pct,
    })
}

pub fn parse_wham_usage(body: &Value) -> QuotaRefresh {
    let rate_limit = &body["rate_limit"];
    let primary = &rate_limit["primary_window"];
    let secondary = &rate_limit["secondary_window"];

    let is_free_plan = body["plan_type"]
        .as_str()
        .is_some_and(|p| p.eq_ignore_ascii_case("free"));

    let has_primary = primary["used_percent"].as_f64().is_some_and(f64::is_finite);
    let has_secondary = !is_free_plan
        && secondary["used_percent"]
            .as_f64()
            .is_some_and(f64::is_finite);
    let has_multiple = has_primary && has_secondary;

    let mut bars = Vec::new();
    if let Some(bar) = parse_window_bar(primary, has_multiple, "window5h") {
        bars.push(bar);
    }
    if has_secondary {
        if let Some(bar) = parse_window_bar(secondary, has_multiple, "windowWeekly") {
            bars.push(bar);
        }
    }

    // Include additional model-specific pools (e.g. Pro / Team extra limits) if present
    if let Some(extras) = body["additional_rate_limits"].as_array() {
        for bucket in extras {
            let name = bucket["limit_name"]
                .as_str()
                .or_else(|| bucket["limit_id"].as_str())
                .unwrap_or("Extra");
            let sub_primary = &bucket["rate_limit"]["primary_window"];
            if let Some(mut bar) = parse_window_bar(sub_primary, false, name) {
                bar.label_key = name.to_owned();
                bars.push(bar);
            }
        }
    }

    let reset_ts = extract_reset_ts(primary).or_else(|| extract_reset_ts(secondary));
    let (reset_time_iso, reset_time_label) = format_reset_timestamp(reset_ts);
    let updated_plan = body["plan_type"].as_str().map(capitalize_plan);

    QuotaRefresh {
        bars,
        reset_time_iso,
        reset_time_label,
        updated_secret: None,
        updated_plan,
    }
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

/// Whether the Codex Desktop app is currently running.
#[cfg(windows)]
pub fn desktop_running() -> bool {
    use sysinfo::{ProcessesToUpdate, System};
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    sys.processes().values().any(|p| {
        p.exe().is_some_and(|e| {
            e.to_string_lossy()
                .to_ascii_lowercase()
                .contains("\\windowsapps\\openai.codex_")
        })
    })
}

#[cfg(not(windows))]
pub fn desktop_running() -> bool {
    false
}

/// Codex Desktop (Microsoft Store build) keeps its session in memory, so rewriting
/// `~/.codex/auth.json` alone does not change the running app. Restart it so the new
/// account takes effect. Returns `true` if the desktop app was running and relaunched.
#[cfg(windows)]
pub fn restart_desktop() -> bool {
    use std::os::windows::process::CommandExt;
    use sysinfo::{ProcessesToUpdate, System};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const STORE_APP_ID: &str = r"shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App";

    fn store_pids() -> Vec<u32> {
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        sys.processes()
            .iter()
            .filter(|(_, p)| {
                p.exe().is_some_and(|e| {
                    e.to_string_lossy()
                        .to_ascii_lowercase()
                        .contains("\\windowsapps\\openai.codex_")
                })
            })
            .map(|(pid, _)| pid.as_u32())
            .collect()
    }

    let pids = store_pids();
    if pids.is_empty() {
        return false;
    }

    let kill = |force: bool| {
        for pid in store_pids() {
            let mut cmd = std::process::Command::new("taskkill");
            cmd.args(["/PID", &pid.to_string(), "/T"]);
            if force {
                cmd.arg("/F");
            }
            let _ = cmd.creation_flags(CREATE_NO_WINDOW).status();
        }
    };

    kill(false);
    let mut waited = 0;
    while waited < 40 && !store_pids().is_empty() {
        std::thread::sleep(std::time::Duration::from_millis(200));
        waited += 1;
    }
    if !store_pids().is_empty() {
        kill(true);
        std::thread::sleep(std::time::Duration::from_millis(800));
    }

    std::process::Command::new("explorer.exe")
        .arg(STORE_APP_ID)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .is_ok()
}

#[cfg(not(windows))]
pub fn restart_desktop() -> bool {
    false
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
            "plan_type": "plus",
            "rate_limit": {
                "primary_window": { "used_percent": 100, "limit_window_seconds": 18000, "reset_at": 1797050000 },
                "secondary_window": { "used_percent": 64, "limit_window_seconds": 604800, "reset_at": 1797400000 }
            }
        });
        let res = parse_wham_usage(&body);
        assert_eq!(res.updated_plan.as_deref(), Some("Plus"));
        assert_eq!(res.bars.len(), 2);
        assert_eq!(res.bars[0].label_key, "window5h");
        assert_eq!(res.bars[0].remaining_pct, 0);
        assert_eq!(res.bars[1].label_key, "windowWeekly");
        assert_eq!(res.bars[1].remaining_pct, 36);
        assert!(res.reset_time_iso.is_some());
        assert!(!res.reset_time_label.is_empty());
    }

    #[test]
    fn parses_free_account_single_window_without_fabricating_weekly() {
        let body = serde_json::json!({
            "plan_type": "free",
            "rate_limit": {
                "primary_window": { "used_percent": 30, "reset_at": 1797050000 },
                "secondary_window": null
            }
        });
        let res = parse_wham_usage(&body);
        assert_eq!(res.updated_plan.as_deref(), Some("Free"));
        assert_eq!(res.bars.len(), 1);
        assert_eq!(res.bars[0].label_key, "windowPrimary");
        assert_eq!(res.bars[0].remaining_pct, 70);
    }

    #[test]
    fn null_used_percent_is_skipped_not_fabricated() {
        let body = serde_json::json!({
            "rate_limit": {
                "primary_window": { "used_percent": null }
            }
        });
        let res = parse_wham_usage(&body);
        assert!(res.bars.is_empty());
    }
}
