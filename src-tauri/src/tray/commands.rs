//! Tauri commands for tray popover interaction and main window pinning.

use tauri::{AppHandle, Emitter, LogicalSize, Manager, Size, State};

use crate::commands::AppState;
use crate::error::Result;

use super::geometry::position_popover_window;
use super::{
    MAX_POPOVER_HEIGHT, MAX_POPOVER_WIDTH, MIN_POPOVER_HEIGHT, MIN_POPOVER_WIDTH,
    TRAY_POPOVER_LABEL, TrayPopoverState, TraySnapshot, hide_popover_window, reveal_main_window,
    schedule_hover_hide,
};

#[tauri::command]
pub async fn get_tray_snapshot(app: AppHandle, state: State<'_, AppState>) -> Result<TraySnapshot> {
    // Prefer a live-synced registry so the popover "in use" badge matches the IDE.
    let accounts = match crate::accounts::load_accounts(app, state.clone()).await {
        Ok(accounts) => accounts,
        Err(_) => state.vault.lock().await.load_accounts().unwrap_or_default(),
    };
    let preferences = state.preferences.lock().await.load().ok().flatten();
    Ok(TraySnapshot {
        accounts,
        preferences,
        is_dev: crate::profile::is_dev_profile(),
    })
}

#[tauri::command]
pub fn tray_popover_pointer_enter(state: State<'_, TrayPopoverState>) {
    state.cancel_pending_hide();
    state.lock_inner().over_popover = true;
}

#[tauri::command]
pub fn tray_popover_pointer_leave(app: AppHandle, state: State<'_, TrayPopoverState>) {
    let token = {
        state.lock_inner().over_popover = false;
        state.cancel_pending_hide()
    };
    schedule_hover_hide(app, token);
}

#[tauri::command]
pub fn set_tray_popover_size(
    app: AppHandle,
    state: State<'_, TrayPopoverState>,
    width: f64,
    height: f64,
) {
    if !width.is_finite() || !height.is_finite() {
        return;
    }
    let clamped_width = width.clamp(MIN_POPOVER_WIDTH, MAX_POPOVER_WIDTH);
    let clamped_height = height.clamp(MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT);
    let anchor = {
        let mut inner = state.lock_inner();
        if (inner.logical_width - clamped_width).abs() < 0.5
            && (inner.logical_height - clamped_height).abs() < 0.5
        {
            return;
        }
        inner.logical_width = clamped_width;
        inner.logical_height = clamped_height;
        inner.last_anchor
    };
    if let Some(window) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        if window.is_visible().unwrap_or(false)
            && let Some(anchor) = anchor
        {
            position_popover_window(&app, &window, anchor);
            return;
        }
        let _ = window.set_size(Size::Logical(LogicalSize::new(
            clamped_width,
            clamped_height,
        )));
    }
}

#[tauri::command]
pub fn hide_tray_popover(app: AppHandle) {
    hide_popover_window(&app);
}

#[tauri::command]
pub fn tray_open_main_window(app: AppHandle, settings_tab: Option<String>) {
    hide_popover_window(&app);
    reveal_main_window(&app);
    if let Some(tab) = settings_tab {
        let _ = app.emit("open-settings-tab", tab);
    }
}

#[tauri::command]
pub fn tray_quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn set_main_always_on_top(app: AppHandle, enabled: bool) -> bool {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(enabled);
        return window.is_always_on_top().unwrap_or(enabled);
    }
    false
}

#[tauri::command]
pub fn get_main_always_on_top(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|window| window.is_always_on_top().ok())
        .unwrap_or(false)
}
