//! System tray popover window, multi-platform events, and Linux fallback menu.

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
#[cfg(target_os = "linux")]
use tauri::Position;
#[cfg(target_os = "linux")]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
#[cfg(not(target_os = "linux"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, Runtime, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::commands::AppState;
use crate::domain::{AccountRecord, ProviderKind, QuotaBar};
use crate::error::Result;

pub const TRAY_POPOVER_LABEL: &str = "tray-popover";

const DEFAULT_POPOVER_WIDTH: f64 = 280.0;
const DEFAULT_POPOVER_HEIGHT: f64 = 240.0;
const MIN_POPOVER_WIDTH: f64 = 260.0;
const MAX_POPOVER_WIDTH: f64 = 720.0;
const MIN_POPOVER_HEIGHT: f64 = 120.0;
const MAX_POPOVER_HEIGHT: f64 = 640.0;
const HOVER_HIDE_DELAY_MS: u64 = 280;
const BLUR_GRACE_MS: u64 = 250;
/// Maximum tooltip length accepted by Windows `NOTIFYICONDATAW.szTip` (128 minus NUL).
const MAX_WINDOWS_TOOLTIP_UTF16: usize = 127;

#[derive(Clone, Copy, Debug)]
struct TrayAnchor {
    point_x: f64,
    point_y: f64,
    rect: Option<tauri::Rect>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct PixelRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct PixelSize {
    width: f64,
    height: f64,
}

#[derive(Debug)]
struct TrayPopoverInner {
    over_tray: bool,
    over_popover: bool,
    pinned: bool,
    logical_width: f64,
    logical_height: f64,
    last_anchor: Option<TrayAnchor>,
    last_shown_at: Option<Instant>,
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
    hide_token: AtomicU64,
}

impl TrayPopoverState {
    fn lock_inner(&self) -> std::sync::MutexGuard<'_, TrayPopoverInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn cancel_pending_hide(&self) -> u64 {
        self.hide_token.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn current_hide_token(&self) -> u64 {
        self.hide_token.load(Ordering::SeqCst)
    }

    fn logical_size(&self) -> (f64, f64) {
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
        let menu = build_linux_tray_menu(app, initial_accounts, initial_preferences)?;
        let tooltip = format_tooltip_with_prefs(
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
                    show_popover_for_linux(app);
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
    refresh_linux_tray(app, accounts, None);
}

/// Syncs updated preferences to the tray popover webview (and Linux tray menu fallback).
pub fn sync_preferences<R: Runtime>(app: &AppHandle<R>, preferences: &Value) {
    let _ = app.emit("preferences-updated", preferences);
    #[cfg(target_os = "linux")]
    if let Some(state) = app.try_state::<AppState>() {
        // A running refresh will update the tooltip when it completes.
        if let Ok(vault) = state.vault.try_lock() {
            let accounts = vault.load_accounts().unwrap_or_default();
            refresh_linux_tray(app, &accounts, Some(preferences));
        }
    }
}

#[cfg(target_os = "linux")]
fn refresh_linux_tray<R: Runtime>(
    app: &AppHandle<R>,
    accounts: &[AccountRecord],
    preferences: Option<&Value>,
) {
    let Some(tray) = app.tray_by_id(tray_id()) else {
        return;
    };
    let loaded_prefs;
    let prefs_ref = match preferences {
        Some(value) => Some(value),
        None => {
            loaded_prefs = app.try_state::<AppState>().and_then(|state| {
                state
                    .vault
                    .try_lock()
                    .ok()
                    .and_then(|v| v.load_preferences().ok().flatten())
            });
            loaded_prefs.as_ref()
        }
    };
    let product = product_name(app);
    let tooltip = format_tooltip_with_prefs(
        accounts,
        prefs_ref,
        &product,
        crate::profile::is_dev_profile(),
    );
    let _ = tray.set_tooltip(Some(tooltip));
    if let Ok(menu) = build_linux_tray_menu(app, accounts, prefs_ref) {
        let _ = tray.set_menu(Some(menu));
    }
}

#[cfg(target_os = "linux")]
fn build_linux_tray_menu<R: Runtime>(
    app: &AppHandle<R>,
    accounts: &[AccountRecord],
    preferences: Option<&Value>,
) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;
    let filter = TraySummaryFilter::from_preferences(preferences);
    let zh = !matches!(preferences.and_then(|p| p["language"].as_str()), Some("en"));
    let summary_lines = format_tray_summary_lines(accounts, &filter);
    if summary_lines.is_empty() {
        let label = if zh {
            "暂无匹配账号额度"
        } else {
            "No matching account quotas"
        };
        let item = MenuItem::with_id(app, "quota_empty", label, true, None::<&str>)?;
        menu.append(&item)?;
    } else {
        for (idx, line) in summary_lines.into_iter().enumerate() {
            let item = MenuItem::with_id(app, format!("quota_{idx}"), line, true, None::<&str>)?;
            menu.append(&item)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    let popover_label = if zh {
        "显示额度浮窗"
    } else {
        "Show Quota Panel"
    };
    let show_label = if zh { "打开界面" } else { "Show QuotoAI" };
    let refresh_label = if zh {
        "刷新额度"
    } else {
        "Refresh All Quotas"
    };
    let quit_label = if zh { "退出" } else { "Quit" };
    menu.append(&MenuItem::with_id(
        app,
        "show_popover",
        popover_label,
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "show",
        show_label,
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "refresh",
        refresh_label,
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        quit_label,
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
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
            let should_show = {
                let state = app.state::<TrayPopoverState>();
                state.cancel_pending_hide();
                let mut inner = state.lock_inner();
                inner.over_tray = true;
                inner.last_anchor = Some(anchor);
                app.get_webview_window(TRAY_POPOVER_LABEL)
                    .map(|window| !window.is_visible().unwrap_or(false))
                    .unwrap_or(true)
            };
            if should_show {
                show_popover_at_anchor(app, anchor, false);
            }
        }
        TrayIconEvent::Leave { .. } => {
            let token = {
                let state = app.state::<TrayPopoverState>();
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

#[cfg(target_os = "linux")]
fn show_popover_for_linux<R: Runtime>(app: &AppHandle<R>) {
    let cursor = app.cursor_position().ok();
    let anchor = if let Some(point) = cursor {
        TrayAnchor {
            point_x: point.x,
            point_y: point.y,
            rect: None,
        }
    } else if let Ok(Some(monitor)) = app.primary_monitor() {
        let work = monitor.work_area();
        TrayAnchor {
            point_x: f64::from(work.position.x) + f64::from(work.size.width) - 24.0,
            point_y: f64::from(work.position.y),
            rect: None,
        }
    } else {
        TrayAnchor {
            point_x: 960.0,
            point_y: 32.0,
            rect: None,
        }
    };
    {
        let state = app.state::<TrayPopoverState>();
        state.cancel_pending_hide();
        let mut inner = state.lock_inner();
        inner.pinned = true;
        inner.last_anchor = Some(anchor);
    }
    show_popover_at_anchor(app, anchor, true);
}

fn schedule_hover_hide<R: Runtime>(app: AppHandle<R>, token: u64) {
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

fn show_popover_at_anchor<R: Runtime>(app: &AppHandle<R>, anchor: TrayAnchor, focus: bool) {
    let Ok(window) = ensure_popover_window(app) else {
        return;
    };
    position_popover_window(app, &window, anchor);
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

fn hide_popover_window<R: Runtime>(app: &AppHandle<R>) {
    {
        let state = app.state::<TrayPopoverState>();
        state.cancel_pending_hide();
        let mut inner = state.lock_inner();
        inner.pinned = false;
        inner.over_popover = false;
    }
    if let Some(window) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        let _ = window.hide();
    }
}

fn position_popover_window<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    anchor: TrayAnchor,
) {
    let monitor = find_monitor_for_point(app, anchor.point_x, anchor.point_y);
    let scale = monitor.as_ref().map_or_else(
        || window.scale_factor().unwrap_or(1.0),
        Monitor::scale_factor,
    );
    let (logical_width, logical_height) = app.state::<TrayPopoverState>().logical_size();
    let _ = window.set_size(Size::Logical(LogicalSize::new(
        logical_width,
        logical_height,
    )));
    let popover_size = PixelSize {
        width: (logical_width * scale).round(),
        height: (logical_height * scale).round(),
    };
    let anchor_rect = anchor_to_pixel_rect(anchor, scale);
    let (work_area, monitor_rect) = if let Some(ref mon) = monitor {
        let work = mon.work_area();
        let pos = mon.position();
        let size = mon.size();
        (
            PixelRect {
                x: f64::from(work.position.x),
                y: f64::from(work.position.y),
                width: f64::from(work.size.width),
                height: f64::from(work.size.height),
            },
            PixelRect {
                x: f64::from(pos.x),
                y: f64::from(pos.y),
                width: f64::from(size.width),
                height: f64::from(size.height),
            },
        )
    } else {
        let fallback = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0 * scale,
            height: 1080.0 * scale,
        };
        (fallback, fallback)
    };
    let pos = compute_popover_position(anchor_rect, popover_size, work_area, monitor_rect, 0.0);
    let _ = window.set_position(tauri::Position::Physical(pos));
}

fn find_monitor_for_point<R: Runtime>(
    app: &AppHandle<R>,
    point_x: f64,
    point_y: f64,
) -> Option<Monitor> {
    if let Ok(monitors) = app.available_monitors() {
        for monitor in monitors {
            let pos = monitor.position();
            let size = monitor.size();
            let left = f64::from(pos.x);
            let top = f64::from(pos.y);
            let right = left + f64::from(size.width);
            let bottom = top + f64::from(size.height);
            if point_x >= left && point_x <= right && point_y >= top && point_y <= bottom {
                return Some(monitor);
            }
        }
    }
    app.primary_monitor().ok().flatten()
}

fn anchor_to_pixel_rect(anchor: TrayAnchor, scale: f64) -> PixelRect {
    if let Some(rect) = anchor.rect {
        let (x, y) = match rect.position {
            tauri::Position::Physical(p) => (f64::from(p.x), f64::from(p.y)),
            tauri::Position::Logical(p) => (p.x * scale, p.y * scale),
        };
        let (width, height) = match rect.size {
            Size::Physical(s) => (f64::from(s.width), f64::from(s.height)),
            Size::Logical(s) => (s.width * scale, s.height * scale),
        };
        if width > 0.0 && height > 0.0 {
            return PixelRect {
                x,
                y,
                width,
                height,
            };
        }
    }
    PixelRect {
        x: anchor.point_x - 12.0 * scale,
        y: anchor.point_y - 12.0 * scale,
        width: 24.0 * scale,
        height: 24.0 * scale,
    }
}

fn compute_popover_position(
    anchor: PixelRect,
    popover: PixelSize,
    work_area: PixelRect,
    monitor: PixelRect,
    margin: f64,
) -> PhysicalPosition<i32> {
    let min_x = work_area.x + margin;
    let max_x = (work_area.x + work_area.width - popover.width - margin).max(min_x);
    let raw_x = anchor.x + (anchor.width / 2.0) - (popover.width / 2.0);
    let clamped_x = raw_x.clamp(min_x, max_x);

    let anchor_center_y = anchor.y + (anchor.height / 2.0);
    let monitor_mid_y = monitor.y + (monitor.height / 2.0);
    let raw_y = if anchor_center_y <= monitor_mid_y {
        // Top taskbar / macOS menu bar: open immediately below the tray icon.
        anchor.y + anchor.height
    } else {
        // Bottom taskbar / bottom panel: open immediately above the tray icon.
        anchor.y - popover.height
    };
    let min_y = work_area.y + margin;
    let max_y = (work_area.y + work_area.height - popover.height - margin).max(min_y);
    let clamped_y = raw_y.clamp(min_y, max_y);

    PhysicalPosition::new(clamped_x.round() as i32, clamped_y.round() as i32)
}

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
        if window.is_visible().unwrap_or(false) {
            if let Some(anchor) = anchor {
                position_popover_window(&app, &window, anchor);
                return;
            }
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

fn product_name<R: Runtime>(app: &AppHandle<R>) -> String {
    app.config()
        .product_name
        .clone()
        .unwrap_or_else(|| "QuotoAI".into())
}

fn provider_order(provider: ProviderKind) -> usize {
    match provider {
        ProviderKind::Codex => 0,
        ProviderKind::Antigravity => 1,
        ProviderKind::Claude => 2,
        ProviderKind::Cursor => 3,
        ProviderKind::Copilot => 4,
        ProviderKind::Muse => 5,
    }
}

fn provider_display_name(provider: ProviderKind) -> &'static str {
    match provider {
        ProviderKind::Codex => "Codex",
        ProviderKind::Antigravity => "Antigravity",
        ProviderKind::Claude => "Claude",
        ProviderKind::Cursor => "Cursor",
        ProviderKind::Copilot => "Copilot",
        ProviderKind::Muse => "Muse",
    }
}

fn format_window_pct(prefix: &str, pct: u8) -> String {
    if prefix.is_empty() {
        format!("{pct}%")
    } else {
        format!("{prefix} {pct}%")
    }
}

fn bar_prefix(label_key: &str) -> &str {
    match label_key {
        "window5h" => "5h",
        "windowWeekly" | "weeklyTokens" => "1w",
        "windowPrimary" => "",
        "autoUsage" => "Auto",
        "totalUsage" => "Total",
        "monthlyQuota" => "1m",
        "fastRequests" => "Fast",
        "premiumRequests" => "Prem",
        "chatCompletions" => "Chat",
        other => other,
    }
}

#[derive(Default)]
struct TraySummaryFilter {
    include_all_accounts: bool,
    show_account_name: bool,
    hidden_providers: Vec<String>,
    hidden_quotas: Vec<(String, Vec<String>)>,
}

impl TraySummaryFilter {
    fn from_preferences(preferences: Option<&Value>) -> Self {
        let Some(tray) = preferences.and_then(|p| p.get("trayAppearance")) else {
            return Self::default();
        };
        let include_all_accounts = tray.get("scope").and_then(Value::as_str) == Some("all");
        let show_account_name = tray
            .get("showAccountName")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let hidden_providers = tray
            .get("hiddenProviders")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let hidden_quotas = tray
            .get("hiddenQuotas")
            .and_then(Value::as_object)
            .map(|obj| {
                obj.iter()
                    .filter_map(|(k, v)| {
                        let list = v
                            .as_array()?
                            .iter()
                            .filter_map(Value::as_str)
                            .map(ToOwned::to_owned)
                            .collect();
                        Some((k.clone(), list))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            include_all_accounts,
            show_account_name,
            hidden_providers,
            hidden_quotas,
        }
    }

    fn is_provider_visible(&self, provider: ProviderKind) -> bool {
        !self.hidden_providers.iter().any(|p| p == provider.as_str())
    }

    fn is_quota_visible(&self, provider: ProviderKind, key: &str) -> bool {
        !self
            .hidden_quotas
            .iter()
            .find(|(p, _)| p == provider.as_str())
            .is_some_and(|(_, keys)| keys.iter().any(|k| k == key))
    }
}

fn push_antigravity_lines(
    account: &AccountRecord,
    filter: &TraySummaryFilter,
    suffix: &str,
    lines: &mut Vec<String>,
) {
    let mut gemini_parts = Vec::new();
    let mut claude_parts = Vec::new();
    for bar in &account.bars {
        if !filter.is_quota_visible(ProviderKind::Antigravity, &bar.label_key) {
            continue;
        }
        match bar.label_key.as_str() {
            "agGemini5h" => gemini_parts.push(format_window_pct("5h", bar.remaining_pct)),
            "agGeminiWeekly" => gemini_parts.push(format_window_pct("1w", bar.remaining_pct)),
            "agClaude5h" => claude_parts.push(format_window_pct("5h", bar.remaining_pct)),
            "agClaudeWeekly" => claude_parts.push(format_window_pct("1w", bar.remaining_pct)),
            _ => {}
        }
    }
    match (gemini_parts.is_empty(), claude_parts.is_empty()) {
        (false, false) => {
            lines.push(format!(
                "Antigravity{suffix} Gemini: {}",
                gemini_parts.join(", ")
            ));
            lines.push(format!(
                "Antigravity{suffix} Claude: {}",
                claude_parts.join(", ")
            ));
        }
        (false, true) => {
            lines.push(format!("Antigravity{suffix}: {}", gemini_parts.join(", ")));
        }
        (true, false) => {
            lines.push(format!("Antigravity{suffix}: {}", claude_parts.join(", ")));
        }
        (true, true) => {
            lines.push(format!("Antigravity{suffix}: 待刷新"));
        }
    }
}

fn format_standard_bars(
    provider: ProviderKind,
    bars: &[QuotaBar],
    filter: &TraySummaryFilter,
) -> String {
    let visible: Vec<_> = bars
        .iter()
        .filter(|bar| filter.is_quota_visible(provider, &bar.label_key))
        .take(2)
        .collect();
    if visible.is_empty() {
        return "待刷新".to_owned();
    }
    visible
        .into_iter()
        .map(|bar| format_window_pct(bar_prefix(&bar.label_key), bar.remaining_pct))
        .collect::<Vec<_>>()
        .join(", ")
}

fn format_tray_summary_lines(
    accounts: &[AccountRecord],
    filter: &TraySummaryFilter,
) -> Vec<String> {
    let mut selected: Vec<&AccountRecord> = accounts
        .iter()
        .filter(|a| {
            (filter.include_all_accounts || a.is_current) && filter.is_provider_visible(a.provider)
        })
        .collect();
    if selected.is_empty() {
        return Vec::new();
    }
    selected.sort_by_key(|a| (provider_order(a.provider), !a.is_current));

    let mut lines = Vec::new();
    for account in selected {
        let provider_name = provider_display_name(account.provider);
        let suffix = if filter.include_all_accounts
            && filter.show_account_name
            && !account.name.is_empty()
        {
            format!(" ({})", account.name)
        } else {
            String::new()
        };
        if account.auth_expired {
            lines.push(format!("{provider_name}{suffix}: 登录过期"));
            continue;
        }
        if account.provider == ProviderKind::Antigravity {
            push_antigravity_lines(account, filter, &suffix, &mut lines);
            continue;
        }
        lines.push(format!(
            "{provider_name}{suffix}: {}",
            format_standard_bars(account.provider, &account.bars, filter)
        ));
    }
    lines
}

/// Builds a concise multi-line tray summary (used for tests and Linux SNI tooltip/menu).
#[allow(dead_code)]
pub fn format_tooltip(accounts: &[AccountRecord], fallback: &str, is_dev: bool) -> String {
    format_tooltip_with_prefs(accounts, None, fallback, is_dev)
}

#[allow(dead_code)]
fn format_tooltip_with_prefs(
    accounts: &[AccountRecord],
    preferences: Option<&Value>,
    fallback: &str,
    is_dev: bool,
) -> String {
    let filter = TraySummaryFilter::from_preferences(preferences);
    let mut lines = format_tray_summary_lines(accounts, &filter);
    if lines.is_empty() {
        return cap_utf16(fallback, MAX_WINDOWS_TOOLTIP_UTF16);
    }
    if is_dev && let Some(first) = lines.first_mut() {
        *first = format!("[DEV] {first}");
    }
    cap_utf16(&lines.join("\n"), MAX_WINDOWS_TOOLTIP_UTF16)
}

#[allow(dead_code)]
fn cap_utf16(text: &str, max_units: usize) -> String {
    if text.encode_utf16().count() <= max_units {
        return text.to_owned();
    }
    let limit = max_units.saturating_sub(1);
    let mut out = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let units = ch.len_utf16();
        if used + units > limit {
            break;
        }
        out.push(ch);
        used += units;
    }
    out.push('…');
    out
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
    use crate::domain::{BillingCycle, BillingInfo, CurrencyCode};
    use serde_json::json;

    fn stub_account(
        provider: ProviderKind,
        is_current: bool,
        bars: Vec<(&str, u8)>,
    ) -> AccountRecord {
        AccountRecord {
            id: format!("{}-1", provider.as_str()),
            provider,
            name: "test".into(),
            email: "test@example.com".into(),
            plan: "Plus".into(),
            billing: BillingInfo {
                currency: CurrencyCode::USD,
                custom_currency_symbol: None,
                amount: 20.0,
                cycle: BillingCycle::Monthly,
                custom_cycle_label: None,
            },
            renewal_date: String::new(),
            is_current,
            bars: bars
                .into_iter()
                .map(|(label_key, remaining_pct)| QuotaBar {
                    label_key: label_key.into(),
                    remaining_pct,
                    reset_time_iso: None,
                })
                .collect(),
            reset_time_iso: None,
            reset_time_label: String::new(),
            stale: false,
            auth_expired: false,
            last_error: None,
        }
    }

    #[test]
    fn falls_back_to_product_name_without_active_accounts() {
        let inactive = stub_account(ProviderKind::Codex, false, vec![("window5h", 80)]);
        assert_eq!(format_tooltip(&[], "QuotoAI", false), "QuotoAI");
        assert_eq!(
            format_tooltip(&[inactive], "QuotoAI Dev", true),
            "QuotoAI Dev"
        );
    }

    #[test]
    fn formats_codex_and_antigravity_active_quotas() {
        let inactive_codex = stub_account(ProviderKind::Codex, false, vec![("window5h", 99)]);
        let active_ag = stub_account(
            ProviderKind::Antigravity,
            true,
            vec![("agGemini5h", 30), ("agGeminiWeekly", 40)],
        );
        let active_codex = stub_account(
            ProviderKind::Codex,
            true,
            vec![("window5h", 30), ("windowWeekly", 40)],
        );

        let tip = format_tooltip(
            &[inactive_codex, active_ag.clone(), active_codex.clone()],
            "QuotoAI",
            false,
        );
        assert_eq!(tip, "Codex: 5h 30%, 1w 40%\nAntigravity: 5h 30%, 1w 40%");

        let dual_ag = stub_account(
            ProviderKind::Antigravity,
            true,
            vec![
                ("agGemini5h", 90),
                ("agGeminiWeekly", 50),
                ("agClaude5h", 100),
                ("agClaudeWeekly", 0),
            ],
        );
        let dev_tip = format_tooltip(&[dual_ag, active_codex], "QuotoAI Dev", true);
        assert_eq!(
            dev_tip,
            "[DEV] Codex: 5h 30%, 1w 40%\nAntigravity Gemini: 5h 90%, 1w 50%\nAntigravity Claude: 5h 100%, 1w 0%"
        );
    }

    #[test]
    fn formats_expired_and_empty_quota_states() {
        let mut expired = stub_account(ProviderKind::Codex, true, vec![("window5h", 50)]);
        expired.auth_expired = true;
        let empty_ag = stub_account(ProviderKind::Antigravity, true, vec![]);

        let tip = format_tooltip(&[expired, empty_ag], "QuotoAI", false);
        assert_eq!(tip, "Codex: 登录过期\nAntigravity: 待刷新");
    }

    #[test]
    fn caps_tooltip_within_windows_utf16_limit() {
        let long_accounts = vec![
            stub_account(
                ProviderKind::Codex,
                true,
                vec![("window5h", 100), ("windowWeekly", 100)],
            ),
            stub_account(
                ProviderKind::Antigravity,
                true,
                vec![
                    ("agGemini5h", 100),
                    ("agGeminiWeekly", 100),
                    ("agClaude5h", 100),
                    ("agClaudeWeekly", 100),
                ],
            ),
            stub_account(
                ProviderKind::Claude,
                true,
                vec![("window5h", 100), ("windowWeekly", 100)],
            ),
            stub_account(
                ProviderKind::Cursor,
                true,
                vec![("fastRequests", 100), ("monthlyQuota", 100)],
            ),
            stub_account(
                ProviderKind::Copilot,
                true,
                vec![("premiumRequests", 100), ("chatCompletions", 100)],
            ),
        ];
        let tip = format_tooltip(&long_accounts, "QuotoAI", true);
        assert!(tip.encode_utf16().count() <= MAX_WINDOWS_TOOLTIP_UTF16);
        assert!(tip.ends_with('…'));

        let cjk = "中文测试内容".repeat(40);
        let capped_cjk = cap_utf16(&cjk, MAX_WINDOWS_TOOLTIP_UTF16);
        assert!(capped_cjk.encode_utf16().count() <= MAX_WINDOWS_TOOLTIP_UTF16);
        assert!(capped_cjk.ends_with('…'));
    }

    #[test]
    fn respects_tray_appearance_filters_in_summary_lines() {
        let mut standby = stub_account(ProviderKind::Codex, false, vec![("window5h", 88)]);
        standby.name = "backup".into();
        let mut active = stub_account(
            ProviderKind::Codex,
            true,
            vec![("window5h", 30), ("windowWeekly", 40)],
        );
        active.name = "main".into();
        let ag = stub_account(
            ProviderKind::Antigravity,
            true,
            vec![("agGemini5h", 75), ("agClaude5h", 90)],
        );

        let prefs = json!({
            "trayAppearance": {
                "scope": "all",
                "showAccountName": true,
                "hiddenProviders": ["antigravity"],
                "hiddenQuotas": {
                    "codex": ["window5h"]
                }
            }
        });
        let filter = TraySummaryFilter::from_preferences(Some(&prefs));
        let lines = format_tray_summary_lines(&[standby, active, ag], &filter);
        assert_eq!(
            lines,
            vec!["Codex (main): 1w 40%", "Codex (backup): 待刷新"]
        );
    }

    #[test]
    fn positions_popover_above_windows_taskbar_and_clamps_to_work_area() {
        let monitor = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
        };
        let work_area = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1032.0,
        };
        let popover = PixelSize {
            width: 268.0,
            height: 240.0,
        };

        // Tray icon near right edge at 100% scale: opens above taskbar and clamps to right edge.
        let pos = compute_popover_position(
            PixelRect {
                x: 1850.0,
                y: 1032.0,
                width: 32.0,
                height: 48.0,
            },
            popover,
            work_area,
            monitor,
            0.0,
        );
        assert_eq!(pos, PhysicalPosition::new(1652, 792));

        // 150% DPI bottom taskbar centered icon.
        let hidpi_monitor = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 2880.0,
            height: 1620.0,
        };
        let hidpi_work = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 2880.0,
            height: 1548.0,
        };
        let hidpi_popover = PixelSize {
            width: 504.0,
            height: 360.0,
        };
        let hidpi_pos = compute_popover_position(
            PixelRect {
                x: 2400.0,
                y: 1548.0,
                width: 48.0,
                height: 72.0,
            },
            hidpi_popover,
            hidpi_work,
            hidpi_monitor,
            0.0,
        );
        assert_eq!(hidpi_pos, PhysicalPosition::new(2172, 1188));
    }

    #[test]
    fn positions_popover_below_macos_menu_bar_and_on_secondary_negative_monitor() {
        // Retina 2x macOS menu bar at top.
        let monitor = PixelRect {
            x: -2560.0,
            y: 0.0,
            width: 2560.0,
            height: 1600.0,
        };
        let work_area = PixelRect {
            x: -2560.0,
            y: 50.0,
            width: 2560.0,
            height: 1550.0,
        };
        let popover = PixelSize {
            width: 672.0,
            height: 480.0,
        };
        let pos = compute_popover_position(
            PixelRect {
                x: -400.0,
                y: 0.0,
                width: 44.0,
                height: 50.0,
            },
            popover,
            work_area,
            monitor,
            0.0,
        );
        // Centered under (-400 + 22) - 336 = -714, below 50px menu bar.
        assert_eq!(pos, PhysicalPosition::new(-714, 50));

        // Near right edge (-100): clamped at -2560 + 2560 - 672 = -672.
        let clamped_right = compute_popover_position(
            PixelRect {
                x: -100.0,
                y: 0.0,
                width: 44.0,
                height: 50.0,
            },
            popover,
            work_area,
            monitor,
            0.0,
        );
        assert_eq!(clamped_right, PhysicalPosition::new(-672, 50));

        // Left-edge overflow icon in Windows overflow popup (middle-lower region).
        let win_pos = compute_popover_position(
            PixelRect {
                x: 10.0,
                y: 900.0,
                width: 40.0,
                height: 40.0,
            },
            PixelSize {
                width: 268.0,
                height: 240.0,
            },
            PixelRect {
                x: 0.0,
                y: 0.0,
                width: 1920.0,
                height: 1032.0,
            },
            PixelRect {
                x: 0.0,
                y: 0.0,
                width: 1920.0,
                height: 1080.0,
            },
            0.0,
        );
        assert_eq!(win_pos, PhysicalPosition::new(0, 660));
    }
}
