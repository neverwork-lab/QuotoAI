//! System tray popover window, multi-platform events, and Linux fallback menu.

mod commands;
mod geometry;
#[cfg(target_os = "linux")]
mod linux;
mod summary;

pub use commands::*;
#[allow(unused_imports)]
pub use summary::format_tooltip;

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::tray::TrayIconBuilder;
#[cfg(not(target_os = "linux"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

use crate::domain::AccountRecord;

pub const TRAY_POPOVER_LABEL: &str = "tray-popover";

pub(super) const DEFAULT_POPOVER_WIDTH: f64 = 280.0;
pub(super) const DEFAULT_POPOVER_HEIGHT: f64 = 240.0;
pub(super) const MIN_POPOVER_WIDTH: f64 = 260.0;
pub(super) const MAX_POPOVER_WIDTH: f64 = 720.0;
pub(super) const MIN_POPOVER_HEIGHT: f64 = 120.0;
pub(super) const MAX_POPOVER_HEIGHT: f64 = 640.0;
const HOVER_SHOW_DELAY_MS: u64 = 400;
const HOVER_HIDE_DELAY_MS: u64 = 280;
const BLUR_GRACE_MS: u64 = 250;

#[derive(Clone, Copy, Debug)]
pub(super) struct TrayAnchor {
    pub(super) point_x: f64,
    pub(super) point_y: f64,
    pub(super) rect: Option<tauri::Rect>,
}

#[derive(Debug)]
pub(super) struct TrayPopoverInner {
    pub(super) over_tray: bool,
    pub(super) over_popover: bool,
    pub(super) pinned: bool,
    pub(super) logical_width: f64,
    pub(super) logical_height: f64,
    pub(super) last_anchor: Option<TrayAnchor>,
    pub(super) last_shown_at: Option<Instant>,
}

impl Default for TrayPopoverInner {
    fn default() -> Self {
        Self {
            over_tray: false,
            over_popover: false,
            pinned: false,
            logical_width: DEFAULT_POPOVER_WIDTH,
            logical_height: DEFAULT_POPOVER_HEIGHT,
            last_anchor: None,
            last_shown_at: None,
        }
    }
}

#[derive(Default)]
pub struct TrayPopoverState {
    inner: Mutex<TrayPopoverInner>,
    show_token: AtomicU64,
    hide_token: AtomicU64,
}

impl TrayPopoverState {
    pub(super) fn lock_inner(&self) -> std::sync::MutexGuard<'_, TrayPopoverInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(super) fn cancel_pending_show(&self) -> u64 {
        self.show_token.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub(super) fn current_show_token(&self) -> u64 {
        self.show_token.load(Ordering::SeqCst)
    }

    pub(super) fn cancel_pending_hide(&self) -> u64 {
        self.hide_token.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub(super) fn current_hide_token(&self) -> u64 {
        self.hide_token.load(Ordering::SeqCst)
    }

    pub(super) fn logical_size(&self) -> (f64, f64) {
        let guard = self.lock_inner();
        (guard.logical_width, guard.logical_height)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraySnapshot {
    pub accounts: Vec<AccountRecord>,
    pub preferences: Option<Value>,
    pub is_dev: bool,
}

pub fn tray_id() -> &'static str {
    // Distinct tray ids keep a simultaneous Dev + Release pair from colliding.
    if crate::profile::is_dev_profile() {
        "quotoai-tray-dev"
    } else {
        "quotoai-tray"
    }
}

pub fn setup_tray<R: Runtime>(
    app: &AppHandle<R>,
    initial_accounts: &[AccountRecord],
    initial_preferences: Option<&Value>,
) -> tauri::Result<()> {
    ensure_popover_window(app)?;
    let product = product_name(app);

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (initial_accounts, initial_preferences);
        let mut builder = TrayIconBuilder::with_id(tray_id())
            .title(&product)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| {
                handle_tray_icon_event(tray.app_handle(), event);
            });

        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }

        builder.build(app)?;
    }

    #[cfg(target_os = "linux")]
    {
        let menu = linux::build_linux_tray_menu(app, initial_accounts, initial_preferences)?;
        let tooltip = summary::format_tooltip_with_prefs(
            initial_accounts,
            initial_preferences,
            &product,
            crate::profile::is_dev_profile(),
        );
        let mut builder = TrayIconBuilder::with_id(tray_id())
            .menu(&menu)
            .tooltip(&tooltip)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| {
                let id = event.id.as_ref();
                if id == "show_popover" || id.starts_with("quota_") {
                    linux::show_popover_for_linux(app);
                } else if id == "show" {
                    hide_popover_window(app);
                    reveal_main_window(app);
                } else if id == "refresh" {
                    let _ = app.emit("tray-refresh-requested", ());
                } else if id == "quit" {
                    app.exit(0);
                }
            });

        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }

        builder.build(app)?;
    }

    Ok(())
}

fn ensure_popover_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    if let Some(existing) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        return Ok(existing);
    }
    let product = product_name(app);
    WebviewWindowBuilder::new(
        app,
        TRAY_POPOVER_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title(format!("{product} Tray"))
    .inner_size(DEFAULT_POPOVER_WIDTH, DEFAULT_POPOVER_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible_on_all_workspaces(true)
    .visible(false)
    .focused(false)
    .build()
}

/// Syncs updated accounts to the tray popover webview (and Linux tray menu fallback).
pub fn sync_accounts<R: Runtime>(app: &AppHandle<R>, accounts: &[AccountRecord]) {
    let _ = app.emit("accounts-updated", accounts);
    #[cfg(target_os = "linux")]
    linux::refresh_linux_tray(app, accounts, None);
}

/// Syncs updated preferences to the tray popover webview (and Linux tray menu fallback).
pub fn sync_preferences<R: Runtime>(app: &AppHandle<R>, preferences: &Value) {
    let _ = app.emit("preferences-updated", preferences);
    #[cfg(target_os = "linux")]
    if let Some(state) = app.try_state::<crate::commands::AppState>() {
        // A running refresh will update the tooltip when it completes.
        if let Ok(vault) = state.vault.try_lock() {
            let accounts = vault.load_accounts().unwrap_or_default();
            linux::refresh_linux_tray(app, &accounts, Some(preferences));
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn handle_tray_icon_event<R: Runtime>(app: &AppHandle<R>, event: TrayIconEvent) {
    match event {
        TrayIconEvent::Enter { position, rect, .. }
        | TrayIconEvent::Move { position, rect, .. } => {
            let anchor = TrayAnchor {
                point_x: position.x,
                point_y: position.y,
                rect: Some(rect),
            };
            let show_token = {
                let state = app.state::<TrayPopoverState>();
                state.cancel_pending_hide();
                let mut inner = state.lock_inner();
                let was_over = inner.over_tray;
                inner.over_tray = true;
                inner.last_anchor = Some(anchor);
                let hidden = app
                    .get_webview_window(TRAY_POPOVER_LABEL)
                    .map(|window| !window.is_visible().unwrap_or(false))
                    .unwrap_or(true);
                if !was_over && hidden {
                    Some(state.cancel_pending_show())
                } else {
                    None
                }
            };
            if let Some(token) = show_token {
                schedule_hover_show(app.clone(), token);
            }
        }
        TrayIconEvent::Leave { .. } => {
            let token = {
                let state = app.state::<TrayPopoverState>();
                state.cancel_pending_show();
                let mut inner = state.lock_inner();
                inner.over_tray = false;
                state.cancel_pending_hide()
            };
            schedule_hover_hide(app.clone(), token);
        }
        TrayIconEvent::Click {
            button: MouseButton::Right,
            button_state: MouseButtonState::Up,
            position,
            rect,
            ..
        } => {
            let anchor = TrayAnchor {
                point_x: position.x,
                point_y: position.y,
                rect: Some(rect),
            };
            let should_close = {
                let state = app.state::<TrayPopoverState>();
                state.cancel_pending_show();
                let inner = state.lock_inner();
                let visible = app
                    .get_webview_window(TRAY_POPOVER_LABEL)
                    .and_then(|window| window.is_visible().ok())
                    .unwrap_or(false);
                visible && inner.pinned
            };
            if should_close {
                hide_popover_window(app);
            } else {
                {
                    let state = app.state::<TrayPopoverState>();
                    state.cancel_pending_hide();
                    let mut inner = state.lock_inner();
                    inner.pinned = true;
                    inner.last_anchor = Some(anchor);
                }
                show_popover_at_anchor(app, anchor, true);
            }
        }
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } => {
            hide_popover_window(app);
            toggle_main_window(app);
        }
        _ => {}
    }
}

#[cfg(not(target_os = "linux"))]
fn schedule_hover_show<R: Runtime>(app: AppHandle<R>, token: u64) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(HOVER_SHOW_DELAY_MS)).await;
        let anchor = {
            let state = app.state::<TrayPopoverState>();
            if state.current_show_token() != token {
                None
            } else {
                let inner = state.lock_inner();
                let hidden = app
                    .get_webview_window(TRAY_POPOVER_LABEL)
                    .map(|window| !window.is_visible().unwrap_or(false))
                    .unwrap_or(true);
                if inner.over_tray && hidden {
                    inner.last_anchor
                } else {
                    None
                }
            }
        };
        if let Some(anchor) = anchor {
            show_popover_at_anchor(&app, anchor, false);
        }
    });
}

pub(super) fn schedule_hover_hide<R: Runtime>(app: AppHandle<R>, token: u64) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(HOVER_HIDE_DELAY_MS)).await;
        let should_hide = {
            let state = app.state::<TrayPopoverState>();
            if state.current_hide_token() != token {
                false
            } else {
                let inner = state.lock_inner();
                !inner.over_tray && !inner.over_popover && !inner.pinned
            }
        };
        if should_hide {
            hide_popover_window(&app);
        }
    });
}

pub(super) fn show_popover_at_anchor<R: Runtime>(
    app: &AppHandle<R>,
    anchor: TrayAnchor,
    focus: bool,
) {
    let Ok(window) = ensure_popover_window(app) else {
        return;
    };
    geometry::position_popover_window(app, &window, anchor);
    {
        let state = app.state::<TrayPopoverState>();
        let mut inner = state.lock_inner();
        inner.last_shown_at = Some(Instant::now());
    }
    let _ = window.show();
    let _ = focus;
    let _ = window.set_focus();
    let _ = app.emit("tray-popover-shown", ());
}

pub(super) fn hide_popover_window<R: Runtime>(app: &AppHandle<R>) {
    {
        let state = app.state::<TrayPopoverState>();
        state.cancel_pending_show();
        state.cancel_pending_hide();
        let mut inner = state.lock_inner();
        inner.pinned = false;
        inner.over_popover = false;
    }
    if let Some(window) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        let _ = window.hide();
    }
}

pub(super) fn product_name<R: Runtime>(app: &AppHandle<R>) -> String {
    app.config()
        .product_name
        .clone()
        .unwrap_or_else(|| "QuotoAI".into())
}

/// Manages lifecycle events for the main dashboard window and tray popover window.
pub fn handle_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    if window.label() == TRAY_POPOVER_LABEL {
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                hide_popover_window(window.app_handle());
            }
            WindowEvent::Focused(false) => {
                let app = window.app_handle();
                let should_hide = {
                    let state = app.state::<TrayPopoverState>();
                    let inner = state.lock_inner();
                    let recently_shown = inner
                        .last_shown_at
                        .is_some_and(|at| at.elapsed() < Duration::from_millis(BLUR_GRACE_MS));
                    !recently_shown
                };
                if should_hide {
                    hide_popover_window(app);
                }
            }
            _ => {}
        }
        return;
    }

    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let app = window.app_handle();
            let close_to_tray = app
                .try_state::<crate::commands::AppState>()
                .map(|state| {
                    state
                        .close_to_tray
                        .load(std::sync::atomic::Ordering::Relaxed)
                })
                .unwrap_or(true);
            if close_to_tray {
                api.prevent_close();
                let _ = window.hide();
            } else {
                app.exit(0);
            }
        }
        #[cfg(windows)]
        WindowEvent::Focused(true) => {
            recover_blank_main_window(window);
        }
        _ => {}
    }
}

#[cfg(windows)]
fn recover_blank_main_window<R: Runtime>(window: &tauri::Window<R>) {
    let app = window.app_handle();
    let Some(guard) = app.try_state::<crate::webview_recovery::BlankReloadGuard>() else {
        return;
    };
    if let Some(webview) = app.get_webview_window(window.label()) {
        crate::webview_recovery::probe_and_recover_if_blank(&webview, &guard);
    }
}

pub fn reveal_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        let _ = window.set_always_on_top(false);
        #[cfg(windows)]
        if let Some(guard) = app.try_state::<crate::webview_recovery::BlankReloadGuard>() {
            crate::webview_recovery::probe_and_recover_if_blank(&window, &guard);
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn toggle_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            reveal_main_window(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hover_show_token_cancels_on_leave_or_hide() {
        let state = TrayPopoverState::default();
        let token = state.cancel_pending_show();
        assert_eq!(state.current_show_token(), token);

        let next = state.cancel_pending_show();
        assert_ne!(next, token);
        assert_eq!(state.current_show_token(), next);
    }
}
