//! Codex Desktop process control and live `auth.json` switching (Windows).

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use super::{account_from_credential, auth_json_path, credential_identity};
use crate::error::{AppError, Result};

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

struct Installation {
    exe: PathBuf,
    /// Store AUMID such as `OpenAI.Codex_2p2nqsd0c76g0!App`.
    aumid: Option<String>,
    /// Package / install root used to match related helper processes.
    package_root: PathBuf,
    was_running: bool,
}

/// Result of a Desktop credential swap.
pub(crate) struct SwitchOutcome {
    /// Desktop reopened and live identity matches the target.
    pub confirmed: bool,
    /// Live auth.json captured after Desktop exited (for vault backup).
    pub previous_live: Option<Value>,
    /// Set when auth.json was written & verified, but launching Desktop failed.
    pub reopen_error: Option<String>,
}

/// Writes `credential` into the live Codex auth.json after quitting Desktop.
pub(crate) async fn switch(credential: &Value) -> Result<SwitchOutcome> {
    let expected = account_from_credential(credential, false)?.0;
    let expected_email = expected.email;
    let expected_identity = credential_identity(credential)?;
    let installation = discover().await?;
    let auth_path = auth_json_path()?;
    // Fail early on unreadable paths before quitting Desktop.
    let _ = read_auth_bytes(&auth_path)?;

    close_desktop(&installation).await?;
    // Give Desktop a brief moment to finish flushing auth.json after exit.
    tokio::time::sleep(Duration::from_millis(250)).await;

    let backup = read_auth_bytes(&auth_path)?;
    let previous_live = backup
        .as_ref()
        .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok());

    if let Err(error) = write_auth_verified(&auth_path, credential, &expected_email) {
        recover(&auth_path, backup.as_deref(), &installation, &error).await?;
        return Err(error);
    }

    // Credentials are now written and verified; never roll back auth.json on relaunch issues.
    if let Err(cause) = launch(&installation) {
        return Ok(SwitchOutcome {
            confirmed: false,
            previous_live,
            reopen_error: Some(format!(
                "Switched credentials, but could not reopen Codex Desktop: {cause}. Open Codex Desktop manually"
            )),
        });
    }

    if wait_ready(&installation).await.is_err() {
        return Ok(SwitchOutcome {
            confirmed: false,
            previous_live,
            reopen_error: None,
        });
    }

    let confirmed = live_identity_matches(&expected_email, &expected_identity);
    Ok(SwitchOutcome {
        confirmed,
        previous_live,
        reopen_error: None,
    })
}

async fn recover(
    path: &Path,
    backup: Option<&[u8]>,
    installation: &Installation,
    original: &AppError,
) -> Result<()> {
    restore_auth(path, backup)
        .map_err(|error| invalid(&format!("{original}. Credential rollback failed: {error}")))?;
    if installation.was_running {
        launch(installation).map_err(|error| {
            invalid(&format!(
                "{original}. Restored credentials but restart failed: {error}"
            ))
        })?;
        wait_ready(installation).await.map_err(|error| {
            invalid(&format!(
                "{original}. Restored credentials but restart was not confirmed: {error}"
            ))
        })?;
    }
    Ok(())
}

fn restore_auth(path: &Path, backup: Option<&[u8]>) -> Result<()> {
    if read_auth_bytes(path)?.as_deref() != backup {
        if let Some(bytes) = backup {
            write_bytes_atomic(path, bytes)?;
        } else {
            fs::remove_file(path)?;
        }
    }
    if read_auth_bytes(path)?.as_deref() != backup {
        return Err(invalid("Restored Codex credentials failed verification"));
    }
    Ok(())
}

fn live_identity_matches(expected_email: &str, expected_identity: &(String, String)) -> bool {
    let Ok(path) = auth_json_path() else {
        return false;
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(live) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    let Ok((account, _)) = account_from_credential(&live, true) else {
        return false;
    };
    let Ok(identity) = credential_identity(&live) else {
        return false;
    };
    account.email.eq_ignore_ascii_case(expected_email) && identity == *expected_identity
}

fn read_auth_bytes(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn write_auth_verified(path: &Path, credential: &Value, expected_email: &str) -> Result<()> {
    let (identity, _) = account_from_credential(credential, false)?;
    if !identity.email.eq_ignore_ascii_case(expected_email) {
        return Err(invalid(
            "Codex credential identity did not match the target account",
        ));
    }
    let bytes = serde_json::to_vec_pretty(credential)?;
    write_bytes_atomic(path, &bytes)?;
    let written = fs::read(path)?;
    let parsed: Value = serde_json::from_slice(&written).map_err(|_| {
        invalid("Could not verify the Codex credential write (auth.json is not valid JSON)")
    })?;
    let refresh = credential["tokens"]["refresh_token"].as_str();
    let live_refresh = parsed["tokens"]["refresh_token"].as_str();
    if refresh.is_none() || live_refresh != refresh {
        return Err(invalid("Could not verify the Codex credential write"));
    }
    let (live_identity, _) = account_from_credential(&parsed, false)?;
    if !live_identity.email.eq_ignore_ascii_case(expected_email) {
        return Err(invalid(
            "Codex auth.json identity did not match the target account after write",
        ));
    }
    Ok(())
}

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| invalid("Missing Codex credential directory"))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    for attempt in 0..3 {
        match file.persist(path) {
            Ok(_) => return Ok(()),
            Err(error) if attempt < 2 && error.error.kind() == ErrorKind::PermissionDenied => {
                file = error.file;
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(error) => return Err(error.error.into()),
        }
    }
    Ok(())
}

const PROCESS_HELPERS: &str = r#"
function Normalize-WindowsPath([string]$path) {
    if ([string]::IsNullOrWhiteSpace($path)) { return $null }
    $value = $path.Trim().Trim('"')
    if ($value.StartsWith('\\?\UNC\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = '\\' + $value.Substring(8)
    } elseif ($value.StartsWith('\\?\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = $value.Substring(4)
    }
    $value = $value -replace '/', '\'
    try { $value = [IO.Path]::GetFullPath($value) } catch {}
    if ($value.StartsWith('\\?\UNC\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = '\\' + $value.Substring(8)
    } elseif ($value.StartsWith('\\?\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = $value.Substring(4)
    }
    if ($value.Length -gt 3 -and $value.EndsWith('\')) {
        $value = $value.TrimEnd('\')
    }
    return $value.ToLowerInvariant()
}

function Get-ExePathFromCommandLine([string]$cmdLine) {
    if ([string]::IsNullOrWhiteSpace($cmdLine)) { return $null }
    $trimmed = $cmdLine.Trim()
    if ($trimmed.StartsWith('"')) {
        $end = $trimmed.IndexOf('"', 1)
        if ($end -gt 1) { return $trimmed.Substring(1, $end - 1) }
    }
    $m = [regex]::Match($trimmed, '^[^"]+?\.exe(?=\s|$)', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if ($m.Success) { return $m.Value.Trim() }
    $space = $trimmed.IndexOf(' ')
    if ($space -gt 0) { return $trimmed.Substring(0, $space) }
    return $trimmed
}

function Get-RowExePath($row) {
    if ($null -ne $row -and -not [string]::IsNullOrWhiteSpace($row.ExecutablePath)) {
        return [string]$row.ExecutablePath
    }
    if ($null -ne $row) {
        return Get-ExePathFromCommandLine $row.CommandLine
    }
    return $null
}

function Get-StorePackagePrefix([string]$root) {
    $normRoot = Normalize-WindowsPath $root
    if ([string]::IsNullOrWhiteSpace($normRoot)) { return $null }
    $leaf = [IO.Path]::GetFileName($normRoot)
    if ([string]::IsNullOrWhiteSpace($leaf) -or -not $leaf.StartsWith('openai.codex_', [StringComparison]::OrdinalIgnoreCase)) {
        return $null
    }
    $parent = [IO.Path]::GetDirectoryName($normRoot)
    if ([string]::IsNullOrWhiteSpace($parent)) { return $null }
    return ($parent.TrimEnd('\') + '\openai.codex_')
}

function Test-MatchesDesktopExe([string]$actualPath, [string]$expectedExe, [string]$expectedRoot) {
    $normActual = Normalize-WindowsPath $actualPath
    $normExpected = Normalize-WindowsPath $expectedExe
    if ([string]::IsNullOrWhiteSpace($normActual) -or [string]::IsNullOrWhiteSpace($normExpected)) { return $false }
    if ($normActual -eq $normExpected) { return $true }

    $prefix = Get-StorePackagePrefix $expectedRoot
    if ($null -ne $prefix -and $normActual.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        $rest = $normActual.Substring($prefix.Length)
        $slash = $rest.IndexOf('\')
        if ($slash -gt 0) {
            $relActual = $rest.Substring($slash + 1)
            $normRoot = Normalize-WindowsPath $expectedRoot
            $relExpected = $null
            if (-not [string]::IsNullOrWhiteSpace($normRoot) -and $normExpected.StartsWith(($normRoot + '\'), [StringComparison]::OrdinalIgnoreCase)) {
                $relExpected = $normExpected.Substring($normRoot.Length + 1)
            }
            if (($null -ne $relExpected -and $relActual -eq $relExpected) -or $relActual -eq 'app\codex.exe' -or $relActual -eq 'app\chatgpt.exe') {
                return $true
            }
        }
    }
    return $false
}

function Test-UnderPackageRoot([string]$actualPath, [string]$expectedRoot) {
    $normActual = Normalize-WindowsPath $actualPath
    $normRoot = Normalize-WindowsPath $expectedRoot
    if ([string]::IsNullOrWhiteSpace($normActual) -or [string]::IsNullOrWhiteSpace($normRoot)) { return $false }
    if ($normActual.StartsWith(($normRoot + '\'), [StringComparison]::OrdinalIgnoreCase)) { return $true }
    $prefix = Get-StorePackagePrefix $expectedRoot
    if ($null -ne $prefix -and $normActual.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    return $false
}

function Get-UserDataDirArg([string]$cmdLine) {
    if ([string]::IsNullOrWhiteSpace($cmdLine)) { return $null }
    $m1 = [regex]::Match($cmdLine, '(?:^|\s)"--user-data-dir=([^"]+)"')
    if ($m1.Success) { return $m1.Groups[1].Value }
    $m2 = [regex]::Match($cmdLine, '(?:^|\s)--user-data-dir=(?:"([^"]+)"|([^\s"]+))')
    if ($m2.Success) {
        if ($m2.Groups[1].Success) { return $m2.Groups[1].Value }
        return $m2.Groups[2].Value
    }
    $m3 = [regex]::Match($cmdLine, '(?:^|\s)--user-data-dir\s+(?:"([^"]+)"|([^\s"]+))')
    if ($m3.Success) {
        if ($m3.Groups[1].Success) { return $m3.Groups[1].Value }
        return $m3.Groups[2].Value
    }
    return $null
}

function Test-IsElectronHelper([string]$cmdLine) {
    if ([string]::IsNullOrWhiteSpace($cmdLine)) { return $false }
    return ($cmdLine -match '(?:^|\s|")--type(?:=|\s)' -or $cmdLine -match 'crashpad_handler')
}

function Test-ChildNotOlderThanParent($child, $parent) {
    if ($null -ne $child.CreationDate -and $null -ne $parent.CreationDate) {
        try {
            return ([datetime]$child.CreationDate -ge [datetime]$parent.CreationDate)
        } catch {}
    }
    return $true
}

function Get-CodexTargetState($rows, [string]$exe, [string]$root, [int]$selfPid, [string]$defaultDataDir) {
    $byId = @{}
    $childrenByParent = @{}
    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $id = [int]$row.ProcessId
        $ppid = [int]$row.ParentProcessId
        $byId[$id] = $row
        if (-not $childrenByParent.ContainsKey($ppid)) {
            $childrenByParent[$ppid] = [System.Collections.ArrayList]::new()
        }
        [void]$childrenByParent[$ppid].Add($row)
    }

    $protectedPids = [System.Collections.Generic.HashSet[int]]::new()
    $curId = $selfPid
    $walkVisited = [System.Collections.Generic.HashSet[int]]::new()
    while ($curId -gt 0 -and $walkVisited.Add($curId)) {
        [void]$protectedPids.Add($curId)
        if (-not $byId.ContainsKey($curId)) { break }
        $cur = $byId[$curId]
        $parentId = [int]$cur.ParentProcessId
        if ($parentId -le 0 -or -not $byId.ContainsKey($parentId)) { break }
        $parent = $byId[$parentId]
        if (-not (Test-ChildNotOlderThanParent $cur $parent)) { break }
        $curId = $parentId
    }

    $normDefaultData = Normalize-WindowsPath $defaultDataDir
    $customProfilePids = [System.Collections.Generic.HashSet[int]]::new()
    $customQueue = [System.Collections.Queue]::new()
    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $rowExe = Get-RowExePath $row
        if (-not (Test-MatchesDesktopExe $rowExe $exe $root)) { continue }
        if (Test-IsElectronHelper $row.CommandLine) { continue }
        $userData = Get-UserDataDirArg $row.CommandLine
        if ([string]::IsNullOrWhiteSpace($userData)) { continue }
        $normUserData = Normalize-WindowsPath $userData
        if (-not [string]::IsNullOrWhiteSpace($normUserData) -and $normUserData -ne $normDefaultData) {
            $rid = [int]$row.ProcessId
            if ($customProfilePids.Add($rid)) {
                $customQueue.Enqueue($row)
            }
        }
    }
    while ($customQueue.Count -gt 0) {
        $parent = $customQueue.Dequeue()
        $pidKey = [int]$parent.ProcessId
        if ($childrenByParent.ContainsKey($pidKey)) {
            foreach ($child in $childrenByParent[$pidKey]) {
                $cid = [int]$child.ProcessId
                if ((Test-ChildNotOlderThanParent $child $parent) -and $customProfilePids.Add($cid)) {
                    $customQueue.Enqueue($child)
                }
            }
        }
    }

    $desktopProcs = @()
    $desktopMains = @()
    $allMap = @{}
    $queue = [System.Collections.Queue]::new()

    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $rid = [int]$row.ProcessId
        if ($customProfilePids.Contains($rid)) { continue }
        $rowExe = Get-RowExePath $row
        if (Test-MatchesDesktopExe $rowExe $exe $root) {
            $desktopProcs += $row
            if (-not (Test-IsElectronHelper $row.CommandLine)) {
                $desktopMains += $row
            }
            if (-not $allMap.ContainsKey($rid)) {
                $allMap[$rid] = $row
                $queue.Enqueue($row)
            }
        }
    }

    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $rid = [int]$row.ProcessId
        if ($customProfilePids.Contains($rid) -or $allMap.ContainsKey($rid)) { continue }
        $rowExe = Get-RowExePath $row
        if (-not (Test-UnderPackageRoot $rowExe $root)) { continue }
        $leafName = [IO.Path]::GetFileName($rowExe)
        if ([string]::IsNullOrWhiteSpace($leafName)) { continue }
        $leafLower = $leafName.ToLowerInvariant()
        $isOrphanDesktopHelper = (
            $leafLower -eq 'codex-code-mode-host.exe' -or
            $leafLower -eq 'codex-computer-use-swift.exe' -or
            ($leafLower -eq 'codex.exe' -and $row.CommandLine -match '(?:^|\s)app-server(?:\s|$)')
        )
        if ($isOrphanDesktopHelper) {
            $allMap[$rid] = $row
            $queue.Enqueue($row)
        }
    }

    while ($queue.Count -gt 0) {
        $parent = $queue.Dequeue()
        $pidKey = [int]$parent.ProcessId
        if ($childrenByParent.ContainsKey($pidKey)) {
            foreach ($child in $childrenByParent[$pidKey]) {
                $cid = [int]$child.ProcessId
                if ($customProfilePids.Contains($cid)) { continue }
                if ((Test-ChildNotOlderThanParent $child $parent) -and -not $allMap.ContainsKey($cid)) {
                    $allMap[$cid] = $child
                    $queue.Enqueue($child)
                }
            }
        }
    }

    $selfContained = $false
    foreach ($tid in $allMap.Keys) {
        if ($protectedPids.Contains([int]$tid)) {
            $selfContained = $true
            break
        }
    }

    return @{
        SelfContained = $selfContained
        DesktopProcs = @($desktopProcs)
        DesktopMains = @($desktopMains)
        AllTargets = @($allMap.Values)
    }
}
"#;

const PROCESS_ENTRYPOINT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Get-ProcessSnapshot {
    return @(Get-CimInstance Win32_Process -ErrorAction Stop |
        Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine, CreationDate)
}

function Get-CodexInstallation($rows) {
    $pkg = $null
    try {
        $pkg = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue |
            Sort-Object Version -Descending |
            Select-Object -First 1
        if (-not $pkg) {
            $pkg = Get-AppxPackage -ErrorAction SilentlyContinue |
                Where-Object {
                    $_.Name -like 'OpenAI.Codex*' -or
                    $_.PackageFamilyName -like 'OpenAI.Codex*'
                } |
                Sort-Object Version -Descending |
                Select-Object -First 1
        }
    } catch {}

    if ($pkg -and -not [string]::IsNullOrWhiteSpace($pkg.InstallLocation)) {
        $loc = $pkg.InstallLocation
        $manifestPath = Join-Path $loc 'AppxManifest.xml'
        if (Test-Path -LiteralPath $manifestPath) {
            try {
                [xml]$manifest = Get-Content -LiteralPath $manifestPath
                $app = @($manifest.Package.Applications.Application)[0]
                if ($app -and -not [string]::IsNullOrWhiteSpace($app.Executable)) {
                    $exe = Join-Path $loc $app.Executable
                    if (Test-Path -LiteralPath $exe) {
                        return @{
                            exe = $exe
                            aumid = ($pkg.PackageFamilyName + '!' + $app.Id)
                            root = $loc
                        }
                    }
                }
            } catch {}
        }
        foreach ($rel in @('app\ChatGPT.exe', 'app\Codex.exe')) {
            $exe = Join-Path $loc $rel
            if (Test-Path -LiteralPath $exe) {
                return @{
                    exe = $exe
                    aumid = ($pkg.PackageFamilyName + '!App')
                    root = $loc
                }
            }
        }
    }

    $candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $candidates += @(
            (Join-Path $env:LOCALAPPDATA 'Programs\Codex\ChatGPT.exe'),
            (Join-Path $env:LOCALAPPDATA 'Programs\Codex\Codex.exe'),
            (Join-Path $env:LOCALAPPDATA 'Codex\ChatGPT.exe'),
            (Join-Path $env:LOCALAPPDATA 'Codex\Codex.exe'),
            (Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\ChatGPT.exe'),
            (Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\Codex.exe')
        )
    }
    if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
        $candidates += @(
            (Join-Path $env:ProgramFiles 'Codex\ChatGPT.exe'),
            (Join-Path $env:ProgramFiles 'Codex\Codex.exe')
        )
    }
    foreach ($path in $candidates) {
        if (Test-Path -LiteralPath $path) {
            return @{
                exe = $path
                aumid = $null
                root = Split-Path -Parent $path
            }
        }
    }

    foreach ($row in @($rows)) {
        $rowExe = Get-RowExePath $row
        if ([string]::IsNullOrWhiteSpace($rowExe)) { continue }
        $leaf = [IO.Path]::GetFileName($rowExe)
        if ($leaf -ne 'Codex.exe' -and $leaf -ne 'ChatGPT.exe') { continue }
        $dir = Split-Path -Parent $rowExe
        if ([string]::IsNullOrWhiteSpace($dir)) { continue }
        $asar = Join-Path $dir 'resources\app.asar'
        if (-not (Test-Path -LiteralPath $asar)) { continue }
        if ($rowExe -match '\\OpenAI\.Codex_' -or $rowExe -match '\\Codex\\') {
            $pkgDir = $dir
            if ([IO.Path]::GetFileName($dir) -ieq 'app') {
                $parentDir = Split-Path -Parent $dir
                if ($parentDir -and ([IO.Path]::GetFileName($parentDir) -ilike 'OpenAI.Codex_*')) {
                    $pkgDir = $parentDir
                }
            }
            return @{
                exe = $rowExe
                aumid = $null
                root = $pkgDir
            }
        }
    }

    return $null
}

function Invoke-TaskKill([int]$targetPid, [bool]$tree) {
    $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    $psi = [Diagnostics.ProcessStartInfo]::new($taskkill)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    if ($tree) {
        $psi.Arguments = "/PID $targetPid /T /F"
    } else {
        $psi.Arguments = "/PID $targetPid /F"
    }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(5000)) {
            try { $proc.Kill() } catch {}
        }
        $proc.WaitForExit()
        $null = $outTask.GetAwaiter().GetResult()
        $errText = $errTask.GetAwaiter().GetResult()
        return @{
            Code = $proc.ExitCode
            Stderr = $errText
        }
    } finally {
        $proc.Dispose()
    }
}

$defaultDataDir = if ([string]::IsNullOrWhiteSpace($env:APPDATA)) { '' } else { Join-Path $env:APPDATA 'Codex' }

if ($env:QUOTO_CODEX_MODE -eq 'discover') {
    $rows = Get-ProcessSnapshot
    $install = Get-CodexInstallation $rows
    if ($null -eq $install) { exit 14 }
    $state = Get-CodexTargetState $rows $install.exe $install.root $PID $defaultDataDir
    $payload = @{
        exe = $install.exe
        aumid = $install.aumid
        root = $install.root
        running = ($state.DesktopProcs.Count -gt 0)
    } | ConvertTo-Json -Compress
    [Console]::WriteLine($payload)
    exit 0
}

$exe = $env:QUOTO_CODEX_EXE
$root = $env:QUOTO_CODEX_ROOT
$clock = [Diagnostics.Stopwatch]::StartNew()

if ($env:QUOTO_CODEX_MODE -eq 'focus') {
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
    $rows = Get-ProcessSnapshot
    $state = Get-CodexTargetState $rows $exe $root $PID $defaultDataDir
    $focused = $false
    foreach ($proc in $state.DesktopProcs) {
        $gp = Get-Process -Id ([int]$proc.ProcessId) -ErrorAction SilentlyContinue
        if ($null -eq $gp -or $gp.MainWindowHandle -eq [IntPtr]::Zero) { continue }
        [QuotoFocus]::Activate($gp.MainWindowHandle)
        $focused = $true
    }
    if ($focused) { exit 0 }
    exit 1
}

if ($env:QUOTO_CODEX_MODE -eq 'ready') {
    $firstSeenAt = $null
    do {
        $rows = Get-ProcessSnapshot
        $state = Get-CodexTargetState $rows $exe $root $PID $defaultDataDir
        if ($state.DesktopProcs.Count -gt 0) {
            if ($null -eq $firstSeenAt) {
                $firstSeenAt = $clock.Elapsed.TotalSeconds
            }
            foreach ($proc in $state.DesktopProcs) {
                $gp = Get-Process -Id ([int]$proc.ProcessId) -ErrorAction SilentlyContinue
                if ($gp -and $gp.MainWindowHandle -ne [IntPtr]::Zero) { exit 0 }
            }
            if (($clock.Elapsed.TotalSeconds - $firstSeenAt) -ge 3.0) { exit 0 }
        } else {
            $firstSeenAt = $null
        }
        Start-Sleep -Milliseconds 350
    } while ($clock.Elapsed.TotalSeconds -lt 20)
    exit 13
}

if ($env:QUOTO_CODEX_MODE -eq 'close') {
    $lastKillAt = $null
    $hadPermissionError = $false
    do {
        $rows = Get-ProcessSnapshot
        $state = Get-CodexTargetState $rows $exe $root $PID $defaultDataDir
        if ($state.SelfContained) { exit 17 }
        if ($state.AllTargets.Count -eq 0) { exit 0 }

        if ($null -eq $lastKillAt -or ($clock.Elapsed.TotalSeconds - $lastKillAt) -ge 2.0) {
            $lastKillAt = $clock.Elapsed.TotalSeconds
            $rootsToKill = if ($state.DesktopMains.Count -gt 0) { $state.DesktopMains } else { $state.AllTargets }
            foreach ($proc in $rootsToKill) {
                $res = Invoke-TaskKill ([int]$proc.ProcessId) $true
                if ($res.Code -ne 0 -and $res.Code -ne 128) {
                    if ($res.Stderr -match 'access is denied|denied|\u62d2\u7edd\u8bbf\u95ee') {
                        $hadPermissionError = $true
                    }
                    if (-not [string]::IsNullOrWhiteSpace($res.Stderr)) {
                        [Console]::Error.WriteLine($res.Stderr.Trim())
                    }
                }
            }
            Start-Sleep -Milliseconds 120
            $postRows = Get-ProcessSnapshot
            $postById = @{}
            foreach ($r in @($postRows)) { $postById[[int]$r.ProcessId] = $r }
            foreach ($orig in $state.AllTargets) {
                $oid = [int]$orig.ProcessId
                if ($postById.ContainsKey($oid)) {
                    $live = $postById[$oid]
                    if ($null -eq $orig.CreationDate -or $null -eq $live.CreationDate -or $live.CreationDate -eq $orig.CreationDate) {
                        $res = Invoke-TaskKill $oid $false
                        if ($res.Code -ne 0 -and $res.Code -ne 128) {
                            if ($res.Stderr -match 'access is denied|denied|\u62d2\u7edd\u8bbf\u95ee') {
                                $hadPermissionError = $true
                            }
                            if (-not [string]::IsNullOrWhiteSpace($res.Stderr)) {
                                [Console]::Error.WriteLine($res.Stderr.Trim())
                            }
                        }
                    }
                }
            }
        }
        Start-Sleep -Milliseconds 250
    } while ($clock.Elapsed.TotalSeconds -lt 20)

    if ($hadPermissionError) { exit 16 }
    exit 13
}

exit 15
"#;

async fn discover() -> Result<Installation> {
    let output = process_command("discover", None, None).await?;
    let line = String::from_utf8_lossy(&output.stdout);
    let json_line = line
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .ok_or_else(|| invalid("Codex Desktop was not found. Install it and open it once"))?;
    let info: Value = serde_json::from_str(json_line)
        .map_err(|_| invalid("Could not parse Codex Desktop installation details"))?;
    let exe = info["exe"]
        .as_str()
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| invalid("Codex Desktop was not found. Install it and open it once"))?;
    if !exe.is_file() {
        return Err(invalid(
            "Codex Desktop was not found. Install it and open it once",
        ));
    }
    let package_root = info["root"].as_str().map(PathBuf::from).unwrap_or_else(|| {
        exe.parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| exe.clone())
    });
    Ok(Installation {
        aumid: info["aumid"].as_str().map(str::to_owned),
        was_running: info["running"].as_bool().unwrap_or(false),
        exe,
        package_root,
    })
}

async fn close_desktop(installation: &Installation) -> Result<()> {
    // No-op when Desktop is not running: the script exits 0 with an empty process set.
    process_command(
        "close",
        Some(&installation.exe),
        Some(&installation.package_root),
    )
    .await
    .map(|_| ())
}

async fn wait_ready(installation: &Installation) -> Result<()> {
    process_command(
        "ready",
        Some(&installation.exe),
        Some(&installation.package_root),
    )
    .await
    .map(|_| ())
}

fn launch(installation: &Installation) -> Result<()> {
    use std::os::windows::process::CommandExt;
    if let Some(aumid) = installation.aumid.as_deref() {
        let explorer =
            PathBuf::from(std::env::var_os("WINDIR").unwrap_or_else(|| r"C:\Windows".into()))
                .join("explorer.exe");
        std::process::Command::new(explorer)
            .arg(format!("shell:AppsFolder\\{aumid}"))
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()?;
        return Ok(());
    }
    std::process::Command::new(&installation.exe)
        .current_dir(
            installation
                .exe
                .parent()
                .ok_or_else(|| invalid("Codex Desktop install directory is unavailable"))?,
        )
        .creation_flags(0x00000008 | 0x00000200) // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    Ok(())
}

async fn focus_desktop(installation: &Installation) -> Result<()> {
    process_command(
        "focus",
        Some(&installation.exe),
        Some(&installation.package_root),
    )
    .await
    .map(|_| ())
}

/// Opens Codex Desktop, or focuses its window when already running.
pub(crate) async fn open_or_focus() -> Result<&'static str> {
    let installation = discover().await?;
    if installation.was_running {
        if focus_desktop(&installation).await.is_ok() {
            return Ok("focused");
        }
        // Tray-only / no HWND: AUMID or exe activation restores without a second app instance.
        launch(&installation)
            .map_err(|error| invalid(&format!("Could not focus Codex Desktop: {error}")))?;
        return Ok("focused");
    }
    launch(&installation)
        .map_err(|error| invalid(&format!("Could not launch Codex Desktop: {error}")))?;
    Ok("launched")
}

async fn process_command(
    mode: &str,
    exe: Option<&Path>,
    root: Option<&Path>,
) -> Result<std::process::Output> {
    let system = std::env::var_os("SystemRoot")
        .ok_or_else(|| invalid("Windows system directory is unavailable"))?;
    let timeout_secs = match mode {
        "close" => 30,
        "ready" => 28,
        "focus" => 8,
        _ => 20,
    };
    let powershell = PathBuf::from(system).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let script = format!("{PROCESS_HELPERS}\n{PROCESS_ENTRYPOINT}");
    let output = tokio::time::timeout(
        Duration::from_secs(timeout_secs),
        tokio::process::Command::new(powershell)
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .env("QUOTO_CODEX_MODE", mode)
            .env("QUOTO_CODEX_EXE", exe.unwrap_or_else(|| Path::new("")))
            .env("QUOTO_CODEX_ROOT", root.unwrap_or_else(|| Path::new("")))
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| invalid("Timed out checking Codex Desktop processes"))??;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let trimmed = stderr.trim();
        if !trimmed.is_empty() {
            log::warn!("Codex Desktop process command ({mode}) failed: {trimmed}");
        }
    }

    match output.status.code() {
        Some(0) => Ok(output),
        Some(1) if mode == "focus" => Err(invalid("Codex Desktop window was not found")),
        Some(12) => Err(invalid(
            "Quit other Codex Desktop installations or custom profiles before switching",
        )),
        Some(13) if mode == "close" => Err(invalid(
            "Codex Desktop is still running. Save your work, quit it completely (including from the system tray), and try again",
        )),
        Some(13) if mode == "ready" => Err(invalid("Codex Desktop did not reopen")),
        Some(14) => Err(invalid(
            "Codex Desktop was not found. Install it and open it once",
        )),
        Some(16) => Err(invalid(
            "Could not close Codex Desktop (access denied — it may be running as Administrator). Quit Codex Desktop manually and try again",
        )),
        Some(17) => Err(invalid(
            "Codex Desktop appears to host QuotoAI. Quit Codex Desktop manually before switching",
        )),
        _ => Err(invalid("Could not verify the Codex Desktop process state")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use serde_json::json;

    #[test]
    fn rollback_restores_previous_file_or_its_absence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        fs::write(&path, b"target").unwrap();
        restore_auth(&path, Some(b"original")).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"original");
        restore_auth(&path, None).unwrap();
        assert!(!path.exists());
    }

    fn jwt(claims: Value) -> String {
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none"}"#);
        let payload = URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes());
        format!("{header}.{payload}.sig")
    }

    #[test]
    fn write_auth_verified_rejects_identity_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let id_token = jwt(json!({
            "email": "target@example.com",
            "https://api.openai.com/auth": {
                "chatgpt_user_id": "user-1",
                "chatgpt_account_id": "acct-1",
                "chatgpt_plan_type": "plus"
            }
        }));
        let credential = json!({
            "auth_mode": "chatgpt",
            "OPENAI_API_KEY": null,
            "tokens": {
                "id_token": id_token,
                "access_token": "access",
                "refresh_token": "refresh-target",
                "account_id": "acct-1"
            },
            "last_refresh": "2026-12-15T00:00:00Z"
        });
        write_auth_verified(&path, &credential, "target@example.com").unwrap();
        let err = write_auth_verified(&path, &credential, "other@example.com").unwrap_err();
        assert!(
            err.to_string().contains("did not match"),
            "unexpected error: {err}"
        );
    }

    fn run_powershell(script: &str) -> std::process::Output {
        use std::os::windows::process::CommandExt;
        let system = std::env::var_os("SystemRoot").unwrap();
        let powershell =
            PathBuf::from(system).join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut child = std::process::Command::new(powershell)
            .args(["-NoProfile", "-NonInteractive", "-Command", "-"])
            .creation_flags(0x08000000)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(script.as_bytes())
            .unwrap();
        child.wait_with_output().unwrap()
    }

    #[test]
    fn powershell_script_has_valid_syntax() {
        let dir = tempfile::tempdir().unwrap();
        let script_path = dir.path().join("codex-desktop.ps1");
        fs::write(
            &script_path,
            format!("{PROCESS_HELPERS}\n{PROCESS_ENTRYPOINT}"),
        )
        .unwrap();
        let check = format!(
            "$errors = $null; $tokens = $null; [void][Management.Automation.Language.Parser]::ParseFile('{}', [ref]$tokens, [ref]$errors); if ($errors.Count -gt 0) {{ $errors | ForEach-Object {{ Write-Error $_.Message }}; exit 1 }}",
            script_path.display().to_string().replace('\'', "''")
        );
        let output = run_powershell(&check);
        assert!(
            output.status.success(),
            "PowerShell parse error: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn powershell_target_selection_handles_store_updates_descendants_cli_and_custom_profiles() {
        let script = format!(
            r#"
$ErrorActionPreference = 'Stop'
{PROCESS_HELPERS}
$t0 = [datetime]'2026-12-16T00:00:00Z'
$t1 = [datetime]'2026-12-16T00:01:00Z'
$t2 = [datetime]'2026-12-16T00:02:00Z'

$exe = 'C:\Program Files\WindowsApps\OpenAI.Codex_2.0.0.0_x64__abc\app\Codex.exe'
$root = 'C:\Program Files\WindowsApps\OpenAI.Codex_2.0.0.0_x64__abc'
$defaultData = 'C:\Users\me\AppData\Roaming\Codex'

function Row($id, $ppid, $name, $exePath, $cmd, $created) {{
    [pscustomobject]@{{
        ProcessId = $id
        ParentProcessId = $ppid
        Name = $name
        ExecutablePath = $exePath
        CommandLine = $cmd
        CreationDate = $created
    }}
}}

$rows = @(
    # Older Store version Desktop main + renderer + child app-server + grandchild
    (Row 100 10 'ChatGPT.exe' 'C:\Program Files\WindowsApps\OpenAI.Codex_1.0.0.0_x64__abc\app\ChatGPT.exe' '"ChatGPT.exe"' $t0),
    (Row 101 100 'ChatGPT.exe' $null '"C:\Program Files\WindowsApps\OpenAI.Codex_1.0.0.0_x64__abc\app\ChatGPT.exe" --type=renderer' $t1),
    (Row 102 100 'codex.exe' 'C:\Program Files\WindowsApps\OpenAI.Codex_1.0.0.0_x64__abc\app\resources\codex.exe' 'codex.exe app-server' $t1),
    (Row 103 102 'node.exe' 'C:\Program Files\nodejs\node.exe' 'node mcp.js' $t2),

    # Independent interactive Codex CLI using the same Store binary (must survive)
    (Row 200 20 'codex.exe' 'C:\Program Files\WindowsApps\OpenAI.Codex_2.0.0.0_x64__abc\app\resources\codex.exe' 'codex.exe' $t1),

    # Consumer ChatGPT Desktop (must NOT match)
    (Row 300 20 'ChatGPT.exe' 'C:\Program Files\WindowsApps\OpenAI.ChatGPT_1.0.0.0_x64__xyz\app\ChatGPT.exe' '"ChatGPT.exe"' $t0),

    # Custom --user-data-dir Codex Desktop instance + its child (must be excluded)
    (Row 400 20 'Codex.exe' $exe '"Codex.exe" --user-data-dir="C:\Profiles\Work"' $t0),
    (Row 401 400 'codex.exe' 'C:\Program Files\WindowsApps\OpenAI.Codex_2.0.0.0_x64__abc\app\resources\codex.exe' 'codex.exe app-server' $t1),

    # Switcher self-process outside tree
    (Row 900 10 'quotoai.exe' 'C:\Quoto\quotoai.exe' 'quotoai.exe' $t1)
)

$state = Get-CodexTargetState $rows $exe $root 900 $defaultData
$targetIds = @($state.AllTargets | ForEach-Object {{ [int]$_.ProcessId }} | Sort-Object)
$mainIds = @($state.DesktopMains | ForEach-Object {{ [int]$_.ProcessId }} | Sort-Object)
if ($state.SelfContained) {{ throw 'Unexpected SelfContained' }}
if (($mainIds -join ',') -ne '100') {{ throw "Unexpected mains: $($mainIds -join ',')" }}
if (($targetIds -join ',') -ne '100,101,102,103') {{ throw "Unexpected targets: $($targetIds -join ',')" }}

# Self-protection when switcher is a descendant of Desktop
$rowsWithSelf = $rows + @(Row 950 102 'quotoai.exe' 'C:\Quoto\quotoai.exe' 'quotoai.exe' $t2)
$selfState = Get-CodexTargetState $rowsWithSelf $exe $root 950 $defaultData
if (-not $selfState.SelfContained) {{ throw 'Expected SelfContained when switcher is inside Desktop tree' }}

[Console]::WriteLine('OK')
"#
        );
        let output = run_powershell(&script);
        assert!(
            output.status.success(),
            "PowerShell target selection test failed:\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "OK");
    }
}
