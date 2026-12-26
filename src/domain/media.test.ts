import { describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  buildDownloadButtonLabel,
  classifyMediaError,
  detectPlatformFromUrl,
  extractFilename,
  extractFolderName,
  formatDuration,
  formatFileSize,
  formatMediaError,
  formatProgressStats,
  formatVideoQualityOption,
  getProgressPhaseLabel,
  isValidHttpUrl,
} from './media';

describe('detectPlatformFromUrl', () => {
  it('detects YouTube URLs across domains and paths', () => {
    expect(detectPlatformFromUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toBe('youtube');
    expect(detectPlatformFromUrl('https://youtu.be/jNQXAC9IVRw')).toBe('youtube');
    expect(detectPlatformFromUrl('https://m.youtube.com/shorts/abc123')).toBe('youtube');
    expect(detectPlatformFromUrl('https://music.youtube.com/watch?v=abc123')).toBe('youtube');
    expect(detectPlatformFromUrl('youtube.com/watch?v=abc123')).toBe('youtube');
  });

  it('detects Facebook URLs', () => {
    expect(detectPlatformFromUrl('https://www.facebook.com/watch/?v=10153231379946729')).toBe('facebook');
    expect(detectPlatformFromUrl('https://fb.watch/abc123/')).toBe('facebook');
    expect(detectPlatformFromUrl('https://m.facebook.com/story.php?id=1')).toBe('facebook');
  });

  it('detects Instagram URLs', () => {
    expect(detectPlatformFromUrl('https://www.instagram.com/reel/CxExampleReel/')).toBe('instagram');
    expect(detectPlatformFromUrl('https://instagram.com/p/CxPost123/')).toBe('instagram');
    expect(detectPlatformFromUrl('https://instagr.am/p/CxPost123/')).toBe('instagram');
  });

  it('returns null for unsupported or empty inputs', () => {
    expect(detectPlatformFromUrl('')).toBeNull();
    expect(detectPlatformFromUrl('   ')).toBeNull();
    expect(detectPlatformFromUrl('https://vimeo.com/123456')).toBeNull();
    expect(detectPlatformFromUrl('not a url at all')).toBeNull();
  });
});

describe('isValidHttpUrl', () => {
  it('validates http and https URLs only', () => {
    expect(isValidHttpUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toBe(true);
    expect(isValidHttpUrl('http://youtu.be/jNQXAC9IVRw')).toBe(true);
    expect(isValidHttpUrl('ftp://example.com/file')).toBe(false);
    expect(isValidHttpUrl('just text')).toBe(false);
    expect(isValidHttpUrl('')).toBe(false);
  });
});

describe('formatDuration', () => {
  it('formats seconds as MM:SS and H:MM:SS', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(19)).toBe('00:19');
    expect(formatDuration(868)).toBe('14:28');
    expect(formatDuration(3661)).toBe('1:01:01');
  });

  it('returns empty string for null or invalid values', () => {
    expect(formatDuration(null)).toBe('');
    expect(formatDuration(-5)).toBe('');
    expect(formatDuration(Number.NaN)).toBe('');
  });
});

describe('formatFileSize', () => {
  it('formats bytes into KB, MB, and GB', () => {
    expect(formatFileSize(512 * 1024)).toBe('~512 KB');
    expect(formatFileSize(8.5 * 1024 * 1024)).toBe('~8.5 MB');
    expect(formatFileSize(84 * 1024 * 1024)).toBe('~84 MB');
    expect(formatFileSize(1.5 * 1024 * 1024 * 1024)).toBe('~1.5 GB');
  });

  it('returns null for empty or non-positive sizes', () => {
    expect(formatFileSize(null)).toBeNull();
    expect(formatFileSize(0)).toBeNull();
    expect(formatFileSize(-100)).toBeNull();
  });
});

describe('formatVideoQualityOption', () => {
  it('appends approximate file size when available', () => {
    expect(
      formatVideoQualityOption({
        height: 1080,
        label: '1080p Full HD',
        filesizeApprox: 84 * 1024 * 1024,
      })
    ).toBe('1080p Full HD (~84 MB)');
  });

  it('keeps label as-is when filesizeApprox is null or already present', () => {
    expect(
      formatVideoQualityOption({
        height: 720,
        label: '720p HD',
        filesizeApprox: null,
      })
    ).toBe('720p HD');

    expect(
      formatVideoQualityOption({
        height: 720,
        label: '720p HD (~42 MB)',
        filesizeApprox: 42 * 1024 * 1024,
      })
    ).toBe('720p HD (~42 MB)');
  });
});

describe('buildDownloadButtonLabel', () => {
  it('formats labels for MP4, MP3, and active download state', () => {
    expect(
      buildDownloadButtonLabel({
        isDownloading: false,
        format: 'mp4',
        selectedVideoHeight: 1080,
        selectedAudioBitrate: 320,
      })
    ).toBe('Descargar MP4 (1080p)');

    expect(
      buildDownloadButtonLabel({
        isDownloading: false,
        format: 'mp4',
        selectedVideoHeight: null,
        selectedAudioBitrate: 320,
      })
    ).toBe('Descargar MP4 (Mejor calidad)');

    expect(
      buildDownloadButtonLabel({
        isDownloading: false,
        format: 'mp3',
        selectedVideoHeight: 1080,
        selectedAudioBitrate: 320,
      })
    ).toBe('Descargar MP3 (320 kbps)');

    expect(
      buildDownloadButtonLabel({
        isDownloading: false,
        format: 'image',
        selectedVideoHeight: null,
        selectedAudioBitrate: 320,
        selectedImageFormat: 'jpg',
      })
    ).toBe('Descargar Imagen (JPG)');

    expect(
      buildDownloadButtonLabel({
        isDownloading: false,
        format: 'image',
        selectedVideoHeight: null,
        selectedAudioBitrate: 320,
        selectedImageFormat: 'png',
      })
    ).toBe('Descargar Imagen (PNG)');

    expect(
      buildDownloadButtonLabel({
        isDownloading: true,
        format: 'mp4',
        selectedVideoHeight: 1080,
        selectedAudioBitrate: 320,
      })
    ).toBe('Descargando...');
  });
});

describe('progress and filename helpers', () => {
  it('formats progress stats and phase labels', () => {
    expect(
      formatProgressStats({ percent: 48.2, speed: '8.4 MB/s', eta: '00:07' })
    ).toBe('48% · 8.4 MB/s · 00:07');
    expect(formatProgressStats({ percent: 100, speed: null, eta: null })).toBe('100%');

    expect(getProgressPhaseLabel('downloading', 'mp4')).toBe('Descargando video y audio...');
    expect(getProgressPhaseLabel('processing', 'mp3')).toBe('Convirtiendo a MP3 (FFmpeg)...');
    expect(getProgressPhaseLabel('downloading', 'image')).toBe('Descargando imagen...');
    expect(getProgressPhaseLabel('processing', 'image')).toBe('Convirtiendo imagen (FFmpeg)...');
  });

  it('extracts filenames and folder names from Windows and POSIX paths', () => {
    expect(extractFilename('C:\\Users\\matias\\Downloads\\video.mp4')).toBe('video.mp4');
    expect(extractFilename('/tmp/audio.mp3')).toBe('audio.mp3');
    expect(extractFolderName('C:\\Users\\matias\\Downloads\\')).toBe('Downloads');
    expect(extractFolderName('/home/user/Videos')).toBe('Videos');
  });
});

describe('classifyMediaError', () => {
  it('maps known errors to calm Spanish titles and messages with technical details', () => {
    const botErr = classifyMediaError(
      "ERROR: [youtube] abc: Sign in to confirm you're not a bot.",
      { platform: 'youtube', format: 'mp4', url: 'https://youtu.be/abc' }
    );
    expect(botErr.title).toBe('Verificación de sesión requerida');
    expect(botErr.message).toContain('YouTube pidió verificar tu sesión');
    expect(botErr.technicalDetail).toContain(`MediaFetch v${APP_VERSION}`);
    expect(botErr.technicalDetail).toContain('Plataforma: youtube');
    expect(botErr.technicalDetail).toContain('Formato: mp4');
    expect(botErr.technicalDetail).toContain('Sign in to confirm');

    const lockErr = classifyMediaError('ERROR: Could not copy Chrome cookie database (DPAPI)');
    expect(lockErr.title).toBe('Cookies del navegador bloqueadas');
    expect(lockErr.message).toContain('Windows bloqueó la lectura de cookies');

    const privErr = classifyMediaError('ERROR: [instagram] p/123: This video is private.');
    expect(privErr.title).toBe('Contenido privado o no disponible');

    const fmtErr = classifyMediaError('ERROR: Requested format is not available.');
    expect(fmtErr.title).toBe('Formato o calidad no disponible');

    const netErr = classifyMediaError('ERROR: Unable to download webpage: timed out');
    expect(netErr.title).toBe('Problema de conexión');

    const urlErr = classifyMediaError('Invalid URL format.');
    expect(urlErr.title).toBe('Enlace no válido o no compatible');
  });

  it('never leaks raw English yt-dlp stack traces into user-facing fallback messages', () => {
    const raw = 'Traceback (most recent call last): yt_dlp.utils.ExtractorError: --cookies-from-browser failed';
    const err = classifyMediaError(raw, { platform: 'facebook', format: 'mp4' });
    expect(err.title).toBe('No pudimos procesar este contenido');
    expect(err.message).not.toContain('Traceback');
    expect(err.message).not.toContain('ExtractorError');
    expect(err.technicalDetail).toContain(raw);
  });
});

describe('formatMediaError', () => {
  it('returns friendly Spanish guidance for YouTube bot verification errors', () => {
    const expected =
      'YouTube pidió verificar tu sesión. Elegí un navegador (recomendado: Firefox) o un archivo cookies.txt en «Sesión» más abajo y volvé a intentar.';

    expect(
      formatMediaError("ERROR: [youtube] abc: Sign in to confirm you're not a bot.")
    ).toBe(expected);
    expect(formatMediaError('Please prove you are not a bot')).toBe(expected);
  });

  it('returns friendly Spanish guidance for Windows locked browser cookie errors', () => {
    const expected =
      'Windows bloqueó la lectura de cookies de ese navegador mientras está abierto. Cerralo o usá Firefox / un archivo cookies.txt.';

    expect(formatMediaError('ERROR: Could not copy Chrome cookie database.')).toBe(expected);
    expect(formatMediaError('Failed to decrypt with DPAPI')).toBe(expected);
    expect(formatMediaError('sqlite3.OperationalError: database is locked')).toBe(expected);
    expect(formatMediaError('App-Bound Encryption prevented cookie decryption')).toBe(expected);
  });

  it('cleans generic error prefixes while preserving unknown messages', () => {
    expect(formatMediaError('  ERROR: Video unavailable  ')).toBe('Video unavailable');
    expect(formatMediaError('Video privado')).toBe('Video privado');
    expect(formatMediaError('   ')).toBe('');
  });
});
