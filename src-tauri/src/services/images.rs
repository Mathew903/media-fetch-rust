use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use tokio::process::Command as TokioCommand;
use url::Url;

use crate::domain::media::{
    CookieSource, DownloadProgressEvent, DownloadRequest, MediaInfo, Platform,
};
use crate::services::binaries::{apply_no_window_tokio, resolve_ffmpeg};

const DESKTOP_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CRAWLER_USER_AGENT: &str =
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

fn decode_html_and_json_escapes(raw: &str) -> String {
    let mut s = raw.to_string();
    // JSON unicode escapes commonly found in Facebook/Instagram HTML payloads
    let json_replacements = [
        ("\\u0026", "&"),
        ("\\u002F", "/"),
        ("\\u002f", "/"),
        ("\\u003D", "="),
        ("\\u003d", "="),
        ("\\u003F", "?"),
        ("\\u003f", "?"),
        ("\\u0025", "%"),
        ("\\/", "/"),
    ];
    for (from, to) in json_replacements {
        if s.contains(from) {
            s = s.replace(from, to);
        }
    }

    // HTML entity decoding
    let html_replacements = [
        ("&amp;", "&"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&apos;", "'"),
        ("&#x27;", "'"),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&#x2F;", "/"),
        ("&#x2f;", "/"),
        ("&#x3D;", "="),
        ("&#x3d;", "="),
        ("&#064;", "@"),
        ("&#64;", "@"),
        ("&#x2022;", "•"),
        ("&bull;", "•"),
        ("&nbsp;", " "),
    ];
    for (from, to) in html_replacements {
        if s.contains(from) {
            s = s.replace(from, to);
        }
    }

    s.trim().to_string()
}

/// Extracts an attribute value (single or double quoted) from an HTML tag snippet.
fn extract_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let needle = attr_name.to_ascii_lowercase();
    let mut search_from = 0;

    while let Some(pos) = lower[search_from..].find(&needle) {
        let abs_pos = search_from + pos;
        // Ensure attribute name is preceded by whitespace
        let boundary_ok = abs_pos == 0 || bytes[abs_pos - 1].is_ascii_whitespace();
        let after_name = abs_pos + needle.len();
        search_from = after_name;
        if !boundary_ok {
            continue;
        }

        let rest = &tag[after_name..];
        let trimmed = rest.trim_start();
        let Some(after_eq) = trimmed.strip_prefix('=') else {
            continue;
        };
        let after_eq = after_eq.trim_start();
        let mut chars = after_eq.chars();
        let Some(quote) = chars.next() else {
            continue;
        };
        if quote != '"' && quote != '\'' {
            continue;
        }
        let value_rest = &after_eq[quote.len_utf8()..];
        if let Some(end_idx) = value_rest.find(quote) {
            return Some(value_rest[..end_idx].to_string());
        }
    }

    None
}

/// Scans `<meta ...>` tags in HTML and returns the `content` attribute matching a `property` or `name`.
fn find_meta_content(html: &str, keys: &[&str]) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut offset = 0;

    while let Some(rel_start) = lower[offset..].find("<meta") {
        let start = offset + rel_start;
        let Some(rel_end) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + rel_end];
        offset = start + rel_end + 1;

        let prop = extract_attr(tag, "property").or_else(|| extract_attr(tag, "name"));
        let Some(prop_val) = prop else {
            continue;
        };

        if keys.iter().any(|k| prop_val.eq_ignore_ascii_case(k)) {
            if let Some(content) = extract_attr(tag, "content") {
                let decoded = decode_html_and_json_escapes(&content);
                if !decoded.is_empty() {
                    return Some(decoded);
                }
            }
        }
    }

    None
}

/// Extracts `"display_url":"https://..."` from embedded JSON payloads (Instagram/Facebook).
fn find_json_string_field(html: &str, field_name: &str) -> Option<String> {
    let pattern = format!("\"{}\"", field_name);
    let mut offset = 0;

    while let Some(rel_pos) = html[offset..].find(&pattern) {
        let after_key = offset + rel_pos + pattern.len();
        offset = after_key;

        let rest = html[after_key..].trim_start();
        let Some(after_colon) = rest.strip_prefix(':') else {
            continue;
        };
        let after_colon = after_colon.trim_start();
        let Some(after_quote) = after_colon.strip_prefix('"') else {
            continue;
        };

        // Find unescaped closing quote
        let mut escaped = false;
        let mut end_idx = None;
        for (i, ch) in after_quote.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
                continue;
            }
            if ch == '"' {
                end_idx = Some(i);
                break;
            }
        }

        if let Some(end) = end_idx {
            let raw_val = &after_quote[..end];
            let decoded = decode_html_and_json_escapes(raw_val);
            if !decoded.is_empty() {
                return Some(decoded);
            }
        }
    }

    None
}

fn find_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start_tag = lower.find("<title")?;
    let start_content = html[start_tag..].find('>')? + start_tag + 1;
    let end_tag = lower[start_content..].find("</title>")? + start_content;
    let title = decode_html_and_json_escapes(&html[start_content..end_tag]);
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}

fn default_title_for_platform(platform: Platform) -> &'static str {
    match platform {
        Platform::Facebook => "Imagen de Facebook",
        Platform::Instagram => "Imagen de Instagram",
        Platform::Youtube => "Imagen de YouTube",
    }
}

fn default_author_for_platform(platform: Platform) -> &'static str {
    match platform {
        Platform::Facebook => "Facebook",
        Platform::Instagram => "Instagram",
        Platform::Youtube => "YouTube",
    }
}

fn infer_author(html: &str, title: &str, platform: Platform) -> String {
    if let Some(author) = find_meta_content(html, &["author", "twitter:creator"]) {
        if !author.is_empty() {
            return author;
        }
    }

    if let Some(username) = find_json_string_field(html, "username") {
        if !username.is_empty() && !username.contains(' ') && username.len() <= 60 {
            return format!("@{}", username.trim_start_matches('@'));
        }
    }

    // Instagram og:title often looks like: "Name (@handle) • Instagram photo" or "user on Instagram: ..."
    if let Some(at_pos) = title.find('@') {
        let rest = &title[at_pos..];
        let handle: String = rest
            .chars()
            .take_while(|c| c.is_alphanumeric() || *c == '@' || *c == '.' || *c == '_')
            .collect();
        if handle.len() > 1 {
            return handle;
        }
    }

    if let Some(idx) = title.find(" on Instagram:") {
        let candidate = title[..idx].trim();
        if !candidate.is_empty() {
            return candidate.to_string();
        }
    }

    default_author_for_platform(platform).to_string()
}

fn is_non_post_image_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("/t1.30497-1/")
        || lower.contains("s50x50")
        || lower.contains("p50x50")
        || lower.contains("c0.0.50")
        || lower.contains("emoji.php")
        || lower.contains("/rsrc.php")
        || lower.contains("static.xx.fbcdn.net")
}

fn has_image_extension(url: &str) -> bool {
    let path_part = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    path_part.ends_with(".jpg")
        || path_part.ends_with(".jpeg")
        || path_part.ends_with(".png")
        || path_part.ends_with(".webp")
}

fn score_scontent_candidate(url: &str) -> i32 {
    let lower = url.to_ascii_lowercase();
    let mut score = 0;

    if lower.contains("/t39.") || lower.contains("/t51.") || lower.contains("/t45.") {
        score += 30;
    }
    if lower.contains("dst-jpg") {
        score += 20;
    }
    if lower.contains("2048") {
        score += 25;
    } else if lower.contains("1440") {
        score += 22;
    } else if lower.contains("1280") {
        score += 20;
    } else if lower.contains("1080") {
        score += 18;
    } else if lower.contains("960") {
        score += 15;
    } else if lower.contains("720") {
        score += 12;
    }

    let small_markers = [
        "s32x32", "p32x32", "s40x40", "p40x40", "s60x60", "p60x60", "s75x75", "p75x75",
        "s100x100", "p100x100", "s160x160", "p160x160", "s200x200", "p200x200",
    ];
    if small_markers.iter().any(|m| lower.contains(m)) {
        score -= 50;
    }

    if lower.contains("safe_image.php") {
        score -= 20;
    }

    score
}

/// Scans HTML for Facebook/Instagram `https://scontent...` image URLs, filtering out
/// default silhouette avatars/icons and preferring full-size photo URLs.
fn find_facebook_scontent_image_url(html: &str) -> Option<String> {
    let normalized = decode_html_and_json_escapes(html);
    let needle = "https://scontent";
    let mut offset = 0;
    let mut best: Option<(i32, String)> = None;

    while let Some(rel_pos) = normalized[offset..].find(needle) {
        let start = offset + rel_pos;
        let rest = &normalized[start..];
        let end = rest
            .find(|c: char| {
                c.is_whitespace()
                    || matches!(c, '"' | '\'' | '<' | '>' | '\\' | ')' | ']' | '}')
            })
            .unwrap_or(rest.len());

        let candidate = &rest[..end];
        offset = start + end.max(needle.len());

        if !has_image_extension(candidate) || is_non_post_image_url(candidate) {
            continue;
        }

        let score = score_scontent_candidate(candidate);
        match &best {
            Some((best_score, _)) if score <= *best_score => {}
            _ => best = Some((score, candidate.to_string())),
        }
    }

    best.map(|(_, url)| url)
}

/// Pure HTML/meta parser for Facebook & Instagram image posts.
///
/// Extracts `og:image` / `twitter:image` / `"display_url"` / Facebook `scontent` fallback,
/// `og:title`, and author metadata.
pub fn extract_image_metadata_from_html(
    html: &str,
    platform: Platform,
    url: &str,
) -> Result<MediaInfo, String> {
    let image_url = find_meta_content(html, &["og:image", "twitter:image", "og:image:secure_url"])
        .filter(|u| (u.starts_with("http://") || u.starts_with("https://")) && !is_non_post_image_url(u))
        .or_else(|| {
            find_json_string_field(html, "display_url")
                .filter(|u| (u.starts_with("http://") || u.starts_with("https://")) && !is_non_post_image_url(u))
        })
        .or_else(|| {
            if platform == Platform::Facebook {
                find_facebook_scontent_image_url(html)
            } else {
                None
            }
        })
        .ok_or_else(|| {
            "No image URL could be extracted from the page metadata (post may be private or require login)."
                .to_string()
        })?;

    let raw_title = find_meta_content(html, &["og:title", "twitter:title"])
        .or_else(|| find_html_title(html))
        .unwrap_or_default();

    let title = if raw_title.is_empty()
        || raw_title.eq_ignore_ascii_case("instagram")
        || raw_title.eq_ignore_ascii_case("facebook")
        || raw_title.eq_ignore_ascii_case("log in or sign up to view")
    {
        default_title_for_platform(platform).to_string()
    } else {
        raw_title
    };

    let uploader = infer_author(html, &title, platform);

    let id = Url::parse(url)
        .ok()
        .and_then(|u| {
            u.path_segments()
                .and_then(|segs| segs.filter(|s| !s.is_empty()).last().map(String::from))
        })
        .unwrap_or_else(|| "image".to_string());

    Ok(MediaInfo {
        id,
        title,
        uploader,
        duration_seconds: None,
        thumbnail_url: Some(image_url.clone()),
        platform,
        webpage_url: url.trim().to_string(),
        video_qualities: Vec::new(),
        media_kind: "image".to_string(),
        image_url: Some(image_url),
    })
}

/// Parses a Netscape `cookies.txt` payload and builds a `Cookie` header value for `host`.
pub fn parse_netscape_cookies_for_host(contents: &str, host: &str) -> Option<String> {
    let target_host = host.trim().to_ascii_lowercase();
    if target_host.is_empty() {
        return None;
    }

    let mut pairs = Vec::new();
    for raw_line in contents.lines() {
        let mut line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(stripped) = line.strip_prefix("#HttpOnly_") {
            line = stripped;
        } else if line.starts_with('#') {
            continue;
        }

        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 7 {
            continue;
        }

        let cookie_domain = cols[0].trim().trim_start_matches('.').to_ascii_lowercase();
        let name = cols[5].trim();
        let value = cols[6].trim();

        if cookie_domain.is_empty() || name.is_empty() {
            continue;
        }

        let matches = target_host == cookie_domain
            || target_host.ends_with(&format!(".{}", cookie_domain));

        if matches {
            pairs.push(format!("{}={}", name, value));
        }
    }

    if pairs.is_empty() {
        None
    } else {
        Some(pairs.join("; "))
    }
}

/// Loads matching cookies from a Netscape `cookies.txt` file for the given `host`.
pub fn load_cookie_header_for_host(path: &Path, host: &str) -> Option<String> {
    let contents = std::fs::read_to_string(path).ok()?;
    parse_netscape_cookies_for_host(&contents, host)
}

fn cookie_header_from_source(cookies: Option<&CookieSource>, target_url: &str) -> Option<String> {
    let Some(CookieSource::File { path }) = cookies else {
        return None;
    };
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let host = Url::parse(target_url).ok()?.host_str()?.to_string();
    load_cookie_header_for_host(Path::new(trimmed), &host)
}

pub fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut last_was_space = false;

    for ch in raw.chars() {
        let invalid = matches!(
            ch,
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'..='\x1f'
        );
        if invalid {
            if !last_was_space {
                cleaned.push(' ');
                last_was_space = true;
            }
        } else if ch.is_whitespace() {
            if !last_was_space {
                cleaned.push(' ');
                last_was_space = true;
            }
        } else {
            cleaned.push(ch);
            last_was_space = false;
        }
    }

    let trimmed = cleaned.trim().trim_matches('.').trim();
    let truncated: String = trimmed.chars().take(100).collect();
    let final_name = truncated.trim().trim_matches('.').trim();

    if final_name.is_empty() {
        fallback.to_string()
    } else {
        final_name.to_string()
    }
}

pub fn is_png_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n"
}

pub fn is_jpeg_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF
}

fn detect_source_extension(bytes: &[u8], content_type: Option<&str>) -> &'static str {
    if is_png_bytes(bytes) {
        return "png";
    }
    if is_jpeg_bytes(bytes) {
        return "jpg";
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "webp";
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return "gif";
    }
    if let Some(ct) = content_type {
        let lower = ct.to_ascii_lowercase();
        if lower.contains("png") {
            return "png";
        }
        if lower.contains("webp") {
            return "webp";
        }
        if lower.contains("gif") {
            return "gif";
        }
    }
    "jpg"
}

fn format_speed(bytes_per_sec: f64) -> String {
    if bytes_per_sec >= 1024.0 * 1024.0 {
        format!("{:.1} MB/s", bytes_per_sec / (1024.0 * 1024.0))
    } else if bytes_per_sec >= 1024.0 {
        format!("{:.0} KB/s", bytes_per_sec / 1024.0)
    } else {
        format!("{:.0} B/s", bytes_per_sec)
    }
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {}", e))
}

/// Extracts the Instagram shortcode from `/p/<shortcode>/...` or `/reel/<shortcode>/...` URLs.
pub fn extract_instagram_shortcode(url: &str) -> Option<String> {
    let parsed = Url::parse(url.trim()).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let is_instagram =
        host == "instagram.com" || host.ends_with(".instagram.com") || host == "instagr.am";
    if !is_instagram {
        return None;
    }

    let segments: Vec<&str> = parsed.path_segments()?.filter(|s| !s.is_empty()).collect();
    for window in segments.windows(2) {
        if matches!(window[0], "p" | "reel") {
            let code = window[1].trim();
            if !code.is_empty() {
                return Some(code.to_string());
            }
        }
    }

    None
}

/// Resolves the full uncropped high-resolution image URL for an Instagram post by following
/// `https://www.instagram.com/p/{shortcode}/media/?size=l` to its redirected CDN URL.
async fn resolve_instagram_full_image_url(
    client: &reqwest::Client,
    post_url: &str,
    cookie_header: Option<&str>,
) -> Option<String> {
    let shortcode = extract_instagram_shortcode(post_url)?;
    let media_url = format!("https://www.instagram.com/p/{}/media/?size=l", shortcode);

    let mut req = client
        .get(&media_url)
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header("Accept", "image/*,*/*;q=0.8");

    if let Some(cookie) = cookie_header {
        req = req.header(COOKIE, cookie);
    }

    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let is_image = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.trim().to_ascii_lowercase().starts_with("image/"))
        .unwrap_or(false);

    if !is_image {
        return None;
    }

    Some(resp.url().to_string())
}

/// Fetches a Facebook or Instagram post page and extracts image metadata.
pub async fn fetch_image_post_info(
    url: &str,
    platform: Platform,
    cookies: Option<&CookieSource>,
) -> Result<MediaInfo, String> {
    let client = build_http_client()?;
    let trimmed_url = url.trim();

    // Instagram serves an empty JS-only SPA shell to desktop Chrome UA, but returns
    // full og:image and og:title metadata to the Facebook external crawler UA.
    // However, og:image is often a cropped 640x640 square, so we also resolve the
    // full uncropped image via `/p/{shortcode}/media/?size=l`.
    if platform == Platform::Instagram {
        let ig_cookie_header = cookie_header_from_source(cookies, trimmed_url);

        let crawler_fut = async {
            let resp = client
                .get(trimmed_url)
                .header(USER_AGENT, CRAWLER_USER_AGENT)
                .header(
                    "Accept",
                    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                )
                .header("Accept-Language", "en-US,en;q=0.9")
                .send()
                .await
                .ok()?;

            if !resp.status().is_success() {
                return None;
            }
            let html = resp.text().await.ok()?;
            extract_image_metadata_from_html(&html, platform, trimmed_url).ok()
        };

        let full_url_fut =
            resolve_instagram_full_image_url(&client, trimmed_url, ig_cookie_header.as_deref());

        let (crawler_info, full_image_url) = tokio::join!(crawler_fut, full_url_fut);

        if let Some(mut info) = crawler_info {
            if let Some(full_url) = full_image_url {
                info.image_url = Some(full_url.clone());
                info.thumbnail_url = Some(full_url);
            }
            return Ok(info);
        }

        if let Some(full_url) = full_image_url {
            let id =
                extract_instagram_shortcode(trimmed_url).unwrap_or_else(|| "image".to_string());
            return Ok(MediaInfo {
                id,
                title: default_title_for_platform(Platform::Instagram).to_string(),
                uploader: default_author_for_platform(Platform::Instagram).to_string(),
                duration_seconds: None,
                thumbnail_url: Some(full_url.clone()),
                platform: Platform::Instagram,
                webpage_url: trimmed_url.to_string(),
                video_qualities: Vec::new(),
                media_kind: "image".to_string(),
                image_url: Some(full_url),
            });
        }
    }

    let mut req_builder = client
        .get(trimmed_url)
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header("Accept-Language", "en-US,en;q=0.9,es;q=0.8")
        .header("Sec-Fetch-Mode", "navigate")
        .header("Sec-Fetch-Dest", "document")
        .header("Sec-Fetch-Site", "none");

    if let Some(cookie_header) = cookie_header_from_source(cookies, trimmed_url) {
        req_builder = req_builder.header(COOKIE, cookie_header);
    }

    let response = req_builder
        .send()
        .await
        .map_err(|e| format!("Failed to fetch post page: {}", e))?;

    if !response.status().is_success() {
        return Err(format!(
            "Failed to load page (HTTP {}). The post may be private or require login.",
            response.status().as_u16()
        ));
    }

    let html = response
        .text()
        .await
        .map_err(|e| format!("Failed to read page HTML: {}", e))?;

    extract_image_metadata_from_html(&html, platform, trimmed_url)
}

/// Converts an image file to PNG (or JPG) using the bundled FFmpeg binary with `CREATE_NO_WINDOW`.
pub async fn convert_image_with_ffmpeg(
    input_path: &Path,
    output_path: &Path,
    target_format: &str,
) -> Result<(), String> {
    let ffmpeg_path = resolve_ffmpeg().ok_or_else(|| {
        "FFmpeg binary not found. Cannot convert image format.".to_string()
    })?;

    let mut cmd = TokioCommand::new(&ffmpeg_path);
    cmd.arg("-y")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(input_path);

    if target_format.eq_ignore_ascii_case("jpg") {
        cmd.arg("-q:v").arg("2");
    }

    cmd.arg(output_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_no_window_tokio(&mut cmd);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to execute FFmpeg for image conversion: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "FFmpeg failed to convert image.".to_string()
        } else {
            format!("FFmpeg image conversion failed: {}", stderr)
        });
    }

    Ok(())
}

/// Downloads an image with streaming chunk progress, optionally converting to PNG/JPG via FFmpeg.
pub async fn download_image(
    app: AppHandle,
    download_id: String,
    req: DownloadRequest,
    cancelled_ids: Arc<Mutex<HashSet<String>>>,
) {
    let is_cancelled = || -> bool {
        cancelled_ids
            .lock()
            .map(|set| set.contains(&download_id))
            .unwrap_or(false)
    };

    let emit_error = |msg: String| {
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                download_id: download_id.clone(),
                status: "error".to_string(),
                percent: 0.0,
                speed: None,
                eta: None,
                file_path: None,
                error: Some(msg),
            },
        );
    };

    let emit_cancelled = || {
        if let Ok(mut set) = cancelled_ids.lock() {
            set.remove(&download_id);
        }
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                download_id: download_id.clone(),
                status: "cancelled".to_string(),
                percent: 0.0,
                speed: None,
                eta: None,
                file_path: None,
                error: None,
            },
        );
    };

    let mut resolved_title = req.title.clone().unwrap_or_default();
    let image_url = match req
        .image_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(direct) => direct.to_string(),
        None => match fetch_image_post_info(&req.url, req.platform, req.cookies.as_ref()).await {
            Ok(info) => {
                if resolved_title.trim().is_empty() {
                    resolved_title = info.title;
                }
                match info.image_url {
                    Some(u) => u,
                    None => {
                        emit_error("No image URL was found for this post.".to_string());
                        return;
                    }
                }
            }
            Err(e) => {
                emit_error(e);
                return;
            }
        },
    };

    if is_cancelled() {
        emit_cancelled();
        return;
    }

    let client = match build_http_client() {
        Ok(c) => c,
        Err(e) => {
            emit_error(e);
            return;
        }
    };

    let mut req_builder = client
        .get(&image_url)
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header(REFERER, req.url.trim());

    if let Some(cookie_header) = cookie_header_from_source(req.cookies.as_ref(), &image_url) {
        req_builder = req_builder.header(COOKIE, cookie_header);
    }

    let mut response = match req_builder.send().await {
        Ok(resp) => resp,
        Err(e) => {
            emit_error(format!("Failed to download image: {}", e));
            return;
        }
    };

    if !response.status().is_success() {
        emit_error(format!(
            "Failed to download image (HTTP {}).",
            response.status().as_u16()
        ));
        return;
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    let total_bytes = response.content_length();

    let mut data: Vec<u8> = match total_bytes {
        Some(len) if len <= 50 * 1024 * 1024 => Vec::with_capacity(len as usize),
        _ => Vec::new(),
    };

    let started = Instant::now();
    let mut downloaded: u64 = 0;

    loop {
        if is_cancelled() {
            emit_cancelled();
            return;
        }

        match response.chunk().await {
            Ok(Some(chunk)) => {
                data.extend_from_slice(&chunk);
                downloaded += chunk.len() as u64;

                let elapsed = started.elapsed().as_secs_f64().max(0.001);
                let speed_bps = downloaded as f64 / elapsed;
                let (percent, eta) = match total_bytes {
                    Some(total) if total > 0 => {
                        let pct = ((downloaded as f64 / total as f64) * 100.0).clamp(0.0, 99.0);
                        let remaining = total.saturating_sub(downloaded) as f64;
                        let eta_secs = if speed_bps > 0.0 {
                            (remaining / speed_bps).round() as u64
                        } else {
                            0
                        };
                        (pct, Some(format!("{:02}:{:02}", eta_secs / 60, eta_secs % 60)))
                    }
                    _ => (50.0, None),
                };

                let _ = app.emit(
                    "download-progress",
                    DownloadProgressEvent {
                        download_id: download_id.clone(),
                        status: "downloading".to_string(),
                        percent,
                        speed: Some(format_speed(speed_bps)),
                        eta,
                        file_path: None,
                        error: None,
                    },
                );
            }
            Ok(None) => break,
            Err(e) => {
                emit_error(format!("Error reading image stream: {}", e));
                return;
            }
        }
    }

    if data.is_empty() {
        emit_error("Downloaded image was empty.".to_string());
        return;
    }

    let requested_ext = match req
        .image_format
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "png",
        _ => "jpg",
    };

    let safe_title = sanitize_filename(&resolved_title, default_title_for_platform(req.platform));
    let output_dir = PathBuf::from(req.output_dir.trim());
    let final_path = output_dir.join(format!("{}.{}", safe_title, requested_ext));

    let needs_png_convert = requested_ext == "png" && !is_png_bytes(&data);
    let needs_jpg_convert = requested_ext == "jpg" && !is_jpeg_bytes(&data);

    if needs_png_convert || needs_jpg_convert {
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                download_id: download_id.clone(),
                status: "processing".to_string(),
                percent: 100.0,
                speed: None,
                eta: None,
                file_path: None,
                error: None,
            },
        );

        let src_ext = detect_source_extension(&data, content_type.as_deref());
        let temp_path = output_dir.join(format!(".mediafetch_tmp_{}.{}", download_id, src_ext));

        let write_result = async {
            let mut f = tokio::fs::File::create(&temp_path)
                .await
                .map_err(|e| format!("Failed to create temporary image file: {}", e))?;
            f.write_all(&data)
                .await
                .map_err(|e| format!("Failed to write temporary image file: {}", e))?;
            f.flush()
                .await
                .map_err(|e| format!("Failed to flush temporary image file: {}", e))?;
            Ok::<(), String>(())
        }
        .await;

        if let Err(e) = write_result {
            let _ = tokio::fs::remove_file(&temp_path).await;
            emit_error(e);
            return;
        }

        let convert_result = convert_image_with_ffmpeg(&temp_path, &final_path, requested_ext).await;
        let _ = tokio::fs::remove_file(&temp_path).await;

        if let Err(e) = convert_result {
            emit_error(e);
            return;
        }
    } else {
        let write_result = async {
            let mut f = tokio::fs::File::create(&final_path)
                .await
                .map_err(|e| format!("Failed to create output image file: {}", e))?;
            f.write_all(&data)
                .await
                .map_err(|e| format!("Failed to write output image file: {}", e))?;
            f.flush()
                .await
                .map_err(|e| format!("Failed to flush output image file: {}", e))?;
            Ok::<(), String>(())
        }
        .await;

        if let Err(e) = write_result {
            emit_error(e);
            return;
        }
    }

    if let Ok(mut set) = cancelled_ids.lock() {
        set.remove(&download_id);
    }

    let _ = app.emit(
        "download-progress",
        DownloadProgressEvent {
            download_id,
            status: "completed".to_string(),
            percent: 100.0,
            speed: None,
            eta: None,
            file_path: Some(final_path.to_string_lossy().to_string()),
            error: None,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_instagram_shortcode_from_post_and_reel_urls() {
        assert_eq!(
            extract_instagram_shortcode("https://www.instagram.com/p/DhVxIWXRvCK/"),
            Some("DhVxIWXRvCK".to_string())
        );
        assert_eq!(
            extract_instagram_shortcode("https://www.instagram.com/p/DhDqoxokRqq/?img_index=1"),
            Some("DhDqoxokRqq".to_string())
        );
        assert_eq!(
            extract_instagram_shortcode("https://www.instagram.com/reel/ABC123_xyz/"),
            Some("ABC123_xyz".to_string())
        );
        assert_eq!(
            extract_instagram_shortcode("https://instagram.com/p/NoTrailingSlash"),
            Some("NoTrailingSlash".to_string())
        );
        assert_eq!(
            extract_instagram_shortcode("https://www.facebook.com/p/DhVxIWXRvCK/"),
            None
        );
        assert_eq!(
            extract_instagram_shortcode("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            None
        );
        assert_eq!(
            extract_instagram_shortcode("https://www.instagram.com/explore/"),
            None
        );
    }

    #[test]
    fn extracts_instagram_og_image_and_unescapes_html_entities() {
        let html = r#"
            <html>
              <head>
                <meta property="og:title" content="Estudio Luz (@estudio.luz) • Instagram photo" />
                <meta property="og:image" content="https://scontent.cdninstagram.com/v/t51.2885-15/photo.jpg?stp=dst-jpg&amp;oe=6789ABCD" />
              </head>
            </html>
        "#;

        let info = extract_image_metadata_from_html(
            html,
            Platform::Instagram,
            "https://www.instagram.com/p/DC8xExample/",
        )
        .unwrap();

        assert_eq!(info.media_kind, "image");
        assert_eq!(info.platform, Platform::Instagram);
        assert_eq!(
            info.image_url.as_deref(),
            Some("https://scontent.cdninstagram.com/v/t51.2885-15/photo.jpg?stp=dst-jpg&oe=6789ABCD")
        );
        assert_eq!(info.thumbnail_url, info.image_url);
        assert_eq!(info.title, "Estudio Luz (@estudio.luz) • Instagram photo");
        assert_eq!(info.uploader, "@estudio.luz");
        assert!(info.video_qualities.is_empty());
    }

    #[test]
    fn extracts_facebook_display_url_with_json_escapes_and_fallback_title() {
        let html = r#"
            <html>
              <head><title>Facebook</title></head>
              <body>
                <script>{"display_url":"https:\/\/scontent.xx.fbcdn.net\/v\/img.jpg?a=1\u0026b=2"}</script>
              </body>
            </html>
        "#;

        let info = extract_image_metadata_from_html(
            html,
            Platform::Facebook,
            "https://www.facebook.com/photo/?fbid=12345",
        )
        .unwrap();

        assert_eq!(info.media_kind, "image");
        assert_eq!(
            info.image_url.as_deref(),
            Some("https://scontent.xx.fbcdn.net/v/img.jpg?a=1&b=2")
        );
        assert_eq!(info.title, "Imagen de Facebook");
        assert_eq!(info.uploader, "Facebook");
    }

    #[test]
    fn extracts_twitter_image_with_content_before_name() {
        let html = r#"
            <html>
              <head>
                <meta content="https://cdn.example.com/pic.jpg?x=1&amp;y=2" name="twitter:image" />
                <meta content="Afiche del evento" name="twitter:title" />
              </head>
            </html>
        "#;

        let info = extract_image_metadata_from_html(
            html,
            Platform::Facebook,
            "https://www.facebook.com/photo/?fbid=999",
        )
        .unwrap();

        assert_eq!(
            info.image_url.as_deref(),
            Some("https://cdn.example.com/pic.jpg?x=1&y=2")
        );
        assert_eq!(info.title, "Afiche del evento");
    }

    #[test]
    fn returns_error_when_html_has_no_image_metadata() {
        let html = "<html><head><title>Login</title></head><body>No image here</body></html>";
        let err = extract_image_metadata_from_html(
            html,
            Platform::Instagram,
            "https://www.instagram.com/p/private/",
        )
        .unwrap_err();
        assert!(err.contains("No image URL"));
    }

    #[test]
    fn extracts_facebook_scontent_photo_and_skips_avatars_and_small_thumbnails() {
        let html = r#"
            <html>
              <head><title>Foto publicada en Facebook</title></head>
              <body>
                <script>
                  var avatar = "https:\/\/scontent.feze1-1.fna.fbcdn.net\/v\/t1.30497-1\/453178253_471506465671661_2781666950760530985_n.png?stp=dst-png_s50x50&amp;oe=6789ABCD";
                  var thumb = "https:\/\/scontent.feze1-1.fna.fbcdn.net\/v\/t39.30808-6\/small.jpg?stp=dst-jpg_p100x100&amp;oe=6789ABCD";
                  var fullPhoto = "https:\/\/scontent.feze1-1.fna.fbcdn.net\/v\/t39.30808-6\/480123456_122227938254361425_n.jpg?stp=dst-jpg_s1080x1080&amp;ccb=1-7&amp;oe=6789ABCD";
                </script>
              </body>
            </html>
        "#;

        let info = extract_image_metadata_from_html(
            html,
            Platform::Facebook,
            "https://www.facebook.com/photo/?fbid=122227938254361425",
        )
        .unwrap();

        assert_eq!(info.media_kind, "image");
        assert_eq!(info.platform, Platform::Facebook);
        assert_eq!(
            info.image_url.as_deref(),
            Some("https://scontent.feze1-1.fna.fbcdn.net/v/t39.30808-6/480123456_122227938254361425_n.jpg?stp=dst-jpg_s1080x1080&ccb=1-7&oe=6789ABCD")
        );
        assert_eq!(info.title, "Foto publicada en Facebook");
    }

    #[test]
    fn skips_facebook_default_silhouette_avatar_when_only_avatar_present() {
        let html = r#"
            <html>
              <head><title>Facebook</title></head>
              <body>
                <img src="https://scontent.feze1-1.fna.fbcdn.net/v/t1.30497-1/default_avatar.png?stp=dst-png_s50x50" />
                <img src="https://static.xx.fbcdn.net/rsrc.php/v3/y1/r/icon.png" />
              </body>
            </html>
        "#;

        let err = extract_image_metadata_from_html(
            html,
            Platform::Facebook,
            "https://www.facebook.com/photo/?fbid=999",
        )
        .unwrap_err();
        assert!(err.contains("No image URL"));
    }

    #[test]
    fn extracts_instagram_crawler_og_image_with_html_entities_and_caption() {
        let html = r#"
            <html>
              <head>
                <meta property="og:title" content="Creador (@creador_ok) on Instagram: &quot;Hermosa foto&quot;" />
                <meta property="og:image" content="https://scontent.cdninstagram.com/v/t51.29350-15/484000000_n.jpg?stp=dst-jpg_e35_s1080x1080&amp;_nc_cat=101&amp;oe=6789ABCD" />
              </head>
            </html>
        "#;

        let info = extract_image_metadata_from_html(
            html,
            Platform::Instagram,
            "https://www.instagram.com/p/DhDqoxokRqq/?img_index=1",
        )
        .unwrap();

        assert_eq!(info.media_kind, "image");
        assert_eq!(info.platform, Platform::Instagram);
        assert_eq!(
            info.image_url.as_deref(),
            Some("https://scontent.cdninstagram.com/v/t51.29350-15/484000000_n.jpg?stp=dst-jpg_e35_s1080x1080&_nc_cat=101&oe=6789ABCD")
        );
        assert_eq!(info.uploader, "@creador_ok");
    }

    #[test]
    fn parses_netscape_cookies_for_matching_host_and_httponly() {
        let netscape = "\
# Netscape HTTP Cookie File
.instagram.com\tTRUE\t/\tTRUE\t1999999999\tsessionid\tabc123
#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t1999999999\tcsrftoken\txyz789
.facebook.com\tTRUE\t/\tTRUE\t1999999999\tc_user\t99999
";

        let ig_header =
            parse_netscape_cookies_for_host(netscape, "www.instagram.com").unwrap();
        assert_eq!(ig_header, "sessionid=abc123; csrftoken=xyz789");

        let fb_header = parse_netscape_cookies_for_host(netscape, "m.facebook.com").unwrap();
        assert_eq!(fb_header, "c_user=99999");

        assert!(parse_netscape_cookies_for_host(netscape, "youtube.com").is_none());
    }

    #[test]
    fn loads_cookie_header_from_file() {
        let temp_path = std::env::temp_dir().join(format!(
            "mediafetch_cookies_test_{}.txt",
            uuid::Uuid::new_v4()
        ));
        std::fs::write(
            &temp_path,
            ".facebook.com\tTRUE\t/\tTRUE\t1999999999\txs\ttoken42\n",
        )
        .unwrap();

        let header = load_cookie_header_for_host(&temp_path, "www.facebook.com");
        let _ = std::fs::remove_file(&temp_path);

        assert_eq!(header.as_deref(), Some("xs=token42"));
    }

    #[test]
    fn sanitizes_windows_unsafe_filenames() {
        assert_eq!(
            sanitize_filename("Foto: noche / Buenos Aires?", "fallback"),
            "Foto noche Buenos Aires"
        );
        assert_eq!(sanitize_filename("   ...  ", "Imagen de Instagram"), "Imagen de Instagram");
    }

    #[tokio::test]
    async fn converts_real_jpg_to_png_with_bundled_ffmpeg() {
        let Some(ffmpeg_path) = resolve_ffmpeg() else {
            panic!("Bundled ffmpeg binary must be available for JPG->PNG conversion test");
        };

        let temp_dir = std::env::temp_dir().join(format!(
            "mediafetch_img_test_{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();

        let jpg_path = temp_dir.join("sample.jpg");
        let png_path = temp_dir.join("sample.png");

        // Generate a real 16x16 JPEG using bundled ffmpeg lavfi color source
        let mut gen_cmd = TokioCommand::new(&ffmpeg_path);
        gen_cmd
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=16x16:d=0.1",
                "-frames:v",
                "1",
            ])
            .arg(&jpg_path);
        apply_no_window_tokio(&mut gen_cmd);
        let gen_out = gen_cmd.output().await.expect("ffmpeg should generate sample jpg");
        assert!(gen_out.status.success(), "sample jpg generation failed");

        let jpg_bytes = std::fs::read(&jpg_path).unwrap();
        assert!(is_jpeg_bytes(&jpg_bytes), "generated sample should be valid JPEG");

        convert_image_with_ffmpeg(&jpg_path, &png_path, "png")
            .await
            .expect("JPG to PNG conversion should succeed");

        let png_bytes = std::fs::read(&png_path).unwrap();
        assert!(is_png_bytes(&png_bytes), "converted file must start with PNG magic header");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
