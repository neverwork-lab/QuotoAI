//! Launch or focus desktop clients for every supported provider (Windows / macOS / Linux).

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::domain::ProviderKind;
use crate::error::{AppError, Result};

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

struct ClientTarget {
    display_name: &'static str,
    /// Windows `Get-Process -Name` values (no `.exe`).
    #[cfg_attr(not(windows), allow(dead_code))]
    windows_process_names: &'static [&'static str],
    #[cfg_attr(not(windows), allow(dead_code))]
    windows_candidates: &'static [&'static str],
    /// macOS `open -a` names / `.app` bundle names (without `.app`).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    macos_app_names: &'static [&'static str],
    /// Linux binary names searched on PATH.
    #[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
    linux_bin_names: &'static [&'static str],
    /// Absolute or `~/…` style Linux install candidates.
    #[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
    linux_candidates: &'static [&'static str],
}

const CODEX: ClientTarget = ClientTarget {
    display_name: "Codex Desktop",
    windows_process_names: &["ChatGPT", "Codex"],
    windows_candidates: &[
        r"%LOCALAPPDATA%\Programs\Codex\ChatGPT.exe",
        r"%LOCALAPPDATA%\Programs\Codex\Codex.exe",
        r"%LOCALAPPDATA%\Codex\ChatGPT.exe",
        r"%LOCALAPPDATA%\Codex\Codex.exe",
        r"%LOCALAPPDATA%\OpenAI\Codex\ChatGPT.exe",
        r"%LOCALAPPDATA%\OpenAI\Codex\Codex.exe",
        r"%ProgramFiles%\Codex\ChatGPT.exe",
        r"%ProgramFiles%\Codex\Codex.exe",
    ],
    macos_app_names: &["ChatGPT", "Codex"],
    linux_bin_names: &["chatgpt", "codex"],
    linux_candidates: &[
        "/usr/bin/chatgpt",
        "/usr/local/bin/chatgpt",
        "/opt/Codex/chatgpt",
        "/opt/chatgpt/chatgpt",
    ],
};

const ANTIGRAVITY: ClientTarget = ClientTarget {
    display_name: "Antigravity",
    windows_process_names: &["Antigravity"],
    windows_candidates: &[
        r"%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe",
        r"%ProgramFiles%\Antigravity\Antigravity.exe",
    ],
    macos_app_names: &["Antigravity IDE", "Antigravity"],
    linux_bin_names: &["antigravity-ide", "antigravity"],
    linux_candidates: &[
        "/usr/local/bin/antigravity-ide",
        "/usr/bin/antigravity-ide",
        "/opt/antigravity-ide/antigravity-ide",
        "/opt/Antigravity IDE/antigravity-ide",
        "/usr/share/antigravity-ide/antigravity-ide",
        "~/Applications/Antigravity IDE/antigravity-ide",
        "~/.local/bin/antigravity-ide",
        "~/.local/bin/antigravity",
    ],
};

const CURSOR: ClientTarget = ClientTarget {
    display_name: "Cursor",
    windows_process_names: &["Cursor"],
    windows_candidates: &[
        r"%LOCALAPPDATA%\Programs\Cursor\Cursor.exe",
        r"%LOCALAPPDATA%\Programs\cursor\Cursor.exe",
        r"%LOCALAPPDATA%\Cursor\Cursor.exe",
        r"%ProgramFiles%\Cursor\Cursor.exe",
    ],
    macos_app_names: &["Cursor"],
    linux_bin_names: &["cursor"],
    linux_candidates: &[
        "/usr/bin/cursor",
        "/usr/local/bin/cursor",
        "/opt/Cursor/cursor",
        "/opt/cursor/cursor",
        "~/.local/bin/cursor",
    ],
};

const CLAUDE: ClientTarget = ClientTarget {
    display_name: "Claude",
    windows_process_names: &["Claude", "claude"],
    windows_candidates: &[
        r"%LOCALAPPDATA%\AnthropicClaude\claude.exe",
        r"%LOCALAPPDATA%\Programs\Claude\Claude.exe",
        r"%LOCALAPPDATA%\Programs\claude\claude.exe",
        r"%LOCALAPPDATA%\Claude\Claude.exe",
    ],
    macos_app_names: &["Claude"],
    linux_bin_names: &["claude"],
    linux_candidates: &[
        "/usr/bin/claude",
        "/usr/local/bin/claude",
        "~/.local/bin/claude",
        "/opt/Claude/claude",
    ],
};

const COPILOT_VSCODE: ClientTarget = ClientTarget {
    display_name: "VS Code",
    windows_process_names: &["Code", "Code - Insiders"],
    windows_candidates: &[
        r"%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe",
        r"%LOCALAPPDATA%\Programs\Microsoft VS Code Insiders\Code - Insiders.exe",
        r"%ProgramFiles%\Microsoft VS Code\Code.exe",
        r"%ProgramFiles%\Microsoft VS Code Insiders\Code - Insiders.exe",
    ],
    macos_app_names: &["Visual Studio Code", "Visual Studio Code - Insiders"],
    linux_bin_names: &["code", "code-insiders"],
    linux_candidates: &[
        "/usr/bin/code",
        "/usr/local/bin/code",
        "/usr/share/code/code",
        "/snap/bin/code",
        "~/.local/bin/code",
    ],
};

/// Opens the desktop client for `provider`, or focuses it when already running.
pub async fn open_or_focus(provider: ProviderKind) -> Result<&'static str> {
    let target = match provider {
        ProviderKind::Codex => &CODEX,
        ProviderKind::Antigravity => &ANTIGRAVITY,
        ProviderKind::Cursor => &CURSOR,
        ProviderKind::Claude => &CLAUDE,
        ProviderKind::Copilot => &COPILOT_VSCODE,
        ProviderKind::Muse => {
            return Err(invalid(
                "Muse does not have a supported desktop client launch",
            ));
        }
    };

    // Prefer the battle-tested Windows process helpers for Codex / Antigravity.
    #[cfg(windows)]
    {
        if provider == ProviderKind::Codex {
            return crate::providers::codex::desktop::open_or_focus().await;
        }
        if provider == ProviderKind::Antigravity {
            return crate::providers::antigravity::desktop::open_or_focus().await;
        }
    }

    #[cfg(windows)]
    {
        open_windows(target).await
    }
    #[cfg(target_os = "macos")]
    {
        open_macos(target)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        open_linux(target)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = target;
        Err(invalid(
            "Opening desktop clients is not supported on this platform",
        ))
    }
}

#[cfg(windows)]
async fn open_windows(target: &ClientTarget) -> Result<&'static str> {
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

#[cfg(target_os = "macos")]
fn open_macos(target: &ClientTarget) -> Result<&'static str> {
    let running_name = target
        .macos_app_names
        .iter()
        .copied()
        .find(|name| macos_app_running(name));
    if let Some(name) = running_name {
        macos_open_app(name).map_err(|error| {
            invalid(&format!("Could not focus {}: {error}", target.display_name))
        })?;
        return Ok("focused");
    }

    let launch_name = target
        .macos_app_names
        .iter()
        .copied()
        .find(|name| macos_app_installed(name))
        .ok_or_else(|| {
            invalid(&format!(
                "{} was not found. Install it and open it once",
                target.display_name
            ))
        })?;
    macos_open_app(launch_name).map_err(|error| {
        invalid(&format!(
            "Could not launch {}: {error}",
            target.display_name
        ))
    })?;
    Ok("launched")
}

#[cfg(target_os = "macos")]
fn macos_app_installed(name: &str) -> bool {
    let bundle = format!("{name}.app");
    let candidates = [
        PathBuf::from("/Applications").join(&bundle),
        PathBuf::from("/System/Applications").join(&bundle),
    ];
    if candidates.iter().any(|path| path.is_dir()) {
        return true;
    }
    if let Some(home) = dirs::home_dir() {
        if home.join("Applications").join(&bundle).is_dir() {
            return true;
        }
    }
    // Fall back to Launch Services lookup via `open -Ra`.
    Command::new("open")
        .args(["-Ra", name])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn macos_app_running(name: &str) -> bool {
    // Prefer bundle identifier style process names used by System Events.
    let script = format!(
        "tell application \"System Events\" to (name of processes) contains \"{}\"",
        name.replace('"', "")
    );
    if let Ok(output) = Command::new("osascript").args(["-e", &script]).output() {
        let text = String::from_utf8_lossy(&output.stdout)
            .trim()
            .to_ascii_lowercase();
        if text == "true" {
            return true;
        }
    }
    // Fallback: pgrep against app binary path fragments.
    let needle = format!("{}.app/Contents/MacOS", name);
    Command::new("pgrep")
        .args(["-fq", &needle])
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn macos_open_app(name: &str) -> std::io::Result<()> {
    Command::new("open")
        .args(["-a", name])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_linux(target: &ClientTarget) -> Result<&'static str> {
    if let Some(exe) = find_running_linux(target) {
        if focus_linux(target, &exe).is_ok() {
            return Ok("focused");
        }
        // Electron single-instance usually activates on a second launch.
        launch_detached(&exe).map_err(|error| {
            invalid(&format!("Could not focus {}: {error}", target.display_name))
        })?;
        return Ok("focused");
    }

    let exe = resolve_linux_install(target).ok_or_else(|| {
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

#[cfg(all(unix, not(target_os = "macos")))]
fn find_running_linux(target: &ClientTarget) -> Option<PathBuf> {
    for name in target.linux_bin_names {
        if let Ok(output) = Command::new("pgrep").args(["-xo", name]).output() {
            if !output.status.success() {
                continue;
            }
            let pid = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if pid.is_empty() {
                continue;
            }
            let link = PathBuf::from(format!("/proc/{pid}/exe"));
            if let Ok(path) = std::fs::read_link(&link) {
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    None
}

#[cfg(all(unix, not(target_os = "macos")))]
fn focus_linux(target: &ClientTarget, exe: &Path) -> Result<()> {
    let title_hints: Vec<&str> = std::iter::once(target.display_name)
        .chain(target.macos_app_names.iter().copied())
        .chain(target.linux_bin_names.iter().copied())
        .collect();

    for hint in &title_hints {
        if Command::new("wmctrl")
            .args(["-a", hint])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
        {
            return Ok(());
        }
    }

    // xdotool search --class / --name then windowactivate
    for hint in &title_hints {
        let search = Command::new("xdotool")
            .args(["search", "--name", hint])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .output();
        if let Ok(output) = search {
            if let Some(wid) = String::from_utf8_lossy(&output.stdout)
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
            {
                if Command::new("xdotool")
                    .args(["windowactivate", "--sync", wid])
                    .status()
                    .map(|status| status.success())
                    .unwrap_or(false)
                {
                    return Ok(());
                }
            }
        }
    }

    let _ = exe;
    Err(invalid(&format!(
        "{} window was not found",
        target.display_name
    )))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn resolve_linux_install(target: &ClientTarget) -> Option<PathBuf> {
    for name in target.linux_bin_names {
        if let Some(path) = which_binary(name) {
            return Some(path);
        }
    }
    target
        .linux_candidates
        .iter()
        .find_map(|candidate| expand_unix_path(candidate))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn which_binary(name: &str) -> Option<PathBuf> {
    let output = Command::new("which").arg(name).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let path = PathBuf::from(path);
    path.is_file().then_some(path)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn expand_unix_path(template: &str) -> Option<PathBuf> {
    let path = if let Some(rest) = template.strip_prefix("~/") {
        dirs::home_dir()?.join(rest)
    } else if template == "~" {
        dirs::home_dir()?
    } else {
        PathBuf::from(template)
    };
    path.is_file().then_some(path)
}

fn launch_detached(exe: &Path) -> std::io::Result<()> {
    let mut command = Command::new(exe);
    command
        .current_dir(exe.parent().unwrap_or_else(|| Path::new(".")))
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x00000008 | 0x00000200); // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    }
    command.spawn()?;
    Ok(())
}

#[cfg(windows)]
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

#[cfg(windows)]
fn resolve_windows_install(target: &ClientTarget) -> Option<PathBuf> {
    target
        .windows_candidates
        .iter()
        .find_map(|candidate| expand_env_path(candidate))
}

#[cfg(windows)]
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

#[cfg(windows)]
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

#[cfg(windows)]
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

#[cfg(windows)]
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
