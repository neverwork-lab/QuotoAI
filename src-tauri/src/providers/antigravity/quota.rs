//! Antigravity Cloud Code HTTP quota and membership fetching.

use serde_json::Value;

use crate::domain::QuotaBar;
use crate::error::{AppError, Result};
use crate::providers::QuotaRefresh;

use super::quota_parse::{
    CLAUDE_GPT_QUOTA, GEMINI_QUOTA, parse_available_models_quota, parse_cloudcode_quota,
    parse_unified_model_buckets,
};
use super::{
    QUOTA_GRANT_KEY, account_from_bundle, browser, cloudcode_ua, decode_keyring_value,
    read_legacy_file_raw, read_legacy_keyring_raw, resolve_userinfo,
};

const CLOUDCODE_QUOTA_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const CLOUDCODE_PLAN_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const CLOUDCODE_MODELS_URLS: [&str; 2] = [
    "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
    "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
];

fn needs_weekly(bars: &[QuotaBar]) -> bool {
    bars.is_empty()
        || [GEMINI_QUOTA, CLAUDE_GPT_QUOTA].iter().any(|keys| {
            bars.iter().any(|bar| bar.label_key == keys[0])
                && !bars.iter().any(|bar| bar.label_key == keys[1])
        })
}

fn merge_windows(bars: &mut Vec<QuotaBar>, additional: Vec<QuotaBar>) {
    for bar in additional {
        if !bars.iter().any(|old| old.label_key == bar.label_key) {
            bars.push(bar);
        }
    }
    bars.sort_by_key(|bar| match bar.label_key.as_str() {
        "agGemini5h" => 0,
        "agGeminiWeekly" => 1,
        "agClaude5h" => 2,
        _ => 3,
    });
}

pub async fn fetch_quota(http: &reqwest::Client, secret: &mut Value) -> Result<QuotaRefresh> {
    if let Some(updated) = browser::refresh_if_needed(http, secret).await? {
        *secret = updated;
    }
    let mut probe = match fetch_session_quota_probe(http, secret).await {
        Ok(probe) => probe,
        Err(error @ AppError::ProviderHttp { status: 403, .. }) => {
            if secret["unified"].as_bool() == Some(true)
                && let Some(quota) = try_legacy_quota_grants(http, secret).await
            {
                return Ok(quota);
            }
            let Some(access) = secret["token"]["access_token"].as_str() else {
                return Err(error);
            };
            let agent = cloudcode_ua();
            let metadata = fetch_metadata(http, access, &agent).await;
            let (bars, reset_time_iso, reset_time_label) = fetch_available_models_quota(
                http,
                access,
                metadata.as_ref().and_then(project_id),
                &agent,
            )
            .await;
            if bars.is_empty() {
                return Err(error);
            }
            return Ok(QuotaRefresh {
                bars,
                reset_time_iso,
                reset_time_label,
                updated_secret: None,
                updated_plan: metadata.as_ref().and_then(parse_plan),
                updated_renewal_date: None,
            });
        }
        Err(error) => return Err(error),
    };
    if !needs_weekly(&probe.quota.bars) {
        return Ok(probe.quota);
    }

    // A unified grant can return per-model data only. Reuse a non-unified quota
    // grant if it belongs to this account, without replacing the switch grant.
    if secret["unified"].as_bool() == Some(true)
        && let Some(legacy_quota) = try_legacy_quota_grants(http, secret).await
    {
        if probe
            .quota
            .updated_plan
            .as_deref()
            .is_none_or(str::is_empty)
        {
            probe
                .quota
                .updated_plan
                .clone_from(&legacy_quota.updated_plan);
        }
        if probe.quota.bars.is_empty() {
            return Ok(QuotaRefresh {
                updated_plan: probe.quota.updated_plan,
                ..legacy_quota
            });
        }
        merge_windows(&mut probe.quota.bars, legacy_quota.bars);
    }
    if !probe.quota.bars.is_empty() {
        return Ok(probe.quota);
    }

    let mut fallback = probe
        .summary_body
        .as_ref()
        .map(parse_unified_model_buckets)
        .unwrap_or_else(|| (Vec::new(), None, String::new()));
    if fallback.0.is_empty()
        && let Some(access_token) = secret["token"]["access_token"].as_str()
    {
        fallback = fetch_available_models_quota(
            http,
            access_token,
            probe.project.as_deref(),
            &cloudcode_ua(),
        )
        .await;
    }
    if !fallback.0.is_empty() {
        probe.quota.bars = fallback.0;
        probe.quota.reset_time_iso = fallback.1;
        probe.quota.reset_time_label = fallback.2;
    }
    Ok(probe.quota)
}

struct SessionQuotaProbe {
    quota: QuotaRefresh,
    summary_body: Option<Value>,
    project: Option<String>,
}

async fn try_legacy_quota_grants(
    http: &reqwest::Client,
    secret: &mut Value,
) -> Option<QuotaRefresh> {
    let current_rt = secret["token"]["refresh_token"].as_str().map(str::to_owned);
    let candidates = [
        secret
            .get(QUOTA_GRANT_KEY)
            .cloned()
            .filter(Value::is_object),
        read_legacy_keyring_raw().and_then(|raw| decode_keyring_value(&raw).ok()),
        read_legacy_file_raw().and_then(|raw| decode_keyring_value(&raw).ok()),
    ];

    for mut candidate in candidates.into_iter().flatten() {
        if candidate["unified"].as_bool() == Some(true) {
            continue;
        }
        let candidate_rt = candidate["token"]["refresh_token"].as_str();
        if current_rt.is_some() && candidate_rt == current_rt.as_deref() {
            continue;
        }
        if let Ok(Some(refreshed)) = browser::refresh_if_needed(http, &candidate).await {
            candidate = refreshed;
        }
        if let Ok((mut acc, _)) = account_from_bundle(&candidate, false)
            && acc.email == "antigravity@gmail.com"
        {
            resolve_userinfo(http, &mut acc, &mut candidate).await;
        }
        if !can_use_legacy_quota(secret, &candidate) {
            continue;
        }
        if let Ok(legacy_probe) = fetch_session_quota_probe(http, &candidate).await
            && !legacy_probe.quota.bars.is_empty()
        {
            if let Some(obj) = candidate.as_object_mut() {
                obj.remove(QUOTA_GRANT_KEY);
            }
            if let Some(obj) = secret.as_object_mut() {
                obj.insert(QUOTA_GRANT_KEY.into(), candidate);
            }
            return Some(legacy_probe.quota);
        }
    }
    None
}

fn can_use_legacy_quota(current: &Value, legacy: &Value) -> bool {
    const UNKNOWN_EMAIL: &str = "antigravity@gmail.com";
    let Ok((current, _)) = account_from_bundle(current, false) else {
        return false;
    };
    let Ok((legacy_account, _)) = account_from_bundle(legacy, false) else {
        return false;
    };
    legacy["unified"].as_bool() != Some(true)
        && !current.email.eq_ignore_ascii_case(UNKNOWN_EMAIL)
        && current.email.eq_ignore_ascii_case(&legacy_account.email)
}

async fn fetch_session_quota_probe(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<SessionQuotaProbe> {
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
    if !body["groups"].is_array() {
        return Err(AppError::Invalid(
            "Antigravity quota summary is missing groups".into(),
        ));
    }
    let mut summary = parse_cloudcode_quota(&body);
    let mut summary_body = Some(body);
    let metadata = fetch_metadata(http, access_token, &user_agent).await;
    let updated_plan = metadata.as_ref().and_then(parse_plan);
    let project = metadata.as_ref().and_then(project_id).map(str::to_owned);
    if needs_weekly(&summary.0) {
        let payload = project.as_deref().map_or_else(
            || serde_json::json!({}),
            |id| serde_json::json!({"project": id}),
        );
        for url in [
            CLOUDCODE_QUOTA_URL,
            "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
        ] {
            if url == CLOUDCODE_QUOTA_URL && project.is_none() {
                continue;
            }
            let Ok(response) = http
                .post(url)
                .header("User-Agent", &user_agent)
                .bearer_auth(access_token)
                .json(&payload)
                .send()
                .await
                .and_then(reqwest::Response::error_for_status)
            else {
                continue;
            };
            if let Ok(data) = response.json::<Value>().await {
                let extra = parse_cloudcode_quota(&data);
                if summary.0.is_empty() {
                    summary = extra;
                    if !summary.0.is_empty()
                        || summary_body
                            .as_ref()
                            .is_none_or(|b| parse_unified_model_buckets(b).0.is_empty())
                    {
                        summary_body = Some(data);
                    }
                } else {
                    merge_windows(&mut summary.0, extra.0);
                }
                if !needs_weekly(&summary.0) && !summary.0.is_empty() {
                    break;
                }
            }
        }
    }
    let (bars, reset_time_iso, reset_time_label) = summary;

    Ok(SessionQuotaProbe {
        quota: QuotaRefresh {
            bars,
            reset_time_iso,
            reset_time_label,
            updated_secret: None,
            updated_plan,
            // Google One / Antigravity plan APIs do not expose a stable renewal date.
            updated_renewal_date: None,
        },
        summary_body,
        project,
    })
}

async fn fetch_available_models_quota(
    http: &reqwest::Client,
    access_token: &str,
    project: Option<&str>,
    user_agent: &str,
) -> (Vec<QuotaBar>, Option<String>, String) {
    let payload = project.map_or_else(
        || serde_json::json!({}),
        |id| serde_json::json!({ "project": id }),
    );
    for url in CLOUDCODE_MODELS_URLS {
        let Ok(response) = http
            .post(url)
            .header("User-Agent", user_agent)
            .bearer_auth(access_token)
            .json(&payload)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
        else {
            continue;
        };
        if let Ok(body) = response.json::<Value>().await {
            let parsed = parse_available_models_quota(&body);
            if !parsed.0.is_empty() {
                return parsed;
            }
        }
    }
    (Vec::new(), None, String::new())
}

pub async fn fetch_membership(http: &reqwest::Client, secret: &Value) -> Option<String> {
    let access_token = secret["token"]["access_token"].as_str()?;
    parse_plan(&fetch_metadata(http, access_token, &cloudcode_ua()).await?)
}

fn project_id(body: &Value) -> Option<&str> {
    let project = &body["cloudaicompanionProject"];
    project
        .as_str()
        .or_else(|| project["id"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

async fn fetch_metadata(
    http: &reqwest::Client,
    access_token: &str,
    user_agent: &str,
) -> Option<Value> {
    let mut best = None;
    for url in [
        CLOUDCODE_PLAN_URL,
        "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist",
    ] {
        let Ok(resp) = http
            .post(url)
            .header("User-Agent", user_agent)
            .bearer_auth(access_token)
            .json(&serde_json::json!({ "metadata": { "ideType": "ANTIGRAVITY" } }))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
        else {
            continue;
        };
        let Ok(mut data) = resp.json::<Value>().await else {
            continue;
        };
        if parse_plan(&data).is_some_and(|p| !p.is_empty()) {
            if project_id(&data).is_none()
                && let Some(project) = best.as_ref().and_then(project_id)
            {
                data["cloudaicompanionProject"] = Value::String(project.to_owned());
            }
            return Some(data);
        }
        if best.is_none() || project_id(&data).is_some() {
            best = Some(data);
        }
    }
    best
}

fn parse_plan(body: &Value) -> Option<String> {
    for tier in [&body["paidTier"], &body["currentTier"]] {
        for raw in [tier.as_str(), tier["id"].as_str(), tier["name"].as_str()]
            .into_iter()
            .flatten()
        {
            let id = raw.trim().to_ascii_lowercase();
            let words: Vec<_> = id.split(|c: char| !c.is_ascii_alphanumeric()).collect();
            if words.contains(&"ultra") {
                return Some("AI Ultra".into());
            }
            if words.contains(&"plus") {
                return Some("AI Plus".into());
            }
            if words.contains(&"pro") {
                return Some("AI Pro".into());
            }
            if matches!(id.as_str(), "free" | "free-tier") {
                return Some("Free".into());
            }
        }
    }
    if body["allowedTiers"].is_array() {
        // Eligible products do not establish the user's active subscription.
        Some(String::new())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_quota_keeps_primary_and_adds_only_explicit_windows() {
        let bar = |key: &str, pct| QuotaBar {
            label_key: key.into(),
            remaining_pct: pct,
            reset_time_iso: None,
        };
        let mut bars = vec![bar("agGemini5h", 100), bar("agClaude5h", 100)];
        assert!(needs_weekly(&bars));
        merge_windows(
            &mut bars,
            vec![bar("agGemini5h", 12), bar("agGeminiWeekly", 100)],
        );
        assert_eq!(bars.len(), 3);
        assert_eq!(bars[0].remaining_pct, 100);
        assert!(needs_weekly(&bars));
        merge_windows(&mut bars, vec![bar("agClaudeWeekly", 0)]);
        assert!(!needs_weekly(&bars));
        assert_eq!(bars[3].remaining_pct, 0);
    }

    #[test]
    fn legacy_quota_grant_requires_the_same_known_account() {
        let current = serde_json::json!({"unified": true, "id_token_email": "name@example.com"});
        let same = serde_json::json!({"id_token_email": "Name@example.com"});
        let different = serde_json::json!({"id_token_email": "other@example.com"});
        assert!(can_use_legacy_quota(&current, &same));
        assert!(!can_use_legacy_quota(&current, &different));
        assert!(!can_use_legacy_quota(&current, &current));
        assert!(!can_use_legacy_quota(&Value::Null, &Value::Null));
    }

    #[test]
    fn reads_quota_project_from_metadata() {
        for value in [serde_json::json!("demo"), serde_json::json!({"id":"demo"})] {
            assert_eq!(
                project_id(&serde_json::json!({"cloudaicompanionProject":value})),
                Some("demo")
            );
        }
        assert_eq!(
            project_id(&serde_json::json!({"cloudaicompanionProject":" "})),
            None
        );
    }

    #[test]
    fn only_confirmed_tiers_set_the_plan() {
        assert_eq!(
            parse_plan(
                &serde_json::json!({"paidTier":{"id":"standard-tier","name":"Google AI Pro"}})
            )
            .as_deref(),
            Some("AI Pro")
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"currentTier":"ai-ultra-tier"})).as_deref(),
            Some("AI Ultra")
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"paidTier":{"name":"Product preview"}})),
            None
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"allowedTiers":[{"id":"standard-tier"}]})),
            Some(String::new())
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"paidTier":{"id":"ai-plus-tier"}})).as_deref(),
            Some("AI Plus")
        );
    }
}
