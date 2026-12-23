//! Cursor browser login, local import, token refresh, and billing-cycle usage.

use std::path::{Path, PathBuf};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::domain::{
    AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar,
};
use crate::error::{AppError, Result};
use crate::providers::{
    QuotaRefresh, decode_jwt_claims, format_renewal_date, format_reset_timestamp,
};

const CURSOR_USAGE_SUMMARY_URL: &str = "https://cursor.com/api/usage-summary";
const CURSOR_AUTH_ME_URL: &str = "https://cursor.com/api/auth/me";
const CURSOR_LOGIN_URL: &str = "https://cursor.com/loginDeepControl";
const CURSOR_POLL_URL: &str = "https://api2.cursor.sh/auth/poll";
const CURSOR_REFRESH_URL: &str = "https://api2.cursor.sh/auth/refresh";
const CURSOR_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Cursor/2.0.0 Chrome/128.0.0.0 Safari/537.36";

pub struct DeepLoginParams {
    pub verifier: String,
    pub login_url: String,
    pub uuid: String,
}

pub fn state_db_path() -> Result<PathBuf> {
    let config = dirs::config_dir()
        .or_else(dirs::data_dir)
        .ok_or_else(|| AppError::Invalid("Unable to resolve config directory".into()))?;
    Ok(config
        .join("Cursor")
        .join("User")
        .join("globalStorage")
        .join("state.vscdb"))
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let db_path = state_db_path()?;
    import_from_db(&db_path)
}

pub fn import_from_db(db_path: &Path) -> Result<(AccountRecord, Value)> {
    if !db_path.exists() {
        return Err(AppError::NotFound(format!(
            "Cursor state.vscdb not found at {}",
            db_path.display()
        )));
    }
    let conn = Connection::open(db_path)?;
    let access_token: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let refresh_token: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'cursorAuth/refreshToken'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let email: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'cursorAuth/cachedEmail'",
            [],
            |r| r.get(0),
        )
        .optional()?;

    let access = access_token
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Invalid("No active Cursor accessToken in state.vscdb".into()))?;
    let email_str = email
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "cursor@example.com".into());

    account_from_tokens(
        &access,
        refresh_token.unwrap_or_default().as_str(),
        &email_str,
        true,
    )
}

/// PKCE Deep Control login used by the Cursor IDE / CLI.
pub fn start_deep_login() -> Result<DeepLoginParams> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).map_err(|e| AppError::OAuth(format!("RNG failed: {e}")))?;
    let verifier = URL_SAFE_NO_PAD.encode(raw);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let uuid = uuid::Uuid::new_v4().to_string();
    let login_url = format!(
        "{CURSOR_LOGIN_URL}?challenge={challenge}&uuid={uuid}&mode=login&redirectTarget=cli"
    );
    Ok(DeepLoginParams {
        verifier,
        login_url,
        uuid,
    })
}

#[derive(Debug)]
pub enum DeepPoll {
    /// Browser approval is still outstanding.
    Pending,
    Ready(AccountRecord, Value),
}

/// One Deep Control poll tick. `404` means the user has not finished approving yet.
pub async fn poll_deep_login_once(
    http: &reqwest::Client,
    uuid: &str,
    verifier: &str,
) -> Result<DeepPoll> {
    let poll_url = format!(
        "{CURSOR_POLL_URL}?{}",
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("uuid", uuid)
            .append_pair("verifier", verifier)
            .finish()
    );
    let resp = match http
        .get(&poll_url)
        .header("Content-Type", "application/json")
        .header("User-Agent", CURSOR_USER_AGENT)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(_) => return Ok(DeepPoll::Pending),
    };

    if resp.status().as_u16() == 404 {
        return Ok(DeepPoll::Pending);
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "cursor/auth/poll".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let access = body["accessToken"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::OAuth("Cursor login response missing accessToken".into()))?;
    let refresh = body["refreshToken"].as_str().unwrap_or("");
    let email = resolve_email(http, access).await?;
    let (account, secret) = account_from_tokens(access, refresh, &email, false)?;
    Ok(DeepPoll::Ready(account, secret))
}

pub fn account_from_tokens(
    access_token: &str,
    refresh_token: &str,
    email: &str,
    is_current: bool,
) -> Result<(AccountRecord, Value)> {
    let email_str = if email.trim().is_empty() {
        "cursor@example.com".to_owned()
    } else {
        email.trim().to_owned()
    };
    let auth_id = user_id_from_token(access_token).unwrap_or_default();
    let secret = serde_json::json!({
        "accessToken": access_token,
        "refreshToken": refresh_token,
        "email": email_str,
        "authId": auth_id,
    });

    let id = account_id_for_email(&email_str);
    let account = AccountRecord {
        id,
        provider: ProviderKind::Cursor,
        name: email_str.split('@').next().unwrap_or("Cursor").to_owned(),
        email: email_str,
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
        bars: vec![QuotaBar {
            label_key: "totalUsage".into(),
            remaining_pct: 100,
            reset_time_iso: None,
        }],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        auth_expired: false,
        last_error: None,
    };

    Ok((account, secret))
}

pub fn account_id_for_email(email: &str) -> String {
    format!(
        "cursor-{}",
        email
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
    )
}

/// True when two Cursor secrets belong to the same WorkOS user.
pub fn same_cursor_identity(saved: &Value, candidate_email: &str, secret: &Value) -> bool {
    let email_ok = saved["email"].as_str().is_some_and(|email| {
        email != "cursor@example.com" && email.eq_ignore_ascii_case(candidate_email)
    });
    if email_ok {
        return true;
    }
    match (user_id_from_secret(saved), user_id_from_secret(secret)) {
        (Some(a), Some(b)) => !a.is_empty() && a == b,
        _ => false,
    }
}

fn user_id_from_secret(secret: &Value) -> Option<String> {
    if let Some(id) = secret["authId"].as_str().filter(|s| !s.is_empty()) {
        return Some(id.to_owned());
    }
    user_id_from_token(secret["accessToken"].as_str()?)
}

fn user_id_from_token(access_token: &str) -> Option<String> {
    let claims = decode_jwt_claims(access_token).ok()?;
    let sub = claims["sub"].as_str()?;
    let uid = sub.rsplit('|').next().unwrap_or(sub);
    if uid.is_empty() {
        None
    } else {
        Some(uid.to_owned())
    }
}

fn build_session_cookie(access_token: &str) -> Option<String> {
    let uid = user_id_from_token(access_token)?;
    let raw = format!("{uid}::{access_token}");
    let encoded: String = url::form_urlencoded::byte_serialize(raw.as_bytes()).collect();
    Some(format!("WorkosCursorSessionToken={encoded}"))
}

fn access_token_needs_refresh(access_token: &str) -> bool {
    let Ok(claims) = decode_jwt_claims(access_token) else {
        return true;
    };
    match claims["exp"].as_i64() {
        Some(exp) => exp <= chrono::Utc::now().timestamp() + 15 * 60,
        None => true,
    }
}

async fn refresh_tokens(
    http: &reqwest::Client,
    refresh_token: &str,
) -> Result<(String, Option<String>)> {
    if refresh_token.is_empty() {
        return Err(AppError::AuthExpired("cursor".into()));
    }
    let resp = http
        .post(CURSOR_REFRESH_URL)
        .bearer_auth(refresh_token)
        .header("Content-Type", "application/json")
        .header("User-Agent", CURSOR_USER_AGENT)
        .body("{}")
        .send()
        .await?;
    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
        return Err(AppError::AuthExpired("cursor".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "cursor/auth/refresh".into(),
            status: resp.status().as_u16(),
        });
    }
    let body: Value = resp.json().await?;
    let access = body["accessToken"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::AuthExpired("cursor".into()))?
        .to_owned();
    let refresh = body["refreshToken"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    Ok((access, refresh))
}

fn apply_refreshed_tokens(secret: &mut Value, access: String, refresh: Option<String>) {
    let auth_id = user_id_from_token(&access);
    if let Some(obj) = secret.as_object_mut() {
        obj.insert("accessToken".into(), Value::String(access));
        if let Some(refresh) = refresh {
            obj.insert("refreshToken".into(), Value::String(refresh));
        }
        if let Some(auth_id) = auth_id {
            obj.insert("authId".into(), Value::String(auth_id));
        }
    }
}

async fn resolve_email(http: &reqwest::Client, access_token: &str) -> Result<String> {
    if let Ok(claims) = decode_jwt_claims(access_token)
        && let Some(email) = claims["email"].as_str().filter(|s| !s.is_empty())
    {
        return Ok(email.to_owned());
    }

    let Some(cookie) = build_session_cookie(access_token) else {
        return Ok("cursor@example.com".into());
    };
    let resp = http
        .get(CURSOR_AUTH_ME_URL)
        .header("Cookie", &cookie)
        .header("User-Agent", CURSOR_USER_AGENT)
        .send()
        .await;
    if let Ok(resp) = resp
        && resp.status().is_success()
        && let Ok(body) = resp.json::<Value>().await
    {
        for key in ["email", "cachedEmail", "primaryEmail"] {
            if let Some(email) = body[key].as_str().filter(|s| !s.is_empty()) {
                return Ok(email.to_owned());
            }
        }
        if let Some(email) = body["user"]["email"].as_str().filter(|s| !s.is_empty()) {
            return Ok(email.to_owned());
        }
    }

    Ok(user_id_from_token(access_token)
        .map(|id| format!("{id}@cursor.users"))
        .unwrap_or_else(|| "cursor@example.com".into()))
}

async fn usage_summary_request(
    http: &reqwest::Client,
    access_token: &str,
) -> Result<reqwest::Response> {
    let cookie =
        build_session_cookie(access_token).ok_or_else(|| AppError::AuthExpired("cursor".into()))?;
    Ok(http
        .get(CURSOR_USAGE_SUMMARY_URL)
        .header("Cookie", cookie)
        .header("User-Agent", CURSOR_USER_AGENT)
        .header("Accept", "application/json")
        .header("Referer", "https://cursor.com/dashboard")
        .send()
        .await?)
}

pub async fn fetch_quota(http: &reqwest::Client, secret: &mut Value) -> Result<QuotaRefresh> {
    let mut access_token = secret["accessToken"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::AuthExpired("cursor".into()))?
        .to_owned();
    let refresh_token = secret["refreshToken"].as_str().unwrap_or("").to_owned();

    let mut updated_secret = None;
    if access_token_needs_refresh(&access_token) {
        let (access, refresh) = refresh_tokens(http, &refresh_token).await?;
        access_token = access.clone();
        apply_refreshed_tokens(secret, access, refresh);
        updated_secret = Some(secret.clone());
    }

    let resp = usage_summary_request(http, &access_token).await?;
    let resp = if resp.status().as_u16() == 401 {
        let (access, refresh) = refresh_tokens(http, &refresh_token).await?;
        access_token = access.clone();
        apply_refreshed_tokens(secret, access, refresh);
        updated_secret = Some(secret.clone());
        let retry = usage_summary_request(http, &access_token).await?;
        if retry.status().as_u16() == 401 {
            return Err(AppError::AuthExpired("cursor".into()));
        }
        retry
    } else {
        resp
    };

    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "cursor/api/usage-summary".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let mut quota = parse_cursor_usage(&body);
    if updated_secret.is_some() {
        quota.updated_secret = updated_secret;
    }
    Ok(quota)
}

fn map_membership_type(raw: &str) -> String {
    match raw.to_ascii_lowercase().as_str() {
        "free" => "Free".into(),
        "free_trial" | "trial" => "Free Trial".into(),
        "pro" => "Pro".into(),
        "pro_plus" => "Pro+".into(),
        "ultra" => "Ultra".into(),
        "business" => "Business".into(),
        "team" => "Team".into(),
        "enterprise" => "Enterprise".into(),
        other => {
            let mut chars = other.chars();
            match chars.next() {
                None => "Free".into(),
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
            }
        }
    }
}

/// Prefers aggregate plan percentages and falls back to older usage counters.
pub fn parse_cursor_usage(body: &Value) -> QuotaRefresh {
    let plan = &body["individualUsage"]["plan"];
    let mut bars = Vec::new();
    let reset_ts = body["billingCycleEnd"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp());
    let (reset_time_iso, reset_time_label) = format_reset_timestamp(reset_ts);

    if let Some(auto_used) = plan["autoPercentUsed"].as_f64().filter(|n| n.is_finite()) {
        bars.push(QuotaBar {
            label_key: "autoUsage".into(),
            remaining_pct: (100.0 - auto_used).round().clamp(0.0, 100.0) as u8,
            reset_time_iso: reset_time_iso.clone(),
        });
    }

    if let Some(total_used) = plan["totalPercentUsed"].as_f64().filter(|n| n.is_finite()) {
        bars.push(QuotaBar {
            label_key: "totalUsage".into(),
            remaining_pct: (100.0 - total_used).round().clamp(0.0, 100.0) as u8,
            reset_time_iso: reset_time_iso.clone(),
        });
    } else if let (Some(used), Some(limit)) = (plan["used"].as_f64(), plan["limit"].as_f64()) {
        if limit > 0.0 {
            let rem = (100.0 - (used / limit) * 100.0).round().clamp(0.0, 100.0) as u8;
            bars.push(QuotaBar {
                label_key: "monthlyQuota".into(),
                remaining_pct: rem,
                reset_time_iso: reset_time_iso.clone(),
            });
        }
    } else if let Some(used) = body["gpt-4"]["numRequests"].as_f64() {
        let max = body["gpt-4"]["maxRequestUsage"]
            .as_f64()
            .unwrap_or(500.0)
            .max(1.0);
        let rem = (100.0 - (used / max) * 100.0).round().clamp(0.0, 100.0) as u8;
        bars.push(QuotaBar {
            label_key: "fastRequests".into(),
            remaining_pct: rem,
            reset_time_iso: None,
        });
    }

    let updated_plan = body["membershipType"].as_str().map(map_membership_type);
    let is_free = body["membershipType"].as_str().is_some_and(|m| {
        matches!(
            m.to_ascii_lowercase().as_str(),
            "free" | "free_trial" | "trial" | "hobby"
        )
    });
    // Paid plans expose billingCycleEnd as the current subscription period end.
    let updated_renewal_date = if is_free {
        None
    } else {
        body["billingCycleEnd"]
            .as_str()
            .and_then(format_renewal_date)
    };

    QuotaRefresh {
        bars,
        reset_time_iso,
        reset_time_label,
        updated_secret: None,
        updated_plan,
        updated_renewal_date,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parses_cursor_usage_summary_for_free_auto_account() {
        let body = serde_json::json!({
            "billingCycleEnd": "2027-01-10T10:29:22.312Z",
            "membershipType": "free",
            "individualUsage": {
                "plan": {
                    "autoPercentUsed": 15,
                    "apiPercentUsed": 0,
                    "totalPercentUsed": 7.5
                }
            }
        });
        let q = parse_cursor_usage(&body);
        assert_eq!(q.updated_plan.as_deref(), Some("Free"));
        assert_eq!(q.bars.len(), 2);
        assert_eq!(q.bars[0].label_key, "autoUsage");
        assert_eq!(q.bars[0].remaining_pct, 85);
        assert_eq!(q.bars[1].label_key, "totalUsage");
        assert_eq!(q.bars[1].remaining_pct, 93);
        assert!(q.reset_time_iso.is_some());
        assert!(!q.reset_time_label.is_empty());
        assert!(q.updated_renewal_date.is_none());
    }

    #[test]
    fn paid_cursor_usage_sets_renewal_from_billing_cycle_end() {
        let body = serde_json::json!({
            "billingCycleEnd": "2027-02-01T10:00:00.000Z",
            "membershipType": "pro",
            "individualUsage": {
                "plan": {
                    "autoPercentUsed": 10,
                    "totalPercentUsed": 20
                }
            }
        });
        let q = parse_cursor_usage(&body);
        assert_eq!(q.updated_plan.as_deref(), Some("Pro"));
        assert!(
            q.updated_renewal_date
                .as_deref()
                .is_some_and(|d| d.starts_with("2027-02-"))
        );
    }

    #[test]
    fn deep_login_params_include_challenge_and_uuid() {
        let params = start_deep_login().unwrap();
        assert!(params.login_url.contains("challenge="));
        assert!(params.login_url.contains(&params.uuid));
        assert!(params.login_url.contains("mode=login"));
        assert!(!params.verifier.is_empty());
    }

    #[test]
    fn same_identity_matches_email_or_auth_id() {
        let saved = serde_json::json!({
            "email": "a@example.com",
            "authId": "user_abc",
            "accessToken": "x"
        });
        let secret = serde_json::json!({
            "email": "other@example.com",
            "authId": "user_abc",
            "accessToken": "y"
        });
        assert!(same_cursor_identity(&saved, "other@example.com", &secret));
        assert!(!same_cursor_identity(
            &saved,
            "other@example.com",
            &serde_json::json!({"email":"z@example.com","authId":"user_other"})
        ));
    }

    #[test]
    fn account_from_tokens_builds_secret_with_refresh() {
        let (account, secret) =
            account_from_tokens("access-tok", "refresh-tok", "user@example.com", false).unwrap();
        assert_eq!(account.email, "user@example.com");
        assert_eq!(account.id, "cursor-userexamplecom");
        assert_eq!(secret["accessToken"], "access-tok");
        assert_eq!(secret["refreshToken"], "refresh-tok");
        assert_eq!(secret["email"], "user@example.com");
    }

    #[test]
    fn import_roundtrip_builds_stable_account_id() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("state.vscdb");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO ItemTable VALUES ('cursorAuth/accessToken', 'tok');
             INSERT INTO ItemTable VALUES ('cursorAuth/refreshToken', 'ref');
             INSERT INTO ItemTable VALUES ('cursorAuth/cachedEmail', 'jayson.czz.cheng@gmail.com');",
        )
        .unwrap();
        // accessToken is not a JWT, so authId stays empty — import still succeeds.
        let (account, secret) = import_from_db(&db).unwrap();
        assert_eq!(account.id, "cursor-jaysonczzchenggm");
        assert_eq!(account.email, "jayson.czz.cheng@gmail.com");
        assert_eq!(secret["refreshToken"], "ref");
    }
}
