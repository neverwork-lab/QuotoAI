//! Concise tray tooltip and summary line formatting.

use serde_json::Value;

use crate::domain::{AccountRecord, ProviderKind, QuotaBar};

/// Maximum tooltip length accepted by Windows `NOTIFYICONDATAW.szTip` (128 minus NUL).
const MAX_WINDOWS_TOOLTIP_UTF16: usize = 127;

fn provider_order(provider: ProviderKind) -> usize {
    match provider {
        ProviderKind::Codex => 0,
        ProviderKind::Antigravity => 1,
        ProviderKind::Claude => 2,
        ProviderKind::Cursor => 3,
        ProviderKind::Copilot => 4,
        ProviderKind::Muse => 5,
    }
}

fn provider_display_name(provider: ProviderKind) -> &'static str {
    match provider {
        ProviderKind::Codex => "Codex",
        ProviderKind::Antigravity => "Antigravity",
        ProviderKind::Claude => "Claude",
        ProviderKind::Cursor => "Cursor",
        ProviderKind::Copilot => "Copilot",
        ProviderKind::Muse => "Muse",
    }
}

fn format_window_pct(prefix: &str, pct: u8) -> String {
    if prefix.is_empty() {
        format!("{pct}%")
    } else {
        format!("{prefix} {pct}%")
    }
}

fn bar_prefix(label_key: &str) -> &str {
    match label_key {
        "window5h" => "5h",
        "windowWeekly" | "weeklyTokens" => "1w",
        "windowPrimary" => "",
        "autoUsage" => "Auto",
        "totalUsage" => "Total",
        "monthlyQuota" => "1m",
        "fastRequests" => "Fast",
        "premiumRequests" => "Prem",
        "chatCompletions" => "Chat",
        other => other,
    }
}

#[derive(Default)]
pub(super) struct TraySummaryFilter {
    include_all_accounts: bool,
    show_account_name: bool,
    hidden_providers: Vec<String>,
    hidden_quotas: Vec<(String, Vec<String>)>,
}

impl TraySummaryFilter {
    pub(super) fn from_preferences(preferences: Option<&Value>) -> Self {
        let Some(tray) = preferences.and_then(|p| p.get("trayAppearance")) else {
            return Self::default();
        };
        let include_all_accounts = tray.get("scope").and_then(Value::as_str) == Some("all");
        let show_account_name = tray
            .get("showAccountName")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let hidden_providers = tray
            .get("hiddenProviders")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let hidden_quotas = tray
            .get("hiddenQuotas")
            .and_then(Value::as_object)
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| {
                        let list = v
                            .as_array()?
                            .iter()
                            .filter_map(Value::as_str)
                            .map(ToOwned::to_owned)
                            .collect();
                        Some((k.clone(), list))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            include_all_accounts,
            show_account_name,
            hidden_providers,
            hidden_quotas,
        }
    }

    fn is_provider_visible(&self, provider: ProviderKind) -> bool {
        !self.hidden_providers.iter().any(|p| p == provider.as_str())
    }

    fn is_quota_visible(&self, provider: ProviderKind, key: &str) -> bool {
        !self
            .hidden_quotas
            .iter()
            .find(|(p, _)| p == provider.as_str())
            .is_some_and(|(_, keys)| keys.iter().any(|k| k == key))
    }
}

fn push_antigravity_lines(
    account: &AccountRecord,
    filter: &TraySummaryFilter,
    suffix: &str,
    lines: &mut Vec<String>,
) {
    let mut gemini_parts = Vec::new();
    let mut claude_parts = Vec::new();
    for bar in &account.bars {
        if !filter.is_quota_visible(ProviderKind::Antigravity, &bar.label_key) {
            continue;
        }
        match bar.label_key.as_str() {
            "agGemini5h" => gemini_parts.push(format_window_pct("5h", bar.remaining_pct)),
            "agGeminiWeekly" => gemini_parts.push(format_window_pct("1w", bar.remaining_pct)),
            "agClaude5h" => claude_parts.push(format_window_pct("5h", bar.remaining_pct)),
            "agClaudeWeekly" => claude_parts.push(format_window_pct("1w", bar.remaining_pct)),
            _ => {}
        }
    }
    match (gemini_parts.is_empty(), claude_parts.is_empty()) {
        (false, false) => {
            lines.push(format!(
                "Antigravity{suffix} Gemini: {}",
                gemini_parts.join(", ")
            ));
            lines.push(format!(
                "Antigravity{suffix} Claude: {}",
                claude_parts.join(", ")
            ));
        }
        (false, true) => {
            lines.push(format!("Antigravity{suffix}: {}", gemini_parts.join(", ")));
        }
        (true, false) => {
            lines.push(format!("Antigravity{suffix}: {}", claude_parts.join(", ")));
        }
        (true, true) => {
            lines.push(format!("Antigravity{suffix}: 待刷新"));
        }
    }
}

fn format_standard_bars(
    provider: ProviderKind,
    bars: &[QuotaBar],
    filter: &TraySummaryFilter,
) -> String {
    let visible: Vec<_> = bars
        .iter()
        .filter(|bar| filter.is_quota_visible(provider, &bar.label_key))
        .take(2)
        .collect();
    if visible.is_empty() {
        return "待刷新".to_owned();
    }
    visible
        .into_iter()
        .map(|bar| format_window_pct(bar_prefix(&bar.label_key), bar.remaining_pct))
        .collect::<Vec<_>>()
        .join(", ")
}

pub(super) fn format_tray_summary_lines(
    accounts: &[AccountRecord],
    filter: &TraySummaryFilter,
) -> Vec<String> {
    let mut selected: Vec<&AccountRecord> = accounts
        .iter()
        .filter(|a| {
            (filter.include_all_accounts || a.is_current) && filter.is_provider_visible(a.provider)
        })
        .collect();
    if selected.is_empty() {
        return Vec::new();
    }
    selected.sort_by_key(|a| (provider_order(a.provider), !a.is_current));

    let mut lines = Vec::new();
    for account in selected {
        let provider_name = provider_display_name(account.provider);
        let suffix = if filter.include_all_accounts
            && filter.show_account_name
            && !account.name.is_empty()
        {
            format!(" ({})", account.name)
        } else {
            String::new()
        };
        if account.auth_expired {
            lines.push(format!("{provider_name}{suffix}: 登录过期"));
            continue;
        }
        if account.provider == ProviderKind::Antigravity {
            push_antigravity_lines(account, filter, &suffix, &mut lines);
            continue;
        }
        lines.push(format!(
            "{provider_name}{suffix}: {}",
            format_standard_bars(account.provider, &account.bars, filter)
        ));
    }
    lines
}

/// Builds a concise multi-line tray summary (used for tests and Linux SNI tooltip/menu).
#[allow(dead_code)]
pub fn format_tooltip(accounts: &[AccountRecord], fallback: &str, is_dev: bool) -> String {
    format_tooltip_with_prefs(accounts, None, fallback, is_dev)
}

#[allow(dead_code)]
pub(super) fn format_tooltip_with_prefs(
    accounts: &[AccountRecord],
    preferences: Option<&Value>,
    fallback: &str,
    is_dev: bool,
) -> String {
    let filter = TraySummaryFilter::from_preferences(preferences);
    let mut lines = format_tray_summary_lines(accounts, &filter);
    if lines.is_empty() {
        return cap_utf16(fallback, MAX_WINDOWS_TOOLTIP_UTF16);
    }
    if is_dev && let Some(first) = lines.first_mut() {
        *first = format!("[DEV] {first}");
    }
    cap_utf16(&lines.join("\n"), MAX_WINDOWS_TOOLTIP_UTF16)
}

#[allow(dead_code)]
fn cap_utf16(text: &str, max_units: usize) -> String {
    if text.encode_utf16().count() <= max_units {
        return text.to_owned();
    }
    let limit = max_units.saturating_sub(1);
    let mut out = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let units = ch.len_utf16();
        if used + units > limit {
            break;
        }
        out.push(ch);
        used += units;
    }
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{BillingCycle, BillingInfo, CurrencyCode};
    use serde_json::json;

    fn stub_account(
        provider: ProviderKind,
        is_current: bool,
        bars: Vec<(&str, u8)>,
    ) -> AccountRecord {
        AccountRecord {
            id: format!("{}-1", provider.as_str()),
            provider,
            name: "test".into(),
            email: "test@example.com".into(),
            plan: "Plus".into(),
            billing: BillingInfo {
                currency: CurrencyCode::USD,
                custom_currency_symbol: None,
                amount: 20.0,
                cycle: BillingCycle::Monthly,
                custom_cycle_label: None,
            },
            renewal_date: String::new(),
            is_current,
            bars: bars
                .into_iter()
                .map(|(label_key, remaining_pct)| QuotaBar {
                    label_key: label_key.into(),
                    remaining_pct,
                    reset_time_iso: None,
                })
                .collect(),
            reset_time_iso: None,
            reset_time_label: String::new(),
            stale: false,
            auth_expired: false,
            last_error: None,
        }
    }

    #[test]
    fn falls_back_to_product_name_without_active_accounts() {
        let inactive = stub_account(ProviderKind::Codex, false, vec![("window5h", 80)]);
        assert_eq!(format_tooltip(&[], "QuotoAI", false), "QuotoAI");
        assert_eq!(
            format_tooltip(&[inactive], "QuotoAI Dev", true),
            "QuotoAI Dev"
        );
    }

    #[test]
    fn formats_codex_and_antigravity_active_quotas() {
        let inactive_codex = stub_account(ProviderKind::Codex, false, vec![("window5h", 99)]);
        let active_ag = stub_account(
            ProviderKind::Antigravity,
            true,
            vec![("agGemini5h", 30), ("agGeminiWeekly", 40)],
        );
        let active_codex = stub_account(
            ProviderKind::Codex,
            true,
            vec![("window5h", 30), ("windowWeekly", 40)],
        );

        let tip = format_tooltip(
            &[inactive_codex, active_ag.clone(), active_codex.clone()],
            "QuotoAI",
            false,
        );
        assert_eq!(tip, "Codex: 5h 30%, 1w 40%\nAntigravity: 5h 30%, 1w 40%");

        let dual_ag = stub_account(
            ProviderKind::Antigravity,
            true,
            vec![
                ("agGemini5h", 90),
                ("agGeminiWeekly", 50),
                ("agClaude5h", 100),
                ("agClaudeWeekly", 0),
            ],
        );
        let dev_tip = format_tooltip(&[dual_ag, active_codex], "QuotoAI Dev", true);
        assert_eq!(
            dev_tip,
            "[DEV] Codex: 5h 30%, 1w 40%\nAntigravity Gemini: 5h 90%, 1w 50%\nAntigravity Claude: 5h 100%, 1w 0%"
        );
    }

    #[test]
    fn formats_expired_and_empty_quota_states() {
        let mut expired = stub_account(ProviderKind::Codex, true, vec![("window5h", 50)]);
        expired.auth_expired = true;
        let empty_ag = stub_account(ProviderKind::Antigravity, true, vec![]);

        let tip = format_tooltip(&[expired, empty_ag], "QuotoAI", false);
        assert_eq!(tip, "Codex: 登录过期\nAntigravity: 待刷新");
    }

    #[test]
    fn caps_tooltip_within_windows_utf16_limit() {
        let long_accounts = vec![
            stub_account(
                ProviderKind::Codex,
                true,
                vec![("window5h", 100), ("windowWeekly", 100)],
            ),
            stub_account(
                ProviderKind::Antigravity,
                true,
                vec![
                    ("agGemini5h", 100),
                    ("agGeminiWeekly", 100),
                    ("agClaude5h", 100),
                    ("agClaudeWeekly", 100),
                ],
            ),
            stub_account(
                ProviderKind::Claude,
                true,
                vec![("window5h", 100), ("windowWeekly", 100)],
            ),
            stub_account(
                ProviderKind::Cursor,
                true,
                vec![("fastRequests", 100), ("monthlyQuota", 100)],
            ),
            stub_account(
                ProviderKind::Copilot,
                true,
                vec![("premiumRequests", 100), ("chatCompletions", 100)],
            ),
        ];
        let tip = format_tooltip(&long_accounts, "QuotoAI", true);
        assert!(tip.encode_utf16().count() <= MAX_WINDOWS_TOOLTIP_UTF16);
        assert!(tip.ends_with('…'));

        let cjk = "中文测试内容".repeat(40);
        let capped_cjk = cap_utf16(&cjk, MAX_WINDOWS_TOOLTIP_UTF16);
        assert!(capped_cjk.encode_utf16().count() <= MAX_WINDOWS_TOOLTIP_UTF16);
        assert!(capped_cjk.ends_with('…'));
    }

    #[test]
    fn respects_tray_appearance_filters_in_summary_lines() {
        let mut standby = stub_account(ProviderKind::Codex, false, vec![("window5h", 88)]);
        standby.name = "backup".into();
        let mut active = stub_account(
            ProviderKind::Codex,
            true,
            vec![("window5h", 30), ("windowWeekly", 40)],
        );
        active.name = "main".into();
        let ag = stub_account(
            ProviderKind::Antigravity,
            true,
            vec![("agGemini5h", 75), ("agClaude5h", 90)],
        );

        let prefs = json!({
            "trayAppearance": {
                "scope": "all",
                "showAccountName": true,
                "hiddenProviders": ["antigravity"],
                "hiddenQuotas": {
                    "codex": ["window5h"]
                }
            }
        });
        let filter = TraySummaryFilter::from_preferences(Some(&prefs));
        let lines = format_tray_summary_lines(&[standby, active, ag], &filter);
        assert_eq!(
            lines,
            vec!["Codex (main): 1w 40%", "Codex (backup): 待刷新"]
        );
    }
}
