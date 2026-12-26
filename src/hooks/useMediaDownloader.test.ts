import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadProgressEvent, MediaInfo } from '../domain/media';
import type { MediaService } from '../services/tauriMediaService';
import { useMediaDownloader } from './useMediaDownloader';

const SAMPLE_MEDIA: MediaInfo = {
  id: 'jNQXAC9IVRw',
  title: 'Me at the zoo',
  uploader: 'jawed',
  durationSeconds: 19,
  thumbnailUrl: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
  platform: 'youtube',
  webpageUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
  videoQualities: [
    { height: 1080, label: '1080p Full HD', filesizeApprox: 84 * 1024 * 1024 },
    { height: 720, label: '720p HD', filesizeApprox: 42 * 1024 * 1024 },
  ],
};

function createMockService() {
  let progressListener: ((event: DownloadProgressEvent) => void) | null = null;

  const service: MediaService = {
    checkDependencies: vi.fn().mockResolvedValue({
      ytdlpFound: true,
      ytdlpVersion: '2025.01.01',
      ffmpegFound: true,
    }),
    getDefaultDownloadDir: vi.fn().mockResolvedValue('C:\\Users\\test\\Downloads'),
    fetchMediaInfo: vi.fn().mockResolvedValue(SAMPLE_MEDIA),
    startDownload: vi.fn().mockResolvedValue('dl-1'),
    cancelDownload: vi.fn().mockResolvedValue(undefined),
    revealInExplorer: vi.fn().mockResolvedValue(undefined),
    openFile: vi.fn().mockResolvedValue(undefined),
    pickDownloadDir: vi.fn().mockResolvedValue('D:\\Videos'),
    pickCookiesFile: vi.fn().mockResolvedValue('C:\\Users\\test\\cookies.txt'),
    readClipboardText: vi.fn().mockResolvedValue('https://www.instagram.com/reel/CxExample/'),
    onDownloadProgress: vi.fn().mockImplementation(async (handler) => {
      progressListener = handler;
      return () => {
        progressListener = null;
      };
    }),
  };

  return {
    service,
    emitProgress(event: DownloadProgressEvent) {
      progressListener?.(event);
    },
  };
}

describe('useMediaDownloader', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('loads default download directory and dependencies on mount', async () => {
    const { service } = createMockService();
    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
      expect(result.current.dependencies?.ytdlpFound).toBe(true);
    });

    expect(result.current.previewStatus).toBe('empty');
    expect(result.current.recentDownloads).toEqual([]);
  });

  it('auto-switches platform silently when URL changes and fetches metadata', async () => {
    const { service } = createMockService();
    const { result } = renderHook(() => useMediaDownloader(service));

    act(() => {
      result.current.handleUrlChange('https://www.facebook.com/watch/?v=12345');
    });

    expect(result.current.platform).toBe('facebook');

    await act(async () => {
      await result.current.handleFetchInfo('https://www.youtube.com/watch?v=jNQXAC9IVRw');
    });

    expect(service.fetchMediaInfo).toHaveBeenCalledWith(
      'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      { mode: 'none' }
    );
    expect(result.current.previewStatus).toBe('ready');
    expect(result.current.mediaInfo?.title).toBe('Me at the zoo');
    expect(result.current.platform).toBe('youtube');
    expect(result.current.selectedVideoHeight).toBe(1080);
  });

  it('auto-fetches and switches platform on clipboard paste', async () => {
    const { service } = createMockService();
    vi.mocked(service.fetchMediaInfo).mockResolvedValueOnce({
      ...SAMPLE_MEDIA,
      platform: 'instagram',
      title: 'Reel de prueba',
      webpageUrl: 'https://www.instagram.com/reel/CxExample/',
    });

    const { result } = renderHook(() => useMediaDownloader(service));

    await act(async () => {
      await result.current.handlePasteFromClipboard();
    });

    expect(result.current.url).toBe('https://www.instagram.com/reel/CxExample/');
    expect(result.current.platform).toBe('instagram');
    expect(result.current.previewStatus).toBe('ready');
    expect(result.current.mediaInfo?.title).toBe('Reel de prueba');
  });

  it('handles fetch errors and clears state cleanly', async () => {
    const { service } = createMockService();
    vi.mocked(service.fetchMediaInfo).mockRejectedValueOnce(new Error('Video privado'));

    const { result } = renderHook(() => useMediaDownloader(service));

    await act(async () => {
      await result.current.handleFetchInfo('https://www.youtube.com/watch?v=private');
    });

    expect(result.current.previewStatus).toBe('error');
    expect(result.current.previewError?.title).toBe('Contenido privado o no disponible');
    expect(result.current.previewError?.technicalDetail).toContain('Video privado');

    act(() => {
      result.current.handleClear();
    });

    expect(result.current.url).toBe('');
    expect(result.current.previewStatus).toBe('empty');
    expect(result.current.previewError).toBeNull();
  });

  it('runs full download lifecycle and records completed item in completionCard and recentDownloads', async () => {
    const { service, emitProgress } = createMockService();
    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
    });

    await act(async () => {
      await result.current.handleFetchInfo(SAMPLE_MEDIA.webpageUrl);
    });

    await act(async () => {
      await result.current.handleStartDownload();
    });

    expect(service.startDownload).toHaveBeenCalledWith({
      url: SAMPLE_MEDIA.webpageUrl,
      platform: 'youtube',
      format: 'mp4',
      videoHeight: 1080,
      audioBitrate: null,
      outputDir: 'C:\\Users\\test\\Downloads',
      cookies: { mode: 'none' },
      imageFormat: null,
      imageUrl: null,
      title: 'Me at the zoo',
    });
    expect(result.current.isDownloading).toBe(true);

    act(() => {
      emitProgress({
        downloadId: 'dl-1',
        status: 'downloading',
        percent: 55,
        speed: '7.5 MB/s',
        eta: '00:04',
        filePath: null,
        error: null,
      });
    });

    expect(result.current.progress?.percent).toBe(55);

    act(() => {
      emitProgress({
        downloadId: 'dl-1',
        status: 'completed',
        percent: 100,
        speed: null,
        eta: null,
        filePath: 'C:\\Users\\test\\Downloads\\Me at the zoo.mp4',
        error: null,
      });
    });

    expect(result.current.isDownloading).toBe(false);
    expect(result.current.completedDownload?.title).toBe('Me at the zoo.mp4');
    expect(result.current.recentDownloads).toHaveLength(1);
    expect(result.current.recentDownloads[0].title).toBe('Me at the zoo.mp4');
    expect(result.current.recentDownloads[0].filePath).toBe(
      'C:\\Users\\test\\Downloads\\Me at the zoo.mp4'
    );

    act(() => {
      result.current.handleDismissCompleted();
    });
    expect(result.current.completedDownload).toBeNull();
  });

  it('always creates completedDownload and recentDownload even when event.filePath is empty', async () => {
    const { service, emitProgress } = createMockService();
    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
    });

    await act(async () => {
      await result.current.handleFetchInfo(SAMPLE_MEDIA.webpageUrl);
    });

    await act(async () => {
      await result.current.handleStartDownload();
    });

    act(() => {
      emitProgress({
        downloadId: 'dl-1',
        status: 'completed',
        percent: 100,
        speed: null,
        eta: null,
        filePath: null,
        error: null,
      });
    });

    expect(result.current.completedDownload).not.toBeNull();
    expect(result.current.completedDownload?.filePath).toBe('C:\\Users\\test\\Downloads');
    expect(result.current.recentDownloads).toHaveLength(1);
  });

  it('auto-selects image format for Instagram photo posts and passes image fields to startDownload', async () => {
    const { service } = createMockService();
    vi.mocked(service.fetchMediaInfo).mockResolvedValueOnce({
      id: 'DC8xExample',
      title: 'Foto nocturna',
      uploader: '@estudio.luz',
      durationSeconds: null,
      thumbnailUrl: 'https://cdn.example.com/photo.jpg',
      platform: 'instagram',
      webpageUrl: 'https://www.instagram.com/p/DC8xExample/',
      videoQualities: [],
      mediaKind: 'image',
      imageUrl: 'https://cdn.example.com/photo.jpg',
    });

    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
    });

    await act(async () => {
      await result.current.handleFetchInfo('https://www.instagram.com/p/DC8xExample/');
    });

    expect(result.current.format).toBe('image');

    act(() => {
      result.current.setSelectedImageFormat('png');
    });

    await act(async () => {
      await result.current.handleStartDownload();
    });

    expect(service.startDownload).toHaveBeenCalledWith({
      url: 'https://www.instagram.com/p/DC8xExample/',
      platform: 'instagram',
      format: 'image',
      videoHeight: null,
      audioBitrate: null,
      outputDir: 'C:\\Users\\test\\Downloads',
      cookies: { mode: 'none' },
      imageFormat: 'png',
      imageUrl: 'https://cdn.example.com/photo.jpg',
      title: 'Foto nocturna',
    });

    act(() => {
      result.current.handlePlatformChange('youtube');
    });
    expect(result.current.format).toBe('mp4');
  });

  it('cancels active download and resets downloading state on cancelled event', async () => {
    const { service, emitProgress } = createMockService();
    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
    });

    await act(async () => {
      await result.current.handleFetchInfo(SAMPLE_MEDIA.webpageUrl);
    });

    await act(async () => {
      await result.current.handleStartDownload();
    });

    await act(async () => {
      await result.current.handleCancelDownload();
    });

    expect(service.cancelDownload).toHaveBeenCalledWith('dl-1');

    act(() => {
      emitProgress({
        downloadId: 'dl-1',
        status: 'cancelled',
        percent: 20,
        speed: null,
        eta: null,
        filePath: null,
        error: null,
      });
    });

    expect(result.current.isDownloading).toBe(false);
    expect(result.current.progress).toBeNull();
  });

  it('persists chosen destination folder to localStorage', async () => {
    const { service } = createMockService();
    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
    });

    await act(async () => {
      await result.current.handlePickFolder();
    });

    expect(result.current.outputDir).toBe('D:\\Videos');
    expect(window.localStorage.getItem('mediafetch:outputDir')).toBe('D:\\Videos');
  });

  it('persists cookieSource in localStorage and passes it to fetch and download', async () => {
    const { service } = createMockService();
    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
    });

    act(() => {
      result.current.handleCookieSourceChange({ mode: 'browser', browser: 'firefox' });
    });

    expect(result.current.cookieSource).toEqual({ mode: 'browser', browser: 'firefox' });
    expect(window.localStorage.getItem('mediafetch.cookieSource')).toBe(
      JSON.stringify({ mode: 'browser', browser: 'firefox' })
    );

    await act(async () => {
      await result.current.handleFetchInfo(SAMPLE_MEDIA.webpageUrl);
    });

    expect(service.fetchMediaInfo).toHaveBeenCalledWith(SAMPLE_MEDIA.webpageUrl, {
      mode: 'browser',
      browser: 'firefox',
    });

    await act(async () => {
      await result.current.handlePickCookiesFile();
    });

    expect(result.current.cookieSource).toEqual({
      mode: 'file',
      path: 'C:\\Users\\test\\cookies.txt',
    });

    await act(async () => {
      await result.current.handleStartDownload();
    });

    expect(service.startDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        cookies: { mode: 'file', path: 'C:\\Users\\test\\cookies.txt' },
      })
    );
  });

  it('formats friendly Spanish errors for bot checks and locked browser cookie DBs', async () => {
    const { service, emitProgress } = createMockService();
    vi.mocked(service.fetchMediaInfo).mockRejectedValueOnce(
      "ERROR: [youtube] abc: Sign in to confirm you're not a bot."
    );

    const { result } = renderHook(() => useMediaDownloader(service));

    await waitFor(() => {
      expect(result.current.outputDir).toBe('C:\\Users\\test\\Downloads');
    });

    await act(async () => {
      await result.current.handleFetchInfo(SAMPLE_MEDIA.webpageUrl);
    });

    expect(result.current.previewError?.title).toBe('Verificación de sesión requerida');
    expect(result.current.previewError?.message).toBe(
      'YouTube pidió verificar tu sesión. Elegí un navegador (recomendado: Firefox) o un archivo cookies.txt en «Sesión» más abajo y volvé a intentar.'
    );
    expect(result.current.previewError?.technicalDetail).toContain('Sign in to confirm');

    await act(async () => {
      await result.current.handleFetchInfo(SAMPLE_MEDIA.webpageUrl);
    });

    await act(async () => {
      await result.current.handleStartDownload();
    });

    act(() => {
      emitProgress({
        downloadId: 'dl-1',
        status: 'error',
        percent: 0,
        speed: null,
        eta: null,
        filePath: null,
        error: 'ERROR: Could not copy Chrome cookie database (DPAPI)',
      });
    });

    expect(result.current.downloadError?.title).toBe('Cookies del navegador bloqueadas');
    expect(result.current.downloadError?.message).toBe(
      'Windows bloqueó la lectura de cookies de ese navegador mientras está abierto. Cerralo o usá Firefox / un archivo cookies.txt.'
    );
    expect(result.current.downloadError?.technicalDetail).toContain('DPAPI');
  });
});
