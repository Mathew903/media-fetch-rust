use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use uuid::Uuid;

use crate::domain::media::{
    detect_platform, validate_browser, CookieSource, DownloadProgressEvent, DownloadRequest,
    MediaFormat, MediaInfo, Platform, VideoQualityOption,
};
use crate::services::binaries::{
    apply_no_window_std, apply_no_window_tokio, resolve_deno, resolve_ffmpeg, resolve_ytdlp,
};
use crate::services::images;

const PROGRESS_TEMPLATE: &str =
    "download:PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.status)s";
const MEDIAFETCH_FILE_PREFIX: &str = "MEDIAFETCH_FILE:";
const MEDIA_RULES_JSON: &str = include_str!("../../../shared/media-rules.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaRules {
    pub concurrent_fragments: u32,
    pub retries: u32,
    pub fragment_retries: u32,
    pub extractor_retries: u32,
    pub trim_filenames: u32,
    pub output_template: String,
    pub mp4_selector_with_height: String,
    pub mp4_selector_best: String,
    pub mp4_selector_youtube_cookies_with_height: String,
    pub mp4_selector_youtube_cookies_best: String,
    pub mp3_format_youtube_cookies: String,
}

static MEDIA_RULES: OnceLock<MediaRules> = OnceLock::new();

pub fn media_rules() -> &'static MediaRules {
    MEDIA_RULES.get_or_init(|| {
        serde_json::from_str(MEDIA_RULES_JSON)
            .expect("shared/media-rules.json must be valid MediaRules JSON")
    })
}

struct TempCookieFile(PathBuf);

impl Drop for TempCookieFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn prepare_cookie_source(
    cookies: Option<&CookieSource>,
) -> Result<(Option<CookieSource>, Option<TempCookieFile>), String> {
    if let Some(CookieSource::File { path }) = cookies {
        let trimmed = path.trim();
        if !trimmed.is_empty() {
            let tmp = std::env::temp_dir()
                .join(format!("mediafetch-cookies-{}.txt", Uuid::new_v4()));
            std::fs::copy(Path::new(trimmed), &tmp)
                .map_err(|e| format!("Failed to copy cookies file to temp location: {}", e))?;
            let guard = TempCookieFile(tmp.clone());
            let mut perms = std::fs::metadata(&tmp)
                .map_err(|e| format!("Failed to read temp cookies metadata: {}", e))?
                .permissions();
            perms.set_readonly(false);
            std::fs::set_permissions(&tmp, perms)
                .map_err(|e| format!("Failed to set writable permissions on temp cookies: {}", e))?;
            return Ok((
                Some(CookieSource::File {
                    path: tmp.to_string_lossy().to_string(),
                }),
                Some(guard),
            ));
        }
    }
    Ok((cookies.cloned(), None))
}

fn has_active_cookies(cookies: Option<&CookieSource>) -> bool {
    match cookies {
        Some(CookieSource::Browser { .. }) => true,
        Some(CookieSource::File { path }) => !path.trim().is_empty(),
        None | Some(CookieSource::None) => false,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedProgress {
    pub percent: f64,
    pub speed: Option<String>,
    pub eta: Option<String>,
    pub status: String,
}

fn clean_metric(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("na")
        || trimmed.eq_ignore_ascii_case("n/a")
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("unknown")
    {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Parses a progress line emitted by yt-dlp using `PROGRESS_TEMPLATE`:
/// `PROG|<percent>|<speed>|<eta>|<status>`
pub fn parse_progress_line(line: &str) -> Option<ParsedProgress> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("PROG|")?;
    let parts: Vec<&str> = rest.split('|').collect();
    if parts.len() < 4 {
        return None;
    }

    let percent_raw = parts[0].trim().trim_end_matches('%').trim();
    let percent = percent_raw
        .parse::<f64>()
        .ok()
        .map(|v| v.clamp(0.0, 100.0))
        .unwrap_or(0.0);

    let speed = clean_metric(parts[1]);
    let eta = clean_metric(parts[2]);
    let status = parts[3].trim().to_ascii_lowercase();
    let status = if status.is_empty() {
        "downloading".to_string()
    } else {
        status
    };

    Some(ParsedProgress {
        percent,
        speed,
        eta,
        status,
    })
}

/// Parses a printed filepath marker emitted by yt-dlp:
/// `MEDIAFETCH_FILE:<path>` or JSON-encoded `MEDIAFETCH_FILE:"<escaped-path>"`
pub fn parse_mediafetch_file_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix(MEDIAFETCH_FILE_PREFIX)?.trim();
    if rest.is_empty() || rest.eq_ignore_ascii_case("na") || rest.eq_ignore_ascii_case("none") {
        return None;
    }
    if rest.starts_with('"') && rest.ends_with('"') {
        if let Ok(decoded) = serde_json::from_str::<String>(rest) {
            let decoded_trimmed = decoded.trim();
            if decoded_trimmed.is_empty()
                || decoded_trimmed.eq_ignore_ascii_case("na")
                || decoded_trimmed.eq_ignore_ascii_case("none")
            {
                return None;
            }
            return Some(decoded_trimmed.to_string());
        }
    }
    Some(rest.to_string())
}

pub fn quality_label_for_height(height: u32) -> String {
    match height {
        h if h >= 2160 => format!("{}p 4K", h),
        1440 => "1440p QHD".to_string(),
        1080 => "1080p Full HD".to_string(),
        720 => "720p HD".to_string(),
        480 => "480p SD".to_string(),
        h => format!("{}p", h),
    }
}

/// Parses raw JSON output from `yt-dlp --dump-single-json` into `MediaInfo`.
pub fn parse_media_info_json(
    json_str: &str,
    platform: Platform,
    fallback_url: &str,
) -> Result<MediaInfo, String> {
    let root: Value = serde_json::from_str(json_str)
        .map_err(|e| format!("Failed to parse yt-dlp metadata JSON: {}", e))?;

    let id = root
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let title = root
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Untitled")
        .to_string();

    let uploader = root
        .get("uploader")
        .or_else(|| root.get("channel"))
        .or_else(|| root.get("uploader_id"))
        .and_then(Value::as_str)
        .unwrap_or("Unknown")
        .to_string();

    let duration_seconds = root.get("duration").and_then(|v| {
        v.as_u64()
            .or_else(|| v.as_f64().map(|f| f.max(0.0).round() as u64))
    });

    let thumbnail_url = root
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(String::from)
        .or_else(|| {
            root.get("thumbnails")
                .and_then(Value::as_array)
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(Value::as_str)
                .map(String::from)
        });

    let webpage_url = root
        .get("webpage_url")
        .and_then(Value::as_str)
        .unwrap_or(fallback_url)
        .to_string();

    // Find best audio filesize estimate to add to video-only streams
    let formats = root
        .get("formats")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let best_audio_size: u64 = formats
        .iter()
        .filter(|f| {
            let vcodec = f.get("vcodec").and_then(Value::as_str).unwrap_or("none");
            let acodec = f.get("acodec").and_then(Value::as_str).unwrap_or("none");
            vcodec == "none" && acodec != "none"
        })
        .filter_map(|f| {
            f.get("filesize")
                .or_else(|| f.get("filesize_approx"))
                .and_then(Value::as_u64)
        })
        .max()
        .unwrap_or(0);

    // Deduplicate by height, keeping the largest estimated filesize per height
    let mut by_height: BTreeMap<u32, Option<u64>> = BTreeMap::new();
    for fmt in &formats {
        let ext = fmt.get("ext").and_then(Value::as_str).unwrap_or_default();
        let protocol = fmt
            .get("protocol")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if ext.eq_ignore_ascii_case("mhtml") || protocol.eq_ignore_ascii_case("mhtml") {
            continue;
        }
        let vcodec = fmt.get("vcodec").and_then(Value::as_str).unwrap_or("none");
        if vcodec == "none" {
            continue;
        }
        let Some(height) = fmt.get("height").and_then(Value::as_u64).map(|h| h as u32) else {
            continue;
        };
        if height == 0 {
            continue;
        }

        let acodec = fmt.get("acodec").and_then(Value::as_str).unwrap_or("none");
        let raw_size = fmt
            .get("filesize")
            .or_else(|| fmt.get("filesize_approx"))
            .and_then(Value::as_u64);

        let est_size = raw_size.map(|sz| {
            if acodec == "none" {
                sz.saturating_add(best_audio_size)
            } else {
                sz
            }
        });

        by_height
            .entry(height)
            .and_modify(|existing| match (*existing, est_size) {
                (None, Some(new_sz)) => *existing = Some(new_sz),
                (Some(old_sz), Some(new_sz)) if new_sz > old_sz => *existing = Some(new_sz),
                _ => {}
            })
            .or_insert(est_size);
    }

    let video_qualities: Vec<VideoQualityOption> = by_height
        .into_iter()
        .rev()
        .map(|(height, filesize_approx)| VideoQualityOption {
            height,
            label: quality_label_for_height(height),
            filesize_approx,
        })
        .collect();

    Ok(MediaInfo {
        id,
        title,
        uploader,
        duration_seconds,
        thumbnail_url,
        platform,
        webpage_url,
        video_qualities,
        media_kind: "video".to_string(),
        image_url: None,
    })
}

pub fn append_js_runtime_args(args: &mut Vec<String>, deno_path: Option<&Path>) {
    if let Some(path) = deno_path {
        args.push("--js-runtimes".to_string());
        args.push(format!("deno:{}", path.to_string_lossy()));
    }
}

pub fn append_cookie_args(
    args: &mut Vec<String>,
    cookies: Option<&CookieSource>,
) -> Result<(), String> {
    match cookies {
        Some(CookieSource::Browser { browser }) => {
            let valid = validate_browser(browser)?;
            args.push("--cookies-from-browser".to_string());
            args.push(valid.to_string());
        }
        Some(CookieSource::File { path }) => {
            let trimmed = path.trim();
            if !trimmed.is_empty() {
                args.push("--cookies".to_string());
                args.push(trimmed.to_string());
            }
        }
        None | Some(CookieSource::None) => {}
    }
    Ok(())
}

/// Fetches media metadata using `yt-dlp --dump-single-json`, falling back to
/// direct image post metadata extraction for Facebook and Instagram photo posts.
pub async fn fetch_media_info(
    url: &str,
    cookies: Option<&CookieSource>,
) -> Result<MediaInfo, String> {
    let platform = detect_platform(url)?;
    let trimmed_url = url.trim();
    let lower_url = trimmed_url.to_ascii_lowercase();
    let is_social_image_candidate = matches!(platform, Platform::Facebook | Platform::Instagram)
        && (lower_url.contains("/photo") || lower_url.contains("/p/"));

    let mut prior_image_err: Option<String> = None;
    if platform == Platform::Facebook && lower_url.contains("/photo") {
        match images::fetch_image_post_info(trimmed_url, platform, cookies).await {
            Ok(img_info) => return Ok(img_info),
            Err(err) => prior_image_err = Some(err),
        }
    }

    let ytdlp_path = resolve_ytdlp()
        .ok_or_else(|| "yt-dlp binary not found. Please ensure yt-dlp is installed.".to_string())?;

    let (effective_cookies, _cookie_guard) = prepare_cookie_source(cookies)?;

    let mut args = vec![
        "--dump-single-json".to_string(),
        "--no-playlist".to_string(),
        "--no-warnings".to_string(),
        "--skip-download".to_string(),
    ];
    append_js_runtime_args(&mut args, resolve_deno().as_deref());
    append_cookie_args(&mut args, effective_cookies.as_ref())?;
    args.push("--".to_string());
    args.push(trimmed_url.to_string());

    let mut cmd = TokioCommand::new(&ytdlp_path);
    cmd.env("PYTHONUTF8", "1")
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8:replace")
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_no_window_tokio(&mut cmd);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to execute yt-dlp: {}", e))?;
    drop(_cookie_guard);

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if matches!(platform, Platform::Facebook | Platform::Instagram) {
            if let Some(img_err) = prior_image_err {
                return Err(img_err);
            }
            match images::fetch_image_post_info(trimmed_url, platform, cookies).await {
                Ok(img_info) => return Ok(img_info),
                Err(img_err) if is_social_image_candidate => {
                    return Err(img_err);
                }
                Err(_) => {}
            }
        }
        return Err(if stderr.is_empty() {
            "yt-dlp failed to fetch media info.".to_string()
        } else {
            stderr
        });
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let info = parse_media_info_json(&stdout, platform, trimmed_url)?;

    if is_social_image_candidate && info.video_qualities.is_empty() {
        if let Ok(img_info) = images::fetch_image_post_info(trimmed_url, platform, cookies).await {
            return Ok(img_info);
        }
    }

    Ok(info)
}

/// Computes the value to pass to `yt-dlp`'s `--ffmpeg-location` flag.
/// If the resolved binary has the standard name (`ffmpeg.exe` on Windows, `ffmpeg` on Unix),
/// passes its parent directory so `yt-dlp` discovers both `ffmpeg` and `ffprobe`.
/// Otherwise (e.g., dev sidecar `ffmpeg-x86_64-pc-windows-msvc.exe`), passes the full executable
/// path directly so `yt-dlp` uses it.
pub fn ffmpeg_location_from_path(ffmpeg_path: &Path) -> PathBuf {
    let is_standard_name = ffmpeg_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.eq_ignore_ascii_case("ffmpeg.exe") || name == "ffmpeg")
        .unwrap_or(false);

    if is_standard_name {
        if let Some(parent) = ffmpeg_path.parent() {
            if !parent.as_os_str().is_empty() {
                return parent.to_path_buf();
            }
        }
    }

    ffmpeg_path.to_path_buf()
}

/// Builds the CLI argument vector for `yt-dlp` given a `DownloadRequest`.
pub fn build_download_args(
    req: &DownloadRequest,
    ffmpeg_location: Option<&Path>,
    deno_path: Option<&Path>,
) -> Result<Vec<String>, String> {
    let rules = media_rules();
    let output_template = PathBuf::from(&req.output_dir)
        .join(&rules.output_template)
        .to_string_lossy()
        .to_string();

    let mut args = vec![
        "--concurrent-fragments".to_string(),
        rules.concurrent_fragments.to_string(),
        "--retries".to_string(),
        rules.retries.to_string(),
        "--fragment-retries".to_string(),
        rules.fragment_retries.to_string(),
        "--extractor-retries".to_string(),
        rules.extractor_retries.to_string(),
        "--no-playlist".to_string(),
        "--progress".to_string(),
        "--newline".to_string(),
        "--no-warnings".to_string(),
        "--windows-filenames".to_string(),
        "--trim-filenames".to_string(),
        rules.trim_filenames.to_string(),
        "--progress-template".to_string(),
        PROGRESS_TEMPLATE.to_string(),
        "--print".to_string(),
        "before_dl:MEDIAFETCH_FILE:%(filename)j".to_string(),
        "--print".to_string(),
        "after_move:MEDIAFETCH_FILE:%(filepath)j".to_string(),
        "-o".to_string(),
        output_template,
    ];

    if let Some(location) = ffmpeg_location {
        args.push("--ffmpeg-location".to_string());
        args.push(location.to_string_lossy().to_string());
    }

    append_js_runtime_args(&mut args, deno_path);
    append_cookie_args(&mut args, req.cookies.as_ref())?;

    let is_youtube_with_cookies =
        req.platform == Platform::Youtube && has_active_cookies(req.cookies.as_ref());

    match req.format {
        MediaFormat::Mp4 => {
            let format_selector = match req.video_height {
                Some(h) => {
                    let template = if is_youtube_with_cookies {
                        &rules.mp4_selector_youtube_cookies_with_height
                    } else {
                        &rules.mp4_selector_with_height
                    };
                    template.replace("{h}", &h.to_string())
                }
                None => {
                    if is_youtube_with_cookies {
                        rules.mp4_selector_youtube_cookies_best.clone()
                    } else {
                        rules.mp4_selector_best.clone()
                    }
                }
            };
            args.push("-f".to_string());
            args.push(format_selector);
            args.push("--merge-output-format".to_string());
            args.push("mp4".to_string());
        }
        MediaFormat::Mp3 => {
            let bitrate = req.audio_bitrate.unwrap_or(192);
            if is_youtube_with_cookies {
                args.push("-f".to_string());
                args.push(rules.mp3_format_youtube_cookies.clone());
            }
            args.push("-x".to_string());
            args.push("--audio-format".to_string());
            args.push("mp3".to_string());
            args.push("--audio-quality".to_string());
            args.push(format!("{}K", bitrate));
            args.push("--embed-thumbnail".to_string());
            args.push("--add-metadata".to_string());
        }
        MediaFormat::Image => {
            return Err("Image downloads are handled directly and do not use yt-dlp.".to_string());
        }
    }

    args.push("--".to_string());
    args.push(req.url.trim().to_string());

    Ok(args)
}

#[derive(Default)]
pub struct DownloadManager {
    active_pids: Arc<Mutex<HashMap<String, u32>>>,
    cancelled_ids: Arc<Mutex<HashSet<String>>>,
}

impl DownloadManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn start_download(&self, app: AppHandle, req: DownloadRequest) -> Result<String, String> {
        detect_platform(&req.url)?;

        if req.output_dir.trim().is_empty() {
            return Err("Output directory cannot be empty.".to_string());
        }

        let download_id = Uuid::new_v4().to_string();

        if req.format == MediaFormat::Image {
            let _ = app.emit(
                "download-progress",
                DownloadProgressEvent {
                    download_id: download_id.clone(),
                    status: "starting".to_string(),
                    percent: 0.0,
                    speed: None,
                    eta: None,
                    file_path: None,
                    error: None,
                },
            );

            let cancelled_ids = Arc::clone(&self.cancelled_ids);
            let task_download_id = download_id.clone();
            tauri::async_runtime::spawn(async move {
                images::download_image(app, task_download_id, req, cancelled_ids).await;
            });

            return Ok(download_id);
        }

        let ytdlp_path = resolve_ytdlp().ok_or_else(|| {
            "yt-dlp binary not found. Please ensure yt-dlp is installed.".to_string()
        })?;
        let ffmpeg_location = resolve_ffmpeg().map(|p| ffmpeg_location_from_path(&p));
        let deno_path = resolve_deno();

        let (effective_cookies, cookie_guard) = prepare_cookie_source(req.cookies.as_ref())?;
        let mut effective_req = req;
        effective_req.cookies = effective_cookies;

        let args = build_download_args(
            &effective_req,
            ffmpeg_location.as_deref(),
            deno_path.as_deref(),
        )?;

        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                download_id: download_id.clone(),
                status: "starting".to_string(),
                percent: 0.0,
                speed: None,
                eta: None,
                file_path: None,
                error: None,
            },
        );

        let active_pids = Arc::clone(&self.active_pids);
        let cancelled_ids = Arc::clone(&self.cancelled_ids);
        let task_download_id = download_id.clone();

        tauri::async_runtime::spawn(async move {
            let _cookie_guard = cookie_guard;
            let mut cmd = TokioCommand::new(&ytdlp_path);
            cmd.env("PYTHONUTF8", "1")
                .env("PYTHONUNBUFFERED", "1")
                .env("PYTHONIOENCODING", "utf-8:replace")
                .args(&args)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            apply_no_window_tokio(&mut cmd);

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    let _ = app.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            download_id: task_download_id,
                            status: "error".to_string(),
                            percent: 0.0,
                            speed: None,
                            eta: None,
                            file_path: None,
                            error: Some(format!("Failed to start yt-dlp: {}", e)),
                        },
                    );
                    return;
                }
            };

            if let Some(pid) = child.id() {
                if let Ok(mut map) = active_pids.lock() {
                    map.insert(task_download_id.clone(), pid);
                }
            }

            let stdout = child.stdout.take();
            let stderr = child.stderr.take();

            let stderr_app = app.clone();
            let stderr_download_id = task_download_id.clone();
            let stderr_handle = tauri::async_runtime::spawn(async move {
                let mut err_lines = Vec::new();
                if let Some(err) = stderr {
                    let mut reader = BufReader::new(err);
                    let mut buf = Vec::new();
                    while let Ok(n) = reader.read_until(b'\n', &mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let line = String::from_utf8_lossy(&buf).into_owned();
                        buf.clear();
                        if let Some(progress) = parse_progress_line(&line) {
                            let status = if progress.status == "finished" {
                                "processing".to_string()
                            } else {
                                "downloading".to_string()
                            };
                            let percent = if status == "processing" {
                                100.0
                            } else {
                                progress.percent
                            };

                            let _ = stderr_app.emit(
                                "download-progress",
                                DownloadProgressEvent {
                                    download_id: stderr_download_id.clone(),
                                    status,
                                    percent,
                                    speed: progress.speed,
                                    eta: progress.eta,
                                    file_path: None,
                                    error: None,
                                },
                            );
                        } else {
                            let trimmed = line.trim();
                            if !trimmed.is_empty() {
                                err_lines.push(trimmed.to_string());
                            }
                        }
                    }
                }
                err_lines
            });

            let mut final_file_path: Option<String> = None;

            if let Some(out) = stdout {
                let mut reader = BufReader::new(out);
                let mut buf = Vec::new();
                while let Ok(n) = reader.read_until(b'\n', &mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let line = String::from_utf8_lossy(&buf).into_owned();
                    buf.clear();
                    if let Some(progress) = parse_progress_line(&line) {
                        let status = if progress.status == "finished" {
                            "processing".to_string()
                        } else {
                            "downloading".to_string()
                        };
                        let percent = if status == "processing" {
                            100.0
                        } else {
                            progress.percent
                        };

                        let _ = app.emit(
                            "download-progress",
                            DownloadProgressEvent {
                                download_id: task_download_id.clone(),
                                status,
                                percent,
                                speed: progress.speed,
                                eta: progress.eta,
                                file_path: None,
                                error: None,
                            },
                        );
                    } else if let Some(captured) = parse_mediafetch_file_line(&line) {
                        final_file_path = Some(captured);
                    }
                }
            }

            let exit_status = child.wait().await;
            let stderr_lines = stderr_handle.await.unwrap_or_default();

            if let Ok(mut map) = active_pids.lock() {
                map.remove(&task_download_id);
            }

            let was_cancelled = cancelled_ids
                .lock()
                .map(|mut set| set.remove(&task_download_id))
                .unwrap_or(false);

            if was_cancelled {
                let _ = app.emit(
                    "download-progress",
                    DownloadProgressEvent {
                        download_id: task_download_id,
                        status: "cancelled".to_string(),
                        percent: 0.0,
                        speed: None,
                        eta: None,
                        file_path: None,
                        error: None,
                    },
                );
                return;
            }

            match exit_status {
                Ok(status) if status.success() => {
                    let _ = app.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            download_id: task_download_id,
                            status: "completed".to_string(),
                            percent: 100.0,
                            speed: None,
                            eta: None,
                            file_path: final_file_path,
                            error: None,
                        },
                    );
                }
                Ok(status) => {
                    let err_msg = if stderr_lines.is_empty() {
                        format!("yt-dlp exited with status {}", status)
                    } else {
                        stderr_lines.join("\n")
                    };
                    let _ = app.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            download_id: task_download_id,
                            status: "error".to_string(),
                            percent: 0.0,
                            speed: None,
                            eta: None,
                            file_path: None,
                            error: Some(err_msg),
                        },
                    );
                }
                Err(e) => {
                    let _ = app.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            download_id: task_download_id,
                            status: "error".to_string(),
                            percent: 0.0,
                            speed: None,
                            eta: None,
                            file_path: None,
                            error: Some(format!("Failed while waiting for yt-dlp: {}", e)),
                        },
                    );
                }
            }
        });

        Ok(download_id)
    }

    pub fn cancel(&self, download_id: &str) -> Result<(), String> {
        if let Ok(mut set) = self.cancelled_ids.lock() {
            set.insert(download_id.to_string());
        }

        let pid_opt = self
            .active_pids
            .lock()
            .map_err(|_| "Failed to lock active downloads map.".to_string())?
            .get(download_id)
            .copied();

        if let Some(pid) = pid_opt {
            #[cfg(windows)]
            {
                let mut cmd = StdCommand::new("taskkill");
                cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
                apply_no_window_std(&mut cmd);
                cmd.status()
                    .map_err(|e| format!("Failed to cancel download process: {}", e))?;
            }
            #[cfg(not(windows))]
            {
                let mut cmd = StdCommand::new("kill");
                cmd.args(["-9", &pid.to_string()]);
                cmd.status()
                    .map_err(|e| format!("Failed to cancel download process: {}", e))?;
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_progress_line() {
        let parsed = parse_progress_line("PROG| 45.2%| 3.45MiB/s|00:12|downloading").unwrap();
        assert!((parsed.percent - 45.2).abs() < f64::EPSILON);
        assert_eq!(parsed.speed.as_deref(), Some("3.45MiB/s"));
        assert_eq!(parsed.eta.as_deref(), Some("00:12"));
        assert_eq!(parsed.status, "downloading");
    }

    #[test]
    fn parses_progress_line_with_na_values() {
        let parsed = parse_progress_line("PROG|100.0%|NA|N/A|finished\r\n").unwrap();
        assert!((parsed.percent - 100.0).abs() < f64::EPSILON);
        assert_eq!(parsed.speed, None);
        assert_eq!(parsed.eta, None);
        assert_eq!(parsed.status, "finished");
    }

    #[test]
    fn ignores_non_progress_lines() {
        assert!(parse_progress_line("[download] Destination: video.mp4").is_none());
        assert!(parse_progress_line("C:\\Users\\test\\Downloads\\video.mp4").is_none());
        assert!(parse_progress_line("PROG|incomplete").is_none());
    }

    #[test]
    fn parses_mediafetch_file_marker_lines() {
        assert_eq!(
            parse_mediafetch_file_line("MEDIAFETCH_FILE:C:\\Downloads\\video.mp4\r\n").as_deref(),
            Some("C:\\Downloads\\video.mp4")
        );
        assert_eq!(
            parse_mediafetch_file_line(
                "MEDIAFETCH_FILE:\"C:\\\\Downloads\\\\\\u00a1Hola! \\uff5c video.mp4\"\r\n"
            )
            .as_deref(),
            Some("C:\\Downloads\\¡Hola! ｜ video.mp4")
        );
        assert!(parse_mediafetch_file_line("MEDIAFETCH_FILE:NA").is_none());
        assert!(parse_mediafetch_file_line("MEDIAFETCH_FILE:\"NA\"").is_none());
        assert!(parse_mediafetch_file_line("MEDIAFETCH_FILE:   ").is_none());
        assert!(parse_mediafetch_file_line("PROG|50.0%|2.0MiB/s|00:05|downloading").is_none());
    }

    #[test]
    fn builds_mp4_args_with_height_and_ffmpeg_dir() {
        let req = DownloadRequest {
            url: "https://www.youtube.com/watch?v=abc123".to_string(),
            platform: Platform::Youtube,
            format: MediaFormat::Mp4,
            video_height: Some(1080),
            audio_bitrate: None,
            output_dir: "C:\\Downloads".to_string(),
            cookies: None,
            image_format: None,
            image_url: None,
            title: None,
        };
        let args = build_download_args(
            &req,
            Some(Path::new("C:\\ffmpeg\\bin")),
            Some(Path::new("C:\\Program Files\\MediaFetch\\deno.exe")),
        )
        .unwrap();

        assert!(args.contains(&"--concurrent-fragments".to_string()));
        assert!(args.contains(&"4".to_string()));
        assert!(args.contains(&"--no-playlist".to_string()));
        assert!(args.contains(&"--progress".to_string()));
        assert!(args.contains(&"--newline".to_string()));
        assert!(args.contains(&"--no-warnings".to_string()));
        assert!(args.contains(&"--windows-filenames".to_string()));
        let trim_idx = args
            .iter()
            .position(|a| a == "--trim-filenames")
            .expect("expected --trim-filenames flag");
        assert_eq!(args[trim_idx + 1], "120");
        let out_idx = args
            .iter()
            .position(|a| a == "-o")
            .expect("expected -o flag");
        assert!(args[out_idx + 1].ends_with("%(title).80s.%(ext)s"));
        assert!(args.contains(&"before_dl:MEDIAFETCH_FILE:%(filename)j".to_string()));
        assert!(args.contains(&"after_move:MEDIAFETCH_FILE:%(filepath)j".to_string()));
        assert!(args.contains(&"--ffmpeg-location".to_string()));
        assert!(args.contains(&"C:\\ffmpeg\\bin".to_string()));
        let js_idx = args
            .iter()
            .position(|a| a == "--js-runtimes")
            .expect("expected --js-runtimes flag");
        assert_eq!(args[js_idx + 1], "deno:C:\\Program Files\\MediaFetch\\deno.exe");
        assert!(args.contains(&"--merge-output-format".to_string()));
        assert!(args.contains(&"mp4".to_string()));
        assert!(args.contains(
            &"bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/bestvideo[height<=1080][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best".to_string()
        ));
        assert_eq!(args.last().unwrap(), "https://www.youtube.com/watch?v=abc123");
    }

    #[test]
    fn builds_mp4_args_without_height() {
        let req = DownloadRequest {
            url: "https://www.youtube.com/watch?v=abc123".to_string(),
            platform: Platform::Youtube,
            format: MediaFormat::Mp4,
            video_height: None,
            audio_bitrate: None,
            output_dir: "C:\\Downloads".to_string(),
            cookies: None,
            image_format: None,
            image_url: None,
            title: None,
        };
        let args = build_download_args(&req, None, None).unwrap();

        assert!(!args.contains(&"--js-runtimes".to_string()));
        assert!(args.contains(
            &"bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/bestvideo[vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best".to_string()
        ));
    }

    #[test]
    fn resolves_ffmpeg_location_for_installed_and_dev_sidecar() {
        let installed = Path::new("C:\\Program Files\\MediaFetch\\ffmpeg.exe");
        assert_eq!(
            ffmpeg_location_from_path(installed),
            PathBuf::from("C:\\Program Files\\MediaFetch")
        );

        let dev_sidecar =
            Path::new("C:\\repo\\src-tauri\\binaries\\ffmpeg-x86_64-pc-windows-msvc.exe");
        assert_eq!(
            ffmpeg_location_from_path(dev_sidecar),
            PathBuf::from("C:\\repo\\src-tauri\\binaries\\ffmpeg-x86_64-pc-windows-msvc.exe")
        );
    }

    #[test]
    fn builds_mp3_args_with_bitrate() {
        let req = DownloadRequest {
            url: "https://youtu.be/abc123".to_string(),
            platform: Platform::Youtube,
            format: MediaFormat::Mp3,
            video_height: None,
            audio_bitrate: Some(320),
            output_dir: "C:\\Music".to_string(),
            cookies: None,
            image_format: None,
            image_url: None,
            title: None,
        };
        let args = build_download_args(&req, None, None).unwrap();

        assert!(args.contains(&"-x".to_string()));
        assert!(args.contains(&"--audio-format".to_string()));
        assert!(args.contains(&"mp3".to_string()));
        assert!(args.contains(&"--audio-quality".to_string()));
        assert!(args.contains(&"320K".to_string()));
        assert!(args.contains(&"--embed-thumbnail".to_string()));
        assert!(args.contains(&"--add-metadata".to_string()));
        assert!(!args.contains(&"--ffmpeg-location".to_string()));
    }

    #[test]
    fn builds_download_args_with_cookie_sources() {
        let base_req = DownloadRequest {
            url: "https://www.youtube.com/watch?v=abc123".to_string(),
            platform: Platform::Youtube,
            format: MediaFormat::Mp4,
            video_height: Some(720),
            audio_bitrate: None,
            output_dir: "C:\\Downloads".to_string(),
            cookies: Some(CookieSource::Browser {
                browser: "firefox".to_string(),
            }),
            image_format: None,
            image_url: None,
            title: None,
        };

        let browser_args = build_download_args(&base_req, None, None).unwrap();
        let idx = browser_args
            .iter()
            .position(|a| a == "--cookies-from-browser")
            .expect("expected --cookies-from-browser flag");
        assert_eq!(browser_args[idx + 1], "firefox");

        let file_req = DownloadRequest {
            cookies: Some(CookieSource::File {
                path: "  C:\\Users\\test\\cookies.txt  ".to_string(),
            }),
            ..base_req.clone()
        };
        let file_args = build_download_args(&file_req, None, None).unwrap();
        let idx = file_args
            .iter()
            .position(|a| a == "--cookies")
            .expect("expected --cookies flag");
        assert_eq!(file_args[idx + 1], "C:\\Users\\test\\cookies.txt");

        let empty_file_req = DownloadRequest {
            cookies: Some(CookieSource::File {
                path: "   ".to_string(),
            }),
            ..base_req.clone()
        };
        let empty_file_args = build_download_args(&empty_file_req, None, None).unwrap();
        assert!(!empty_file_args.contains(&"--cookies".to_string()));
        assert!(!empty_file_args.contains(&"--cookies-from-browser".to_string()));

        let invalid_browser_req = DownloadRequest {
            cookies: Some(CookieSource::Browser {
                browser: "safari".to_string(),
            }),
            ..base_req
        };
        assert!(build_download_args(&invalid_browser_req, None, None).is_err());
    }

    #[test]
    fn parses_media_info_deduplicates_and_sorts_qualities() {
        let sample = r#"{
            "id": "abc123",
            "title": "Sample Video",
            "uploader": "Test Channel",
            "duration": 125.6,
            "thumbnail": "https://img.example.com/thumb.jpg",
            "webpage_url": "https://www.youtube.com/watch?v=abc123",
            "formats": [
                {"vcodec": "none", "acodec": "mp4a", "filesize": 2000000},
                {"vcodec": "avc1", "acodec": "none", "height": 720, "filesize": 10000000},
                {"vcodec": "vp9", "acodec": "none", "height": 720, "filesize_approx": 12000000},
                {"vcodec": "avc1", "acodec": "none", "height": 1080, "filesize": 25000000},
                {"vcodec": "avc1", "acodec": "mp4a", "height": 360, "filesize": 5000000}
            ]
        }"#;

        let info = parse_media_info_json(sample, Platform::Youtube, "https://youtu.be/abc123").unwrap();
        assert_eq!(info.id, "abc123");
        assert_eq!(info.title, "Sample Video");
        assert_eq!(info.uploader, "Test Channel");
        assert_eq!(info.duration_seconds, Some(126));
        assert_eq!(info.video_qualities.len(), 3);
        assert_eq!(info.video_qualities[0].height, 1080);
        assert_eq!(info.video_qualities[0].label, "1080p Full HD");
        assert_eq!(info.video_qualities[0].filesize_approx, Some(27_000_000));
        assert_eq!(info.video_qualities[1].height, 720);
        assert_eq!(info.video_qualities[1].label, "720p HD");
        assert_eq!(info.video_qualities[1].filesize_approx, Some(14_000_000));
        assert_eq!(info.video_qualities[2].height, 360);
        assert_eq!(info.video_qualities[2].filesize_approx, Some(5_000_000));
    }

    #[test]
    fn appends_js_runtime_args_when_deno_present() {
        let mut args = vec!["--dump-single-json".to_string()];
        append_js_runtime_args(&mut args, Some(Path::new("C:\\bin\\deno.exe")));
        assert_eq!(
            args,
            vec!["--dump-single-json", "--js-runtimes", "deno:C:\\bin\\deno.exe"]
        );

        let mut empty_args = vec!["--dump-single-json".to_string()];
        append_js_runtime_args(&mut empty_args, None);
        assert_eq!(empty_args, vec!["--dump-single-json"]);
    }

    #[test]
    fn parses_media_info_ignores_mhtml_storyboards() {
        let sample = r#"{
            "id": "sb123",
            "title": "Storyboard Test",
            "uploader": "Channel",
            "formats": [
                {"ext": "mhtml", "protocol": "mhtml", "vcodec": "images", "acodec": "none", "height": 45},
                {"ext": "mhtml", "protocol": "https", "vcodec": "images", "acodec": "none", "height": 90},
                {"ext": "jpg", "protocol": "mhtml", "vcodec": "images", "acodec": "none", "height": 180},
                {"ext": "mp4", "protocol": "https", "vcodec": "avc1", "acodec": "mp4a", "height": 720, "filesize": 8000000}
            ]
        }"#;

        let info = parse_media_info_json(sample, Platform::Youtube, "https://youtu.be/sb123").unwrap();
        assert_eq!(info.video_qualities.len(), 1);
        assert_eq!(info.video_qualities[0].height, 720);
    }

    #[test]
    fn loads_shared_media_rules() {
        let rules = media_rules();
        assert_eq!(rules.concurrent_fragments, 4);
        assert_eq!(rules.retries, 3);
        assert_eq!(rules.fragment_retries, 3);
        assert_eq!(rules.extractor_retries, 2);
        assert_eq!(rules.trim_filenames, 120);
        assert_eq!(rules.output_template, "%(title).80s.%(ext)s");
        assert!(rules
            .mp4_selector_youtube_cookies_with_height
            .contains("protocol^=m3u8"));
        assert!(rules
            .mp4_selector_youtube_cookies_best
            .contains("protocol^=m3u8"));
        assert_eq!(
            rules.mp3_format_youtube_cookies,
            "bestaudio[protocol^=m3u8]/bestaudio/best"
        );
    }

    #[test]
    fn builds_youtube_cookie_args_with_m3u8_priority() {
        let mp4_height_req = DownloadRequest {
            url: "https://www.youtube.com/watch?v=abc123".to_string(),
            platform: Platform::Youtube,
            format: MediaFormat::Mp4,
            video_height: Some(720),
            audio_bitrate: None,
            output_dir: "C:\\Downloads".to_string(),
            cookies: Some(CookieSource::Browser {
                browser: "firefox".to_string(),
            }),
            image_format: None,
            image_url: None,
            title: None,
        };
        let args = build_download_args(&mp4_height_req, None, None).unwrap();
        let f_idx = args.iter().position(|a| a == "-f").unwrap();
        assert!(args[f_idx + 1].starts_with(
            "bestvideo[height<=720][vcodec^=avc1][protocol^=m3u8]+bestaudio[protocol^=m3u8]/"
        ));

        let mp4_best_req = DownloadRequest {
            video_height: None,
            cookies: Some(CookieSource::File {
                path: "C:\\cookies.txt".to_string(),
            }),
            ..mp4_height_req.clone()
        };
        let best_args = build_download_args(&mp4_best_req, None, None).unwrap();
        let best_f_idx = best_args.iter().position(|a| a == "-f").unwrap();
        assert!(best_args[best_f_idx + 1]
            .starts_with("bestvideo[vcodec^=avc1][protocol^=m3u8]+bestaudio[protocol^=m3u8]/"));

        let mp3_req = DownloadRequest {
            format: MediaFormat::Mp3,
            video_height: None,
            audio_bitrate: Some(192),
            ..mp4_best_req
        };
        let mp3_args = build_download_args(&mp3_req, None, None).unwrap();
        let mp3_f_idx = mp3_args.iter().position(|a| a == "-f").unwrap();
        assert_eq!(mp3_args[mp3_f_idx + 1], "bestaudio[protocol^=m3u8]/bestaudio/best");

        // Non-YouTube platforms with cookies must not force YouTube m3u8 selector
        let fb_req = DownloadRequest {
            url: "https://www.facebook.com/watch/?v=123".to_string(),
            platform: Platform::Facebook,
            ..mp4_height_req
        };
        let fb_args = build_download_args(&fb_req, None, None).unwrap();
        let fb_f_idx = fb_args.iter().position(|a| a == "-f").unwrap();
        assert!(!fb_args[fb_f_idx + 1].contains("protocol^=m3u8"));
    }

    #[test]
    fn prepare_cookie_source_copies_readonly_file_to_writable_temp_and_cleans_up_on_drop() {
        let src = std::env::temp_dir()
            .join(format!("mediafetch-src-cookies-{}.txt", Uuid::new_v4()));
        let sample_content = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tabc\n";
        std::fs::write(&src, sample_content).unwrap();

        let mut src_perms = std::fs::metadata(&src).unwrap().permissions();
        src_perms.set_readonly(true);
        std::fs::set_permissions(&src, src_perms).unwrap();

        let source = CookieSource::File {
            path: src.to_string_lossy().to_string(),
        };

        let tmp_path = {
            let (effective, guard) = prepare_cookie_source(Some(&source)).unwrap();
            assert!(guard.is_some());
            let tmp_str = match effective {
                Some(CookieSource::File { path }) => path,
                other => panic!("expected CookieSource::File, got {:?}", other),
            };
            let tmp_path = PathBuf::from(&tmp_str);
            assert_ne!(tmp_path, src);
            assert!(tmp_path.is_file());
            assert_eq!(std::fs::read_to_string(&tmp_path).unwrap(), sample_content);
            assert!(!std::fs::metadata(&tmp_path).unwrap().permissions().readonly());
            tmp_path
        };

        assert!(!tmp_path.exists());

        let mut cleanup_perms = std::fs::metadata(&src).unwrap().permissions();
        cleanup_perms.set_readonly(false);
        let _ = std::fs::set_permissions(&src, cleanup_perms);
        let _ = std::fs::remove_file(&src);
    }

    #[test]
    fn prepare_cookie_source_passes_through_non_file_sources() {
        let (none_res, none_guard) = prepare_cookie_source(None).unwrap();
        assert!(none_res.is_none());
        assert!(none_guard.is_none());

        let browser = CookieSource::Browser {
            browser: "firefox".to_string(),
        };
        let (browser_res, browser_guard) = prepare_cookie_source(Some(&browser)).unwrap();
        assert_eq!(browser_res, Some(browser));
        assert!(browser_guard.is_none());

        let empty_file = CookieSource::File {
            path: "   ".to_string(),
        };
        let (empty_res, empty_guard) = prepare_cookie_source(Some(&empty_file)).unwrap();
        assert_eq!(empty_res, Some(empty_file));
        assert!(empty_guard.is_none());
    }
}
