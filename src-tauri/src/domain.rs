//! Account, billing, quota, and authorization models shared by storage and the frontend.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    Codex,
    Antigravity,
    Claude,
    Cursor,
    Copilot,
    /// Retained so existing registries can deserialize older accounts.
    Muse,
}

impl ProviderKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProviderKind::Codex => "codex",
            ProviderKind::Antigravity => "antigravity",
            ProviderKind::Claude => "claude",
            ProviderKind::Cursor => "cursor",
            ProviderKind::Copilot => "copilot",
            ProviderKind::Muse => "muse",
        }
    }

    pub fn default_plan_and_amount(&self) -> (&'static str, f64) {
        match self {
            ProviderKind::Codex => ("Plus", 20.0),
            ProviderKind::Antigravity => ("AI Plus", 19.99),
            ProviderKind::Claude => ("Pro", 20.0),
            ProviderKind::Cursor => ("Pro", 20.0),
            ProviderKind::Copilot => ("Pro", 10.0),
            ProviderKind::Muse => ("Power", 20.0),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum CurrencyCode {
    NONE,
    USD,
    CNY,
    EUR,
    GBP,
    JPY,
    HKD,
    TWD,
    SGD,
    KRW,
    INR,
    AUD,
    CAD,
    TRY,
    BRL,
    PLN,
    MXN,
    IDR,
    VND,
    PHP,
    THB,
    NGN,
    CUSTOM,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BillingCycle {
    Monthly,
    Quarterly,
    Yearly,
    OneTime,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BillingInfo {
    pub currency: CurrencyCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_currency_symbol: Option<String>,
    pub amount: f64,
    pub cycle: BillingCycle,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_cycle_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaBar {
    /// Frontend translation key or a provider-supplied label for an extra quota group.
    pub label_key: String,
    pub remaining_pct: u8,
    /// Reset time reported for this quota window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_time_iso: Option<String>,
}

/// Account metadata stored in the registry and sent to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRecord {
    pub id: String,
    pub provider: ProviderKind,
    pub name: String,
    pub email: String,
    pub plan: String,
    pub billing: BillingInfo,
    pub renewal_date: String,
    /// Whether this account matches the client's active local credential.
    #[serde(default)]
    pub is_current: bool,
    #[serde(default)]
    pub bars: Vec<QuotaBar>,
    #[serde(default)]
    pub reset_time_iso: Option<String>,
    #[serde(default)]
    pub reset_time_label: String,
    /// Whether the quota snapshot should be treated as out of date.
    #[serde(default)]
    pub stale: bool,
    /// The provider requires fresh credentials before quotas can be refreshed.
    #[serde(default)]
    pub auth_expired: bool,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMetaPatch {
    pub id: String,
    pub name: String,
    pub email: String,
    pub plan: String,
    pub billing: BillingInfo,
    pub renewal_date: String,
}
/// Frontend-safe progress for a login. Account metadata is available after persistence.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthPendingSession {
    pub session_id: String,
    pub provider: ProviderKind,
    pub mode: String, // "oauth" | "device-code"
    pub auth_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_code: Option<String>,
    pub status: String, // "pending" | "completed" | "failed" | "cancelled"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<AccountRecord>,
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_quota_bars_saved_before_window_reset_times() {
        let bar: QuotaBar =
            serde_json::from_str(r#"{"labelKey":"windowWeekly","remainingPct":32}"#).unwrap();
        assert_eq!(bar.remaining_pct, 32);
        assert!(bar.reset_time_iso.is_none());
    }
}
