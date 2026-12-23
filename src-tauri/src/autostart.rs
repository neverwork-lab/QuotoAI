//! OS-native launch-at-login registration without external crate dependencies.

use crate::error::{AppError, Result};

#[cfg(windows)]
const WINDOWS_RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

#[cfg(windows)]
fn autostart_entry_name() -> &'static str {
    if crate::profile::is_dev_profile() {
        "QuotoAI Dev"
    } else {
        "QuotoAI"
    }
}

#[cfg(windows)]
fn reg_command() -> std::process::Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut cmd = std::process::Command::new("reg.exe");
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(windows)]
pub fn is_enabled() -> Result<bool> {
    let output = reg_command()
        .args(["query", WINDOWS_RUN_KEY, "/v", autostart_entry_name()])
        .output()
        .map_err(|err| AppError::Invalid(format!("failed to query autostart registry: {err}")))?;
    Ok(output.status.success())
}

#[cfg(windows)]
pub fn set_enabled(enabled: bool) -> Result<bool> {
    let name = autostart_entry_name();
    if enabled {
        let exe = std::env::current_exe().map_err(|err| {
            AppError::Invalid(format!("failed to resolve executable path: {err}"))
        })?;
        let quoted = format!("\"{}\"", exe.display());
        let output = reg_command()
            .args([
                "add",
                WINDOWS_RUN_KEY,
                "/v",
                name,
                "/t",
                "REG_SZ",
                "/d",
                &quoted,
                "/f",
            ])
            .output()
            .map_err(|err| AppError::Invalid(format!("failed to enable autostart: {err}")))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Invalid(format!(
                "failed to write autostart registry entry: {}",
                stderr.trim()
            )));
        }
        Ok(true)
    } else {
        let output = reg_command()
            .args(["delete", WINDOWS_RUN_KEY, "/v", name, "/f"])
            .output()
            .map_err(|err| AppError::Invalid(format!("failed to disable autostart: {err}")))?;
        if !output.status.success() && is_enabled()? {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Invalid(format!(
                "failed to remove autostart registry entry: {}",
                stderr.trim()
            )));
        }
        Ok(false)
    }
}

#[cfg(target_os = "macos")]
fn launch_agent_path() -> Result<std::path::PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Invalid("failed to resolve home directory".into()))?;
    let label = if crate::profile::is_dev_profile() {
        "com.quotoai.app.dev"
    } else {
        "com.quotoai.app"
    };
    Ok(home
        .join("Library")
        .join("LaunchAgents")
        .join(format!("{label}.plist")))
}

#[cfg(target_os = "macos")]
pub fn is_enabled() -> Result<bool> {
    Ok(launch_agent_path()?.exists())
}

#[cfg(target_os = "macos")]
pub fn set_enabled(enabled: bool) -> Result<bool> {
    let path = launch_agent_path()?;
    if enabled {
        let exe = std::env::current_exe().map_err(|err| {
            AppError::Invalid(format!("failed to resolve executable path: {err}"))
        })?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let label = if crate::profile::is_dev_profile() {
            "com.quotoai.app.dev"
        } else {
            "com.quotoai.app"
        };
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#,
            exe.display()
        );
        std::fs::write(&path, plist)?;
        Ok(true)
    } else {
        if path.exists() {
            std::fs::remove_file(&path)?;
        }
        Ok(false)
    }
}

#[cfg(target_os = "linux")]
fn desktop_entry_path() -> Result<std::path::PathBuf> {
    let config = dirs::config_dir()
        .ok_or_else(|| AppError::Invalid("failed to resolve config directory".into()))?;
    let filename = if crate::profile::is_dev_profile() {
        "quotoai-dev.desktop"
    } else {
        "quotoai.desktop"
    };
    Ok(config.join("autostart").join(filename))
}

#[cfg(target_os = "linux")]
pub fn is_enabled() -> Result<bool> {
    Ok(desktop_entry_path()?.exists())
}

#[cfg(target_os = "linux")]
pub fn set_enabled(enabled: bool) -> Result<bool> {
    let path = desktop_entry_path()?;
    if enabled {
        let exe = std::env::current_exe().map_err(|err| {
            AppError::Invalid(format!("failed to resolve executable path: {err}"))
        })?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let name = if crate::profile::is_dev_profile() {
            "QuotoAI Dev"
        } else {
            "QuotoAI"
        };
        let content = format!(
            "[Desktop Entry]\nType=Application\nVersion=1.0\nName={name}\nExec=\"{}\"\nX-GNOME-Autostart-enabled=true\n",
            exe.display()
        );
        std::fs::write(&path, content)?;
        Ok(true)
    } else {
        if path.exists() {
            std::fs::remove_file(&path)?;
        }
        Ok(false)
    }
}

#[tauri::command]
pub async fn get_autostart_enabled() -> Result<bool> {
    is_enabled()
}

#[tauri::command]
pub async fn set_autostart_enabled(enabled: bool) -> Result<bool> {
    set_enabled(enabled)
}
