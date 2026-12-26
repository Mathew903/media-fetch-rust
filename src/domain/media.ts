export type Platform = 'youtube' | 'facebook' | 'instagram';

export type MediaFormat = 'mp4' | 'mp3';

export type AudioBitrate = 320 | 192 | 128;

export interface VideoQuality {
  height: number;
  label: string;
  filesizeApprox: number | null;
}

export interface MediaInfo {
  id: string;
  title: string;
  uploader: string;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  platform: Platform;
  webpageUrl: string;
  videoQualities: VideoQuality[];
}

export type CookieBrowser = 'firefox' | 'chrome' | 'edge' | 'brave' | 'opera';

export type CookieSource =
  | { mode: 'none' }
  | { mode: 'browser'; browser: CookieBrowser }
  | { mode: 'file'; path: string };

export interface DownloadRequest {
  url: string;
  platform: Platform;
  format: MediaFormat;
  videoHeight: number | null;
  audioBitrate: number | null;
  outputDir: string;
  cookies?: CookieSource;
}

export type DownloadStatus =
  | 'starting'
  | 'downloading'
  | 'processing'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface DownloadProgressEvent {
  downloadId: string;
  status: DownloadStatus;
  percent: number;
  speed: string | null;
  eta: string | null;
  filePath: string | null;
  error: string | null;
}

export interface DependenciesStatus {
  ytdlpFound: boolean;
  ytdlpVersion: string | null;
  ffmpegFound: boolean;
}

export interface RecentDownload {
  id: string;
  title: string;
  platform: Platform;
  format: MediaFormat;
  qualityLabel: string;
  filePath: string;
  completedAt: number;
}

export interface PlatformOption {
  id: Platform;
  label: string;
}

export interface AudioQualityOption {
  value: AudioBitrate;
  label: string;
  shortLabel: string;
}

export const PLATFORMS: PlatformOption[] = [
  { id: 'youtube', label: 'YouTube' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
];

export const AUDIO_QUALITIES: AudioQualityOption[] = [
  { value: 320, label: '320 kbps — Máxima calidad', shortLabel: '320 kbps' },
  { value: 192, label: '192 kbps — Recomendada', shortLabel: '192 kbps' },
  { value: 128, label: '128 kbps — Archivo más liviano', shortLabel: '128 kbps' },
];

export const DEFAULT_VIDEO_QUALITY_LABEL = 'Mejor calidad disponible';

export function getPlatformLabel(platform: Platform): string {
  switch (platform) {
    case 'youtube':
      return 'YouTube';
    case 'facebook':
      return 'Facebook';
    case 'instagram':
      return 'Instagram';
  }
}

export function normalizeUrlInput(raw: string): string {
  return raw.trim();
}

export function isValidHttpUrl(input: string): boolean {
  const trimmed = normalizeUrlInput(input);
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function detectPlatformFromUrl(input: string): Platform | null {
  const trimmed = normalizeUrlInput(input);
  if (!trimmed) return null;

  let host: string;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    host = new URL(withProtocol).hostname.toLowerCase();
  } catch {
    return null;
  }

  const cleanHost = host.replace(/^www\./, '');

  if (
    cleanHost === 'youtube.com' ||
    cleanHost.endsWith('.youtube.com') ||
    cleanHost === 'youtu.be' ||
    cleanHost === 'youtube-nocookie.com'
  ) {
    return 'youtube';
  }

  if (
    cleanHost === 'facebook.com' ||
    cleanHost.endsWith('.facebook.com') ||
    cleanHost === 'fb.watch' ||
    cleanHost === 'fb.com' ||
    cleanHost.endsWith('.fb.com')
  ) {
    return 'facebook';
  }

  if (
    cleanHost === 'instagram.com' ||
    cleanHost.endsWith('.instagram.com') ||
    cleanHost === 'instagr.am'
  ) {
    return 'instagram';
  }

  return null;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '';
  }

  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  const paddedSecs = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSecs}`;
  }
  return `${String(minutes).padStart(2, '0')}:${paddedSecs}`;
}

export function formatFileSize(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }

  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;

  if (bytes >= gb) {
    return `~${(bytes / gb).toFixed(1)} GB`;
  }
  if (bytes >= mb) {
    const val = bytes / mb;
    return `~${val >= 10 ? Math.round(val) : val.toFixed(1)} MB`;
  }
  return `~${Math.max(1, Math.round(bytes / kb))} KB`;
}

export function formatVideoQualityOption(quality: VideoQuality): string {
  const sizeText = formatFileSize(quality.filesizeApprox);
  if (!sizeText || quality.label.includes('MB') || quality.label.includes('GB') || quality.label.includes('KB')) {
    return quality.label;
  }
  return `${quality.label} (${sizeText})`;
}

export function buildDownloadButtonLabel(params: {
  isDownloading: boolean;
  format: MediaFormat;
  selectedVideoHeight: number | null;
  selectedAudioBitrate: AudioBitrate;
}): string {
  if (params.isDownloading) {
    return 'Descargando...';
  }

  if (params.format === 'mp4') {
    if (params.selectedVideoHeight) {
      return `Descargar MP4 (${params.selectedVideoHeight}p)`;
    }
    return 'Descargar MP4 (Mejor calidad)';
  }

  return `Descargar MP3 (${params.selectedAudioBitrate} kbps)`;
}

export function getProgressPhaseLabel(status: DownloadStatus, format: MediaFormat): string {
  switch (status) {
    case 'starting':
      return 'Preparando descarga...';
    case 'downloading':
      return format === 'mp3' ? 'Descargando audio...' : 'Descargando video y audio...';
    case 'processing':
      return format === 'mp3'
        ? 'Convirtiendo a MP3 (FFmpeg)...'
        : 'Combinando audio y video (FFmpeg)...';
    case 'completed':
      return 'Descarga completada';
    case 'cancelled':
      return 'Descarga cancelada';
    case 'error':
      return 'Error durante la descarga';
  }
}

export function formatProgressStats(
  progress: Pick<DownloadProgressEvent, 'percent' | 'speed' | 'eta'>
): string {
  const clamped = Math.max(0, Math.min(100, Math.round(progress.percent)));
  const parts: string[] = [`${clamped}%`];
  if (progress.speed) {
    parts.push(progress.speed);
  }
  if (progress.eta) {
    parts.push(progress.eta);
  }
  return parts.join(' · ');
}

export function extractFilename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  return segments[segments.length - 1] ?? filePath;
}

export function formatMediaError(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }

  if (/Sign in to confirm|not a bot/i.test(trimmed)) {
    return 'YouTube pidió verificar tu sesión. Elegí un navegador (recomendado: Firefox) o un archivo cookies.txt en «Sesión» más abajo y volvé a intentar.';
  }

  if (/Could not copy|DPAPI|database is locked|App-Bound/i.test(trimmed)) {
    return 'Windows bloqueó la lectura de cookies de ese navegador mientras está abierto. Cerralo o usá Firefox / un archivo cookies.txt.';
  }

  const cleaned = trimmed.replace(/^ERROR:\s*/i, '').trim();
  return cleaned || trimmed;
}
