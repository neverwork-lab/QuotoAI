//! Codex usage, subscription tier, and OAuth token refresh.

use serde_json::Value;

use crate::domain::QuotaBar;
use crate::error::{AppError, Result};
use crate::providers::{
    QuotaRefresh, decode_jwt_claims, format_renewal_date, format_reset_timestamp,
};

use super::{
    ACCESS_TOKEN_REFRESH_LEAD_SECS, CODEX_OAUTH_CLIENT_ID, OPENAI_TOKEN_URL, SUBSCRIPTIONS_URL,
    WHAM_USAGE_URL, adopt_newer_live_credential, live_refresh_token,
    sync_rotated_token_to_live_if_matching,
};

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

pub(super) async fn refresh_access_token(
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
    if has_secondary && let Some(bar) = parse_window_bar(secondary, has_multiple, "windowWeekly") {
        bars.push(bar);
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

pub(super) fn capitalize_plan(raw: &str) -> String {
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
}
