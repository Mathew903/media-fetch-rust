#!/usr/bin/env python3
"""Lightweight pure-stdlib MediaFetch web server for casa-server (armv7l)."""

from __future__ import annotations

import contextlib
import html as html_lib
import json
import mimetypes
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections.abc import Iterator
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

PORT = int(os.environ.get("MEDIAFETCH_PORT", "8091"))
HOST = os.environ.get("MEDIAFETCH_HOST", "0.0.0.0")

_DEFAULT_PROD_DIST = Path("/opt/proyectos/mediafetch/dist")
_LOCAL_DIST = Path(__file__).resolve().parent.parent / "dist"
_PROD_MEDIA_RULES_PATH = Path("/opt/proyectos/mediafetch/shared/media-rules.json")
_LOCAL_MEDIA_RULES_PATH = Path(__file__).resolve().parent.parent / "shared" / "media-rules.json"

DEFAULT_MEDIA_RULES: dict[str, Any] = {
    "concurrentFragments": 4,
    "retries": 3,
    "fragmentRetries": 3,
    "extractorRetries": 2,
    "trimFilenames": 120,
    "outputTemplate": "%(title).80s.%(ext)s",
    "mp4SelectorWithHeight": (
        "bestvideo[height<={h}][vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/"
        "bestvideo[height<={h}][vcodec^=avc1]+bestaudio[ext=m4a]/"
        "bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
        "bestvideo[height<={h}]+bestaudio/best[height<={h}]/best"
    ),
    "mp4SelectorBest": (
        "bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/"
        "bestvideo[vcodec^=avc1]+bestaudio[ext=m4a]/"
        "bestvideo[ext=mp4]+bestaudio[ext=m4a]/"
        "bestvideo+bestaudio/best"
    ),
    "mp4SelectorYoutubeCookiesWithHeight": (
        "bestvideo[height<={h}][vcodec^=avc1][protocol^=m3u8]+bestaudio[protocol^=m3u8]/"
        "bestvideo[height<={h}][protocol^=m3u8]+bestaudio[protocol^=m3u8]/"
        "bestvideo[height<={h}][vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/"
        "bestvideo[height<={h}][vcodec^=avc1]+bestaudio[ext=m4a]/"
        "bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
        "bestvideo[height<={h}]+bestaudio/best[height<={h}]/best"
    ),
    "mp4SelectorYoutubeCookiesBest": (
        "bestvideo[vcodec^=avc1][protocol^=m3u8]+bestaudio[protocol^=m3u8]/"
        "bestvideo[protocol^=m3u8]+bestaudio[protocol^=m3u8]/"
        "bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/"
        "bestvideo[vcodec^=avc1]+bestaudio[ext=m4a]/"
        "bestvideo[ext=mp4]+bestaudio[ext=m4a]/"
        "bestvideo+bestaudio/best"
    ),
    "mp3FormatYoutubeCookies": "bestaudio[protocol^=m3u8]/bestaudio/best",
}


def load_media_rules() -> dict[str, Any]:
    rules = dict(DEFAULT_MEDIA_RULES)
    for candidate in (_PROD_MEDIA_RULES_PATH, _LOCAL_MEDIA_RULES_PATH):
        try:
            if candidate.is_file():
                loaded = json.loads(candidate.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    rules.update(loaded)
                return rules
        except (OSError, json.JSONDecodeError):
            continue
    return rules


def resolve_dist_dir() -> Path:
    env_val = os.environ.get("MEDIAFETCH_DIST_DIR", "").strip()
    if env_val:
        return Path(env_val)
    if _DEFAULT_PROD_DIST.is_dir():
        return _DEFAULT_PROD_DIST
    return _LOCAL_DIST


TMP_DIR = Path(os.environ.get("MEDIAFETCH_TMP_DIR", "/var/tmp/mediafetch"))
COOKIES_FILE = Path(
    os.environ.get("MEDIAFETCH_COOKIES_FILE", "/opt/proyectos/mediafetch/cookies.txt")
)
MAX_CONCURRENT = max(1, int(os.environ.get("MEDIAFETCH_MAX_CONCURRENT", "2")))
TTL_SECONDS = max(60, int(os.environ.get("MEDIAFETCH_TTL_SECONDS", "300")))
MIN_FREE_BYTES = 300 * 1024 * 1024  # 300 MiB

PROGRESS_TEMPLATE = (
    "download:PROG|%(progress._percent_str)s|%(progress._speed_str)s"
    "|%(progress._eta_str)s|%(progress.status)s"
)
MEDIAFETCH_FILE_PREFIX = "MEDIAFETCH_FILE:"

DESKTOP_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
CRAWLER_USER_AGENT = (
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"
)

TERMINAL_STATUSES = {"completed", "cancelled", "error"}

EXTRA_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}


# ---------------------------------------------------------------------------
# Binary resolution
# ---------------------------------------------------------------------------

def resolve_ytdlp() -> str | None:
    venv_bin = Path("/opt/proyectos/mediafetch/.venv/bin/yt-dlp")
    if venv_bin.is_file() and os.access(venv_bin, os.X_OK):
        return str(venv_bin)
    return shutil.which("yt-dlp")


def resolve_ffmpeg() -> str | None:
    return shutil.which("ffmpeg")


def resolve_node() -> str | None:
    return shutil.which("node")


def resolve_js_runtime() -> str | None:
    node22 = shutil.which("node22")
    if node22:
        return f"node:{node22}"
    deno = shutil.which("deno")
    if deno:
        return f"deno:{deno}"
    node = shutil.which("node")
    if node:
        return f"node:{node}"
    qjs = shutil.which("qjs")
    if qjs:
        return f"quickjs:{qjs}"
    return None


def has_cookies_file(path: Path = COOKIES_FILE) -> bool:
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


@contextlib.contextmanager
def temp_cookies_copy(cookies_file: Path | None) -> Iterator[Path | None]:
    if not cookies_file or not has_cookies_file(cookies_file):
        yield None
        return

    TMP_DIR.mkdir(parents=True, exist_ok=True)
    tmp_path = TMP_DIR / f"cookies-{uuid.uuid4().hex}.txt"
    try:
        shutil.copyfile(cookies_file, tmp_path)
        os.chmod(tmp_path, 0o600)
        yield tmp_path
    finally:
        tmp_path.unlink(missing_ok=True)


def get_ytdlp_version(ytdlp_path: str | None) -> str | None:
    if not ytdlp_path:
        return None
    try:
        proc = subprocess.run(
            [ytdlp_path, "--version"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if proc.returncode == 0:
            ver = proc.stdout.strip().splitlines()
            return ver[0].strip() if ver else None
    except Exception:
        pass
    return None


# ---------------------------------------------------------------------------
# Platform & URL helpers
# ---------------------------------------------------------------------------

def detect_platform(url: str) -> str:
    trimmed = url.strip()
    if not trimmed:
        raise ValueError("URL cannot be empty.")
    parsed = urllib.parse.urlparse(trimmed)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Invalid URL: only http:// and https:// are supported.")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("Invalid URL: missing a valid host.")
    clean = host[4:] if host.startswith("www.") else host

    if (
        clean == "youtube.com"
        or clean.endswith(".youtube.com")
        or clean == "youtu.be"
        or clean == "youtube-nocookie.com"
    ):
        return "youtube"
    if (
        clean == "facebook.com"
        or clean.endswith(".facebook.com")
        or clean == "fb.watch"
        or clean == "fb.com"
        or clean.endswith(".fb.com")
    ):
        return "facebook"
    if (
        clean == "instagram.com"
        or clean.endswith(".instagram.com")
        or clean == "instagr.am"
    ):
        return "instagram"

    raise ValueError(
        "Unsupported platform. Only YouTube, Facebook, and Instagram URLs are supported."
    )


def extract_instagram_shortcode(url: str) -> str | None:
    parsed = urllib.parse.urlparse(url.strip())
    host = (parsed.hostname or "").lower()
    if not (
        host == "instagram.com"
        or host.endswith(".instagram.com")
        or host == "instagr.am"
    ):
        return None
    segments = [seg for seg in parsed.path.split("/") if seg]
    for idx in range(len(segments) - 1):
        if segments[idx] in ("p", "reel"):
            code = segments[idx + 1].strip()
            if code:
                return code
    return None


# ---------------------------------------------------------------------------
# HTML / image extraction (pure Python stdlib)
# ---------------------------------------------------------------------------

def decode_html_and_json_escapes(raw: str) -> str:
    s = raw
    for src, dst in (
        ("\\u0026", "&"),
        ("\\u002F", "/"),
        ("\\u002f", "/"),
        ("\\u003D", "="),
        ("\\u003d", "="),
        ("\\u003F", "?"),
        ("\\u003f", "?"),
        ("\\u0025", "%"),
        ("\\/", "/"),
    ):
        if src in s:
            s = s.replace(src, dst)
    return html_lib.unescape(s).strip()


_META_TAG_RE = re.compile(r"<meta\b[^>]*>", re.IGNORECASE)
_ATTR_RE = re.compile(
    r"""([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')""",
    re.IGNORECASE,
)


def find_meta_content(page_html: str, keys: tuple[str, ...]) -> str | None:
    lower_keys = {k.lower() for k in keys}
    for match in _META_TAG_RE.finditer(page_html):
        tag = match.group(0)
        attrs: dict[str, str] = {}
        for attr_m in _ATTR_RE.finditer(tag):
            name = attr_m.group(1).lower()
            val = attr_m.group(2) if attr_m.group(2) is not None else attr_m.group(3)
            attrs[name] = val or ""
        prop = attrs.get("property") or attrs.get("name") or ""
        if prop.lower() in lower_keys:
            content = decode_html_and_json_escapes(attrs.get("content", ""))
            if content:
                return content
    return None


def find_json_string_field(page_html: str, field_name: str) -> str | None:
    pattern = re.compile(
        rf'"{re.escape(field_name)}"\s*:\s*"((?:[^"\\]|\\.)*)"'
    )
    match = pattern.search(page_html)
    if not match:
        return None
    decoded = decode_html_and_json_escapes(match.group(1))
    return decoded or None


def find_html_title(page_html: str) -> str | None:
    match = re.search(r"<title[^>]*>(.*?)</title>", page_html, re.IGNORECASE | re.DOTALL)
    if not match:
        return None
    title = decode_html_and_json_escapes(match.group(1))
    return title or None


def is_non_post_image_url(url: str) -> bool:
    lower = url.lower()
    return (
        "/t1.30497-1/" in lower
        or "s50x50" in lower
        or "p50x50" in lower
        or "c0.0.50" in lower
        or "emoji.php" in lower
        or "/rsrc.php" in lower
        or "static.xx.fbcdn.net" in lower
    )


def has_image_extension(url: str) -> bool:
    path_part = url.split("?", 1)[0].lower()
    return path_part.endswith((".jpg", ".jpeg", ".png", ".webp"))


def score_scontent_candidate(url: str) -> int:
    lower = url.lower()
    score = 0
    if "/t39." in lower or "/t51." in lower or "/t45." in lower:
        score += 30
    if "dst-jpg" in lower:
        score += 20
    for marker, pts in (
        ("2048", 25),
        ("1440", 22),
        ("1280", 20),
        ("1080", 18),
        ("960", 15),
        ("720", 12),
    ):
        if marker in lower:
            score += pts
            break
    small_markers = (
        "s32x32", "p32x32", "s40x40", "p40x40", "s60x60", "p60x60",
        "s75x75", "p75x75", "s100x100", "p100x100", "s160x160", "p160x160",
        "s200x200", "p200x200",
    )
    if any(m in lower for m in small_markers):
        score -= 50
    if "safe_image.php" in lower:
        score -= 20
    return score


_SCONTENT_RE = re.compile(r"""https://scontent[^\s"'<>\\)\]}]+""")


def find_facebook_scontent_image_url(page_html: str) -> str | None:
    normalized = decode_html_and_json_escapes(page_html)
    best_score: int | None = None
    best_url: str | None = None
    for match in _SCONTENT_RE.finditer(normalized):
        candidate = match.group(0)
        if not has_image_extension(candidate) or is_non_post_image_url(candidate):
            continue
        score = score_scontent_candidate(candidate)
        if best_score is None or score > best_score:
            best_score = score
            best_url = candidate
    return best_url


def _default_title(platform: str) -> str:
    return {
        "facebook": "Imagen de Facebook",
        "instagram": "Imagen de Instagram",
        "youtube": "Imagen de YouTube",
    }.get(platform, "Imagen")


def _default_author(platform: str) -> str:
    return {
        "facebook": "Facebook",
        "instagram": "Instagram",
        "youtube": "YouTube",
    }.get(platform, "Unknown")


def infer_author(page_html: str, title: str, platform: str) -> str:
    author = find_meta_content(page_html, ("author", "twitter:creator"))
    if author:
        return author
    username = find_json_string_field(page_html, "username")
    if username and " " not in username and len(username) <= 60:
        return f"@{username.lstrip('@')}"
    at_match = re.search(r"@([A-Za-z0-9._]+)", title)
    if at_match:
        return f"@{at_match.group(1)}"
    if " on Instagram:" in title:
        cand = title.split(" on Instagram:", 1)[0].strip()
        if cand:
            return cand
    return _default_author(platform)


def extract_image_metadata_from_html(
    page_html: str, platform: str, url: str
) -> dict[str, Any]:
    image_url = find_meta_content(
        page_html, ("og:image", "twitter:image", "og:image:secure_url")
    )
    if image_url and (
        not image_url.startswith(("http://", "https://"))
        or is_non_post_image_url(image_url)
    ):
        image_url = None

    if not image_url:
        disp = find_json_string_field(page_html, "display_url")
        if disp and disp.startswith(("http://", "https://")) and not is_non_post_image_url(disp):
            image_url = disp

    if not image_url and platform == "facebook":
        image_url = find_facebook_scontent_image_url(page_html)

    if not image_url:
        raise ValueError(
            "No image URL could be extracted from the page metadata "
            "(post may be private or require login)."
        )

    raw_title = (
        find_meta_content(page_html, ("og:title", "twitter:title"))
        or find_html_title(page_html)
        or ""
    )
    if raw_title.lower() in ("", "instagram", "facebook", "log in or sign up to view"):
        title = _default_title(platform)
    else:
        title = raw_title

    uploader = infer_author(page_html, title, platform)

    parsed = urllib.parse.urlparse(url)
    segments = [s for s in parsed.path.split("/") if s]
    media_id = segments[-1] if segments else "image"

    return {
        "id": media_id,
        "title": title,
        "uploader": uploader,
        "durationSeconds": None,
        "thumbnailUrl": image_url,
        "platform": platform,
        "webpageUrl": url.strip(),
        "videoQualities": [],
        "mediaKind": "image",
        "imageUrl": image_url,
    }


def parse_netscape_cookies_for_host(contents: str, host: str) -> str | None:
    target = host.strip().lower()
    if not target:
        return None
    pairs: list[str] = []
    for raw_line in contents.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#HttpOnly_"):
            line = line[len("#HttpOnly_"):]
        elif line.startswith("#"):
            continue
        cols = line.split("\t")
        if len(cols) < 7:
            continue
        domain = cols[0].strip().lstrip(".").lower()
        name = cols[5].strip()
        value = cols[6].strip()
        if not domain or not name:
            continue
        if target == domain or target.endswith("." + domain):
            pairs.append(f"{name}={value}")
    return "; ".join(pairs) if pairs else None


def load_cookie_header_for_url(url: str, cookies_file: Path = COOKIES_FILE) -> str | None:
    if not has_cookies_file(cookies_file):
        return None
    host = urllib.parse.urlparse(url).hostname or ""
    if not host:
        return None
    try:
        contents = cookies_file.read_text(encoding="utf-8", errors="ignore")
        return parse_netscape_cookies_for_host(contents, host)
    except OSError:
        return None


def resolve_instagram_full_image_url(
    post_url: str, cookie_header: str | None = None
) -> str | None:
    shortcode = extract_instagram_shortcode(post_url)
    if not shortcode:
        return None
    media_url = f"https://www.instagram.com/p/{shortcode}/media/?size=l"
    headers = {
        "User-Agent": DESKTOP_USER_AGENT,
        "Accept": "image/*,*/*;q=0.8",
    }
    if cookie_header:
        headers["Cookie"] = cookie_header
    req = urllib.request.Request(media_url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            ctype = (resp.headers.get("Content-Type") or "").strip().lower()
            if ctype.startswith("image/"):
                return resp.geturl()
    except Exception:
        return None
    return None


def fetch_image_post_info(
    url: str, platform: str, cookies_file: Path = COOKIES_FILE
) -> dict[str, Any]:
    trimmed_url = url.strip()
    cookie_header = load_cookie_header_for_url(trimmed_url, cookies_file)

    if platform == "instagram":
        crawler_info: dict[str, Any] | None = None
        full_image_url: str | None = None

        def _fetch_crawler() -> None:
            nonlocal crawler_info
            headers = {
                "User-Agent": CRAWLER_USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
            }
            req = urllib.request.Request(trimmed_url, headers=headers, method="GET")
            try:
                with urllib.request.urlopen(req, timeout=15) as resp:
                    body = resp.read().decode("utf-8", errors="replace")
                    crawler_info = extract_image_metadata_from_html(
                        body, platform, trimmed_url
                    )
            except Exception:
                crawler_info = None

        def _fetch_full() -> None:
            nonlocal full_image_url
            full_image_url = resolve_instagram_full_image_url(trimmed_url, cookie_header)

        t1 = threading.Thread(target=_fetch_crawler, daemon=True)
        t2 = threading.Thread(target=_fetch_full, daemon=True)
        t1.start()
        t2.start()
        t1.join(timeout=20)
        t2.join(timeout=20)

        if crawler_info is not None:
            if full_image_url:
                crawler_info["imageUrl"] = full_image_url
                crawler_info["thumbnailUrl"] = full_image_url
            return crawler_info

        if full_image_url:
            shortcode = extract_instagram_shortcode(trimmed_url) or "image"
            return {
                "id": shortcode,
                "title": _default_title("instagram"),
                "uploader": _default_author("instagram"),
                "durationSeconds": None,
                "thumbnailUrl": full_image_url,
                "platform": "instagram",
                "webpageUrl": trimmed_url,
                "videoQualities": [],
                "mediaKind": "image",
                "imageUrl": full_image_url,
            }

    headers = {
        "User-Agent": DESKTOP_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,es;q=0.8",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Site": "none",
    }
    if cookie_header:
        headers["Cookie"] = cookie_header

    req = urllib.request.Request(trimmed_url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            page_html = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        raise ValueError(
            f"Failed to load page (HTTP {exc.code}). The post may be private or require login."
        ) from exc
    except Exception as exc:
        raise ValueError(f"Failed to fetch post page: {exc}") from exc

    return extract_image_metadata_from_html(page_html, platform, trimmed_url)


# ---------------------------------------------------------------------------
# yt-dlp metadata, argument building & output parsing
# ---------------------------------------------------------------------------

def _clean_metric(raw: str) -> str | None:
    trimmed = raw.strip()
    if not trimmed or trimmed.lower() in ("na", "n/a", "none", "unknown"):
        return None
    return trimmed


def parse_progress_line(line: str) -> dict[str, Any] | None:
    trimmed = line.strip()
    if not trimmed.startswith("PROG|"):
        return None
    parts = trimmed[len("PROG|"):].split("|")
    if len(parts) < 4:
        return None
    pct_raw = parts[0].strip().rstrip("%").strip()
    try:
        percent = max(0.0, min(100.0, float(pct_raw)))
    except ValueError:
        percent = 0.0
    speed = _clean_metric(parts[1])
    eta = _clean_metric(parts[2])
    status = parts[3].strip().lower() or "downloading"
    return {
        "percent": percent,
        "speed": speed,
        "eta": eta,
        "status": status,
    }


def parse_mediafetch_file_line(line: str) -> str | None:
    trimmed = line.strip()
    if not trimmed.startswith(MEDIAFETCH_FILE_PREFIX):
        return None
    rest = trimmed[len(MEDIAFETCH_FILE_PREFIX):].strip()
    if not rest or rest.lower() in ("na", "none"):
        return None
    if rest.startswith('"') and rest.endswith('"'):
        try:
            decoded = json.loads(rest)
            if isinstance(decoded, str):
                decoded_trimmed = decoded.strip()
                if not decoded_trimmed or decoded_trimmed.lower() in ("na", "none"):
                    return None
                return decoded_trimmed
        except json.JSONDecodeError:
            pass
    return rest


def quality_label_for_height(height: int) -> str:
    if height >= 2160:
        return f"{height}p 4K"
    if height == 1440:
        return "1440p QHD"
    if height == 1080:
        return "1080p Full HD"
    if height == 720:
        return "720p HD"
    if height == 480:
        return "480p SD"
    return f"{height}p"


def parse_media_info_json(
    json_str: str, platform: str, fallback_url: str
) -> dict[str, Any]:
    root = json.loads(json_str)
    media_id = str(root.get("id") or "")
    title = str(root.get("title") or "Untitled")
    uploader = str(
        root.get("uploader")
        or root.get("channel")
        or root.get("uploader_id")
        or "Unknown"
    )

    raw_dur = root.get("duration")
    duration_seconds: int | None = None
    if isinstance(raw_dur, (int, float)) and raw_dur >= 0:
        duration_seconds = int(round(raw_dur))

    thumbnail_url = root.get("thumbnail")
    if not isinstance(thumbnail_url, str) or not thumbnail_url:
        thumbs = root.get("thumbnails")
        if isinstance(thumbs, list) and thumbs:
            last_url = thumbs[-1].get("url") if isinstance(thumbs[-1], dict) else None
            thumbnail_url = last_url if isinstance(last_url, str) else None
        else:
            thumbnail_url = None

    webpage_url = str(root.get("webpage_url") or fallback_url)
    formats = root.get("formats") if isinstance(root.get("formats"), list) else []

    best_audio_size = 0
    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        vcodec = str(fmt.get("vcodec") or "none")
        acodec = str(fmt.get("acodec") or "none")
        if vcodec == "none" and acodec != "none":
            sz = fmt.get("filesize") or fmt.get("filesize_approx")
            if isinstance(sz, (int, float)) and int(sz) > best_audio_size:
                best_audio_size = int(sz)

    by_height: dict[int, int | None] = {}
    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        ext = str(fmt.get("ext") or "").lower()
        proto = str(fmt.get("protocol") or "").lower()
        if ext == "mhtml" or proto == "mhtml":
            continue
        vcodec = str(fmt.get("vcodec") or "none")
        if vcodec == "none":
            continue
        height = fmt.get("height")
        if not isinstance(height, (int, float)) or int(height) <= 0:
            continue
        h = int(height)
        acodec = str(fmt.get("acodec") or "none")
        raw_sz = fmt.get("filesize") or fmt.get("filesize_approx")
        est_sz: int | None = None
        if isinstance(raw_sz, (int, float)) and int(raw_sz) > 0:
            est_sz = int(raw_sz) + (best_audio_size if acodec == "none" else 0)

        prev = by_height.get(h)
        if h not in by_height:
            by_height[h] = est_sz
        elif est_sz is not None and (prev is None or est_sz > prev):
            by_height[h] = est_sz

    video_qualities = [
        {
            "height": h,
            "label": quality_label_for_height(h),
            "filesizeApprox": by_height[h],
        }
        for h in sorted(by_height.keys(), reverse=True)
    ]

    return {
        "id": media_id,
        "title": title,
        "uploader": uploader,
        "durationSeconds": duration_seconds,
        "thumbnailUrl": thumbnail_url,
        "platform": platform,
        "webpageUrl": webpage_url,
        "videoQualities": video_qualities,
        "mediaKind": "video",
        "imageUrl": None,
    }


def append_js_runtime_args(args: list[str], js_runtime: str | None) -> None:
    if not js_runtime:
        return
    if js_runtime.startswith(("quickjs:", "deno:", "node:", "bun:")):
        args.extend(["--js-runtimes", js_runtime])
    else:
        args.extend(["--js-runtimes", f"node:{js_runtime}"])


def build_info_args(
    url: str,
    js_runtime: str | None = None,
    cookies_file: Path | None = None,
    *,
    node_path: str | None = None,
) -> list[str]:
    args = [
        "--dump-single-json",
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        "--extractor-args",
        "youtube:player_skip=js",
    ]
    # Skip JS challenge runtimes during preview-only metadata fetches (15x faster on armv7l);
    # YouTube still returns title, thumbnail, duration, and all available heights.
    if cookies_file and has_cookies_file(cookies_file):
        args.extend(["--cookies", str(cookies_file)])
    args.extend(["--", url.strip()])
    return args


def build_download_args(
    url: str,
    media_format: str,
    output_dir: Path,
    video_height: int | None = None,
    audio_bitrate: int | None = None,
    ffmpeg_path: str | None = None,
    js_runtime: str | None = None,
    cookies_file: Path | None = None,
    *,
    node_path: str | None = None,
) -> list[str]:
    rules = load_media_rules()
    output_template = str(output_dir / str(rules["outputTemplate"]))
    args = [
        "--concurrent-fragments", str(rules["concurrentFragments"]),
        "--retries", str(rules["retries"]),
        "--fragment-retries", str(rules["fragmentRetries"]),
        "--extractor-retries", str(rules["extractorRetries"]),
        "--no-playlist",
        "--progress",
        "--newline",
        "--no-warnings",
        "--windows-filenames",
        "--trim-filenames", str(rules["trimFilenames"]),
        "--progress-template", PROGRESS_TEMPLATE,
        "--print", "before_dl:MEDIAFETCH_FILE:%(filename)j",
        "--print", "after_move:MEDIAFETCH_FILE:%(filepath)j",
        "-o", output_template,
    ]

    if ffmpeg_path:
        ffmpeg_dir = str(Path(ffmpeg_path).parent)
        args.extend(["--ffmpeg-location", ffmpeg_dir])

    append_js_runtime_args(args, js_runtime if js_runtime is not None else node_path)
    using_cookies = bool(cookies_file and has_cookies_file(cookies_file))
    if using_cookies:
        args.extend(["--cookies", str(cookies_file)])

    is_youtube_with_cookies = False
    if using_cookies:
        try:
            is_youtube_with_cookies = detect_platform(url) == "youtube"
        except ValueError:
            is_youtube_with_cookies = False

    if media_format == "mp4":
        if video_height:
            h = int(video_height)
            template = (
                str(rules["mp4SelectorYoutubeCookiesWithHeight"])
                if is_youtube_with_cookies
                else str(rules["mp4SelectorWithHeight"])
            )
            selector = template.replace("{h}", str(h))
        else:
            selector = (
                str(rules["mp4SelectorYoutubeCookiesBest"])
                if is_youtube_with_cookies
                else str(rules["mp4SelectorBest"])
            )
        args.extend(["-f", selector, "--merge-output-format", "mp4"])
    elif media_format == "mp3":
        bitrate = int(audio_bitrate or 192)
        if is_youtube_with_cookies:
            args.extend(["-f", str(rules["mp3FormatYoutubeCookies"])])
        args.extend([
            "-x",
            "--audio-format", "mp3",
            "--audio-quality", f"{bitrate}K",
            "--embed-thumbnail",
            "--add-metadata",
        ])
    else:
        raise ValueError(f"Unsupported yt-dlp format: {media_format}")

    args.extend(["--", url.strip()])
    return args


def fetch_media_info(url: str) -> dict[str, Any]:
    platform = detect_platform(url)
    trimmed = url.strip()
    lower = trimmed.lower()
    is_social_image_candidate = platform in ("facebook", "instagram") and (
        "/photo" in lower or "/p/" in lower
    )

    prior_image_err: str | None = None
    if platform == "facebook" and "/photo" in lower:
        try:
            return fetch_image_post_info(trimmed, platform, COOKIES_FILE)
        except Exception as exc:
            prior_image_err = str(exc)

    ytdlp = resolve_ytdlp()
    if not ytdlp:
        raise RuntimeError(
            "yt-dlp binary not found. Please ensure yt-dlp is installed on the server."
        )

    env = os.environ.copy()
    env.update({
        "PYTHONUTF8": "1",
        "PYTHONUNBUFFERED": "1",
        "PYTHONIOENCODING": "utf-8:replace",
    })

    with temp_cookies_copy(COOKIES_FILE) as effective_cookies:
        args = build_info_args(
            trimmed, js_runtime=resolve_js_runtime(), cookies_file=effective_cookies
        )
        proc = subprocess.run(
            [ytdlp, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
            env=env,
            check=False,
        )

    if proc.returncode != 0:
        stderr = (proc.stderr or "").strip()
        if platform in ("facebook", "instagram"):
            if prior_image_err:
                raise RuntimeError(prior_image_err)
            try:
                return fetch_image_post_info(trimmed, platform, COOKIES_FILE)
            except Exception as img_exc:
                if is_social_image_candidate:
                    raise RuntimeError(str(img_exc)) from img_exc
        raise RuntimeError(stderr or "yt-dlp failed to fetch media info.")

    info = parse_media_info_json(proc.stdout, platform, trimmed)
    if is_social_image_candidate and not info.get("videoQualities"):
        try:
            return fetch_image_post_info(trimmed, platform, COOKIES_FILE)
        except Exception:
            pass
    return info


# ---------------------------------------------------------------------------
# Image download helpers
# ---------------------------------------------------------------------------

def sanitize_filename(raw: str, fallback: str = "media") -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', " ", raw or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip().strip(".").strip()
    cleaned = cleaned[:100].strip().strip(".").strip()
    return cleaned or fallback


def detect_image_ext(head: bytes, content_type: str | None) -> str:
    if len(head) >= 8 and head[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if len(head) >= 3 and head[:3] == b"\xff\xd8\xff":
        return "jpg"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if len(head) >= 6 and head[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    ctype = (content_type or "").lower()
    if "png" in ctype:
        return "png"
    if "webp" in ctype:
        return "webp"
    if "gif" in ctype:
        return "gif"
    return "jpg"


def format_speed(bytes_per_sec: float) -> str:
    if bytes_per_sec >= 1024 * 1024:
        return f"{bytes_per_sec / (1024 * 1024):.1f} MB/s"
    if bytes_per_sec >= 1024:
        return f"{bytes_per_sec / 1024:.0f} KB/s"
    return f"{bytes_per_sec:.0f} B/s"


# ---------------------------------------------------------------------------
# Download job manager & cleanup thread
# ---------------------------------------------------------------------------

class DownloadJob:
    def __init__(self, download_id: str, job_dir: Path) -> None:
        self.download_id = download_id
        self.job_dir = job_dir
        self.created_at = time.time()
        self.events: list[dict[str, Any]] = []
        self.cond = threading.Condition()
        self.finished = False
        self.cancelled = False
        self.process: subprocess.Popen[str] | None = None
        self.file_path: Path | None = None

    def emit(
        self,
        status: str,
        percent: float = 0.0,
        speed: str | None = None,
        eta: str | None = None,
        file_path: str | None = None,
        error: str | None = None,
    ) -> None:
        event = {
            "downloadId": self.download_id,
            "status": status,
            "percent": round(percent, 2),
            "speed": speed,
            "eta": eta,
            "filePath": file_path,
            "error": error,
        }
        with self.cond:
            if self.finished:
                return
            self.events.append(event)
            if status in TERMINAL_STATUSES:
                self.finished = True
            self.cond.notify_all()


class DownloadManager:
    def __init__(self, tmp_dir: Path = TMP_DIR, max_concurrent: int = MAX_CONCURRENT) -> None:
        self.tmp_dir = tmp_dir
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        self.semaphore = threading.Semaphore(max_concurrent)
        self._lock = threading.Lock()
        self._jobs: dict[str, DownloadJob] = {}

    def get_job(self, download_id: str) -> DownloadJob | None:
        with self._lock:
            return self._jobs.get(download_id)

    def check_disk_space(self) -> None:
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        usage = shutil.disk_usage(self.tmp_dir)
        if usage.free < MIN_FREE_BYTES:
            free_mb = usage.free // (1024 * 1024)
            raise RuntimeError(
                f"Espacio insuficiente en el servidor ({free_mb} MiB libres; mínimo 300 MiB)."
            )

    def start_download(self, req: dict[str, Any]) -> str:
        url = str(req.get("url") or "").strip()
        platform = detect_platform(url)
        media_format = str(req.get("format") or "mp4").lower()
        if media_format not in ("mp4", "mp3", "image"):
            raise ValueError(f"Unsupported format: {media_format}")

        self.check_disk_space()

        download_id = str(uuid.uuid4())
        job_dir = self.tmp_dir / download_id
        job_dir.mkdir(parents=True, exist_ok=True)
        job = DownloadJob(download_id, job_dir)
        job.emit("starting", 0.0)

        with self._lock:
            self._jobs[download_id] = job

        worker = threading.Thread(
            target=self._run_job,
            args=(job, req, platform, media_format),
            daemon=True,
        )
        worker.start()
        return download_id

    def cancel_download(self, download_id: str) -> bool:
        job = self.get_job(download_id)
        if not job:
            return False
        job.cancelled = True
        proc = job.process
        if proc and proc.poll() is None:
            try:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
            except Exception:
                pass
        job.emit("cancelled", 0.0)
        return True

    def _run_job(
        self,
        job: DownloadJob,
        req: dict[str, Any],
        platform: str,
        media_format: str,
    ) -> None:
        with self.semaphore:
            if job.cancelled:
                job.emit("cancelled", 0.0)
                return
            try:
                if media_format == "image":
                    self._run_image_download(job, req, platform)
                else:
                    self._run_ytdlp_download(job, req, media_format)
            except Exception as exc:
                if job.cancelled:
                    job.emit("cancelled", 0.0)
                else:
                    err_msg = str(exc)
                    print(
                        f"[mediafetch] download {job.download_id} error: {err_msg}",
                        flush=True,
                    )
                    job.emit("error", 0.0, error=err_msg)

    def _run_image_download(
        self, job: DownloadJob, req: dict[str, Any], platform: str
    ) -> None:
        url = str(req.get("url") or "").strip()
        image_url = str(req.get("imageUrl") or "").strip()
        title = str(req.get("title") or "").strip()
        target_fmt = str(req.get("imageFormat") or "jpg").lower()
        if target_fmt not in ("jpg", "png"):
            target_fmt = "jpg"

        if not image_url:
            info = fetch_image_post_info(url, platform, COOKIES_FILE)
            image_url = str(info.get("imageUrl") or "").strip()
            if not title:
                title = str(info.get("title") or "")

        if not image_url:
            raise RuntimeError("No image URL available to download.")

        cookie_header = load_cookie_header_for_url(image_url, COOKIES_FILE)
        headers = {
            "User-Agent": DESKTOP_USER_AGENT,
            "Accept": "image/*,*/*;q=0.8",
            "Referer": url,
        }
        if cookie_header:
            headers["Cookie"] = cookie_header

        request = urllib.request.Request(image_url, headers=headers, method="GET")
        raw_path = job.job_dir / "source_image.tmp"
        head_bytes = b""
        content_type = None

        with urllib.request.urlopen(request, timeout=30) as resp:
            content_type = resp.headers.get("Content-Type")
            total_len_hdr = resp.headers.get("Content-Length")
            total_bytes = int(total_len_hdr) if total_len_hdr and total_len_hdr.isdigit() else 0
            downloaded = 0
            started_at = time.monotonic()

            with raw_path.open("wb") as out:
                while True:
                    if job.cancelled:
                        job.emit("cancelled", 0.0)
                        return
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    if len(head_bytes) < 16:
                        head_bytes += chunk[: 16 - len(head_bytes)]
                    out.write(chunk)
                    downloaded += len(chunk)
                    elapsed = max(0.05, time.monotonic() - started_at)
                    pct = (downloaded / total_bytes * 100.0) if total_bytes > 0 else 50.0
                    job.emit(
                        "downloading",
                        min(99.0, pct),
                        speed=format_speed(downloaded / elapsed),
                    )

        src_ext = detect_image_ext(head_bytes, content_type)
        base_name = sanitize_filename(title, fallback=f"{platform}_image")
        final_path = job.job_dir / f"{base_name}.{target_fmt}"

        if src_ext == target_fmt:
            raw_path.rename(final_path)
        else:
            ffmpeg = resolve_ffmpeg()
            if not ffmpeg:
                # Fallback: keep original extension if ffmpeg unavailable
                final_path = job.job_dir / f"{base_name}.{src_ext}"
                raw_path.rename(final_path)
            else:
                job.emit("processing", 100.0)
                cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", str(raw_path)]
                if target_fmt == "jpg":
                    cmd.extend(["-q:v", "2"])
                cmd.append(str(final_path))
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60, check=False)
                raw_path.unlink(missing_ok=True)
                if proc.returncode != 0:
                    raise RuntimeError(proc.stderr.strip() or "FFmpeg image conversion failed.")

        job.file_path = final_path
        job.emit("completed", 100.0, file_path=f"/api/file/{job.download_id}")

    def _run_ytdlp_download(
        self, job: DownloadJob, req: dict[str, Any], media_format: str
    ) -> None:
        ytdlp = resolve_ytdlp()
        if not ytdlp:
            raise RuntimeError(
                "yt-dlp binary not found. Please ensure yt-dlp is installed on the server."
            )

        env = os.environ.copy()
        env.update({
            "PYTHONUTF8": "1",
            "PYTHONUNBUFFERED": "1",
            "PYTHONIOENCODING": "utf-8:replace",
        })

        stderr_lines: list[str] = []
        captured_files: list[str] = []

        def _handle_progress_or_line(line: str, is_stderr: bool) -> None:
            parsed = parse_progress_line(line)
            if parsed:
                if parsed["status"] == "finished":
                    job.emit("processing", 100.0, speed=parsed["speed"], eta=parsed["eta"])
                else:
                    job.emit(
                        "downloading",
                        parsed["percent"],
                        speed=parsed["speed"],
                        eta=parsed["eta"],
                    )
                return

            if not is_stderr:
                file_path_str = parse_mediafetch_file_line(line)
                if file_path_str:
                    captured_files.append(file_path_str)
            else:
                trimmed = line.strip()
                if trimmed:
                    stderr_lines.append(trimmed)

        def _reader(stream: Any, is_stderr: bool) -> None:
            if stream is None:
                return
            try:
                for line in stream:
                    _handle_progress_or_line(line, is_stderr)
            finally:
                try:
                    stream.close()
                except Exception:
                    pass

        with temp_cookies_copy(COOKIES_FILE) as effective_cookies:
            args = build_download_args(
                url=str(req.get("url") or "").strip(),
                media_format=media_format,
                output_dir=job.job_dir,
                video_height=req.get("videoHeight"),
                audio_bitrate=req.get("audioBitrate"),
                ffmpeg_path=resolve_ffmpeg(),
                js_runtime=resolve_js_runtime(),
                cookies_file=effective_cookies,
            )

            proc = subprocess.Popen(
                [ytdlp, *args],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=env,
            )
            job.process = proc

            t_out = threading.Thread(target=_reader, args=(proc.stdout, False), daemon=True)
            t_err = threading.Thread(target=_reader, args=(proc.stderr, True), daemon=True)
            t_out.start()
            t_err.start()

            returncode = proc.wait()
            t_out.join(timeout=5)
            t_err.join(timeout=5)
            job.process = None

        if job.cancelled:
            job.emit("cancelled", 0.0)
            return

        if returncode != 0:
            err_msg = "\n".join(stderr_lines).strip() or f"yt-dlp exited with status {returncode}"
            print(
                f"[mediafetch] download {job.download_id} error: {err_msg}",
                flush=True,
            )
            job.emit("error", 0.0, error=err_msg)
            return

        resolved_file: Path | None = None
        for candidate in reversed(captured_files):
            p = Path(candidate)
            if p.is_file():
                resolved_file = p
                break

        if resolved_file is None:
            files = [
                p for p in job.job_dir.iterdir()
                if p.is_file() and not p.name.endswith((".part", ".ytdl", ".tmp"))
            ]
            if files:
                resolved_file = max(files, key=lambda p: p.stat().st_size)

        if resolved_file is None or not resolved_file.is_file():
            err_msg = "No se encontró el archivo descargado en el servidor."
            print(
                f"[mediafetch] download {job.download_id} error: {err_msg}",
                flush=True,
            )
            job.emit("error", 0.0, error=err_msg)
            return

        job.file_path = resolved_file
        job.emit("completed", 100.0, file_path=f"/api/file/{job.download_id}")

    def delete_job_files(self, download_id: str) -> None:
        with self._lock:
            job = self._jobs.pop(download_id, None)
        if job:
            job.file_path = None
            shutil.rmtree(job.job_dir, ignore_errors=True)

    def cleanup_expired(self, ttl_seconds: int = TTL_SECONDS) -> int:
        now = time.time()
        removed = 0
        with self._lock:
            expired_ids = [
                did
                for did, job in self._jobs.items()
                if job.finished and (now - job.created_at) >= ttl_seconds
            ]
            for did in expired_ids:
                job = self._jobs.pop(did, None)
                if job:
                    shutil.rmtree(job.job_dir, ignore_errors=True)
                    removed += 1

        # Also clean orphaned directories in tmp_dir older than ttl_seconds
        try:
            if self.tmp_dir.is_dir():
                with self._lock:
                    active_ids = set(self._jobs.keys())
                for entry in self.tmp_dir.iterdir():
                    if entry.name in active_ids:
                        continue
                    try:
                        age = now - entry.stat().st_mtime
                        if age >= ttl_seconds:
                            if entry.is_dir():
                                shutil.rmtree(entry, ignore_errors=True)
                            else:
                                entry.unlink(missing_ok=True)
                            removed += 1
                    except OSError:
                        pass
        except OSError:
            pass
        return removed


def start_cleanup_daemon(manager: DownloadManager) -> threading.Thread:
    def _loop() -> None:
        while True:
            time.sleep(60)
            try:
                manager.cleanup_expired()
            except Exception:
                pass

    thread = threading.Thread(target=_loop, name="mediafetch-cleanup", daemon=True)
    thread.start()
    return thread


# ---------------------------------------------------------------------------
# HTTP Server & Request Handler
# ---------------------------------------------------------------------------

class MediaFetchServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_cls: type[BaseHTTPRequestHandler],
        manager: DownloadManager,
        dist_dir: Path,
    ) -> None:
        super().__init__(server_address, handler_cls)
        self.manager = manager
        self.dist_dir = dist_dir


class MediaFetchHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write(f"[mediafetch] {self.address_string()} - {fmt % args}\n")

    def _send_json(self, status: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any]:
        length_hdr = self.headers.get("Content-Length", "0")
        try:
            length = int(length_hdr)
        except ValueError:
            length = 0
        if length <= 0 or length > 1024 * 1024:
            return {}
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        return data if isinstance(data, dict) else {}

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self._handle_health()
            return
        if path.startswith("/api/progress/"):
            download_id = urllib.parse.unquote(path[len("/api/progress/"):]).strip("/")
            self._handle_progress_sse(download_id)
            return
        if path.startswith("/api/file/"):
            download_id = urllib.parse.unquote(path[len("/api/file/"):]).strip("/")
            self._handle_file_download(download_id)
            return
        if path.startswith("/api/"):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/info":
            self._handle_info()
            return
        if path == "/api/download":
            self._handle_download()
            return
        if path.startswith("/api/cancel/"):
            download_id = urllib.parse.unquote(path[len("/api/cancel/"):]).strip("/")
            self._handle_cancel(download_id)
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})

    def do_HEAD(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path.startswith("/api/file/"):
            download_id = urllib.parse.unquote(path[len("/api/file/"):]).strip("/")
            self._handle_file_download(download_id, head_only=True)
            return
        self.send_response(HTTPStatus.NOT_FOUND)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _handle_health(self) -> None:
        ytdlp = resolve_ytdlp()
        ffmpeg = resolve_ffmpeg()
        js_runtime = resolve_js_runtime()
        self._send_json(
            HTTPStatus.OK,
            {
                "ytdlpFound": ytdlp is not None,
                "ytdlpVersion": get_ytdlp_version(ytdlp),
                "ffmpegFound": ffmpeg is not None,
                "jsRuntime": js_runtime,
                "nodeFound": js_runtime is not None,
                "cookiesConfigured": has_cookies_file(COOKIES_FILE),
            },
        )

    def _handle_info(self) -> None:
        try:
            body = self._read_json_body()
            url = str(body.get("url") or "").strip()
            info = fetch_media_info(url)
            self._send_json(HTTPStatus.OK, info)
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": str(exc)})

    def _handle_download(self) -> None:
        server: MediaFetchServer = self.server  # type: ignore[assignment]
        try:
            body = self._read_json_body()
            download_id = server.manager.start_download(body)
            self._send_json(HTTPStatus.OK, {"downloadId": download_id})
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    def _handle_cancel(self, download_id: str) -> None:
        server: MediaFetchServer = self.server  # type: ignore[assignment]
        cancelled = server.manager.cancel_download(download_id)
        if not cancelled:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Download not found"})
            return
        self._send_json(HTTPStatus.OK, {"cancelled": True})

    def _handle_progress_sse(self, download_id: str) -> None:
        server: MediaFetchServer = self.server  # type: ignore[assignment]
        job = server.manager.get_job(download_id)
        if not job:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Download not found"})
            return

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        self.close_connection = True

        idx = 0
        try:
            with job.cond:
                if job.finished and job.events:
                    terminal_event = job.events[-1]
                    payload = f"data: {json.dumps(terminal_event, ensure_ascii=False)}\n\n"
                    self.wfile.write(payload.encode("utf-8"))
                    self.wfile.flush()
                    return

            while True:
                with job.cond:
                    while idx >= len(job.events) and not job.finished:
                        notified = job.cond.wait(timeout=15.0)
                        if not notified and idx >= len(job.events) and not job.finished:
                            self.wfile.write(b": keepalive\n\n")
                            self.wfile.flush()
                    batch = job.events[idx:]
                    idx = len(job.events)
                    done = job.finished

                for event in batch:
                    payload = f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                    self.wfile.write(payload.encode("utf-8"))
                    self.wfile.flush()
                    if event.get("status") in TERMINAL_STATUSES:
                        return

                if done:
                    return
        except (BrokenPipeError, ConnectionResetError, OSError):
            return

    def _handle_file_download(self, download_id: str, head_only: bool = False) -> None:
        server: MediaFetchServer = self.server  # type: ignore[assignment]
        job = server.manager.get_job(download_id)
        if not job or not job.file_path or not job.file_path.is_file():
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Archivo no encontrado o expirado."})
            return

        file_path = job.file_path.resolve()
        tmp_root = server.manager.tmp_dir.resolve()
        try:
            file_path.relative_to(tmp_root)
        except ValueError:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden"})
            return

        filename = file_path.name
        ascii_fallback = re.sub(r'[^A-Za-z0-9._ -]+', "_", filename).strip() or "download"
        utf8_encoded = urllib.parse.quote(filename, safe="")
        ctype = (
            EXTRA_MIME_TYPES.get(file_path.suffix.lower())
            or mimetypes.guess_type(filename)[0]
            or "application/octet-stream"
        )
        size = file_path.stat().st_size

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header(
            "Content-Disposition",
            f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{utf8_encoded}",
        )
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        if head_only:
            return

        completed_stream = False
        try:
            with file_path.open("rb") as f:
                while True:
                    chunk = f.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            completed_stream = True
        except (BrokenPipeError, ConnectionResetError, OSError):
            return
        finally:
            if completed_stream:
                server.manager.delete_job_files(download_id)

    def _serve_static(self, req_path: str) -> None:
        server: MediaFetchServer = self.server  # type: ignore[assignment]
        dist_root = server.dist_dir.resolve()
        if not dist_root.is_dir():
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "Frontend dist directory not found."},
            )
            return

        rel = req_path.lstrip("/")
        if not rel:
            rel = "index.html"

        candidate = (dist_root / rel).resolve()
        try:
            candidate.relative_to(dist_root)
        except ValueError:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden"})
            return

        if not candidate.is_file():
            # SPA fallback to index.html
            candidate = dist_root / "index.html"
            if not candidate.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return

        suffix = candidate.suffix.lower()
        ctype = (
            EXTRA_MIME_TYPES.get(suffix)
            or mimetypes.guess_type(candidate.name)[0]
            or "application/octet-stream"
        )
        data = candidate.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if suffix in (".js", ".css", ".svg", ".png", ".woff2") and "/assets/" in f"/{rel}":
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)


def main() -> None:
    dist_dir = resolve_dist_dir()
    manager = DownloadManager(TMP_DIR, MAX_CONCURRENT)
    manager.cleanup_expired(ttl_seconds=0)
    start_cleanup_daemon(manager)

    server = MediaFetchServer((HOST, PORT), MediaFetchHandler, manager, dist_dir)

    def _shutdown(_signum: int, _frame: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)

    sys.stderr.write(
        f"[mediafetch] Listening on http://{HOST}:{PORT} (dist={dist_dir}, tmp={TMP_DIR})\n"
    )
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
