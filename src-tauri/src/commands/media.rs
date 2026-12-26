use std::path::Path;
use std::process::Command;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::domain::media::{CookieSource, DependencyStatus, DownloadRequest, MediaInfo};
use crate::services::binaries;
use crate::services::ytdlp::{self, DownloadManager};

#[tauri::command]
pub fn check_dependencies() -> Result<DependencyStatus, String> {
    Ok(binaries::check_dependencies())
}

#[tauri::command]
pub fn get_default_download_dir() -> Result<String, String> {
    let dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| "Could not determine default Downloads directory.".to_string())?;

    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn fetch_media_info(
    url: String,
    cookies: Option<CookieSource>,
) -> Result<MediaInfo, String> {
    ytdlp::fetch_media_info(&url, cookies.as_ref()).await
}

#[tauri::command]
pub fn start_download(
    app: AppHandle,
    manager: State<'_, DownloadManager>,
    request: DownloadRequest,
) -> Result<String, String> {
    manager.start_download(app, request)
}

#[tauri::command]
pub fn cancel_download(
    manager: State<'_, DownloadManager>,
    download_id: String,
) -> Result<(), String> {
    manager.cancel(&download_id)
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err(format!("Path does not exist: {}", path));
    }

    #[cfg(windows)]
    {
        let select_arg = format!("/select,{}", path);
        Command::new("explorer")
            .arg(select_arg)
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        Err("reveal_in_explorer is only supported on Windows.".to_string())
    }
}

#[tauri::command]
pub fn open_file(app: AppHandle, path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err(format!("File does not exist: {}", path));
    }

    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| format!("Failed to open file: {}", e))
}

#[tauri::command]
pub async fn update_ytdlp() -> Result<String, String> {
    binaries::update_ytdlp_binary().await
}
