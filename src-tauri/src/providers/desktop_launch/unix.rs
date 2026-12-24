//! macOS and Linux desktop client discovery, launch, and window focusing.

use std::path::PathBuf;
use std::process::Command;

use crate::error::Result;

#[cfg(not(target_os = "macos"))]
use super::launch_detached;
use super::{ClientTarget, invalid};

#[cfg(target_os = "macos")]
pub(super) fn open_macos(target: &ClientTarget) -> Result<&'static str> {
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
    if let Some(home) = dirs::home_dir()
        && home.join("Applications").join(&bundle).is_dir()
    {
        return true;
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

#[cfg(not(target_os = "macos"))]
pub(super) fn open_linux(target: &ClientTarget) -> Result<&'static str> {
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

#[cfg(not(target_os = "macos"))]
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
            if let Ok(path) = std::fs::read_link(&link)
                && path.is_file()
            {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn focus_linux(target: &ClientTarget, exe: &std::path::Path) -> Result<()> {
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
        if let Ok(output) = search
            && let Some(wid) = String::from_utf8_lossy(&output.stdout)
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
            && Command::new("xdotool")
                .args(["windowactivate", "--sync", wid])
                .status()
                .map(|status| status.success())
                .unwrap_or(false)
        {
            return Ok(());
        }
    }

    let _ = exe;
    Err(invalid(&format!(
        "{} window was not found",
        target.display_name
    )))
}

#[cfg(not(target_os = "macos"))]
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

#[cfg(not(target_os = "macos"))]
fn which_binary(name: &str) -> Option<PathBuf> {
    let output = Command::new("which").arg(name).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let path = PathBuf::from(path);
    path.is_file().then_some(path)
}

#[cfg(not(target_os = "macos"))]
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
