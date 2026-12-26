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
    Image,
}

fn default_media_kind() -> String {
    "video".to_string()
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
    #[serde(default = "default_media_kind")]
    pub media_kind: String,
    #[serde(default)]
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum CookieSource {
    None,
    Browser { browser: String },
    File { path: String },
}

pub fn validate_browser(browser: &str) -> Result<&str, String> {
    let trimmed = browser.trim();
    match trimmed {
        "firefox" | "chrome" | "edge" | "brave" | "opera" => Ok(trimmed),
        _ => Err(format!(
            "Unsupported browser '{}'. Allowed browsers: firefox, chrome, edge, brave, opera.",
            browser
        )),
    }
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
    #[serde(default)]
    pub cookies: Option<CookieSource>,
    #[serde(default)]
    pub image_format: Option<String>,
    #[serde(default)]
    pub image_url: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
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
        assert_eq!(serde_json::to_string(&MediaFormat::Image).unwrap(), "\"image\"");
    }

    #[test]
    fn validates_allowed_browsers() {
        for browser in ["firefox", "chrome", "edge", "brave", "opera"] {
            assert_eq!(validate_browser(browser).unwrap(), browser);
        }
        assert_eq!(validate_browser("  firefox  ").unwrap(), "firefox");
        assert!(validate_browser("safari").is_err());
        assert!(validate_browser("").is_err());
        assert!(validate_browser("firefox --exec calc").is_err());
    }

    #[test]
    fn cookie_source_serde_roundtrip() {
        let none = CookieSource::None;
        let none_json = serde_json::to_string(&none).unwrap();
        assert_eq!(none_json, r#"{"mode":"none"}"#);
        assert_eq!(serde_json::from_str::<CookieSource>(&none_json).unwrap(), none);

        let browser = CookieSource::Browser {
            browser: "firefox".to_string(),
        };
        let browser_json = serde_json::to_string(&browser).unwrap();
        assert_eq!(browser_json, r#"{"mode":"browser","browser":"firefox"}"#);
        assert_eq!(
            serde_json::from_str::<CookieSource>(&browser_json).unwrap(),
            browser
        );

        let file = CookieSource::File {
            path: "C:\\cookies.txt".to_string(),
        };
        let file_json = serde_json::to_string(&file).unwrap();
        assert_eq!(file_json, r#"{"mode":"file","path":"C:\\cookies.txt"}"#);
        assert_eq!(serde_json::from_str::<CookieSource>(&file_json).unwrap(), file);
    }
}
