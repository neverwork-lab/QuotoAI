//! Cursor browser login, local import, token refresh, and billing-cycle usage.

mod usage;

pub use usage::{fetch_quota, parse_cursor_usage};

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
use crate::providers::decode_jwt_claims;

pub(super) const CURSOR_USAGE_SUMMARY_URL: &str = "https://cursor.com/api/usage-summary";
pub(super) const CURSOR_AUTH_ME_URL: &str = "https://cursor.com/api/auth/me";
const CURSOR_LOGIN_URL: &str = "https://cursor.com/loginDeepControl";
const CURSOR_POLL_URL: &str = "https://api2.cursor.sh/auth/poll";
pub(super) const CURSOR_REFRESH_URL: &str = "https://api2.cursor.sh/auth/refresh";
pub(super) const CURSOR_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Cursor/2.0.0 Chrome/128.0.0.0 Safari/537.36";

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
    let email = usage::resolve_email(http, access).await?;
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

pub(super) fn user_id_from_token(access_token: &str) -> Option<String> {
    let claims = decode_jwt_claims(access_token).ok()?;
    let sub = claims["sub"].as_str()?;
    let uid = sub.rsplit('|').next().unwrap_or(sub);
    if uid.is_empty() {
        None
    } else {
        Some(uid.to_owned())
    }
}

pub(super) fn build_session_cookie(access_token: &str) -> Option<String> {
    let uid = user_id_from_token(access_token)?;
    let raw = format!("{uid}::{access_token}");
    let encoded: String = url::form_urlencoded::byte_serialize(raw.as_bytes()).collect();
    Some(format!("WorkosCursorSessionToken={encoded}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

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
        let (account, secret) = import_from_db(&db).unwrap();
        assert_eq!(account.id, "cursor-jaysonczzchenggm");
        assert_eq!(account.email, "jayson.czz.cheng@gmail.com");
        assert_eq!(secret["refreshToken"], "ref");
    }
}
