//! Linux SNI tray menu and fallback popover activation.

use serde_json::Value;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::AppState;
use crate::domain::AccountRecord;

use super::summary::{TraySummaryFilter, format_tooltip_with_prefs, format_tray_summary_lines};
use super::{TrayAnchor, TrayPopoverState, product_name, show_popover_at_anchor, tray_id};

pub(super) fn refresh_linux_tray<R: Runtime>(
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

pub(super) fn build_linux_tray_menu<R: Runtime>(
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

pub(super) fn show_popover_for_linux<R: Runtime>(app: &AppHandle<R>) {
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
