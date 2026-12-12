pub mod commands;
pub mod domain;
pub mod error;
pub mod oauth;
pub mod providers;
pub mod switcher;
pub mod tray;
pub mod vault;

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let state = AppState::new().expect("Failed to initialize QuotoAI state");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::reveal_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .setup(|app| {
            tray::setup_tray(app.handle())?;
            tray::reveal_main_window(app.handle());
            Ok(())
        })
        .on_window_event(tray::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::load_accounts,
            commands::scan_local_accounts,
            commands::refresh_all_quotas,
            commands::import_local_account,
            commands::start_oauth_login,
            commands::poll_oauth_login,
            commands::cancel_oauth_login,
            commands::switch_account,
            commands::restart_provider_client,
            commands::update_account_meta,
            commands::delete_account,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
