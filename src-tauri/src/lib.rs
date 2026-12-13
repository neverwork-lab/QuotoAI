//! Assembles the Tauri runtime, application state, command handlers, and tray.

mod accounts;
mod authorization;
pub mod commands;
pub mod domain;
pub mod error;
pub mod oauth;
pub mod providers;
pub mod tray;
pub mod vault;

use commands::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Register the single-instance guard before plugins and state initialization.
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::reveal_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            app.manage(AppState::new()?);
            if let Some(window) = app.get_webview_window("main") {
                window.set_title(&format!("QuotoAI v{}", app.package_info().version))?;
            }
            tray::setup_tray(app.handle())?;
            tray::reveal_main_window(app.handle());
            Ok(())
        })
        .on_window_event(tray::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            accounts::load_accounts,
            accounts::scan_local_accounts,
            accounts::refresh_all_quotas,
            accounts::import_local_account,
            authorization::start_oauth_login,
            authorization::antigravity_oauth_is_configured,
            authorization::configure_antigravity_oauth,
            authorization::start_local_reauthorization,
            authorization::poll_oauth_login,
            authorization::cancel_oauth_login,
            accounts::update_account_meta,
            accounts::delete_account,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
