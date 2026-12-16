//! Assembles the Tauri runtime, application state, command handlers, and tray.

mod accounts;
mod authorization;
pub mod commands;
pub mod domain;
pub mod error;
pub mod oauth;
pub mod profile;
pub mod providers;
pub mod tray;
pub mod vault;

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
            app.manage(AppState::new()?);
            tray::setup_tray(app.handle())?;
            tray::reveal_main_window(app.handle());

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
            accounts::refresh_all_quotas,
            accounts::import_local_account,
            authorization::start_oauth_login,
            authorization::start_local_reauthorization,
            authorization::poll_oauth_login,
            authorization::cancel_oauth_login,
            accounts::update_account_meta,
            accounts::delete_account,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
