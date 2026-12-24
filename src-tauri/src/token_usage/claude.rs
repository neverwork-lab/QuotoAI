//! Claude Code local session log scanner (`~/.claude/projects`).

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::domain::ProviderKind;

use super::{
    HISTORY_WINDOW_DAYS, ProviderTokenUsage, TokenTotals, collect_jsonl_files, contains_subslice,
    file_meta_stamp,
};

pub(super) fn claude_projects_dir() -> Option<PathBuf> {
    let p = dirs::home_dir()?.join(".claude").join("projects");
    p.is_dir().then_some(p)
}

pub(super) fn scan_claude_dir(
    dir: &Path,
    half_hour_ago: DateTime<Utc>,
    one_hour_ago: DateTime<Utc>,
    today_start: DateTime<Utc>,
) -> Option<ProviderTokenUsage> {
    let mut files = Vec::new();
    collect_jsonl_files(dir, &mut files);
    if files.is_empty() {
        return None;
    }

    let history_cutoff_ts = (Utc::now() - chrono::Duration::days(HISTORY_WINDOW_DAYS)).timestamp();
    let mut total = TokenTotals::default();
    let mut today = TokenTotals::default();
    let mut last_hour = TokenTotals::default();
    let mut last_half_hour = TokenTotals::default();
    let mut session_count = 0usize;

    for path in files {
        let Some((_, mtime_secs)) = file_meta_stamp(&path) else {
            continue;
        };
        if mtime_secs < history_cutoff_ts {
            continue;
        }
        if let Some((file_total, file_today, file_hour, file_half_hour)) =
            parse_claude_session_file(&path, half_hour_ago, one_hour_ago, today_start)
            && !file_total.is_zero()
        {
            session_count += 1;
            total.add_assign(&file_total);
            today.add_assign(&file_today);
            last_hour.add_assign(&file_hour);
            last_half_hour.add_assign(&file_half_hour);
        }
    }

    if total.is_zero() {
        return None;
    }
    Some(ProviderTokenUsage {
        provider: ProviderKind::Claude,
        last_half_hour,
        last_hour,
        today,
        total,
        session_count,
    })
}

fn parse_claude_session_file(
    path: &Path,
    half_hour_ago: DateTime<Utc>,
    one_hour_ago: DateTime<Utc>,
    today_start: DateTime<Utc>,
) -> Option<(TokenTotals, TokenTotals, TokenTotals, TokenTotals)> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut buf = Vec::with_capacity(16 * 1024);
    let mut by_message: HashMap<String, (TokenTotals, Option<DateTime<Utc>>)> = HashMap::new();
    let mut anonymous_seq = 0usize;

    loop {
        buf.clear();
        let bytes = reader.read_until(b'\n', &mut buf).ok()?;
        if bytes == 0 {
            break;
        }
        if !contains_subslice(&buf, b"\"usage\"") {
            continue;
        }
        let Ok(val) = serde_json::from_slice::<Value>(&buf) else {
            continue;
        };
        let usage = if val["message"]["usage"].is_object() {
            &val["message"]["usage"]
        } else if val["usage"].is_object() {
            &val["usage"]
        } else {
            continue;
        };
        let Some(parsed) = parse_claude_usage_obj(usage) else {
            continue;
        };
        if parsed.is_zero() {
            continue;
        }
        let ts = val["timestamp"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.with_timezone(&Utc));
        let key = val["message"]["id"]
            .as_str()
            .or_else(|| val["requestId"].as_str())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| {
                anonymous_seq += 1;
                format!("anon-{anonymous_seq}")
            });
        by_message
            .entry(key)
            .and_modify(|(existing, existing_ts)| {
                *existing = existing.max_fields(&parsed);
                if ts.is_some() {
                    *existing_ts = ts;
                }
            })
            .or_insert((parsed, ts));
    }

    let mut total = TokenTotals::default();
    let mut today = TokenTotals::default();
    let mut last_hour = TokenTotals::default();
    let mut last_half_hour = TokenTotals::default();
    for (usage, ts) in by_message.into_values() {
        total.add_assign(&usage);
        if let Some(ts) = ts {
            if ts >= today_start {
                today.add_assign(&usage);
            }
            if ts >= one_hour_ago {
                last_hour.add_assign(&usage);
            }
            if ts >= half_hour_ago {
                last_half_hour.add_assign(&usage);
            }
        }
    }
    Some((total, today, last_hour, last_half_hour))
}

fn parse_claude_usage_obj(obj: &Value) -> Option<TokenTotals> {
    if !obj.is_object() {
        return None;
    }
    let uncached_input = obj["input_tokens"].as_u64().unwrap_or(0);
    let output_tokens = obj["output_tokens"].as_u64().unwrap_or(0);
    let cache_read_tokens = obj["cache_read_input_tokens"].as_u64().unwrap_or(0);
    let cache_write_tokens = obj["cache_creation_input_tokens"].as_u64().unwrap_or(0);
    let input_tokens = uncached_input
        .saturating_add(cache_read_tokens)
        .saturating_add(cache_write_tokens);
    let total_tokens = input_tokens.saturating_add(output_tokens);
    Some(TokenTotals {
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cache_write_tokens,
        reasoning_tokens: 0,
        total_tokens,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn claude_session_deduplicates_streaming_message_ids() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.jsonl");
        let mut f = File::create(&path).unwrap();
        writeln!(
            f,
            r#"{{"timestamp":"2026-12-23T10:10:00Z","message":{{"id":"msg_1","usage":{{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":500,"cache_creation_input_tokens":50}}}}}}"#
        )
        .unwrap();
        writeln!(
            f,
            r#"{{"timestamp":"2026-12-23T10:10:02Z","message":{{"id":"msg_1","usage":{{"input_tokens":100,"output_tokens":80,"cache_read_input_tokens":500,"cache_creation_input_tokens":50}}}}}}"#
        )
        .unwrap();

        let half_hour_ago = DateTime::parse_from_rfc3339("2026-12-23T10:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let one_hour_ago = DateTime::parse_from_rfc3339("2026-12-23T09:30:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let today_start = DateTime::parse_from_rfc3339("2026-12-23T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let (total, today, hour, half_hour) =
            parse_claude_session_file(&path, half_hour_ago, one_hour_ago, today_start).unwrap();

        assert_eq!(total.input_tokens, 650);
        assert_eq!(total.output_tokens, 80);
        assert_eq!(total.cache_read_tokens, 500);
        assert_eq!(total.cache_write_tokens, 50);
        assert_eq!(total.total_tokens, 730);
        assert_eq!(today.total_tokens, 730);
        assert_eq!(hour.total_tokens, 730);
        assert_eq!(half_hour.total_tokens, 730);
    }
}
