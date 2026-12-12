use crate::domain::{AccountRecord, ProviderKind, SwitchResult};
use crate::error::{AppError, Result};
use crate::providers;
use crate::vault::Vault;

/// Executes an atomic transactional account switch:
/// 1. Load target account & secret from encrypted vault
/// 2. Apply provider credential swap (capturing backup)
/// 3. Verify the written credentials on disk / keyring / SQLite
/// 4. On any failure, automatically roll back to the captured backup
/// 5. Persist updated `is_current` state in `accounts.json`
pub fn switch_account(vault: &Vault, target_id: &str) -> Result<SwitchResult> {
    let mut accounts = vault.load_accounts()?;
    let target = accounts
        .iter()
        .find(|a| a.id == target_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(target_id.to_owned()))?;

    if !providers::supports_switch(target.provider) {
        return Err(AppError::Invalid(format!(
            "In-app switching is not supported for {} yet (quota viewing only)",
            target.provider.as_str()
        )));
    }

    let secret = vault
        .get_secret(target_id)?
        .ok_or_else(|| AppError::NotFound(format!("Secret missing for {target_id}")))?;

    let backup = providers::apply_switch(target.provider, &secret)?;
    let verified = match providers::verify_switch(target.provider, &secret) {
        Ok(true) => true,
        Ok(false) => {
            let _ = providers::rollback_switch(backup);
            return Err(AppError::SwitchRolledBack(
                "Post-write credential verification failed".into(),
            ));
        }
        Err(err) => {
            let _ = providers::rollback_switch(backup);
            return Err(AppError::SwitchRolledBack(err.to_string()));
        }
    };

    mark_current_account(&mut accounts, target.provider, target_id);
    vault.save_accounts(&accounts)?;

    Ok(SwitchResult {
        switched_to_id: target.id,
        provider: target.provider,
        verified,
        client_running: false,
        message: format!("Switched {} to {}", target.provider.as_str(), target.name),
    })
}

pub fn mark_current_account(
    accounts: &mut [AccountRecord],
    provider: ProviderKind,
    target_id: &str,
) {
    for acc in accounts.iter_mut() {
        if acc.provider == provider {
            acc.is_current = acc.id == target_id;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{BillingCycle, BillingInfo, CurrencyCode};

    #[test]
    fn marks_only_target_account_current_within_same_provider() {
        let make = |id: &str, p: ProviderKind, cur: bool| AccountRecord {
            id: id.into(),
            provider: p,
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
            is_current: cur,
            bars: vec![],
            reset_time_iso: None,
            reset_time_label: String::new(),
            stale: false,
            last_error: None,
        };

        let mut list = vec![
            make("c1", ProviderKind::Codex, true),
            make("c2", ProviderKind::Codex, false),
            make("a1", ProviderKind::Antigravity, true),
        ];
        mark_current_account(&mut list, ProviderKind::Codex, "c2");
        assert!(!list[0].is_current);
        assert!(list[1].is_current);
        assert!(list[2].is_current);
    }
}
