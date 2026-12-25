//! Cursor token refresh, email resolution, and usage-summary parsing.

use serde_json::Value;

use crate::domain::QuotaBar;
use crate::error::{AppError, Result};
use crate::providers::{
    QuotaRefresh, decode_jwt_claims, format_renewal_date, format_reset_timestamp,
};

use super::{
    CURSOR_AUTH_ME_URL, CURSOR_REFRESH_URL, CURSOR_USAGE_SUMMARY_URL, CURSOR_USER_AGENT,
    build_session_cookie, user_id_from_token,
};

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

pub(super) async fn resolve_email(http: &reqwest::Client, access_token: &str) -> Result<String> {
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
        "plus" => "Plus".into(),
        "premium" => "Premium".into(),
        "super" => "Super".into(),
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
}
