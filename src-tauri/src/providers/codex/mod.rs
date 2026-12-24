//! Codex login, workspace identity, and usage windows.

#[cfg(windows)]
pub(crate) mod desktop;

use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::domain::{
    AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar,
};
use crate::error::{AppError, Result};
use crate::providers::{
    QuotaRefresh, decode_jwt_claims, format_renewal_date, format_reset_timestamp,
};

pub const CODEX_OAUTH_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const WHAM_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const SUBSCRIPTIONS_URL: &str = "https://chatgpt.com/backend-api/subscriptions";
const OPENAI_TOKEN_URL: &str = "https://auth.openai.com/oauth/token";
/// Refresh access tokens that expire within this window during quota refresh / switch.
const ACCESS_TOKEN_REFRESH_LEAD_SECS: i64 = 30 * 60;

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
fn sync_rotated_token_to_live_if_matching(previous_refresh_token: &str, updated: &Value) {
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
fn adopt_newer_live_credential(secret: &mut Value) -> bool {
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

pub async fn fetch_quota(http: &reqwest::Client, secret: &mut Value) -> Result<QuotaRefresh> {
    // Adopt any freshly rotated token from Codex Desktop/CLI first so we never
    // reuse an already-rotated single-use refresh token.
    adopt_newer_live_credential(secret);
    // Soft proactive renew: network / soft failures keep a still-valid access token.
    let _ = ensure_fresh_access_token(http, secret).await;
    let mut response = request_usage(http, secret).await?;
    if response.status().as_u16() == 401 {
        // Re-check live auth.json in case Codex Desktop just rotated the token.
        if adopt_newer_live_credential(secret) {
            response = request_usage(http, secret).await?;
        }
    }
    if response.status().as_u16() == 401 {
        let refresh_token = secret["tokens"]["refresh_token"]
            .as_str()
            .filter(|token| !token.is_empty())
            .ok_or_else(|| AppError::AuthExpired("codex".into()))?
            .to_owned();
        let rotated = refresh_access_token(http, secret, &refresh_token).await?;
        sync_rotated_token_to_live_if_matching(&refresh_token, &rotated);
        *secret = rotated;
        // The token exchange can rotate the refresh token. Keep the new
        // credential even if the subsequent quota endpoint fails.
        response = request_usage(http, secret).await?;
    }
    if response.status().as_u16() == 401 {
        return Err(AppError::AuthExpired("codex".into()));
    }
    if !response.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "codex/wham/usage".into(),
            status: response.status().as_u16(),
        });
    }

    let body: Value = response.json().await?;
    let mut quota = parse_wham_usage(&body);
    if let Some(subscription) = fetch_subscription(http, secret).await {
        quota.updated_renewal_date = subscription_renewal(&subscription);
        if quota
            .updated_plan
            .as_deref()
            .is_some_and(|plan| plan.eq_ignore_ascii_case("pro"))
            && let Some(tier) = subscription_pro_tier(&subscription)
        {
            quota.updated_plan = Some(tier);
        }
    }
    Ok(quota)
}

/// Renews when the access token is missing or within the lead window.
/// Soft failures are returned so callers can ignore them while the access token is still usable.
async fn ensure_fresh_access_token(http: &reqwest::Client, secret: &mut Value) -> Result<()> {
    let access = secret["tokens"]["access_token"].as_str().unwrap_or("");
    if !access.is_empty() && !access_token_near_expiry(access) {
        return Ok(());
    }
    let refresh_token = secret["tokens"]["refresh_token"]
        .as_str()
        .filter(|token| !token.is_empty())
        .ok_or_else(|| AppError::AuthExpired("codex".into()))?
        .to_owned();
    // Avoid racing with Codex Desktop/CLI on single-use rotating refresh tokens
    // while the existing access token is still accepted by the usage endpoint.
    if !access.is_empty() && live_refresh_token().as_deref() == Some(refresh_token.as_str()) {
        return Ok(());
    }
    let rotated = refresh_access_token(http, secret, &refresh_token).await?;
    sync_rotated_token_to_live_if_matching(&refresh_token, &rotated);
    *secret = rotated;
    Ok(())
}

fn access_token_near_expiry(access_token: &str) -> bool {
    let Ok(claims) = decode_jwt_claims(access_token) else {
        return true;
    };
    let Some(exp) = claims["exp"].as_i64() else {
        return true;
    };
    let now = chrono::Utc::now().timestamp();
    exp <= now + ACCESS_TOKEN_REFRESH_LEAD_SECS
}

async fn fetch_subscription(http: &reqwest::Client, secret: &Value) -> Option<Value> {
    let access_token = secret["tokens"]["access_token"].as_str()?;
    let account_id = secret["tokens"]["account_id"]
        .as_str()
        .filter(|s| !s.is_empty())?;
    let url = format!(
        "{SUBSCRIPTIONS_URL}?{}",
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("account_id", account_id)
            .finish()
    );
    let resp = http
        .get(&url)
        .bearer_auth(access_token)
        .header("ChatGPT-Account-Id", account_id)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json().await.ok()
}

fn subscription_pro_tier(body: &Value) -> Option<String> {
    let entitlement = &body["entitlement"];
    if body["is_active"] == false || entitlement["has_active_subscription"] == false {
        return None;
    }
    // Only use explicit current plan identifiers, never scheduled changes or local prices.
    [
        entitlement["subscription_plan"].as_str(),
        body["plan_type"].as_str(),
    ]
    .into_iter()
    .flatten()
    .find_map(|raw| {
        let normalized = raw.to_ascii_lowercase().replace(['_', '-', ' '], "");
        let plan = capitalize_plan(normalized.strip_prefix("chatgpt").unwrap_or(&normalized));
        matches!(plan.as_str(), "Pro 100" | "Pro 200" | "Pro 500").then_some(plan)
    })
}

fn subscription_renewal(body: &Value) -> Option<String> {
    body["active_until"]
        .as_str()
        .or_else(|| body["activeUntil"].as_str())
        .or_else(|| {
            body["subscriptions"]
                .as_array()
                .and_then(|items| items.first())
                .and_then(|item| {
                    item["active_until"]
                        .as_str()
                        .or_else(|| item["activeUntil"].as_str())
                })
        })
        .and_then(format_renewal_date)
}

async fn request_usage(http: &reqwest::Client, secret: &Value) -> Result<reqwest::Response> {
    let access_token = secret["tokens"]["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("codex".into()))?;
    let mut request = http.get(WHAM_USAGE_URL).bearer_auth(access_token);
    if let Some(account_id) = secret["tokens"]["account_id"].as_str() {
        request = request.header("ChatGPT-Account-Id", account_id);
    }
    Ok(request.send().await?)
}

async fn refresh_access_token(
    http: &reqwest::Client,
    existing: &Value,
    refresh_token: &str,
) -> Result<Value> {
    let mut attempt = 0u32;
    let resp = loop {
        match http
            .post(OPENAI_TOKEN_URL)
            .json(&serde_json::json!({
                "grant_type": "refresh_token",
                "client_id": CODEX_OAUTH_CLIENT_ID,
                "refresh_token": refresh_token
            }))
            .send()
            .await
        {
            Ok(response) => break response,
            Err(error)
                if attempt < 2
                    && (error.is_connect() || error.is_timeout() || error.is_request()) =>
            {
                attempt += 1;
                tokio::time::sleep(std::time::Duration::from_millis(800 * u64::from(attempt)))
                    .await;
            }
            Err(error) => return Err(error.into()),
        }
    };
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        if is_refresh_token_rejected(&body) || (400..500).contains(&status) {
            return Err(AppError::AuthExpired("codex".into()));
        }
        return Err(AppError::ProviderHttp {
            endpoint: "codex/oauth/token".into(),
            status,
        });
    }
    let refreshed: Value = resp.json().await?;
    if refreshed["access_token"].as_str().is_none() {
        return Err(AppError::AuthExpired("codex".into()));
    }
    let mut merged = existing.clone();
    if let Some(obj) = merged["tokens"].as_object_mut() {
        if let Some(at) = refreshed["access_token"].as_str() {
            obj.insert("access_token".into(), Value::String(at.into()));
        }
        if let Some(rt) = refreshed["refresh_token"]
            .as_str()
            .filter(|t| !t.is_empty())
        {
            obj.insert("refresh_token".into(), Value::String(rt.into()));
        }
        if let Some(it) = refreshed["id_token"].as_str() {
            obj.insert("id_token".into(), Value::String(it.into()));
        }
    }
    merged["last_refresh"] = Value::String(chrono::Utc::now().to_rfc3339());
    Ok(merged)
}

fn is_refresh_token_rejected(body: &str) -> bool {
    let lower = body.to_ascii_lowercase();
    lower.contains("invalid_grant")
        || lower.contains("refresh_token_invalidated")
        || lower.contains("refresh_token_expired")
        || lower.contains("refresh_token_reused")
        || lower.contains("token_revoked")
        || lower.contains("invalid_refresh_token")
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
        reset_time_iso: extract_reset_ts(win)
            .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
            .map(|time| time.to_rfc3339()),
    })
}

pub fn parse_wham_usage(body: &Value) -> QuotaRefresh {
    let rate_limit = &body["rate_limit"];
    let primary = &rate_limit["primary_window"];
    let secondary = &rate_limit["secondary_window"];

    // Skip the secondary base window for Free accounts even if the provider sends it.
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

    let reset_ts = bars
        .iter()
        .find_map(|bar| bar.reset_time_iso.as_deref())
        .and_then(|iso| chrono::DateTime::parse_from_rfc3339(iso).ok())
        .map(|time| time.timestamp());
    let (reset_time_iso, reset_time_label) = format_reset_timestamp(reset_ts);
    let updated_plan = body["plan_type"].as_str().map(capitalize_plan);

    QuotaRefresh {
        bars,
        reset_time_iso,
        reset_time_label,
        updated_secret: None,
        updated_plan,
        updated_renewal_date: None,
    }
}

fn capitalize_plan(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Plus".into();
    }
    let compact: String = trimmed
        .chars()
        .filter(|c| !matches!(c, '_' | '-' | ' '))
        .collect::<String>()
        .to_ascii_lowercase();
    match compact.as_str() {
        "pro100" => return "Pro 100".into(),
        "pro200" => return "Pro 200".into(),
        "pro500" => return "Pro 500".into(),
        _ => {}
    }
    trimmed
        .split(['_', '-', ' '])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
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
    fn subscription_tier_requires_explicit_active_plan() {
        for (raw, expected) in [
            ("chatgptpro", None),
            ("chatgptpro100", Some("Pro 100")),
            ("pro_200", Some("Pro 200")),
            ("chatgpt_pro_500", Some("Pro 500")),
        ] {
            let body = serde_json::json!({"plan_type":"pro","entitlement":{"subscription_plan":raw,"scheduled_plan_change":"pro100"}});
            assert_eq!(subscription_pro_tier(&body).as_deref(), expected);
        }
        assert_eq!(
            subscription_pro_tier(&serde_json::json!({"is_active":false,"plan_type":"pro100"})),
            None
        );
    }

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
        for (bar, expected) in res.bars.iter().zip([1797050000, 1797400000]) {
            let time = chrono::DateTime::parse_from_rfc3339(bar.reset_time_iso.as_deref().unwrap())
                .unwrap();
            assert_eq!(time.timestamp(), expected);
        }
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

    #[test]
    fn subscription_active_until_formats_as_renewal_date() {
        assert_eq!(
            format_renewal_date("2027-08-20T00:00:00Z")
                .as_deref()
                .map(|s| &s[..10]),
            Some("2027-08-20")
        );
        assert_eq!(
            format_renewal_date("2027-08-20").as_deref(),
            Some("2027-08-20")
        );
    }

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
