use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Platform {
    Youtube,
    Facebook,
    Instagram,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaFormat {
    Mp4,
    Mp3,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoQualityOption {
    pub height: u32,
    pub label: String,
    pub filesize_approx: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub id: String,
    pub title: String,
    pub uploader: String,
    pub duration_seconds: Option<u64>,
    pub thumbnail_url: Option<String>,
    pub platform: Platform,
    pub webpage_url: String,
    pub video_qualities: Vec<VideoQualityOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    pub url: String,
    pub platform: Platform,
    pub format: MediaFormat,
    pub video_height: Option<u32>,
    pub audio_bitrate: Option<u32>,
    pub output_dir: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub download_id: String,
    pub status: String,
    pub percent: f64,
    pub speed: Option<String>,
    pub eta: Option<String>,
    pub file_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyStatus {
    pub ytdlp_found: bool,
    pub ytdlp_version: Option<String>,
    pub ffmpeg_found: bool,
}

/// Detects the supported platform for a given media URL.
///
/// Supports YouTube (`youtube.com`, `youtu.be`, `m.youtube.com`, shorts),
/// Facebook (`facebook.com`, `fb.watch`, `m.facebook.com`), and
/// Instagram (`instagram.com`).
pub fn detect_platform(url: &str) -> Result<Platform, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty.".to_string());
    }

    let parsed = Url::parse(trimmed)
        .map_err(|_| "Invalid URL format. Please enter a full http:// or https:// URL.".to_string())?;

    match parsed.scheme() {
        "http" | "https" => {}
        _ => {
            return Err("Only http:// and https:// URLs are supported.".to_string());
        }
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "URL is missing a valid host.".to_string())?
        .to_ascii_lowercase();

    if host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "youtu.be"
        || host.ends_with(".youtu.be")
    {
        return Ok(Platform::Youtube);
    }

    if host == "facebook.com"
        || host.ends_with(".facebook.com")
        || host == "fb.watch"
        || host.ends_with(".fb.watch")
    {
        return Ok(Platform::Facebook);
    }

    if host == "instagram.com" || host.ends_with(".instagram.com") {
        return Ok(Platform::Instagram);
    }

    Err(format!(
        "Unsupported platform '{}'. Supported platforms: YouTube, Facebook, Instagram.",
        host
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_youtube_variants() {
        assert_eq!(
            detect_platform("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap(),
            Platform::Youtube
        );
        assert_eq!(
            detect_platform("https://youtu.be/dQw4w9WgXcQ").unwrap(),
            Platform::Youtube
        );
        assert_eq!(
            detect_platform("https://m.youtube.com/watch?v=dQw4w9WgXcQ").unwrap(),
            Platform::Youtube
        );
        assert_eq!(
            detect_platform("https://youtube.com/shorts/abc123XYZ").unwrap(),
            Platform::Youtube
        );
        assert_eq!(
            detect_platform("  https://MUSIC.YOUTUBE.COM/watch?v=abc123  ").unwrap(),
            Platform::Youtube
        );
    }

    #[test]
    fn detects_facebook_variants() {
        assert_eq!(
            detect_platform("https://www.facebook.com/watch/?v=123456789").unwrap(),
            Platform::Facebook
        );
        assert_eq!(
            detect_platform("https://fb.watch/abcDEF123/").unwrap(),
            Platform::Facebook
        );
        assert_eq!(
            detect_platform("https://m.facebook.com/story.php?story_fbid=123&id=456").unwrap(),
            Platform::Facebook
        );
    }

    #[test]
    fn detects_instagram_variants() {
        assert_eq!(
            detect_platform("https://www.instagram.com/reel/Cx123456/").unwrap(),
            Platform::Instagram
        );
        assert_eq!(
            detect_platform("https://instagram.com/p/Cx123456/").unwrap(),
            Platform::Instagram
        );
    }

    #[test]
    fn rejects_invalid_or_unsupported_urls() {
        assert!(detect_platform("").is_err());
        assert!(detect_platform("   ").is_err());
        assert!(detect_platform("not a url").is_err());
        assert!(detect_platform("ftp://youtube.com/watch?v=123").is_err());
        assert!(detect_platform("https://vimeo.com/123456").is_err());
        assert!(detect_platform("https://notyoutube.com/watch?v=123").is_err());
    }

    #[test]
    fn serializes_enums_in_camel_case() {
        assert_eq!(serde_json::to_string(&Platform::Youtube).unwrap(), "\"youtube\"");
        assert_eq!(serde_json::to_string(&Platform::Facebook).unwrap(), "\"facebook\"");
        assert_eq!(serde_json::to_string(&Platform::Instagram).unwrap(), "\"instagram\"");
        assert_eq!(serde_json::to_string(&MediaFormat::Mp4).unwrap(), "\"mp4\"");
        assert_eq!(serde_json::to_string(&MediaFormat::Mp3).unwrap(), "\"mp3\"");
    }
}
