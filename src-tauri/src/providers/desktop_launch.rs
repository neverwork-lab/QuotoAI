//! Launch or focus desktop clients for every supported provider (Windows).

use std::path::{Path, PathBuf};

use crate::domain::ProviderKind;
use crate::error::{AppError, Result};
use crate::providers::{antigravity, codex};

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

struct ClientTarget {
    display_name: &'static str,
    /// `Get-Process -Name` values (no `.exe`).
    process_names: &'static [&'static str],
    candidates: &'static [&'static str],
}

const CURSOR: ClientTarget = ClientTarget {
    display_name: "Cursor",
    process_names: &["Cursor"],
    candidates: &[
        r"%LOCALAPPDATA%\Programs\Cursor\Cursor.exe",
        r"%LOCALAPPDATA%\Programs\cursor\Cursor.exe",
        r"%LOCALAPPDATA%\Cursor\Cursor.exe",
        r"%ProgramFiles%\Cursor\Cursor.exe",
    ],
};

const CLAUDE: ClientTarget = ClientTarget {
    display_name: "Claude",
    process_names: &["Claude", "claude"],
    candidates: &[
        r"%LOCALAPPDATA%\AnthropicClaude\claude.exe",
        r"%LOCALAPPDATA%\Programs\Claude\Claude.exe",
        r"%LOCALAPPDATA%\Programs\claude\claude.exe",
        r"%LOCALAPPDATA%\Claude\Claude.exe",
    ],
};

const COPILOT_VSCODE: ClientTarget = ClientTarget {
    display_name: "VS Code",
    process_names: &["Code", "Code - Insiders"],
    candidates: &[
        r"%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe",
        r"%LOCALAPPDATA%\Programs\Microsoft VS Code Insiders\Code - Insiders.exe",
        r"%ProgramFiles%\Microsoft VS Code\Code.exe",
        r"%ProgramFiles%\Microsoft VS Code Insiders\Code - Insiders.exe",
    ],
};

/// Opens the desktop client for `provider`, or focuses it when already running.
pub async fn open_or_focus(provider: ProviderKind) -> Result<&'static str> {
    match provider {
        ProviderKind::Codex => codex::desktop::open_or_focus().await,
        ProviderKind::Antigravity => antigravity::desktop::open_or_focus().await,
        ProviderKind::Cursor => open_generic(&CURSOR).await,
        ProviderKind::Claude => open_generic(&CLAUDE).await,
        ProviderKind::Copilot => open_generic(&COPILOT_VSCODE).await,
        ProviderKind::Muse => Err(invalid(
            "Muse does not have a supported desktop client launch",
        )),
    }
}

async fn open_generic(target: &ClientTarget) -> Result<&'static str> {
    let running = find_running_exe(target).await?;
    if let Some(exe) = running {
        if focus_by_names(target).await.is_ok() {
            return Ok("focused");
        }
        // Tray-only / no HWND: relaunch usually activates the existing Electron instance.
        launch_exe(&exe).map_err(|error| {
            invalid(&format!("Could not focus {}: {error}", target.display_name))
        })?;
        return Ok("focused");
    }

    let exe = resolve_install_path(target).ok_or_else(|| {
        invalid(&format!(
            "{} was not found. Install it and open it once",
            target.display_name
        ))
    })?;
    launch_exe(&exe).map_err(|error| {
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
        if bytes[i] == b'%' {
            if let Some(end) = template[i + 1..].find('%') {
                let key = &template[i + 1..i + 1 + end];
                let value = std::env::var_os(key)?;
                out.push_str(&value.to_string_lossy());
                i += key.len() + 2;
                continue;
            }
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    let path = PathBuf::from(out);
    path.is_file().then_some(path)
}

fn resolve_install_path(target: &ClientTarget) -> Option<PathBuf> {
    target
        .candidates
        .iter()
        .find_map(|candidate| expand_env_path(candidate))
}

fn launch_exe(exe: &Path) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new(exe)
        .current_dir(exe.parent().unwrap_or_else(|| Path::new(".")))
        .creation_flags(0x00000008 | 0x00000200) // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    Ok(())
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

async fn find_running_exe(target: &ClientTarget) -> Result<Option<PathBuf>> {
    let output = run_launch_script("find", target.process_names).await?;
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

async fn focus_by_names(target: &ClientTarget) -> Result<()> {
    let output = run_launch_script("focus", target.process_names).await?;
    match output.status.code() {
        Some(0) => Ok(()),
        Some(1) => Err(invalid(&format!(
            "{} window was not found",
            target.display_name
        ))),
        _ => Err(invalid(&format!("Could not focus {}", target.display_name))),
    }
}
