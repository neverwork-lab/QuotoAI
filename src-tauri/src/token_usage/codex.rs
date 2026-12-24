//! Codex local session log scanner (`~/.codex/sessions`).

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::domain::ProviderKind;

use super::{
    HISTORY_WINDOW_DAYS, ProviderTokenUsage, TokenTotals, collect_jsonl_files, contains_subslice,
    file_meta_stamp,
};

#[derive(Clone)]
struct CachedCodexFile {
    len: u64,
    mtime_secs: i64,
    total: TokenTotals,
    /// Per-event deltas for files modified today (empty for older archived files).
    events: Vec<(i64, TokenTotals)>,
    has_events: bool,
}

fn codex_cache() -> &'static Mutex<HashMap<PathBuf, CachedCodexFile>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedCodexFile>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn codex_sessions_dir() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(home).join("sessions");
        if p.is_dir() {
            return Some(p);
        }
    }
    let p = dirs::home_dir()?.join(".codex").join("sessions");
    p.is_dir().then_some(p)
}

pub(super) fn scan_codex_dir(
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

    let half_hour_ts = half_hour_ago.timestamp();
    let one_hour_ts = one_hour_ago.timestamp();
    let today_ts = today_start.timestamp();
    let history_cutoff_ts = (Utc::now() - chrono::Duration::days(HISTORY_WINDOW_DAYS)).timestamp();
    let mut total = TokenTotals::default();
    let mut today = TokenTotals::default();
    let mut last_hour = TokenTotals::default();
    let mut last_half_hour = TokenTotals::default();
    let mut session_count = 0usize;

    for path in files {
        let Some((len, mtime_secs)) = file_meta_stamp(&path) else {
            continue;
        };
        // Ignore old archives beyond the recent 7-day window.
        if mtime_secs < history_cutoff_ts {
            continue;
        }
        // Only files actively modified in the last hour need event-level delta scanning.
        let need_events = mtime_secs >= one_hour_ts;

        let cached = {
            let guard = codex_cache().lock().ok();
            guard.and_then(|map| {
                map.get(&path)
                    .filter(|c| {
                        c.len == len && c.mtime_secs == mtime_secs && (!need_events || c.has_events)
                    })
                    .cloned()
            })
        };

        let entry = match cached {
            Some(c) => c,
            None => {
                let fresh = if need_events {
                    let (file_total, events) = parse_codex_session_with_events(&path)
                        .unwrap_or_else(|| (TokenTotals::default(), Vec::new()));
                    CachedCodexFile {
                        len,
                        mtime_secs,
                        total: file_total,
                        events,
                        has_events: true,
                    }
                } else {
                    let file_total = read_codex_tail_total(&path, len).unwrap_or_default();
                    CachedCodexFile {
                        len,
                        mtime_secs,
                        total: file_total,
                        events: Vec::new(),
                        has_events: false,
                    }
                };
                if let Ok(mut map) = codex_cache().lock() {
                    map.insert(path.clone(), fresh.clone());
                }
                fresh
            }
        };

        if !entry.total.is_zero() {
            session_count += 1;
            total.add_assign(&entry.total);
            if need_events {
                for (ts, delta) in &entry.events {
                    if *ts >= today_ts {
                        today.add_assign(delta);
                    }
                    if *ts >= one_hour_ts {
                        last_hour.add_assign(delta);
                    }
                    if *ts >= half_hour_ts {
                        last_half_hour.add_assign(delta);
                    }
                }
            } else if mtime_secs >= today_ts {
                today.add_assign(&entry.total);
            }
        }
    }

    if total.is_zero() {
        return None;
    }
    Some(ProviderTokenUsage {
        provider: ProviderKind::Codex,
        last_half_hour,
        last_hour,
        today,
        total,
        session_count,
    })
}

/// Fast tail reader for Codex rollouts: seeks near EOF (64 KB, fallback 512 KB)
/// to grab the final cumulative `total_token_usage` without reading full files.
fn read_codex_tail_total(path: &Path, len: u64) -> Option<TokenTotals> {
    let mut file = File::open(path).ok()?;
    for window in [64 * 1024u64, 512 * 1024u64] {
        let start = len.saturating_sub(window);
        if file.seek(SeekFrom::Start(start)).is_err() {
            return None;
        }
        let mut buf = Vec::with_capacity((len - start) as usize);
        if file.read_to_end(&mut buf).is_err() {
            return None;
        }
        for raw_line in buf.rsplit(|&b| b == b'\n') {
            if !contains_subslice(raw_line, b"\"token_count\"") {
                continue;
            }
            let Ok(val) = serde_json::from_slice::<Value>(raw_line) else {
                continue;
            };
            if val["payload"]["type"].as_str() != Some("token_count") {
                continue;
            }
            if let Some(totals) =
                parse_codex_usage_obj(&val["payload"]["info"]["total_token_usage"])
                && !totals.is_zero()
            {
                return Some(totals);
            }
        }
        if start == 0 {
            break;
        }
    }
    None
}

fn parse_codex_session_with_events(path: &Path) -> Option<(TokenTotals, Vec<(i64, TokenTotals)>)> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::with_capacity(256 * 1024, file);
    let mut buf = Vec::with_capacity(64 * 1024);
    let mut prev = TokenTotals::default();
    let mut events = Vec::new();

    loop {
        buf.clear();
        let bytes = reader.read_until(b'\n', &mut buf).ok()?;
        if bytes == 0 {
            break;
        }
        if !contains_subslice(&buf, b"\"token_count\"") {
            continue;
        }
        let Ok(val) = serde_json::from_slice::<Value>(&buf) else {
            continue;
        };
        let payload = &val["payload"];
        if payload["type"].as_str() != Some("token_count") {
            continue;
        }
        let Some(curr) = parse_codex_usage_obj(&payload["info"]["total_token_usage"]) else {
            continue;
        };
        let delta = curr.saturating_sub(&prev);
        prev = curr.max_fields(&prev);
        if delta.is_zero() {
            continue;
        }
        if let Some(ts) = val["timestamp"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.timestamp())
        {
            events.push((ts, delta));
        }
    }

    Some((prev, events))
}

fn parse_codex_usage_obj(obj: &Value) -> Option<TokenTotals> {
    if !obj.is_object() {
        return None;
    }
    let input_tokens = obj["input_tokens"].as_u64().unwrap_or(0);
    let output_tokens = obj["output_tokens"].as_u64().unwrap_or(0);
    let cache_read_tokens = obj["cached_input_tokens"].as_u64().unwrap_or(0);
    let cache_write_tokens = obj["cache_write_input_tokens"].as_u64().unwrap_or(0);
    let reasoning_tokens = obj["reasoning_output_tokens"].as_u64().unwrap_or(0);
    let total_tokens = obj["total_tokens"]
        .as_u64()
        .unwrap_or_else(|| input_tokens.saturating_add(output_tokens));
    Some(TokenTotals {
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cache_write_tokens,
        reasoning_tokens,
        total_tokens,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;

    #[test]
    fn codex_session_deduplicates_cumulative_snapshots_and_splits_time_windows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rollout.jsonl");
        let mut f = File::create(&path).unwrap();
        // Event 1: yesterday (1000 input, 800 cached, 200 output)
        writeln!(
            f,
            r#"{{"timestamp":"2026-12-22T10:00:00Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":1000,"cached_input_tokens":800,"cache_write_input_tokens":0,"output_tokens":200,"reasoning_output_tokens":50,"total_tokens":1200}}}}}}}}"#
        )
        .unwrap();
        // Event 2: duplicate heartbeat today (no delta)
        writeln!(
            f,
            r#"{{"timestamp":"2026-12-23T08:00:00Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":1000,"cached_input_tokens":800,"cache_write_input_tokens":0,"output_tokens":200,"reasoning_output_tokens":50,"total_tokens":1200}}}}}}}}"#
        )
        .unwrap();
        // Event 3: today 2h ago (+500 input, +400 cached, +100 output)
        writeln!(
            f,
            r#"{{"timestamp":"2026-12-23T08:30:00Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":1500,"cached_input_tokens":1200,"cache_write_input_tokens":0,"output_tokens":300,"reasoning_output_tokens":70,"total_tokens":1800}}}}}}}}"#
        )
        .unwrap();
        // Event 4: within last hour (+300 input, +250 cached, +50 output)
        writeln!(
            f,
            r#"{{"timestamp":"2026-12-23T10:15:00Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":1800,"cached_input_tokens":1450,"cache_write_input_tokens":0,"output_tokens":350,"reasoning_output_tokens":80,"total_tokens":2150}}}}}}}}"#
        )
        .unwrap();
        drop(f);

        let one_hour_ts = DateTime::parse_from_rfc3339("2026-12-23T09:30:00Z")
            .unwrap()
            .timestamp();
        let today_ts = DateTime::parse_from_rfc3339("2026-12-23T00:00:00Z")
            .unwrap()
            .timestamp();
        let (total, events) = parse_codex_session_with_events(&path).unwrap();
        let mut today = TokenTotals::default();
        let mut hour = TokenTotals::default();
        for (ts, delta) in events {
            if ts >= today_ts {
                today.add_assign(&delta);
            }
            if ts >= one_hour_ts {
                hour.add_assign(&delta);
            }
        }

        assert_eq!(total.total_tokens, 2150);
        assert_eq!(total.cache_read_tokens, 1450);
        assert_eq!(today.total_tokens, 950);
        assert_eq!(today.input_tokens, 800);
        assert_eq!(today.output_tokens, 150);
        assert_eq!(hour.total_tokens, 350);
        assert_eq!(hour.cache_read_tokens, 250);

        let len = fs::metadata(&path).unwrap().len();
        let tail = read_codex_tail_total(&path, len).unwrap();
        assert_eq!(tail.total_tokens, 2150);
    }
}
