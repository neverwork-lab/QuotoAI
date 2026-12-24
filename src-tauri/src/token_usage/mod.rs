//! Local session log scanner for real token consumption (input, output, cache)
//! across Codex (`~/.codex/sessions`) and Claude Code (`~/.claude/projects`).
//!
//! Uses file-size/mtime caching and tail-seeking on historical Codex rollouts
//! so multi-gigabyte session archives scan in milliseconds.

mod claude;
mod codex;

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::{DateTime, Local, TimeZone, Utc};
use serde::Serialize;

use crate::domain::ProviderKind;
use crate::error::Result;

pub(crate) const HISTORY_WINDOW_DAYS: i64 = 7;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenTotals {
    /// Total prompt tokens (including cached input tokens).
    pub input_tokens: u64,
    /// Total completion tokens (including reasoning tokens when reported).
    pub output_tokens: u64,
    /// Prompt tokens served from cache.
    pub cache_read_tokens: u64,
    /// Prompt tokens written to cache.
    pub cache_write_tokens: u64,
    /// Reasoning output tokens (subset of output_tokens when reported).
    pub reasoning_tokens: u64,
    /// Total tokens (`input_tokens + output_tokens` or provider-reported total).
    pub total_tokens: u64,
}

impl TokenTotals {
    pub(crate) fn is_zero(&self) -> bool {
        self.total_tokens == 0
            && self.input_tokens == 0
            && self.output_tokens == 0
            && self.cache_read_tokens == 0
            && self.cache_write_tokens == 0
    }

    pub(crate) fn add_assign(&mut self, other: &Self) {
        self.input_tokens = self.input_tokens.saturating_add(other.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        self.cache_read_tokens = self
            .cache_read_tokens
            .saturating_add(other.cache_read_tokens);
        self.cache_write_tokens = self
            .cache_write_tokens
            .saturating_add(other.cache_write_tokens);
        self.reasoning_tokens = self.reasoning_tokens.saturating_add(other.reasoning_tokens);
        self.total_tokens = self.total_tokens.saturating_add(other.total_tokens);
    }

    pub(crate) fn saturating_sub(&self, earlier: &Self) -> Self {
        Self {
            input_tokens: self.input_tokens.saturating_sub(earlier.input_tokens),
            output_tokens: self.output_tokens.saturating_sub(earlier.output_tokens),
            cache_read_tokens: self
                .cache_read_tokens
                .saturating_sub(earlier.cache_read_tokens),
            cache_write_tokens: self
                .cache_write_tokens
                .saturating_sub(earlier.cache_write_tokens),
            reasoning_tokens: self
                .reasoning_tokens
                .saturating_sub(earlier.reasoning_tokens),
            total_tokens: self.total_tokens.saturating_sub(earlier.total_tokens),
        }
    }

    pub(crate) fn max_fields(&self, other: &Self) -> Self {
        Self {
            input_tokens: self.input_tokens.max(other.input_tokens),
            output_tokens: self.output_tokens.max(other.output_tokens),
            cache_read_tokens: self.cache_read_tokens.max(other.cache_read_tokens),
            cache_write_tokens: self.cache_write_tokens.max(other.cache_write_tokens),
            reasoning_tokens: self.reasoning_tokens.max(other.reasoning_tokens),
            total_tokens: self.total_tokens.max(other.total_tokens),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTokenUsage {
    pub provider: ProviderKind,
    pub last_half_hour: TokenTotals,
    pub last_hour: TokenTotals,
    pub today: TokenTotals,
    pub total: TokenTotals,
    pub session_count: usize,
}

#[tauri::command]
pub async fn get_local_token_usage() -> Result<Vec<ProviderTokenUsage>> {
    let usage = tokio::task::spawn_blocking(collect_all_local_token_usage)
        .await
        .unwrap_or_default();
    Ok(usage)
}

fn collect_all_local_token_usage() -> Vec<ProviderTokenUsage> {
    let now = Utc::now();
    let half_hour_ago = now - chrono::Duration::minutes(30);
    let one_hour_ago = now - chrono::Duration::hours(1);
    let today_start = local_start_of_day_utc();

    let mut results = Vec::new();
    if let Some(dir) = codex::codex_sessions_dir()
        && let Some(usage) = codex::scan_codex_dir(&dir, half_hour_ago, one_hour_ago, today_start)
    {
        results.push(usage);
    }
    if let Some(dir) = claude::claude_projects_dir()
        && let Some(usage) = claude::scan_claude_dir(&dir, half_hour_ago, one_hour_ago, today_start)
    {
        results.push(usage);
    }
    results
}

fn local_start_of_day_utc() -> DateTime<Utc> {
    let now_local = Local::now();
    let naive = now_local
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap_or_else(|| now_local.naive_local());
    Local
        .from_local_datetime(&naive)
        .single()
        .or_else(|| Local.from_local_datetime(&naive).earliest())
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|| Utc::now() - chrono::Duration::hours(24))
}

pub(crate) fn collect_jsonl_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push(path);
        }
    }
}

pub(crate) fn file_meta_stamp(path: &Path) -> Option<(u64, i64)> {
    let meta = fs::metadata(path).ok()?;
    let len = meta.len();
    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    Some((len, mtime_secs))
}

pub(crate) fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_totals_arithmetic_saturates_and_tracks_zero() {
        let mut a = TokenTotals::default();
        assert!(a.is_zero());

        let b = TokenTotals {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 40,
            cache_write_tokens: 10,
            reasoning_tokens: 20,
            total_tokens: 150,
        };
        a.add_assign(&b);
        assert!(!a.is_zero());
        assert_eq!(a, b);

        let earlier = TokenTotals {
            input_tokens: 120,
            output_tokens: 20,
            cache_read_tokens: 40,
            cache_write_tokens: 0,
            reasoning_tokens: 5,
            total_tokens: 140,
        };
        let delta = a.saturating_sub(&earlier);
        assert_eq!(delta.input_tokens, 0);
        assert_eq!(delta.output_tokens, 30);
        assert_eq!(delta.total_tokens, 10);

        let maxed = a.max_fields(&earlier);
        assert_eq!(maxed.input_tokens, 120);
        assert_eq!(maxed.output_tokens, 50);
    }

    #[test]
    fn contains_subslice_handles_empty_and_boundaries() {
        assert!(!contains_subslice(b"hello", b""));
        assert!(!contains_subslice(b"hi", b"hello"));
        assert!(contains_subslice(b"hello world", b"world"));
        assert!(!contains_subslice(b"hello world", b"rust"));
    }
}
