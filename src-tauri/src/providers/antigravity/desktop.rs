use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::state_db::sync_state_db;
use super::{
    KEYRING_USER, browser, decode_keyring_value, fallback_token_path, windows_keyring_entry,
};
use crate::error::{AppError, Result};

const UNIFIED_USER: &str = "antigravity-unified";
const CREDENTIAL_LIMIT: usize = 2560;

pub(super) fn uses_unified_session() -> Result<bool> {
    let marker = fallback_token_path()
        .ok_or_else(|| invalid("Antigravity home directory is unavailable"))?
        .with_file_name("antigravity-unified-session");
    match marker.metadata() {
        Ok(meta) if meta.is_file() => {
            // The marker can survive a missing unified credential after sign-out.
            Ok(Store::Keyring(UNIFIED_USER).read()?.is_some())
        }
        Ok(_) => Ok(false),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn read_unified_session() -> Result<String> {
    let raw = Store::Keyring(UNIFIED_USER)
        .read()?
        .ok_or_else(|| invalid("Antigravity desktop session unavailable during account switch. Wait for the IDE to finish switching and retry"))?;
    String::from_utf8(raw).map_err(|_| invalid("Antigravity credential is not UTF-8"))
}

enum Store {
    Keyring(&'static str),
    File(PathBuf),
}

impl Store {
    fn read(&self) -> Result<Option<Vec<u8>>> {
        match self {
            Self::Keyring(user) => match windows_keyring_entry(user)?.get_secret() {
                Ok(bytes) => Ok(Some(bytes)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(error) => Err(AppError::Invalid(format!(
                    "Cannot read Antigravity keyring: {error}"
                ))),
            },
            Self::File(path) => match fs::read(path) {
                Ok(bytes) => Ok(Some(bytes)),
                Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
                Err(error) => Err(error.into()),
            },
        }
    }

    fn write(&self, bytes: &[u8]) -> Result<()> {
        match self {
            Self::Keyring(user) => {
                windows_keyring_entry(user)?
                    .set_secret(bytes)
                    .map_err(|error| {
                        AppError::Invalid(format!("Cannot write Antigravity keyring: {error}"))
                    })
            }
            Self::File(path) => {
                let mut file = tempfile::NamedTempFile::new_in(
                    path.parent()
                        .ok_or_else(|| invalid("Missing Antigravity credential directory"))?,
                )?;
                file.write_all(bytes)?;
                file.as_file().sync_all()?;
                file.persist(path).map_err(|error| error.error)?;
                Ok(())
            }
        }
    }
}

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

fn build_payload(previous: &Value, grant: &Value) -> Result<Vec<u8>> {
    let mut payload = previous.clone();
    if payload["auth_method"]
        .as_str()
        .is_some_and(|method| method != "consumer")
        || !payload["token"].is_object()
    {
        return Err(invalid(
            "Unsupported Antigravity sign-in. Sign in with a personal Google account first",
        ));
    }
    // Preserve the installed client's envelope, including unified-session metadata.
    // Replace the whole token so account-specific fields never carry over.
    // Keep both expiry shapes: Antigravity / our refresh path read either field.
    let mut token = serde_json::json!({
        "access_token": grant["token"]["access_token"],
        "refresh_token": grant["token"]["refresh_token"],
        "token_type": grant["token"]["token_type"]
            .as_str()
            .filter(|value| !value.is_empty())
            .unwrap_or("Bearer"),
    });
    if let Some(expiry) = grant["token"]["expiry"]
        .as_str()
        .filter(|value| !value.is_empty())
    {
        token["expiry"] = expiry.into();
        if grant["token"]["expires_at"].as_i64().is_none()
            && let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(expiry)
        {
            token["expires_at"] = parsed.timestamp().into();
        }
    }
    if let Some(expires_at) = grant["token"]["expires_at"].as_i64() {
        token["expires_at"] = expires_at.into();
    }
    payload["token"] = token;
    payload["auth_method"] = "consumer".into();
    payload["id_token_email"] = grant["id_token_email"].clone();
    let fields = payload
        .as_object_mut()
        .ok_or_else(|| invalid("Invalid Antigravity session"))?;
    // Drop QuotoAI-only metadata if a previous buggy write leaked it into the live session.
    fields.remove("quotoai_google_client_id");
    fields.remove("quotoai_google_client_secret");
    fields.remove("quotoai_antigravity_native_client");
    fields.remove(super::QUOTA_GRANT_KEY);
    fields.remove("id_token");
    if let Some(id_token) = grant["id_token"].as_str() {
        fields.insert("id_token".into(), id_token.into());
    }
    let mut bytes = serde_json::to_vec(&payload)?;
    if bytes.len() > CREDENTIAL_LIMIT {
        if let Some(fields) = payload.as_object_mut() {
            fields.remove("id_token");
        }
        bytes = serde_json::to_vec(&payload)?;
    }
    if bytes.len() > CREDENTIAL_LIMIT {
        return Err(invalid(
            "The Antigravity credential exceeds Windows Credential Manager capacity",
        ));
    }
    Ok(bytes)
}

struct Change {
    store: Store,
    before: Vec<u8>,
    after: Option<Vec<u8>>,
}

fn changes(grant: &Value, original: &Value) -> Result<Vec<Change>> {
    let fallback = fallback_token_path()
        .ok_or_else(|| invalid("Antigravity home directory is unavailable"))?;
    let unified = uses_unified_session()?;
    let primary_user = if unified { UNIFIED_USER } else { KEYRING_USER };
    let sibling_user = if unified { KEYRING_USER } else { UNIFIED_USER };
    // Primary keyring + file, and also the sibling keyring when it still has a
    // session. Leaving the unused slot on the previous account is a common cause
    // of "works at first, then silently switches back".
    // Match read_legacy_raw: a file-only session is valid when the legacy slot is absent.
    let primary = Store::Keyring(primary_user);
    let mut stores = if !unified && primary.read()?.is_none() {
        vec![Store::File(fallback.clone())]
    } else {
        vec![primary]
    };
    if Store::Keyring(sibling_user).read()?.is_some() {
        stores.push(Store::Keyring(sibling_user));
    }
    if matches!(stores.first(), Some(Store::Keyring(_))) {
        stores.push(Store::File(fallback));
    }
    let mut pending = Vec::new();
    for (index, store) in stores.into_iter().enumerate() {
        let Some(before) = store.read()? else {
            if index == 0 {
                return Err(invalid(
                    "Antigravity desktop session unavailable during account switch. Wait for the IDE to finish switching and retry",
                ));
            }
            continue;
        };
        let raw = std::str::from_utf8(&before)
            .map_err(|_| invalid("Antigravity credential is not UTF-8"))?;
        let bundle = decode_keyring_value(raw)?;
        if index == 0 && !same_session(original, &bundle) {
            return Err(invalid("Antigravity 登录账号已变化，请确认当前账号后重试"));
        }
        let after = build_payload(&bundle, grant)?;
        pending.push(Change {
            store,
            before,
            after: Some(after),
        });
    }
    if pending.is_empty() {
        return Err(invalid(
            "Antigravity desktop session unavailable during account switch. Wait for the IDE to finish switching and retry",
        ));
    }
    if let Some(root) = dirs::config_dir() {
        pending.extend(profile_changes(&root.join("Antigravity"), grant)?);
    }
    Ok(pending)
}

pub(crate) fn profile_matches(email: &str) -> bool {
    let Some(root) = dirs::config_dir() else {
        return true;
    };
    let Ok(bytes) = fs::read(root.join("Antigravity/app_storage.json")) else {
        return true;
    };
    let Ok(profile) =
        serde_json::from_slice::<Value>(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
    else {
        return false;
    };
    profile["agy.onboarding.lastLoginUsername"]
        .as_str()
        .filter(|s| s.contains('@'))
        .is_none_or(|s| s.trim().eq_ignore_ascii_case(email))
}

// Standalone Antigravity uses this profile even when there is no IDE state.vscdb.
// Include both files in the same compare-before-write and rollback sequence.
fn profile_changes(root: &Path, grant: &Value) -> Result<Vec<Change>> {
    let storage = Store::File(root.join("app_storage.json"));
    let Some(before) = storage.read()? else {
        return Ok(Vec::new());
    };
    let email = grant["id_token_email"]
        .as_str()
        .map(str::trim)
        .filter(|e| e.contains('@') && !e.eq_ignore_ascii_case("antigravity@gmail.com"))
        .ok_or_else(|| invalid("Cannot identify the target Antigravity profile"))?;
    let mut profile: Value =
        serde_json::from_slice(before.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&before))?;
    let obj = profile
        .as_object_mut()
        .ok_or_else(|| invalid("Invalid Antigravity app_storage.json"))?;
    obj.insert("agy.onboarding.lastLoginUsername".into(), email.into());
    let mut updates = vec![Change {
        store: storage,
        before,
        after: Some(serde_json::to_vec_pretty(&profile)?),
    }];
    // The desktop regenerates this per-user cache on next launch.
    let scope = Store::File(root.join("credential-user-scope"));
    if let Some(before) = scope.read()? {
        updates.push(Change {
            store: scope,
            before,
            after: None,
        });
    }
    Ok(updates)
}

fn write_changes(changes: &[Change], commit: impl FnOnce() -> Result<()>) -> Result<()> {
    for (index, change) in changes.iter().enumerate() {
        let mut attempted_write = false;
        let result = (|| {
            if change.store.read()?.as_deref() != Some(change.before.as_slice()) {
                return Err(invalid(
                    "Antigravity session changed while switching; try again",
                ));
            }
            attempted_write = true;
            match (&change.store, &change.after) {
                (store, Some(bytes)) => store.write(bytes)?,
                (Store::File(path), None) => fs::remove_file(path)?,
                (Store::Keyring(_), None) => return Err(invalid("Invalid keyring change")),
            }
            if change.store.read()?.as_deref() != change.after.as_deref() {
                return Err(invalid("Could not verify the Antigravity credential write"));
            }
            Ok(())
        })();
        if let Err(error) = result {
            restore_changes(&changes[..index + usize::from(attempted_write)])?;
            return Err(error);
        }
    }
    if let Err(error) = commit() {
        restore_changes(changes)?;
        return Err(error);
    }
    Ok(())
}

fn restore_changes(changes: &[Change]) -> Result<()> {
    let mut restored = true;
    for applied in changes.iter().rev() {
        match applied.store.read() {
            Ok(current) if current.as_deref() == applied.after.as_deref() => {
                restored &= applied.store.write(&applied.before).is_ok()
                    && applied
                        .store
                        .read()
                        .is_ok_and(|value| value.as_deref() == Some(applied.before.as_slice()));
            }
            Ok(current) if current.as_deref() == Some(applied.before.as_slice()) => {}
            _ => restored = false,
        }
    }
    if !restored {
        return Err(AppError::AntigravityRollbackFailed);
    }
    Ok(())
}

const PROCESS_SCRIPT: &str = include_str!("desktop_process.ps1");

async fn process_command(mode: &str, exe: Option<&Path>) -> Result<std::process::Output> {
    let system = std::env::var_os("SystemRoot")
        .ok_or_else(|| invalid("Windows system directory is unavailable"))?;
    let timeout_secs = match mode {
        "focus" => 8,
        "ready" => 35,
        _ => 23,
    };
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(timeout_secs),
        tokio::process::Command::new(
            PathBuf::from(system).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
        )
        .args(["-NoProfile", "-NonInteractive", "-Command", PROCESS_SCRIPT])
        .env("QUOTO_AG_MODE", mode)
        .env("QUOTO_AG_EXE", exe.unwrap_or_else(|| Path::new("")))
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .kill_on_drop(true)
        .output(),
    )
    .await
    .map_err(|_| invalid("Timed out checking Antigravity processes"))??;
    match output.status.code() {
        Some(0) => Ok(output),
        Some(1) if mode == "focus" => Err(invalid("Antigravity window was not found")),
        Some(14) => Err(invalid(
            "PowerTools 正在重启 Antigravity，已让出切换，请稍后重试",
        )),
        Some(11) => Err(invalid(
            "Quit the running Antigravity CLI (agy) and try switching again",
        )),
        Some(12) => Err(invalid(
            "Quit other Antigravity installations or custom profiles before switching",
        )),
        Some(13) if mode == "close" => Err(invalid(
            "Antigravity is still running. Save your work, quit it completely, and try again",
        )),
        Some(13) if mode == "ready" => Err(invalid(
            "Antigravity did not reopen in time. If it is already open, check the signed-in account and try again",
        )),
        _ => Err(invalid("Could not verify the Antigravity process state")),
    }
}

async fn installation() -> Result<(PathBuf, bool)> {
    let output = process_command("find", None).await?;
    let paths = String::from_utf8_lossy(&output.stdout);
    let mut running = paths.lines().map(str::trim).filter(|line| !line.is_empty());
    if let Some(first) = running.next() {
        let path = PathBuf::from(first);
        if running.next().is_some() || !path.is_absolute() || !path.is_file() {
            return Err(invalid(
                "Could not identify a single running Antigravity installation",
            ));
        }
        return Ok((path, true));
    }
    dirs::data_local_dir()
        .map(|dir| dir.join("Programs"))
        .into_iter()
        .chain(std::env::var_os("ProgramFiles").map(PathBuf::from))
        .chain(std::env::var_os("ProgramFiles(x86)").map(PathBuf::from))
        .map(|dir| dir.join("Antigravity/Antigravity.exe"))
        .find(|path| path.is_file())
        .map(|path| (path, false))
        .ok_or_else(|| invalid("Antigravity was not found. Open the IDE once and try again"))
}

fn launch(exe: &Path) -> Result<u32> {
    use std::os::windows::process::CommandExt;
    let child = std::process::Command::new(exe)
        .current_dir(
            exe.parent()
                .ok_or_else(|| invalid("Antigravity install directory is unavailable"))?,
        )
        .creation_flags(0x00000008 | 0x00000200) // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    Ok(child.id())
}

async fn focus(exe: &Path) -> Result<()> {
    process_command("focus", Some(exe)).await.map(|_| ())
}

/// Opens Antigravity, or focuses its window when already running.
pub(crate) async fn open_or_focus() -> Result<&'static str> {
    let (exe, was_running) = installation().await?;
    if was_running {
        if focus(&exe).await.is_ok() {
            return Ok("focused");
        }
        // No visible window yet: relaunching typically activates the existing instance.
        launch(&exe).map_err(|error| invalid(&format!("Could not focus Antigravity: {error}")))?;
        return Ok("focused");
    }
    launch(&exe).map_err(|error| invalid(&format!("Could not launch Antigravity: {error}")))?;
    Ok("launched")
}

pub(crate) async fn prepare_grant(
    http: &reqwest::Client,
    saved: &Value,
    email: &str,
) -> Result<Value> {
    browser::prepare_desktop_grant(http, saved, email).await
}

fn same_session(expected: &Value, live: &Value) -> bool {
    let email = |value: &Value| {
        super::account_from_bundle(value, false)
            .ok()
            .map(|(a, _)| a.email)
            .filter(|e| !e.is_empty() && e != "antigravity@gmail.com")
    };
    if let (Some(a), Some(b)) = (email(expected), email(live)) {
        return a.eq_ignore_ascii_case(&b);
    }
    expected["token"]["refresh_token"]
        .as_str()
        .is_some_and(|t| !t.is_empty() && live["token"]["refresh_token"].as_str() == Some(t))
}

// Only inspect the file timestamp. Never read or change plugin settings or accounts.
pub(crate) fn relaunch_stamp() -> Option<std::time::SystemTime> {
    dirs::home_dir()?
        .join(".gemini/antigravity/plugin_data/agy-powertools/relaunch-antigravity.log")
        .metadata()
        .ok()?
        .modified()
        .ok()
}

fn ensure_no_relaunch(stamp: Option<std::time::SystemTime>) -> Result<()> {
    let current = relaunch_stamp();
    if stamp != current
        || current.is_some_and(|time| time.elapsed().is_ok_and(|age| age.as_secs() < 5))
    {
        return Err(invalid(
            "检测到 PowerTools 重启活动，本次切换已取消，请稍后重试",
        ));
    }
    Ok(())
}

/// Returns whether the IDE reopened and its persisted session still matches the target.
pub(crate) async fn switch(
    grant: &Value,
    original: &Value,
    stamp: Option<std::time::SystemTime>,
) -> Result<(bool, u32)> {
    ensure_no_relaunch(stamp)?;
    let (exe, was_running) = installation().await?;
    changes(grant, original)?; // Fail on unsupported or unreadable stores before closing the IDE.
    // Check for a lingering server even if Electron already closed.
    ensure_no_relaunch(stamp)?;
    process_command("close", Some(&exe)).await?;
    if was_running {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    // A separate launcher may have started another instance during shutdown.
    if !process_command("verify", None).await?.stdout.is_empty() {
        return Err(invalid("Antigravity 已被其他程序重启，本次切换已取消"));
    }
    ensure_no_relaunch(stamp)?;
    // Capture the final previous session after the IDE has flushed its state.
    if let Err(error) = changes(grant, original)
        .and_then(|pending| write_changes(&pending, || sync_state_db(grant)))
    {
        if was_running && !matches!(error, AppError::AntigravityRollbackFailed) {
            let _ = launch(&exe);
        }
        return Err(error);
    }
    let pid = launch(&exe).map_err(|error| {
        invalid(&format!(
            "Could not {}: {error}",
            if was_running {
                "reopen Antigravity"
            } else {
                "start Antigravity"
            }
        ))
    })?;
    // Keep the ready failure message as-is (already user-facing); avoid nesting AppError prefixes.
    process_command("ready", Some(&exe)).await?;
    // A late change may be a manual login. Never overwrite a running client.
    Ok((
        confirm_live_refresh_token(grant).await
            && profile_matches(grant["id_token_email"].as_str().unwrap_or_default()),
        pid,
    ))
}

fn stable_login(streak: &mut u8, matches: bool) -> bool {
    *streak = if matches { streak.saturating_add(1) } else { 0 };
    *streak >= 11
}

async fn confirm_live_refresh_token(grant: &Value) -> bool {
    // Five uninterrupted seconds of matches after startup.
    let mut streak = 0;
    for _ in 0..20 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if stable_login(
            &mut streak,
            super::import_local().is_ok_and(|(_, live)| same_session(grant, &live)),
        ) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::super::state_db::sync_state_db_at;
    use super::*;
    use serde_json::json;

    #[test]
    fn identity_survives_rotation_but_not_another_login() {
        let a = json!({"id_token_email":"a@example.com","token":{"refresh_token":"one"}});
        let rotated = json!({"id_token_email":"A@example.com","token":{"refresh_token":"two"}});
        let b = json!({"id_token_email":"b@example.com","token":{"refresh_token":"one"}});
        assert!(same_session(&a, &rotated));
        assert!(!same_session(&a, &b));
        assert!(!same_session(&json!({}), &json!({})));
    }

    #[test]
    fn late_session_change_resets_confirmation() {
        let mut streak = 0;
        for _ in 0..10 {
            assert!(!stable_login(&mut streak, true));
        }
        assert!(!stable_login(&mut streak, false));
        for _ in 0..10 {
            assert!(!stable_login(&mut streak, true));
        }
        assert!(stable_login(&mut streak, true));
    }

    #[test]
    fn desktop_payload_replaces_identity_and_preserves_unified_fields() {
        let previous = json!({
            "token": {"access_token": "old", "account_only": "old"},
            "unified": true, "writer_id": "desktop", "id_token": "old-id",
            "quotoai_google_client_id": "leaked",
            "quotoai_quota_grant": {"token": {"refresh_token": "legacy"}}
        });
        let grant = json!({
            "token": {
                "access_token": "new",
                "refresh_token": "target",
                "token_type": "Bearer",
                "expiry": "2027-01-01T00:00:00Z",
                "expires_at": 1798761600
            },
            "id_token_email": "target@example.com", "quotoai_google_client_id": "private-metadata",
            "quotoai_quota_grant": {"token": {"refresh_token": "legacy"}}
        });
        let payload: Value =
            serde_json::from_slice(&build_payload(&previous, &grant).unwrap()).unwrap();
        assert_eq!(payload["unified"], true);
        assert_eq!(payload["writer_id"], "desktop");
        assert_eq!(payload["token"]["refresh_token"], "target");
        assert_eq!(payload["token"]["expiry"], "2027-01-01T00:00:00Z");
        assert_eq!(payload["token"]["expires_at"], 1798761600);
        assert!(payload.get("id_token").is_none());
        assert!(payload["token"].get("account_only").is_none());
        assert!(payload.get("quotoai_google_client_id").is_none());
        assert!(payload.get("quotoai_quota_grant").is_none());
    }

    #[test]
    fn standalone_profile_switch_and_rollback() {
        let dir = tempfile::tempdir().unwrap();
        let storage = dir.path().join("app_storage.json");
        let scope = dir.path().join("credential-user-scope");
        let original = br#"{"agy.onboarding.lastLoginUsername":"old@example.com","theme":"dark"}"#;
        fs::write(&storage, original).unwrap();
        fs::write(&scope, b"previous").unwrap();
        let grant = json!({"id_token_email":"new@example.com"});
        let pending = profile_changes(dir.path(), &grant).unwrap();
        assert!(write_changes(&pending, || Err(invalid("db failed"))).is_err());
        assert_eq!(fs::read(&storage).unwrap(), original);
        assert_eq!(fs::read(&scope).unwrap(), b"previous");
        write_changes(&pending, || Ok(())).unwrap();
        let profile: Value = serde_json::from_slice(&fs::read(storage).unwrap()).unwrap();
        assert_eq!(
            profile["agy.onboarding.lastLoginUsername"],
            "new@example.com"
        );
        assert_eq!(profile["theme"], "dark");
        assert!(!scope.exists());
    }

    #[test]
    fn database_failure_restores_credentials_and_topic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.vscdb");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE ItemTable(key TEXT PRIMARY KEY CHECK(key != 'antigravityOnboarding'), value TEXT);
            INSERT INTO ItemTable VALUES('antigravityUnifiedStateSync.oauthToken','');").unwrap();
        let file = dir.path().join("session");
        fs::write(&file, b"old").unwrap();
        let change = Change {
            store: Store::File(file.clone()),
            before: b"old".to_vec(),
            after: Some(b"new".to_vec()),
        };
        let grant = json!({"token":{"access_token":"a","refresh_token":"b","expires_at":1800000000},"id_token_email":"test@example.com"});
        let result = write_changes(&[change], || sync_state_db_at(&path, &grant));
        assert!(result.unwrap_err().to_string().contains("onboarding"));
        assert_eq!(fs::read(file).unwrap(), b"old");
        let values = db
            .prepare("SELECT value FROM ItemTable")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(values, [""]);
    }

    #[test]
    fn rolls_back_an_earlier_store_when_another_changes() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        fs::write(&first, b"original").unwrap();
        fs::write(&second, b"newer login").unwrap();
        let changes = [
            Change {
                store: Store::File(first.clone()),
                before: b"original".to_vec(),
                after: Some(b"target".to_vec()),
            },
            Change {
                store: Store::File(second.clone()),
                before: b"original".to_vec(),
                after: Some(b"target".to_vec()),
            },
        ];
        assert!(write_changes(&changes, || Ok(())).is_err());
        assert_eq!(fs::read(first).unwrap(), b"original");
        assert_eq!(fs::read(second).unwrap(), b"newer login");
    }
}
