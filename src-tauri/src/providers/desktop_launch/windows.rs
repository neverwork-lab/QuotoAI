//! Windows desktop client discovery, launch, and window focusing.

use std::path::PathBuf;

use crate::error::Result;

use super::{ClientTarget, invalid, launch_detached};

pub(super) async fn open_windows(target: &ClientTarget) -> Result<&'static str> {
    let running = find_running_exe_windows(target).await?;
    if let Some(exe) = running {
        if focus_by_names_windows(target).await.is_ok() {
            return Ok("focused");
        }
        launch_detached(&exe).map_err(|error| {
            invalid(&format!("Could not focus {}: {error}", target.display_name))
        })?;
        return Ok("focused");
    }

    let exe = resolve_windows_install(target).ok_or_else(|| {
        invalid(&format!(
            "{} was not found. Install it and open it once",
            target.display_name
        ))
    })?;
    launch_detached(&exe).map_err(|error| {
        invalid(&format!(
            "Could not launch {}: {error}",
            target.display_name
        ))
    })?;
    Ok("launched")
}

fn expand_env_path(template: &str) -> Option<PathBuf> {
    let mut out = String::new();
    let bytes = template.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(end) = template[i + 1..].find('%')
        {
            let key = &template[i + 1..i + 1 + end];
            let value = std::env::var_os(key)?;
            out.push_str(&value.to_string_lossy());
            i += key.len() + 2;
            continue;
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    let path = PathBuf::from(out);
    path.is_file().then_some(path)
}

fn resolve_windows_install(target: &ClientTarget) -> Option<PathBuf> {
    target
        .windows_candidates
        .iter()
        .find_map(|candidate| expand_env_path(candidate))
}

const FOCUS_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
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
$mode = $env:QUOTO_LAUNCH_MODE
$names = @($env:QUOTO_LAUNCH_NAMES -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($mode -eq 'find') {
    foreach ($name in $names) {
        $proc = Get-Process -Name $name -ErrorAction SilentlyContinue |
            Where-Object { $_.Path } |
            Select-Object -First 1
        if ($null -ne $proc) {
            [Console]::WriteLine($proc.Path)
            exit 0
        }
    }
    exit 0
}
if ($mode -eq 'focus') {
    $focused = $false
    foreach ($name in $names) {
        foreach ($proc in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
            if ($proc.MainWindowHandle -eq [IntPtr]::Zero) { continue }
            [QuotoFocus]::Activate($proc.MainWindowHandle)
            $focused = $true
        }
    }
    if ($focused) { exit 0 }
    exit 1
}
exit 2
"#;

async fn run_launch_script(mode: &str, names: &[&str]) -> Result<std::process::Output> {
    let system = std::env::var_os("SystemRoot")
        .ok_or_else(|| invalid("Windows system directory is unavailable"))?;
    let joined = names.join(",");
    let mut command = tokio::process::Command::new(
        PathBuf::from(system).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", FOCUS_SCRIPT])
        .env("QUOTO_LAUNCH_MODE", mode)
        .env("QUOTO_LAUNCH_NAMES", &joined)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .kill_on_drop(true);
    let output = tokio::time::timeout(std::time::Duration::from_secs(8), command.output())
        .await
        .map_err(|_| invalid("Timed out checking desktop client processes"))??;
    Ok(output)
}

async fn find_running_exe_windows(target: &ClientTarget) -> Result<Option<PathBuf>> {
    let output = run_launch_script("find", target.windows_process_names).await?;
    if !output.status.success() {
        return Err(invalid(&format!(
            "Could not inspect {} processes",
            target.display_name
        )));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let path = stdout
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_file());
    Ok(path)
}

async fn focus_by_names_windows(target: &ClientTarget) -> Result<()> {
    let output = run_launch_script("focus", target.windows_process_names).await?;
    match output.status.code() {
        Some(0) => Ok(()),
        Some(1) => Err(invalid(&format!(
            "{} window was not found",
            target.display_name
        ))),
        _ => Err(invalid(&format!("Could not focus {}", target.display_name))),
    }
}
