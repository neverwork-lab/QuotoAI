use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;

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
        .ok_or_else(|| invalid("Sign in to Antigravity once to initialize its desktop session"))?;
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
    after: Vec<u8>,
}

fn changes(grant: &Value) -> Result<Vec<Change>> {
    let fallback = fallback_token_path()
        .ok_or_else(|| invalid("Antigravity home directory is unavailable"))?;
    let unified = uses_unified_session()?;
    let primary_user = if unified { UNIFIED_USER } else { KEYRING_USER };
    let sibling_user = if unified { KEYRING_USER } else { UNIFIED_USER };
    // Primary keyring + file, and also the sibling keyring when it still has a
    // session. Leaving the unused slot on the previous account is a common cause
    // of "works at first, then silently switches back".
    let mut stores = vec![Store::Keyring(primary_user)];
    if Store::Keyring(sibling_user).read()?.is_some() {
        stores.push(Store::Keyring(sibling_user));
    }
    stores.push(Store::File(fallback));
    let mut pending = Vec::new();
    for (index, store) in stores.into_iter().enumerate() {
        let Some(before) = store.read()? else {
            if index == 0 {
                return Err(invalid(
                    "Sign in to Antigravity once to initialize its desktop session",
                ));
            }
            continue;
        };
        let raw = std::str::from_utf8(&before)
            .map_err(|_| invalid("Antigravity credential is not UTF-8"))?;
        let bundle = decode_keyring_value(raw)?;
        let after = build_payload(&bundle, grant)?;
        pending.push(Change {
            store,
            before,
            after,
        });
    }
    if pending.is_empty() {
        return Err(invalid(
            "Sign in to Antigravity once to initialize its desktop session",
        ));
    }
    Ok(pending)
}

fn write_changes(changes: &[Change]) -> Result<()> {
    for (index, change) in changes.iter().enumerate() {
        let mut attempted_write = false;
        let result = (|| {
            if change.store.read()?.as_deref() != Some(change.before.as_slice()) {
                return Err(invalid(
                    "Antigravity session changed while switching; try again",
                ));
            }
            attempted_write = true;
            change.store.write(&change.after)?;
            if change.store.read()?.as_deref() != Some(change.after.as_slice()) {
                return Err(invalid("Could not verify the Antigravity credential write"));
            }
            Ok(())
        })();
        if let Err(error) = result {
            let mut restored = true;
            for applied in changes[..index + usize::from(attempted_write)].iter().rev() {
                match applied.store.read() {
                    Ok(current) if current.as_deref() == Some(applied.after.as_slice()) => {
                        restored &= applied.store.write(&applied.before).is_ok()
                            && applied.store.read().is_ok_and(|value| {
                                value.as_deref() == Some(applied.before.as_slice())
                            });
                    }
                    Ok(current) if current.as_deref() == Some(applied.before.as_slice()) => {}
                    _ => restored = false,
                }
            }
            if !restored {
                return Err(AppError::AntigravityRollbackFailed);
            }
            return Err(error);
        }
    }
    Ok(())
}

const PROCESS_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if ($env:QUOTO_AG_MODE -eq 'find') {
    $paths = @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue |
        ForEach-Object { if ($_.Path) { $_.Path } } | Sort-Object -Unique)
    $paths | ForEach-Object { [Console]::WriteLine($_) }
    exit 0
}
if ($env:QUOTO_AG_MODE -eq 'focus') {
    Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class QuotoFocus {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  public static void Activate(IntPtr hwnd) {
    if (IsIconic(hwnd)) { ShowWindow(hwnd, 9); }
    IntPtr foreground = GetForegroundWindow();
    uint foregroundPid;
    uint foregroundTid = GetWindowThreadProcessId(foreground, out foregroundPid);
    uint currentTid = GetCurrentThreadId();
    if (foregroundTid != 0 && foregroundTid != currentTid) {
      AttachThreadInput(currentTid, foregroundTid, true);
    }
    SetForegroundWindow(hwnd);
    if (foregroundTid != 0 && foregroundTid != currentTid) {
      AttachThreadInput(currentTid, foregroundTid, false);
    }
  }
}
"@
    $exe = $env:QUOTO_AG_EXE
    $focused = $false
    foreach ($proc in @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue)) {
        if ($proc.Path -ne $exe -or $proc.MainWindowHandle -eq [IntPtr]::Zero) { continue }
        [QuotoFocus]::Activate($proc.MainWindowHandle)
        $focused = $true
    }
    if ($focused) { exit 0 }
    exit 1
}
$exe = $env:QUOTO_AG_EXE
$normExe = if ([string]::IsNullOrWhiteSpace($exe)) { $null } else { try { [IO.Path]::GetFullPath($exe) } catch { $exe } }
$exeDir = if ($normExe) { [IO.Path]::GetDirectoryName($normExe) } else { $null }
$exePrefix = if (-not [string]::IsNullOrWhiteSpace($exeDir)) { $exeDir.TrimEnd('\') + '\' } else { $null }
function Get-RelatedAntigravity {
    # Build a flat List so callers never see a nested empty array (PowerShell `return ,@()` pitfall).
    $matched = [Collections.Generic.List[object]]::new()
    $fallback = [Collections.Generic.List[object]]::new()
    foreach ($proc in @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue)) {
        if ($null -eq $normExe) {
            [void]$matched.Add($proc)
            continue
        }
        $path = $proc.Path
        if (-not $path) { continue }
        $full = try { [IO.Path]::GetFullPath($path) } catch { $path }
        if ($full -eq $normExe) {
            [void]$matched.Add($proc)
        } elseif ($exePrefix -and $path.StartsWith($exePrefix, [StringComparison]::OrdinalIgnoreCase)) {
            [void]$fallback.Add($proc)
        }
    }
    if ($matched.Count -gt 0) { return $matched.ToArray() }
    return $fallback.ToArray()
}
$initial = @{}
if ($env:QUOTO_AG_MODE -eq 'close') {
    if (Get-Process -Name agy -ErrorAction SilentlyContinue) { exit 11 }
    $apps = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe'")
    foreach ($app in $apps) {
        if ($app.ExecutablePath -ne $exe -or !$app.CommandLine) { exit 12 }
        # Electron injects --user-data-dir into its own renderer and utility children.
        $helper = $app.CommandLine -match '(?:^|\s)--type=' -and $app.ParentProcessId -in $apps.ProcessId
        if (!$helper -and $app.CommandLine -match '--user-data-dir(?:=|\s)') { exit 12 }
        $initial[[int]$app.ProcessId] = $app.CreationDate
    }
}
$clock = [Diagnostics.Stopwatch]::StartNew()
$closedWindows = [Collections.Generic.HashSet[IntPtr]]::new()
$firstSeenAt = $null
$readyDeadline = if ($env:QUOTO_AG_MODE -eq 'ready') { 28 } else { 15 }
do {
    $related = @(Get-RelatedAntigravity)
    $windows = @($related | Where-Object { $_.MainWindowHandle -ne 0 })
    if ($env:QUOTO_AG_MODE -eq 'ready') {
        if ($related.Count -gt 0) {
            if ($null -eq $firstSeenAt) { $firstSeenAt = $clock.Elapsed.TotalSeconds }
            if ($windows.Count -gt 0) { exit 0 }
            # Electron can stay tray-only / windowless for a few seconds after relaunch.
            if (($clock.Elapsed.TotalSeconds - $firstSeenAt) -ge 3.0) { exit 0 }
        } else {
            $firstSeenAt = $null
        }
    } else {
        if ($related | Where-Object { !$initial.ContainsKey([int]$_.Id) }) { exit 12 }
        if ($related.Count -eq 0) { exit 0 }
        $windows |
            ForEach-Object {
                if ($closedWindows.Add($_.MainWindowHandle)) { [void]$_.CloseMainWindow() }
            }
        if ($windows.Count -eq 0 -and $clock.Elapsed.TotalSeconds -ge 5) {
            # The window closed but Electron may leave background processes alive.
            $remaining = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe'")
            foreach ($app in $remaining) {
                $processId = [int]$app.ProcessId
                if ($app.ExecutablePath -ne $exe -or $initial[$processId] -ne $app.CreationDate) { exit 12 }
            }
            foreach ($process in $related) {
                $process.Refresh()
                if (!$process.HasExited -and $process.MainWindowHandle -eq 0) {
                    try { $process.Kill() } catch {
                        if (!$process.HasExited) { throw }
                    }
                }
            }
        }
    }
    Start-Sleep -Milliseconds 350
} while ($clock.Elapsed.TotalSeconds -lt $readyDeadline)
exit 13
"#;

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

fn launch(exe: &Path) -> Result<()> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new(exe)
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
    Ok(())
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

/// Returns whether the IDE reopened and its persisted session still matches the target.
pub(crate) async fn switch(grant: &Value) -> Result<bool> {
    let (exe, was_running) = installation().await?;
    changes(grant)?; // Fail on unsupported or unreadable stores before closing the IDE.
    // Cold start: skip close, write credentials, then launch (same end state as 启动 + 切换).
    if was_running {
        process_command("close", Some(&exe)).await?;
        // Let Credential Manager / fallback file settle after process exit.
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    // Capture the final previous session after the IDE has flushed its state.
    if let Err(error) = changes(grant).and_then(|pending| write_changes(&pending)) {
        if was_running && !matches!(error, AppError::AntigravityRollbackFailed) {
            let _ = launch(&exe);
        }
        return Err(error);
    }
    launch(&exe).map_err(|error| {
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
    let expected = grant["token"]["refresh_token"].as_str();
    if confirm_live_refresh_token(grant).await {
        // Late in-memory flush from Antigravity often lands a few seconds after ready.
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        if expected.is_some_and(|token| super::live_refresh_token().as_deref() == Some(token)) {
            return Ok(true);
        }
    }
    // Re-apply after the process is up so a restored previous session cannot stick.
    changes(grant).and_then(|pending| write_changes(&pending))?;
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    Ok(confirm_live_refresh_token(grant).await)
}

/// IDE may rewrite the keyring from an in-memory session right after launch.
/// Require two consecutive matches, with retries, before treating the switch as confirmed.
async fn confirm_live_refresh_token(grant: &Value) -> bool {
    let Some(expected) = grant["token"]["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
    else {
        return false;
    };
    // Give the IDE a moment to finish its own credential flush before the first read.
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    for _ in 0..12 {
        if super::live_refresh_token().as_deref() == Some(expected) {
            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
            if super::live_refresh_token().as_deref() == Some(expected) {
                return true;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
                after: b"target".to_vec(),
            },
            Change {
                store: Store::File(second.clone()),
                before: b"original".to_vec(),
                after: b"target".to_vec(),
            },
        ];
        assert!(write_changes(&changes).is_err());
        assert_eq!(fs::read(first).unwrap(), b"original");
        assert_eq!(fs::read(second).unwrap(), b"newer login");
    }
}
