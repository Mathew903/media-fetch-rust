use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::domain::media::DependencyStatus;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
pub fn apply_no_window_std(cmd: &mut Command) -> &mut Command {
    cmd.creation_flags(CREATE_NO_WINDOW)
}

#[cfg(not(windows))]
pub fn apply_no_window_std(cmd: &mut Command) -> &mut Command {
    cmd
}

#[cfg(windows)]
pub fn apply_no_window_tokio(cmd: &mut tokio::process::Command) -> &mut tokio::process::Command {
    cmd.creation_flags(CREATE_NO_WINDOW)
}

#[cfg(not(windows))]
pub fn apply_no_window_tokio(cmd: &mut tokio::process::Command) -> &mut tokio::process::Command {
    cmd
}

fn find_in_path(binary_name: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(binary_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn exe_dir() -> Option<PathBuf> {
    env::current_exe().ok()?.parent().map(Path::to_path_buf)
}

/// Returns the user-writable path for a self-updated `yt-dlp` binary.
pub fn user_ytdlp_path() -> Option<PathBuf> {
    #[cfg(windows)]
    let binary_name = "yt-dlp.exe";
    #[cfg(not(windows))]
    let binary_name = "yt-dlp";

    dirs::data_local_dir().map(|d| d.join("com.mediafetch.app").join("bin").join(binary_name))
}

/// Resolves `yt-dlp` binary path in priority order:
/// 1. User-writable updated binary (`%LOCALAPPDATA%/com.mediafetch.app/bin/yt-dlp.exe`)
/// 2. Sidecar next to the running executable (`yt-dlp.exe` / `yt-dlp-x86_64-pc-windows-msvc.exe`)
/// 3. Development sidecar at `src-tauri/binaries/yt-dlp-x86_64-pc-windows-msvc.exe`
/// 4. System `PATH`
pub fn resolve_ytdlp() -> Option<PathBuf> {
    #[cfg(windows)]
    let (plain_name, triple_name) = ("yt-dlp.exe", "yt-dlp-x86_64-pc-windows-msvc.exe");
    #[cfg(not(windows))]
    let (plain_name, triple_name) = ("yt-dlp", "yt-dlp");

    if let Some(user_path) = user_ytdlp_path() {
        if user_path.is_file() {
            return Some(user_path);
        }
    }

    if let Some(dir) = exe_dir() {
        for name in [plain_name, triple_name] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let manifest_sidecar = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(triple_name);
    if manifest_sidecar.is_file() {
        return Some(manifest_sidecar);
    }

    if let Ok(cwd) = env::current_dir() {
        for rel in [
            Path::new("src-tauri").join("binaries").join(triple_name),
            Path::new("binaries").join(triple_name),
        ] {
            let candidate = cwd.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    find_in_path(plain_name)
}

/// Resolves `ffmpeg` binary path in priority order:
/// 1. Sidecar next to the running executable (`ffmpeg.exe` / `ffmpeg-x86_64-pc-windows-msvc.exe`)
/// 2. Development sidecar at `CARGO_MANIFEST_DIR/binaries/ffmpeg-x86_64-pc-windows-msvc.exe`
/// 3. Relative workspace sidecar (`src-tauri/binaries/...` or `binaries/...`)
/// 4. System `PATH` (`ffmpeg.exe`)
pub fn resolve_ffmpeg() -> Option<PathBuf> {
    #[cfg(windows)]
    let (plain_name, triple_name) = ("ffmpeg.exe", "ffmpeg-x86_64-pc-windows-msvc.exe");
    #[cfg(not(windows))]
    let (plain_name, triple_name) = ("ffmpeg", "ffmpeg");

    if let Some(dir) = exe_dir() {
        for name in [plain_name, triple_name] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let manifest_sidecar = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(triple_name);
    if manifest_sidecar.is_file() {
        return Some(manifest_sidecar);
    }

    if let Ok(cwd) = env::current_dir() {
        for rel in [
            Path::new("src-tauri").join("binaries").join(triple_name),
            Path::new("binaries").join(triple_name),
        ] {
            let candidate = cwd.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    find_in_path(plain_name)
}

/// Resolves `deno` binary path in priority order:
/// 1. Sidecar next to the running executable (`deno.exe` / `deno-x86_64-pc-windows-msvc.exe`)
/// 2. Development sidecar at `CARGO_MANIFEST_DIR/binaries/deno-x86_64-pc-windows-msvc.exe`
/// 3. Relative workspace sidecar (`src-tauri/binaries/...` or `binaries/...`)
/// 4. System `PATH` (`deno.exe`)
pub fn resolve_deno() -> Option<PathBuf> {
    #[cfg(windows)]
    let (plain_name, triple_name) = ("deno.exe", "deno-x86_64-pc-windows-msvc.exe");
    #[cfg(not(windows))]
    let (plain_name, triple_name) = ("deno", "deno");

    if let Some(dir) = exe_dir() {
        for name in [plain_name, triple_name] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let manifest_sidecar = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(triple_name);
    if manifest_sidecar.is_file() {
        return Some(manifest_sidecar);
    }

    if let Ok(cwd) = env::current_dir() {
        for rel in [
            Path::new("src-tauri").join("binaries").join(triple_name),
            Path::new("binaries").join(triple_name),
        ] {
            let candidate = cwd.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    find_in_path(plain_name)
}

/// Checks availability and version of `yt-dlp` and availability of `ffmpeg`.
pub fn check_dependencies() -> DependencyStatus {
    let (ytdlp_found, ytdlp_version) = match resolve_ytdlp() {
        Some(path) => {
            let mut cmd = Command::new(&path);
            cmd.arg("--version");
            apply_no_window_std(&mut cmd);
            match cmd.output() {
                Ok(out) if out.status.success() => {
                    let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let version_opt = if version.is_empty() {
                        None
                    } else {
                        Some(version)
                    };
                    (true, version_opt)
                }
                _ => (false, None),
            }
        }
        None => (false, None),
    };

    let ffmpeg_found = match resolve_ffmpeg() {
        Some(path) => {
            let mut cmd = Command::new(&path);
            cmd.arg("-version");
            apply_no_window_std(&mut cmd);
            cmd.output().map(|o| o.status.success()).unwrap_or(false)
        }
        None => false,
    };

    DependencyStatus {
        ytdlp_found,
        ytdlp_version,
        ffmpeg_found,
    }
}

/// Downloads the latest `yt-dlp` binary into the user-writable local app data directory,
/// validates it via `--version`, atomically replaces the existing binary, and returns its version.
pub async fn update_ytdlp_binary() -> Result<String, String> {
    let target_path = user_ytdlp_path()
        .ok_or_else(|| "Could not determine local application data directory.".to_string())?;

    if let Some(parent) = target_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create yt-dlp directory: {}", e))?;
    }

    #[cfg(windows)]
    let (curl_bin, download_url, tmp_path) = (
        "curl.exe",
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
        target_path.with_extension("exe.tmp"),
    );
    #[cfg(not(windows))]
    let (curl_bin, download_url, tmp_path) = (
        "curl",
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp",
        target_path.with_extension("tmp"),
    );

    let mut download_cmd = tokio::process::Command::new(curl_bin);
    download_cmd
        .arg("-fsSL")
        .arg("-o")
        .arg(&tmp_path)
        .arg(download_url);
    apply_no_window_tokio(&mut download_cmd);

    let download_output = download_cmd.output().await.map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Failed to run curl to download yt-dlp: {}", e)
    })?;

    if !download_output.status.success() {
        let _ = std::fs::remove_file(&tmp_path);
        let stderr = String::from_utf8_lossy(&download_output.stderr)
            .trim()
            .to_string();
        return Err(if stderr.is_empty() {
            "Failed to download latest yt-dlp binary.".to_string()
        } else {
            format!("Failed to download latest yt-dlp binary: {}", stderr)
        });
    }

    let mut verify_cmd = tokio::process::Command::new(&tmp_path);
    verify_cmd.arg("--version");
    apply_no_window_tokio(&mut verify_cmd);

    let verify_output = verify_cmd.output().await.map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Downloaded yt-dlp binary could not be executed: {}", e)
    })?;

    if !verify_output.status.success() {
        let _ = std::fs::remove_file(&tmp_path);
        return Err("Downloaded yt-dlp binary failed --version validation.".to_string());
    }

    let version = String::from_utf8_lossy(&verify_output.stdout)
        .trim()
        .to_string();
    if version.is_empty() {
        let _ = std::fs::remove_file(&tmp_path);
        return Err("Downloaded yt-dlp binary returned an empty version.".to_string());
    }

    if let Err(first_err) = std::fs::rename(&tmp_path, &target_path) {
        if target_path.exists() {
            let _ = std::fs::remove_file(&target_path);
            if let Err(second_err) = std::fs::rename(&tmp_path, &target_path) {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(format!(
                    "Failed to replace yt-dlp at {}: {} ({})",
                    target_path.display(),
                    second_err,
                    first_err
                ));
            }
        } else {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!(
                "Failed to install yt-dlp at {}: {}",
                target_path.display(),
                first_err
            ));
        }
    }

    Ok(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_ytdlp_path_uses_app_local_data_bin_dir() {
        let path = user_ytdlp_path().expect("local data dir should resolve");
        let components: Vec<String> = path
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect();

        let len = components.len();
        assert!(len >= 3);
        assert_eq!(components[len - 3], "com.mediafetch.app");
        assert_eq!(components[len - 2], "bin");
        #[cfg(windows)]
        assert_eq!(components[len - 1], "yt-dlp.exe");
        #[cfg(not(windows))]
        assert_eq!(components[len - 1], "yt-dlp");
    }
}
