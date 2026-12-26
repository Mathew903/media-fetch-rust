export type Platform = 'youtube' | 'facebook' | 'instagram';

export type MediaFormat = 'mp4' | 'mp3' | 'image';

export type AudioBitrate = 320 | 192 | 128;

export type ImageFormat = 'jpg' | 'png';

export const APP_VERSION = '0.3.3';

export interface AppError {
  title: string;
  message: string;
  technicalDetail: string;
  context?: string;
}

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
  mediaKind?: 'video' | 'image';
  imageUrl?: string | null;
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
  imageFormat?: ImageFormat | null;
  imageUrl?: string | null;
  title?: string | null;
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

export interface ImageFormatOption {
  value: ImageFormat;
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

export const IMAGE_FORMATS: ImageFormatOption[] = [
  { value: 'jpg', label: 'JPG (Original — Máxima calidad)', shortLabel: 'JPG' },
  { value: 'png', label: 'PNG (Sin pérdida)', shortLabel: 'PNG' },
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
  selectedImageFormat?: ImageFormat;
}): string {
  if (params.isDownloading) {
    return 'Descargando...';
  }

  if (params.format === 'image') {
    const imgExt = (params.selectedImageFormat ?? 'jpg').toUpperCase();
    return `Descargar Imagen (${imgExt})`;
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
      if (format === 'image') return 'Descargando imagen...';
      return format === 'mp3' ? 'Descargando audio...' : 'Descargando video y audio...';
    case 'processing':
      if (format === 'image') return 'Convirtiendo imagen (FFmpeg)...';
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

export function extractFolderName(dirPath: string): string {
  const normalized = dirPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const segments = normalized.split('/').filter(Boolean);
  return segments[segments.length - 1] ?? dirPath;
}

export function classifyMediaError(
  raw: string,
  context?: { platform?: string; format?: string; url?: string }
): AppError {
  const trimmed = raw.trim();
  const timestamp = new Date().toISOString();
  const contextParts: string[] = [];
  if (context?.platform) contextParts.push(`platform=${context.platform}`);
  if (context?.format) contextParts.push(`format=${context.format}`);

  const technicalDetail = [
    `MediaFetch v${APP_VERSION}`,
    `Fecha: ${timestamp}`,
    `Plataforma: ${context?.platform ?? 'N/A'}`,
    `Formato: ${context?.format ?? 'N/A'}`,
    `URL: ${context?.url ?? 'N/A'}`,
    `Detalle: ${trimmed || 'Sin detalle técnico adicional.'}`,
  ].join('\n');

  const base = {
    technicalDetail,
    context: contextParts.length > 0 ? contextParts.join(', ') : undefined,
  };

  if (/Sign in to confirm|not a bot/i.test(trimmed)) {
    return {
      ...base,
      title: 'Verificación de sesión requerida',
      message:
        'YouTube pidió verificar tu sesión. Elegí un navegador (recomendado: Firefox) o un archivo cookies.txt en «Sesión» más abajo y volvé a intentar.',
    };
  }

  if (/Could not copy|DPAPI|database is locked|App-Bound/i.test(trimmed)) {
    return {
      ...base,
      title: 'Cookies del navegador bloqueadas',
      message:
        'Windows bloqueó la lectura de cookies de ese navegador mientras está abierto. Cerralo o usá Firefox / un archivo cookies.txt.',
    };
  }

  if (
    /invalid url|unsupported url|unsupported platform|only http:\/\/ and https:\/\/|ingresá una url válida|url cannot be empty|missing a valid host/i.test(
      trimmed
    )
  ) {
    return {
      ...base,
      title: 'Enlace no válido o no compatible',
      message:
        'Revisá que el enlace esté completo (empezando con https://) y pertenezca a YouTube, Facebook o Instagram.',
    };
  }

  if (
    /requested format is not available|no suitable formats|format.*not available/i.test(trimmed)
  ) {
    return {
      ...base,
      title: 'Formato o calidad no disponible',
      message:
        'La calidad seleccionada no está disponible para este contenido. Probá elegir otra calidad o formato.',
    };
  }

  if (
    /timed out|timeout|network|connection|failed to resolve|getaddrinfo|econnreset|unable to download webpage|dns|socket/i.test(
      trimmed
    )
  ) {
    return {
      ...base,
      title: 'Problema de conexión',
      message:
        'No pudimos conectarnos al servidor en este momento. Verificá tu conexión a internet e intentá nuevamente.',
    };
  }

  if (
    /private|unavailable|login required|not available|removed|doesn't exist|no video in this post|no image url|require login|http 403|http 404|video privado/i.test(
      trimmed
    )
  ) {
    return {
      ...base,
      title: 'Contenido privado o no disponible',
      message:
        'Esta publicación puede ser privada, haber sido eliminada o requerir inicio de sesión. Si tenés acceso, probá configurar tus cookies en «Sesión».',
    };
  }

  return {
    ...base,
    title: 'No pudimos procesar este contenido',
    message:
      'El enlace puede ser privado o haber cambiado de formato. Probá nuevamente o copiá el reporte técnico para revisarlo.',
  };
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
