pub mod commands;
pub mod domain;
pub mod services;

use services::ytdlp::DownloadManager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(DownloadManager::new())
        .invoke_handler(tauri::generate_handler![
            commands::media::check_dependencies,
            commands::media::get_default_download_dir,
            commands::media::fetch_media_info,
            commands::media::start_download,
            commands::media::cancel_download,
            commands::media::reveal_in_explorer,
            commands::media::open_file,
            commands::media::update_ytdlp,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
