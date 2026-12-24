//! Unit tests for account discovery, reauthorization, and desktop switch backups.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};

use crate::domain::{AccountRecord, ProviderKind};
use crate::error::AppError;
use crate::{providers, vault::Vault};

use super::discovery::{
    antigravity_index, prefer_stored_secret_for_local_session, reauthorization_matches,
    resolve_local_id, save_reauthorized_account, should_add_local,
};
#[cfg(windows)]
use super::switching::persist_antigravity_live_backup;
use super::{DISCOVERABLE_PROVIDERS, dedup_accounts};

#[test]
fn discovery_accepts_real_identities_and_distinct_codex_workspaces() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());
    let (mut live, _) = codex_fixture("a");
    for provider in DISCOVERABLE_PROVIDERS {
        live.provider = provider;
        assert!(should_add_local(&vault, &[], &live).unwrap());
        let mut other = live.clone();
        other.id.push_str("-other");
        assert_eq!(
            should_add_local(&vault, &[other], &live).unwrap(),
            provider == ProviderKind::Codex
        );
    }
}

#[test]
fn local_discovery_respects_deletion_and_manual_reimport() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());
    let (mut live, _) = codex_fixture("new");
    live.provider = ProviderKind::Antigravity;
    assert!(should_add_local(&vault, &[], &live).unwrap());
    assert!(!should_add_local(&vault, std::slice::from_ref(&live), &live).unwrap());
    vault.save_registry(&[], Some(&live.id)).unwrap();
    vault.save_accounts(&[]).unwrap();
    assert!(!should_add_local(&vault, &[], &live).unwrap());
    vault.save_accounts(std::slice::from_ref(&live)).unwrap();
    assert!(vault.ignored_local_ids().unwrap().is_empty());
    live.email = "antigravity@gmail.com".into();
    assert!(!should_add_local(&vault, &[], &live).unwrap());
}

#[test]
fn loads_legacy_expired_login_separately_from_other_refresh_errors() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());
    let (mut expired, _) = codex_fixture("workspace-expired");
    expired.stale = true;
    expired.last_error = Some(AppError::AuthExpired("codex".into()).to_string());
    let mut old_record = serde_json::to_value(expired).unwrap();
    old_record.as_object_mut().unwrap().remove("authExpired");

    let mut other_failure = old_record.clone();
    other_failure["lastError"] = json!("Provider HTTP 503");
    std::fs::write(
        dir.path().join("accounts.json"),
        json!({ "accounts": [old_record, other_failure] }).to_string(),
    )
    .unwrap();

    let accounts = vault.load_accounts().unwrap();
    assert!(accounts[0].auth_expired);
    assert!(!accounts[1].auth_expired);
}

fn codex_fixture(workspace: &str) -> (AccountRecord, Value) {
    let claims = json!({"sub": "fixture-user", "email": "same@example.test"});
    let token = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).unwrap());
    let secret = json!({"tokens": {
        "id_token": format!("test.{token}.signature"),
        "account_id": workspace
    }});
    providers::codex::account_from_credential(&secret, false).unwrap()
}

#[test]
fn reauthorization_updates_only_the_original_quota_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());
    let (mut original, old_secret) = codex_fixture("renew-workspace");
    original.name = "Custom name".into();
    original.plan = "Custom plan".into();
    original.stale = true;
    original.auth_expired = true;
    let (mut active, _) = codex_fixture("active-workspace");
    active.is_current = true;
    vault.save_accounts(&[original.clone(), active]).unwrap();
    vault.set_secret(&original.id, old_secret).unwrap();

    let (mut candidate, mut new_secret) = codex_fixture("renew-workspace");
    candidate.is_current = true;
    candidate.bars[0].remaining_pct = 42;
    candidate.bars[0].reset_time_iso = Some("2027-01-01T12:00:00Z".into());
    new_secret["tokens"]["access_token"] = json!("new-fixture-token");
    let result =
        save_reauthorized_account(&vault, &original.id, candidate, new_secret.clone()).unwrap();

    assert!(!result.is_current);
    assert!(!result.auth_expired);
    assert_eq!(result.name, original.name);
    assert_eq!(result.plan, original.plan);
    assert_eq!(result.bars[0].remaining_pct, 42);
    assert_eq!(
        result.bars[0].reset_time_iso.as_deref(),
        Some("2027-01-01T12:00:00Z")
    );
    assert_eq!(vault.get_secret(&original.id).unwrap(), Some(new_secret));
    let accounts = vault.load_accounts().unwrap();
    assert_eq!(accounts.len(), 2);
    assert!(accounts[1].is_current);

    let (other, secret) = codex_fixture("wrong-workspace");
    assert!(save_reauthorized_account(&vault, &original.id, other, secret).is_err());
    assert_eq!(vault.load_accounts().unwrap().len(), 2);
}

#[test]
fn quota_refresh_applies_renewal_date_onto_account_record() {
    let (mut account, _) = codex_fixture("renewal-workspace");
    account.renewal_date.clear();
    let quota = providers::QuotaRefresh {
        bars: account.bars.clone(),
        reset_time_iso: account.reset_time_iso.clone(),
        reset_time_label: account.reset_time_label.clone(),
        updated_secret: None,
        updated_plan: Some("Plus".into()),
        updated_renewal_date: Some("2027-06-01".into()),
    };
    if let Some(plan) = quota.updated_plan {
        account.plan = plan;
    }
    if let Some(renewal) = quota.updated_renewal_date {
        account.renewal_date = renewal;
    }
    assert_eq!(account.plan, "Plus");
    assert_eq!(account.renewal_date, "2027-06-01");
}

#[test]
fn colliding_legacy_codex_ids_keep_their_own_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());
    let (first, original) = codex_fixture("sharedprefix-account-one");
    let (mut second, other) = codex_fixture("sharedprefix-account-two");
    assert_eq!(first.id, second.id);
    vault.set_secret(&first.id, original.clone()).unwrap();

    resolve_local_id(&vault, &mut second, &other).unwrap();
    assert_ne!(first.id, second.id);
    vault.set_secret(&second.id, other.clone()).unwrap();

    let (mut live, _) = codex_fixture("sharedprefix-account-two");
    resolve_local_id(&vault, &mut live, &other).unwrap();
    assert_eq!(live.id, second.id);
    assert_eq!(vault.get_secret(&first.id).unwrap(), Some(original));
    let mut records = vec![first, second];
    assert!(!dedup_accounts(&mut records));
}

#[test]
fn antigravity_uses_full_email_after_rotation_and_token_when_anonymous() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());
    let first =
        json!({"id_token_email":"longaccountprefix1@example.com","token":{"refresh_token":"old"}});
    let second = json!({"id_token_email":"longaccountprefix2@example.com","token":{"refresh_token":"other"}});
    let (a, _) = providers::antigravity::account_from_bundle(&first, false).unwrap();
    let (b, _) = providers::antigravity::account_from_bundle(&second, false).unwrap();
    assert_ne!(a.id, b.id);
    vault.set_secret(&a.id, first).unwrap();
    vault.set_secret(&b.id, second).unwrap();
    let accounts = [a, b];
    let rotated = json!({"token":{"refresh_token":"rotated"}});
    assert_eq!(
        antigravity_index(
            &vault,
            &accounts,
            "longaccountprefix2@EXAMPLE.COM",
            &rotated
        ),
        Some(1)
    );
    let anonymous = json!({"token":{"refresh_token":"old"}});
    assert_eq!(
        antigravity_index(&vault, &accounts, "antigravity@gmail.com", &anonymous),
        Some(0)
    );
    assert_eq!(
        antigravity_index(&vault, &accounts, "unknown@example.com", &anonymous),
        None
    );
}

#[cfg(windows)]
#[test]
fn persist_antigravity_live_backup_preserves_browser_and_non_unified_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());

    let browser_secret = json!({
        "id_token_email": "browser@gmail.com",
        "quotoai_google_client_id": "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com",
        "quotoai_google_client_secret": "public-secret",
        "token": {
            "access_token": "browser-access",
            "refresh_token": "rt-shared",
            "expires_at": 100
        }
    });
    let (browser_acc, _) =
        providers::antigravity::account_from_bundle(&browser_secret, false).unwrap();

    let non_unified_secret = json!({
        "id_token_email": "legacy@gmail.com",
        "token": {
            "access_token": "legacy-access",
            "refresh_token": "rt-legacy",
            "expires_at": 100
        }
    });
    let (legacy_acc, _) =
        providers::antigravity::account_from_bundle(&non_unified_secret, false).unwrap();

    let unified_grant = json!({
        "id_token_email": "unified@gmail.com",
        "token": { "access_token": "grant-access", "refresh_token": "rt-grant" }
    });
    let unified_secret = json!({
        "id_token_email": "unified@gmail.com",
        "unified": true,
        "quotoai_quota_grant": unified_grant.clone(),
        "token": { "access_token": "unified-old", "refresh_token": "rt-unified", "expires_at": 100 }
    });
    let (unified_acc, _) =
        providers::antigravity::account_from_bundle(&unified_secret, false).unwrap();

    let mut accounts = vec![browser_acc.clone(), legacy_acc.clone(), unified_acc.clone()];
    vault.set_secret(&browser_acc.id, browser_secret).unwrap();
    vault
        .set_secret(&legacy_acc.id, non_unified_secret)
        .unwrap();
    vault.set_secret(&unified_acc.id, unified_secret).unwrap();

    let browser_live = json!({
        "id_token_email": "browser@gmail.com",
        "unified": true,
        "token": {
            "access_token": "unified-newer",
            "refresh_token": "rt-shared",
            "expires_at": 200
        }
    });
    persist_antigravity_live_backup(&vault, &mut accounts, &browser_live).unwrap();
    let saved_browser = vault.get_secret(&browser_acc.id).unwrap().unwrap();
    assert!(providers::antigravity::browser::is_browser_session(
        &saved_browser
    ));
    assert!(saved_browser.get("unified").is_none());
    assert_eq!(saved_browser["token"]["access_token"], "unified-newer");

    let legacy_live = json!({
        "id_token_email": "legacy@gmail.com",
        "unified": true,
        "token": {
            "access_token": "unified-legacy",
            "refresh_token": "rt-other",
            "expires_at": 300
        }
    });
    persist_antigravity_live_backup(&vault, &mut accounts, &legacy_live).unwrap();
    let saved_legacy = vault.get_secret(&legacy_acc.id).unwrap().unwrap();
    assert!(saved_legacy.get("unified").is_none());
    assert_eq!(saved_legacy["token"]["access_token"], "legacy-access");

    let unified_live = json!({
        "id_token_email": "unified@gmail.com",
        "unified": true,
        "token": { "access_token": "unified-fresh", "refresh_token": "rt-unified-new", "expires_at": 500 }
    });
    persist_antigravity_live_backup(&vault, &mut accounts, &unified_live).unwrap();
    let saved_unified = vault.get_secret(&unified_acc.id).unwrap().unwrap();
    assert_eq!(saved_unified["token"]["access_token"], "unified-fresh");
    assert_eq!(saved_unified["quotoai_quota_grant"], unified_grant);
}

#[test]
fn prefer_stored_secret_preserves_non_unified_antigravity_and_quota_grant() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());

    let non_unified = json!({
        "id_token_email": "active@gmail.com",
        "token": { "access_token": "old", "refresh_token": "rt-1", "expires_at": 100 }
    });
    let (acc, _) = providers::antigravity::account_from_bundle(&non_unified, true).unwrap();
    vault.save_accounts(&[acc.clone()]).unwrap();
    vault.set_secret(&acc.id, non_unified).unwrap();

    let mut live_unified = json!({
        "id_token_email": "active@gmail.com",
        "unified": true,
        "token": { "access_token": "fresh", "refresh_token": "rt-1", "expires_at": 250 }
    });
    prefer_stored_secret_for_local_session(&vault, &acc, &mut live_unified).unwrap();
    assert!(live_unified.get("unified").is_none());
    assert_eq!(live_unified["token"]["access_token"], "fresh");

    let grant = json!({ "id_token_email": "active@gmail.com" });
    vault
        .set_secret(
            &acc.id,
            json!({
                "id_token_email": "active@gmail.com",
                "unified": true,
                "quotoai_quota_grant": grant.clone(),
                "token": { "access_token": "u1", "refresh_token": "rt-u", "expires_at": 100 }
            }),
        )
        .unwrap();
    let mut live_newer_unified = json!({
        "id_token_email": "active@gmail.com",
        "unified": true,
        "token": { "access_token": "u2", "refresh_token": "rt-u", "expires_at": 300 }
    });
    prefer_stored_secret_for_local_session(&vault, &acc, &mut live_newer_unified).unwrap();
    assert_eq!(live_newer_unified["token"]["access_token"], "u2");
    assert_eq!(live_newer_unified["quotoai_quota_grant"], grant);
}

#[test]
fn reauthorization_matches_unified_antigravity_without_id_token_email() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::test_vault(dir.path().into());

    let unified_without_email = json!({
        "unified": true,
        "token": { "access_token": "u-access", "refresh_token": "u-refresh" }
    });
    let (mut stored_acc, _) =
        providers::antigravity::account_from_bundle(&unified_without_email, true).unwrap();
    stored_acc.email = "brightlin008@gmail.com".into();
    stored_acc.id = "antigravity-brightlin008gmai".into();
    vault.save_accounts(&[stored_acc.clone()]).unwrap();
    vault
        .set_secret(&stored_acc.id, unified_without_email)
        .unwrap();

    let browser_secret = json!({
        "id_token_email": "brightlin008@gmail.com",
        "quotoai_google_client_id": "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com",
        "quotoai_google_client_secret": "public-secret",
        "token": { "access_token": "b-access", "refresh_token": "b-refresh" }
    });
    let (mut candidate, _) =
        providers::antigravity::account_from_bundle(&browser_secret, false).unwrap();
    assert!(
        reauthorization_matches(&vault, &stored_acc.id, &mut candidate, &browser_secret).unwrap()
    );

    let (mut wrong, _) = providers::antigravity::account_from_bundle(
        &json!({ "id_token_email": "other@gmail.com" }),
        false,
    )
    .unwrap();
    assert!(!reauthorization_matches(&vault, &stored_acc.id, &mut wrong, &browser_secret).unwrap());
}
