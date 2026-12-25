//! Pure parsers for Antigravity Cloud Code quota summaries and model buckets.

use serde_json::Value;

use crate::domain::QuotaBar;

pub(super) const GEMINI_QUOTA: [&str; 2] = ["agGemini5h", "agGeminiWeekly"];
pub(super) const CLAUDE_GPT_QUOTA: [&str; 2] = ["agClaude5h", "agClaudeWeekly"];

pub fn parse_cloudcode_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let groups = body["groups"].as_array().cloned().unwrap_or_default();
    let mut bars: Vec<QuotaBar> = Vec::new();
    let mut short_reset = None;
    let mut weekly_reset = None;

    for g in &groups {
        let group_family = quota_family(g["displayName"].as_str().unwrap_or(""));
        let Some(buckets) = g["buckets"].as_array() else {
            continue;
        };

        // Emit 5h before weekly within each group when both are present.
        let mut group_entries: Vec<(&'static str, bool, &Value)> = Vec::new();
        for bucket in buckets {
            let Some((key, is_short)) = resolve_windowed_bucket(group_family, bucket) else {
                continue;
            };
            group_entries.push((key, is_short, bucket));
        }
        group_entries.sort_by_key(|(key, _, _)| match *key {
            "agGemini5h" => 0,
            "agGeminiWeekly" => 1,
            "agClaude5h" => 2,
            "agClaudeWeekly" => 3,
            _ => 4,
        });

        for (key, is_short, bucket) in group_entries {
            // proto3 JSON omits zero values, so a missing fraction means exhausted.
            let frac = bucket["remainingFraction"]
                .as_f64()
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);
            let remaining_pct = (frac * 100.0).round() as u8;
            let reset_time = bucket["resetTime"].as_str().and_then(|iso| {
                chrono::DateTime::parse_from_rfc3339(iso)
                    .ok()
                    .map(|time| (iso, time))
            });
            let reset_iso = reset_time.as_ref().map(|(iso, _)| (*iso).to_owned());
            if let Some(existing) = bars.iter_mut().find(|existing| existing.label_key == key) {
                if remaining_pct < existing.remaining_pct {
                    existing.remaining_pct = remaining_pct;
                    if reset_iso.is_some() {
                        existing.reset_time_iso = reset_iso;
                    }
                } else if existing.reset_time_iso.is_none() && reset_iso.is_some() {
                    existing.reset_time_iso = reset_iso;
                }
            } else {
                bars.push(QuotaBar {
                    label_key: key.to_owned(),
                    remaining_pct,
                    reset_time_iso: reset_iso,
                });
            }
            let reset = if is_short {
                &mut short_reset
            } else {
                &mut weekly_reset
            };
            if reset.is_none() {
                *reset = reset_time;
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

fn resolve_windowed_bucket(
    group_family: Option<[&'static str; 2]>,
    bucket: &Value,
) -> Option<(&'static str, bool)> {
    let bucket_id = bucket["bucketId"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if matches!(bucket_id.as_str(), "argon" | "argon:5h" | "argon:weekly")
        || bucket_id.starts_with("gemini-argon")
    {
        return None;
    }

    let window = bucket["window"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let is_short = if matches!(window.as_str(), "5h" | "hour") {
        true
    } else if matches!(window.as_str(), "weekly" | "week" | "7d") {
        false
    } else if window.is_empty() && (bucket_id.ends_with("-5h") || bucket_id.ends_with(":5h")) {
        true
    } else if window.is_empty()
        && (bucket_id.ends_with("-weekly")
            || bucket_id.ends_with(":weekly")
            || bucket_id.ends_with("-7d")
            || bucket_id.ends_with(":7d"))
    {
        false
    } else {
        return None;
    };

    let family = group_family.or_else(|| {
        if bucket_id.starts_with("gemini-") || bucket_id.starts_with("gemini:") {
            Some(GEMINI_QUOTA)
        } else if bucket_id.starts_with("3p-")
            || bucket_id.starts_with("3p:")
            || bucket_id.starts_with("claude-")
            || bucket_id.starts_with("claude:")
            || bucket_id.starts_with("gpt-")
            || bucket_id.starts_with("gpt:")
        {
            Some(CLAUDE_GPT_QUOTA)
        } else {
            None
        }
    })?;

    Some((if is_short { family[0] } else { family[1] }, is_short))
}

fn quota_family(label: &str) -> Option<[&'static str; 2]> {
    let label = label.trim().to_ascii_lowercase();
    if label.starts_with("gemini") {
        Some(GEMINI_QUOTA)
    } else if label.starts_with("claude") || label.starts_with("gpt") {
        Some(CLAUDE_GPT_QUOTA)
    } else {
        None
    }
}

pub(crate) fn normalize_cached_quota(bars: &mut Vec<QuotaBar>) {
    bars.retain(|bar| {
        GEMINI_QUOTA.contains(&bar.label_key.as_str())
            || CLAUDE_GPT_QUOTA.contains(&bar.label_key.as_str())
    });
}

#[derive(Default)]
struct FamilyQuotaAggregate {
    min_pct: Option<u8>,
    earliest_reset: Option<(String, chrono::DateTime<chrono::FixedOffset>)>,
}

impl FamilyQuotaAggregate {
    fn observe(&mut self, pct: u8, reset_iso: Option<&str>) {
        self.min_pct = Some(self.min_pct.map_or(pct, |prev| prev.min(pct)));
        if let Some(iso) = reset_iso
            && let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(iso)
        {
            let replace = self
                .earliest_reset
                .as_ref()
                .is_none_or(|(_, existing)| parsed < *existing);
            if replace {
                self.earliest_reset = Some((iso.to_owned(), parsed));
            }
        }
    }

    fn into_bar(self, label_key: &str) -> Option<QuotaBar> {
        let remaining_pct = self.min_pct?;
        Some(QuotaBar {
            label_key: label_key.to_owned(),
            remaining_pct,
            reset_time_iso: self.earliest_reset.map(|(iso, _)| iso),
        })
    }
}

fn family_from_model_name(name: &str) -> Option<&'static str> {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty()
        || lower.contains("-disabled")
        || lower.ends_with("_disabled")
        || lower == "gemini-flash-worker-agy"
        || lower.starts_with("chat_")
    {
        return None;
    }
    if lower.contains("gemini") {
        Some("agGemini5h")
    } else if lower.contains("claude") || lower.contains("gpt") {
        Some("agClaude5h")
    } else {
        None
    }
}

fn finish_family_aggregate(
    gemini: FamilyQuotaAggregate,
    claude: FamilyQuotaAggregate,
) -> (Vec<QuotaBar>, Option<String>, String) {
    let mut earliest = gemini.earliest_reset.clone();
    if let Some((iso, dt)) = &claude.earliest_reset
        && earliest
            .as_ref()
            .is_none_or(|(_, existing)| *dt < *existing)
    {
        earliest = Some((iso.clone(), *dt));
    }
    let mut bars = Vec::new();
    if let Some(bar) = gemini.into_bar("agGemini5h") {
        bars.push(bar);
    }
    if let Some(bar) = claude.into_bar("agClaude5h") {
        bars.push(bar);
    }
    let Some((iso, time)) = earliest else {
        return (bars, None, String::new());
    };
    let label = time
        .with_timezone(&chrono::Local)
        .format("%m-%d %H:%M")
        .to_string();
    (bars, Some(iso), label)
}

/// Aggregates per-model buckets returned by unified `retrieveUserQuotaSummary`
/// responses into the standard Gemini and Claude/GPT quota bars.
pub fn parse_unified_model_buckets(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let mut gemini = FamilyQuotaAggregate::default();
    let mut claude = FamilyQuotaAggregate::default();

    for group in body["groups"].as_array().into_iter().flatten() {
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let name = bucket["displayName"]
                .as_str()
                .or_else(|| bucket["bucketId"].as_str())
                .unwrap_or("");
            let Some(key) = family_from_model_name(name) else {
                continue;
            };
            let has_frac = bucket["remainingFraction"].as_f64().is_some();
            let reset_iso = bucket["resetTime"].as_str();
            if !has_frac && reset_iso.is_none() {
                continue;
            }
            let frac = bucket["remainingFraction"]
                .as_f64()
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);
            let pct = (frac * 100.0).round() as u8;
            if key == "agGemini5h" {
                gemini.observe(pct, reset_iso);
            } else {
                claude.observe(pct, reset_iso);
            }
        }
    }

    finish_family_aggregate(gemini, claude)
}

/// Aggregates `fetchAvailableModels` `quotaInfo` entries into the standard
/// Gemini and Claude/GPT quota bars when `retrieveUserQuotaSummary` has no windows.
pub fn parse_available_models_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let mut gemini = FamilyQuotaAggregate::default();
    let mut claude = FamilyQuotaAggregate::default();

    for (model_id, info) in body["models"].as_object().into_iter().flatten() {
        if info["disabled"].as_bool() == Some(true) {
            continue;
        }
        let label = info["displayName"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(model_id);
        let Some(key) = family_from_model_name(label).or_else(|| family_from_model_name(model_id))
        else {
            continue;
        };
        let quota_info = &info["quotaInfo"];
        let has_frac = quota_info["remainingFraction"].as_f64().is_some();
        let reset_iso = quota_info["resetTime"].as_str();
        if !has_frac && reset_iso.is_none() {
            continue;
        }
        let frac = quota_info["remainingFraction"]
            .as_f64()
            .unwrap_or(0.0)
            .clamp(0.0, 1.0);
        let pct = (frac * 100.0).round() as u8;
        if key == "agGemini5h" {
            gemini.observe(pct, reset_iso);
        } else {
            claude.observe(pct, reset_iso);
        }
    }

    finish_family_aggregate(gemini, claude)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::antigravity::{decode_keyring_value, encode_keyring_value};

    #[test]
    fn unified_model_buckets_do_not_create_quota_windows() {
        let (bars, reset, _) = parse_cloudcode_quota(&serde_json::json!({
            "groups": [{"displayName": "All Models", "buckets": [
                {"bucketId": "neon", "displayName": "Gemini Neon", "remainingFraction": 0.75},
                {"bucketId": "carbon", "displayName": "Gemini Carbon"},
                {"bucketId": "opus", "displayName": "Claude Opus", "remainingFraction": 0.6},
                {"bucketId": "gpt", "displayName": "GPT", "remainingFraction": 0.4},
                {"bucketId": "other", "displayName": "Other", "remainingFraction": 0.1}
            ]}]
        }));
        assert!(bars.is_empty());
        assert!(reset.is_none());
    }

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

    #[test]
    fn unified_model_buckets_fallback_aggregates_by_family_minimum() {
        let body = serde_json::json!({
            "groups": [{
                "displayName": "All Models",
                "buckets": [
                    {"bucketId": "neon", "displayName": "Gemini Neon", "remainingFraction": 0.75, "resetTime": "2026-12-16T08:00:00Z"},
                    {"bucketId": "carbon", "displayName": "Gemini Carbon", "remainingFraction": 0.4, "resetTime": "2026-12-16T06:00:00Z"},
                    {"bucketId": "opus", "displayName": "Claude Opus", "remainingFraction": 0.6},
                    {"bucketId": "gpt", "displayName": "GPT", "remainingFraction": 0.25, "resetTime": "2026-12-16T07:00:00Z"},
                    {"bucketId": "other", "displayName": "Other", "remainingFraction": 0.1}
                ]
            }]
        });
        let (bars, iso, label) = parse_unified_model_buckets(&body);
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 40);
        assert_eq!(
            bars[0].reset_time_iso.as_deref(),
            Some("2026-12-16T06:00:00Z")
        );
        assert_eq!(bars[1].label_key, "agClaude5h");
        assert_eq!(bars[1].remaining_pct, 25);
        assert_eq!(iso.as_deref(), Some("2026-12-16T06:00:00Z"));
        assert!(!label.is_empty());
    }

    #[test]
    fn available_models_fallback_aggregates_active_families() {
        let body = serde_json::json!({
            "models": {
                "gemini-3.5-pro": {
                    "displayName": "Gemini Pro",
                    "quotaInfo": { "remainingFraction": 0.85, "resetTime": "2026-12-16T09:00:00Z" }
                },
                "gemini-disabled": {
                    "disabled": true,
                    "quotaInfo": { "remainingFraction": 0.0 }
                },
                "claude-sonnet": {
                    "displayName": "Claude Sonnet",
                    "quotaInfo": { "resetTime": "2026-12-16T05:00:00Z" }
                },
                "model-without-quota": {
                    "displayName": "Gemini Experimental"
                }
            }
        });
        let (bars, iso, _) = parse_available_models_quota(&body);
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 85);
        assert_eq!(bars[1].label_key, "agClaude5h");
        assert_eq!(bars[1].remaining_pct, 0);
        assert_eq!(iso.as_deref(), Some("2026-12-16T05:00:00Z"));
    }

    #[test]
    fn parses_windowed_bucket_ids_and_skips_retired_argon_buckets() {
        let body = serde_json::json!({
            "groups": [
                {
                    "displayName": "All Models",
                    "buckets": [
                        { "bucketId": "gemini-weekly", "remainingFraction": 0.42, "resetTime": "2026-12-23T00:00:00Z" },
                        { "bucketId": "gemini-5h", "remainingFraction": 0.90, "resetTime": "2026-12-16T18:00:00Z" },
                        { "bucketId": "gemini-argon-wtu-weekly", "remainingFraction": 0.05 },
                        { "bucketId": "3p-weekly", "remainingFraction": 0.77, "resetTime": "2026-12-24T00:00:00Z" },
                        { "bucketId": "3p-5h", "remainingFraction": 1.0 }
                    ]
                }
            ]
        });
        let (bars, iso, _) = parse_cloudcode_quota(&body);
        assert_eq!(bars.len(), 4);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 90);
        assert_eq!(bars[1].label_key, "agGeminiWeekly");
        assert_eq!(bars[1].remaining_pct, 42);
        assert_eq!(bars[2].label_key, "agClaude5h");
        assert_eq!(bars[2].remaining_pct, 100);
        assert_eq!(bars[3].label_key, "agClaudeWeekly");
        assert_eq!(bars[3].remaining_pct, 77);
        assert_eq!(iso.as_deref(), Some("2026-12-16T18:00:00Z"));
    }

    #[test]
    fn duplicate_window_buckets_keep_lowest_remaining_percentage() {
        let body = serde_json::json!({
            "groups": [
                {
                    "displayName": "Gemini Models",
                    "buckets": [
                        { "bucketId": "gemini-flash-weekly", "window": "weekly", "remainingFraction": 1.0, "resetTime": "2026-12-28T12:16:44Z" },
                        { "bucketId": "gemini-pro-weekly", "window": "weekly", "remainingFraction": 0.03, "resetTime": "2026-12-28T12:16:44Z" }
                    ]
                }
            ]
        });
        let (bars, _, _) = parse_cloudcode_quota(&body);
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].label_key, "agGeminiWeekly");
        assert_eq!(bars[0].remaining_pct, 3);
    }
}
