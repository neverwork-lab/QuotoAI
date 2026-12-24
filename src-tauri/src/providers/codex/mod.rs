//! Codex login, workspace identity, and usage windows.

#[cfg(windows)]
pub(crate) mod desktop;
mod usage;

pub use usage::{fetch_quota, parse_wham_usage};

use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{
    AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar,
};
use crate::error::{AppError, Result};
use crate::providers::decode_jwt_claims;

use usage::{capitalize_plan, refresh_access_token};

pub const CODEX_OAUTH_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
pub(super) const WHAM_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
pub(super) const SUBSCRIPTIONS_URL: &str = "https://chatgpt.com/backend-api/subscriptions";
pub(super) const OPENAI_TOKEN_URL: &str = "https://auth.openai.com/oauth/token";
/// Refresh access tokens that expire within this window during quota refresh / switch.
pub(super) const ACCESS_TOKEN_REFRESH_LEAD_SECS: i64 = 30 * 60;

pub fn auth_json_path() -> Result<PathBuf> {
    if let Some(home) = std::env::var_os("CODEX_HOME").filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(home).join("auth.json"));
    }
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Invalid("Unable to resolve home directory".into()))?;
    Ok(home.join(".codex").join("auth.json"))
}

/// Refresh token currently written to the live Codex Desktop / CLI auth.json.
pub fn live_refresh_token() -> Option<String> {
    let credential = read_live_credential()?;
    credential["tokens"]["refresh_token"]
        .as_str()
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
}

/// Reads the live Codex Desktop / CLI auth.json if present and valid JSON.
pub fn read_live_credential() -> Option<Value> {
    let path = auth_json_path().ok()?;
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Server-issued expiry timestamp (`exp`) from the Codex access token JWT.
pub fn access_token_exp(credential: &Value) -> Option<i64> {
    let access = credential["tokens"]["access_token"].as_str()?;
    decode_jwt_claims(access).ok()?["exp"].as_i64()
}

/// If `~/.codex/auth.json` still holds `previous_refresh_token`, atomically
/// update it with the rotated `updated` credential so Codex Desktop/CLI never
/// reuses an invalidated single-use refresh token (`refresh_token_reused`).
pub(super) fn sync_rotated_token_to_live_if_matching(
    previous_refresh_token: &str,
    updated: &Value,
) {
    let Some(new_rt) = updated["tokens"]["refresh_token"].as_str() else {
        return;
    };
    if new_rt.is_empty() || new_rt == previous_refresh_token {
        return;
    }
    let Ok(path) = auth_json_path() else {
        return;
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(live) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    if live["tokens"]["refresh_token"].as_str() != Some(previous_refresh_token) {
        return;
    }
    let Ok(bytes) = serde_json::to_vec_pretty(updated) else {
        return;
    };
    let Some(parent) = path.parent() else {
        return;
    };
    if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(parent) {
        use std::io::Write;
        if tmp.write_all(&bytes).is_ok() && tmp.as_file().sync_all().is_ok() {
            let _ = tmp.persist(&path);
        }
    }
}

/// If `~/.codex/auth.json` belongs to the same Codex account and already has a
/// newer rotated token (refreshed by Codex Desktop/CLI), adopt it before we
/// accidentally reuse our stale refresh token.
pub(super) fn adopt_newer_live_credential(secret: &mut Value) -> bool {
    let Ok(target_identity) = credential_identity(secret) else {
        return false;
    };
    let Some(live) = read_live_credential() else {
        return false;
    };
    let Ok(live_identity) = credential_identity(&live) else {
        return false;
    };
    if live_identity != target_identity {
        return false;
    }
    let stored_rt = secret["tokens"]["refresh_token"].as_str();
    let live_rt = live["tokens"]["refresh_token"].as_str();
    let stored_at = secret["tokens"]["access_token"].as_str();
    let live_at = live["tokens"]["access_token"].as_str();
    if live_rt == stored_rt && live_at == stored_at {
        return false;
    }
    let live_exp = access_token_exp(&live).unwrap_or(0);
    let stored_exp = access_token_exp(secret).unwrap_or(0);
    if live_exp >= stored_exp {
        *secret = live;
        return true;
    }
    false
}

/// Refreshes with the saved refresh token, then checks the identity email.
/// On AuthExpired, Desktop credentials are left untouched by the caller.
pub async fn prepare_credential(
    http: &reqwest::Client,
    saved: &Value,
    expected_email: &str,
) -> Result<Value> {
    let refresh_token = saved["tokens"]["refresh_token"]
        .as_str()
        .filter(|token| !token.is_empty())
        .ok_or_else(|| AppError::AuthExpired("codex".into()))?
        .to_owned();
    // Always exchange before switching so a revoked refresh token fails closed.
    let credential = refresh_access_token(http, saved, &refresh_token).await?;
    let (identity, normalized) = account_from_credential(&credential, false)?;
    if !identity.email.eq_ignore_ascii_case(expected_email) {
        return Err(AppError::Invalid(format!(
            "Codex credential belongs to {}, not {expected_email}",
            identity.email
        )));
    }
    Ok(normalized)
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

fn extract_display_name(claims: &Value, email: &str) -> Option<String> {
    for key in ["name", "nickname"] {
        if let Some(val) = claims[key]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !val.eq_ignore_ascii_case(email) {
                return Some(val.to_owned());
            }
        }
    }
    let given = claims["given_name"].as_str().map(str::trim).unwrap_or("");
    let family = claims["family_name"].as_str().map(str::trim).unwrap_or("");
    let combined = format!("{given} {family}").trim().to_owned();
    if !combined.is_empty() && !combined.eq_ignore_ascii_case(email) {
        return Some(combined);
    }
    None
}

/// Backfills a Codex account's display name from its stored `id_token` when the
/// current name is still the auto-generated email prefix.
pub fn backfill_display_name(account: &mut AccountRecord, secret: &Value) {
    let trimmed = account.name.trim();
    let prefix = account.email.split('@').next().unwrap_or("");
    let is_default = trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("codex")
        || (!prefix.is_empty() && trimmed.eq_ignore_ascii_case(prefix))
        || trimmed.eq_ignore_ascii_case(&account.email);
    if !is_default {
        return;
    }
    let Some(id_token) = secret["tokens"]["id_token"].as_str() else {
        return;
    };
    let Ok(claims) = decode_jwt_claims(id_token) else {
        return;
    };
    if let Some(display_name) = extract_display_name(&claims, &account.email) {
        account.name = display_name;
    }
}

pub fn account_from_credential(
    credential: &Value,
    is_current: bool,
) -> Result<(AccountRecord, Value)> {
    let id_token = credential["tokens"]["id_token"]
        .as_str()
        .ok_or_else(|| AppError::Invalid("Missing tokens.id_token in Codex credential".into()))?;
    let claims = decode_jwt_claims(id_token)?;
    let email = claims["email"]
        .as_str()
        .unwrap_or("codex@example.com")
        .to_owned();
    let plan_raw = claims["https://api.openai.com/auth"]["chatgpt_plan_type"]
        .as_str()
        .unwrap_or("plus");
    let plan = capitalize_plan(plan_raw);
    let (subject, org_id) = identity_claims(credential, &claims);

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
    let name = extract_display_name(&claims, &email)
        .unwrap_or_else(|| email.split('@').next().unwrap_or("Codex").to_owned());
    let account = AccountRecord {
        id,
        provider: ProviderKind::Codex,
        name,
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
            reset_time_iso: None,
        }],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        auth_expired: false,
        last_error: None,
    };
    Ok((account, normalized))
}

/// The full provider identity distinguishes workspaces whose legacy IDs collide.
pub fn credential_identity(credential: &Value) -> Result<(String, String)> {
    let token = credential["tokens"]["id_token"]
        .as_str()
        .ok_or_else(|| AppError::Invalid("Missing Codex identity token".into()))?;
    let claims = decode_jwt_claims(token)?;
    let (subject, workspace) = identity_claims(credential, &claims);
    Ok((subject.to_owned(), workspace.to_owned()))
}

fn identity_claims<'a>(credential: &'a Value, claims: &'a Value) -> (&'a str, &'a str) {
    let subject = claims["https://api.openai.com/auth"]["chatgpt_user_id"]
        .as_str()
        .or_else(|| claims["sub"].as_str())
        .or_else(|| claims["email"].as_str())
        .unwrap_or("codex@example.com");
    let org_id = credential["tokens"]["account_id"]
        .as_str()
        .or_else(|| claims["https://api.openai.com/auth"]["chatgpt_account_id"].as_str())
        .unwrap_or("default");

    (subject, org_id)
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
    fn account_from_credential_normalizes_missing_auth_fields() {
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

        let claims = serde_json::json!({
            "email": "user@example.com",
            "https://api.openai.com/auth": {
                "chatgpt_user_id": "user-123",
                "chatgpt_account_id": "acct-456",
                "chatgpt_plan_type": "plus"
            }
        });
        let payload = URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes());
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none"}"#);
        let minimal = serde_json::json!({
            "tokens": {
                "id_token": format!("{header}.{payload}.sig"),
                "access_token": "access-1",
                "refresh_token": "refresh-1"
            }
        });
        let (account, normalized) = account_from_credential(&minimal, false).unwrap();
        assert_eq!(account.email, "user@example.com");
        assert_eq!(normalized["auth_mode"], "chatgpt");
        assert_eq!(normalized["OPENAI_API_KEY"], Value::Null);
        assert_eq!(normalized["tokens"]["account_id"], "acct-456");
    }
}
