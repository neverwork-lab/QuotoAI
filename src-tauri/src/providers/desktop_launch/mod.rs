//! Launch or focus desktop clients for every supported provider (Windows / macOS / Linux).

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

use std::path::Path;
use std::process::Command;

use crate::domain::ProviderKind;
use crate::error::{AppError, Result};

pub(super) fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

pub(super) struct ClientTarget {
    pub(super) display_name: &'static str,
    /// Windows `Get-Process -Name` values (no `.exe`).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) windows_process_names: &'static [&'static str],
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) windows_candidates: &'static [&'static str],
    /// macOS `open -a` names / `.app` bundle names (without `.app`).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(super) macos_app_names: &'static [&'static str],
    /// Linux binary names searched on PATH.
    #[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
    pub(super) linux_bin_names: &'static [&'static str],
    /// Absolute or `~/…` style Linux install candidates.
    #[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
    pub(super) linux_candidates: &'static [&'static str],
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
        windows::open_windows(target).await
    }
    #[cfg(target_os = "macos")]
    {
        unix::open_macos(target)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        unix::open_linux(target)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = target;
        Err(invalid(
            "Opening desktop clients is not supported on this platform",
        ))
    }
}

pub(super) fn launch_detached(exe: &Path) -> std::io::Result<()> {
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
