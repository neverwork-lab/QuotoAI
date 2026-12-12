use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    Codex,
    Antigravity,
    Claude,
    Cursor,
    Copilot,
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
    pub label_key: String,
    pub remaining_pct: u8,
}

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
    #[serde(default)]
    pub is_current: bool,
    #[serde(default)]
    pub bars: Vec<QuotaBar>,
    #[serde(default)]
    pub reset_time_iso: Option<String>,
    #[serde(default)]
    pub reset_time_label: String,
    #[serde(default)]
    pub stale: bool,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendation {
    pub provider: ProviderKind,
    pub current_id: String,
    pub current_name: String,
    pub target_id: String,
    pub target_name: String,
    pub target_remaining_pct: u8,
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchResult {
    pub switched_to_id: String,
    pub provider: ProviderKind,
    pub verified: bool,
    pub message: String,
    /// True when the provider's desktop client is running and must be restarted to apply the switch.
    #[serde(default)]
    pub client_running: bool,
}

/// Evaluates whether an account has usable primary quota remaining.
pub fn is_account_available(acc: &AccountRecord) -> bool {
    acc.bars
        .first()
        .map(|b| b.remaining_pct > 0)
        .unwrap_or(true)
}

/// Recommends the best alternative account when an active account's primary quota is exhausted.
pub fn compute_recommendation(accounts: &[AccountRecord]) -> Option<Recommendation> {
    let exhausted = accounts.iter().find(|a| {
        a.is_current
            && a.bars
                .first()
                .map(|b| b.remaining_pct == 0)
                .unwrap_or(false)
    })?;

    let best = accounts
        .iter()
        .filter(|a| {
            a.provider == exhausted.provider
                && a.id != exhausted.id
                && a.bars.first().map(|b| b.remaining_pct > 0).unwrap_or(false)
        })
        .max_by_key(|a| a.bars.first().map(|b| b.remaining_pct).unwrap_or(0))?;

    Some(Recommendation {
        provider: exhausted.provider,
        current_id: exhausted.id.clone(),
        current_name: exhausted.name.clone(),
        target_id: best.id.clone(),
        target_name: best.name.clone(),
        target_remaining_pct: best.bars.first().map(|b| b.remaining_pct).unwrap_or(0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_acc(id: &str, provider: ProviderKind, current: bool, pct: u8) -> AccountRecord {
        AccountRecord {
            id: id.into(),
            provider,
            name: id.into(),
            email: format!("{id}@example.com"),
            plan: "Plus".into(),
            billing: BillingInfo {
                currency: CurrencyCode::USD,
                custom_currency_symbol: None,
                amount: 20.0,
                cycle: BillingCycle::Monthly,
                custom_cycle_label: None,
            },
            renewal_date: "2027-01-01".into(),
            is_current: current,
            bars: vec![QuotaBar {
                label_key: "window5h".into(),
                remaining_pct: pct,
            }],
            reset_time_iso: None,
            reset_time_label: String::new(),
            stale: false,
            last_error: None,
        }
    }

    #[test]
    fn recommends_highest_remaining_same_provider() {
        let accounts = vec![
            sample_acc("c1", ProviderKind::Codex, true, 0),
            sample_acc("c2", ProviderKind::Codex, false, 40),
            sample_acc("c3", ProviderKind::Codex, false, 95),
            sample_acc("a1", ProviderKind::Antigravity, false, 100),
        ];
        let rec = compute_recommendation(&accounts).expect("should recommend c3");
        assert_eq!(rec.target_id, "c3");
        assert_eq!(rec.target_remaining_pct, 95);
    }

    #[test]
    fn returns_none_when_current_still_has_quota() {
        let accounts = vec![
            sample_acc("c1", ProviderKind::Codex, true, 50),
            sample_acc("c2", ProviderKind::Codex, false, 100),
        ];
        assert!(compute_recommendation(&accounts).is_none());
    }
}
