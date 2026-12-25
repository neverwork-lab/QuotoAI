//! Assembles the Tauri runtime, application state, command handlers, and tray.

mod accounts;
mod authorization;
pub mod autostart;
pub mod commands;
pub mod domain;
pub mod error;
pub mod keep_alive;
pub mod oauth;
pub mod profile;
pub mod providers;
pub mod proxy;
pub mod quota_history;
pub mod token_usage;
pub mod tray;
pub mod vault;
#[cfg(windows)]
mod webview_recovery;
mod window_state;

use commands::AppState;
use tauri::Manager;
use tauri_plugin_deep_link::DeepLinkExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Single-instance must register first. Dev and release use different
    // identifiers (see tauri.dev.conf.json), so each profile has its own mutex
    // and a second launch focuses that profile's already-open window.
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::reveal_main_window(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let state = AppState::new()?;
            let (initial_accounts, initial_preferences) = {
                let vault = state.vault.blocking_lock();
                (
                    vault.load_accounts().unwrap_or_default(),
                    vault.load_preferences().ok().flatten(),
                )
            };
            app.manage(state);
            app.manage(tray::TrayPopoverState::default());
            #[cfg(windows)]
            app.manage(webview_recovery::BlankReloadGuard::default());
            tray::setup_tray(
                app.handle(),
                &initial_accounts,
                initial_preferences.as_ref(),
            )?;
            #[cfg(windows)]
            {
                if let Some(main) = app.get_webview_window("main") {
                    webview_recovery::attach(&main);
                }
                if let Some(popover) = app.get_webview_window(tray::TRAY_POPOVER_LABEL) {
                    webview_recovery::attach(&popover);
                }
            }
            if let Some(main) = app.get_webview_window("main") {
                window_state::attach(main);
            }
            tray::reveal_main_window(app.handle());
            keep_alive::spawn(app.handle().clone());

            // Installed builds register via the bundle config; runtime register_all
            // also covers `tauri dev` and portable Windows/Linux executables.
            #[cfg(any(windows, target_os = "linux"))]
            {
                let scheme = profile::deep_link_scheme();
                if let Err(err) = app.deep_link().register_all() {
                    log::warn!("failed to register {scheme}:// deep link: {err}");
                }
            }

            let deep_link_app = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                if event
                    .urls()
                    .iter()
                    .any(|url| url.scheme() == profile::deep_link_scheme())
                {
                    tray::reveal_main_window(&deep_link_app);
                }
            });
            Ok(())
        })
        .on_window_event(tray::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            accounts::load_preferences,
            accounts::save_preferences,
            accounts::load_accounts,
            accounts::scan_local_accounts,
            accounts::switch_antigravity_account,
            accounts::switch_codex_account,
            accounts::open_desktop_client,
            accounts::refresh_all_quotas,
            accounts::refresh_single_account_quota,
            accounts::import_local_account,
            authorization::start_oauth_login,
            authorization::start_local_reauthorization,
            authorization::poll_oauth_login,
            authorization::cancel_oauth_login,
            accounts::update_account_meta,
            accounts::delete_account,
            accounts::list_quota_snapshots,
            accounts::clear_account_quota_history,
            accounts::clear_all_quota_history,
            accounts::quota_history_count,
            tray::get_tray_snapshot,
            tray::tray_popover_pointer_enter,
            tray::tray_popover_pointer_leave,
            tray::set_tray_popover_size,
            tray::hide_tray_popover,
            tray::tray_open_main_window,
            tray::tray_quit_app,
            tray::set_main_always_on_top,
            tray::get_main_always_on_top,
            keep_alive::get_auto_refresh_status,
            keep_alive::run_auto_refresh_now,
            autostart::get_autostart_enabled,
            autostart::set_autostart_enabled,
            proxy::detect_local_proxies,
            proxy::test_network_proxy,
            token_usage::get_local_token_usage,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
                window_state::flush(app);
            }
            if let tauri::RunEvent::Resumed = event {
                keep_alive::trigger_immediate_refresh(app);
                #[cfg(windows)]
                {
                    // After system sleep/hibernate the event loop resumes; recover blank frames.
                    if let Some(guard) = app.try_state::<webview_recovery::BlankReloadGuard>() {
                        for (_, window) in app.webview_windows() {
                            webview_recovery::probe_and_recover_if_blank(&window, &guard);
                        }
                    }
                }
            }
            let _ = (app, event);
        });
}
