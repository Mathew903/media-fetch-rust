import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AUDIO_QUALITIES,
  type AudioBitrate,
  type CookieBrowser,
  type CookieSource,
  type DependenciesStatus,
  type DownloadProgressEvent,
  type MediaFormat,
  type MediaInfo,
  type Platform,
  type RecentDownload,
  detectPlatformFromUrl,
  extractFilename,
  formatMediaError,
  isValidHttpUrl,
  normalizeUrlInput,
} from '../domain/media';
import { type MediaService, tauriMediaService } from '../services/tauriMediaService';

export type PreviewStatus = 'empty' | 'loading' | 'ready' | 'error';

const OUTPUT_DIR_STORAGE_KEY = 'mediafetch:outputDir';
const COOKIE_SOURCE_STORAGE_KEY = 'mediafetch.cookieSource';
const ALLOWED_COOKIE_BROWSERS: readonly CookieBrowser[] = [
  'firefox',
  'chrome',
  'edge',
  'brave',
  'opera',
];

function getStoredOutputDir(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(OUTPUT_DIR_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveOutputDir(dir: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(OUTPUT_DIR_STORAGE_KEY, dir);
  } catch {
    // Ignore storage errors
  }
}

function getStoredCookieSource(): CookieSource {
  if (typeof window === 'undefined') return { mode: 'none' };
  try {
    const raw = window.localStorage.getItem(COOKIE_SOURCE_STORAGE_KEY);
    if (!raw) return { mode: 'none' };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || !('mode' in parsed)) {
      return { mode: 'none' };
    }
    const candidate = parsed as Record<string, unknown>;
    if (candidate.mode === 'none') {
      return { mode: 'none' };
    }
    if (
      candidate.mode === 'browser' &&
      typeof candidate.browser === 'string' &&
      ALLOWED_COOKIE_BROWSERS.includes(candidate.browser as CookieBrowser)
    ) {
      return { mode: 'browser', browser: candidate.browser as CookieBrowser };
    }
    if (candidate.mode === 'file' && typeof candidate.path === 'string') {
      return { mode: 'file', path: candidate.path };
    }
    return { mode: 'none' };
  } catch {
    return { mode: 'none' };
  }
}

function saveCookieSource(source: CookieSource): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COOKIE_SOURCE_STORAGE_KEY, JSON.stringify(source));
  } catch {
    // Ignore storage errors
  }
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return formatMediaError(error);
  if (error instanceof Error && error.message.trim()) return formatMediaError(error.message);
  return fallback;
}

export function useMediaDownloader(service: MediaService = tauriMediaService) {
  const [dependencies, setDependencies] = useState<DependenciesStatus | null>(null);
  const [platform, setPlatform] = useState<Platform>('youtube');
  const [url, setUrl] = useState<string>('');
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>('empty');
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [format, setFormat] = useState<MediaFormat>('mp4');
  const [selectedVideoHeight, setSelectedVideoHeight] = useState<number | null>(null);
  const [selectedAudioBitrate, setSelectedAudioBitrate] = useState<AudioBitrate>(320);
  const [outputDir, setOutputDir] = useState<string>(getStoredOutputDir);
  const [cookieSource, setCookieSource] = useState<CookieSource>(getStoredCookieSource);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const [activeDownloadId, setActiveDownloadId] = useState<string | null>(null);
  const [progress, setProgress] = useState<DownloadProgressEvent | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [recentDownloads, setRecentDownloads] = useState<RecentDownload[]>([]);

  const fetchSeqRef = useRef(0);
  const activeDownloadIdRef = useRef<string | null>(null);
  const activeMetaRef = useRef<{
    title: string;
    platform: Platform;
    format: MediaFormat;
    qualityLabel: string;
  } | null>(null);

  useEffect(() => {
    activeDownloadIdRef.current = activeDownloadId;
  }, [activeDownloadId]);

  // Load dependencies and default download directory on mount
  useEffect(() => {
    let cancelled = false;

    service
      .checkDependencies()
      .then((deps) => {
        if (!cancelled) {
          setDependencies(deps);
        }
      })
      .catch(() => {
        // Non-fatal in preview/non-Tauri contexts
      });

    if (!getStoredOutputDir()) {
      service
        .getDefaultDownloadDir()
        .then((dir) => {
          if (!cancelled && dir) {
            setOutputDir(dir);
            saveOutputDir(dir);
          }
        })
        .catch(() => {
          // Ignore if unavailable
        });
    }

    return () => {
      cancelled = true;
    };
  }, [service]);

  // Subscribe to download-progress events
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    service
      .onDownloadProgress((event) => {
        if (disposed) return;
        if (
          activeDownloadIdRef.current !== null &&
          event.downloadId !== activeDownloadIdRef.current
        ) {
          return;
        }

        setProgress(event);

        if (event.status === 'completed') {
          setIsDownloading(false);
          setActiveDownloadId(null);
          activeDownloadIdRef.current = null;
          setDownloadError(null);

          const meta = activeMetaRef.current;
          const filePath = event.filePath ?? '';
          if (filePath) {
            const recentItem: RecentDownload = {
              id: event.downloadId,
              title: meta ? `${meta.title}.${meta.format}` : extractFilename(filePath),
              platform: meta?.platform ?? 'youtube',
              format: meta?.format ?? 'mp4',
              qualityLabel: meta?.qualityLabel ?? '',
              filePath,
              completedAt: Date.now(),
            };
            setRecentDownloads((prev) => [recentItem, ...prev]);
          }
          activeMetaRef.current = null;
        } else if (event.status === 'cancelled') {
          setIsDownloading(false);
          setActiveDownloadId(null);
          activeDownloadIdRef.current = null;
          activeMetaRef.current = null;
          setProgress(null);
        } else if (event.status === 'error') {
          setIsDownloading(false);
          setActiveDownloadId(null);
          activeDownloadIdRef.current = null;
          activeMetaRef.current = null;
          setDownloadError(
            event.error ? formatMediaError(event.error) : 'No se pudo completar la descarga.'
          );
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Non-fatal outside Tauri runtime
      });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [service]);

  const handlePlatformChange = useCallback((nextPlatform: Platform) => {
    setPlatform(nextPlatform);
  }, []);

  const handleUrlChange = useCallback((nextUrl: string) => {
    setUrl(nextUrl);
    setDownloadError(null);

    const detected = detectPlatformFromUrl(nextUrl);
    if (detected) {
      setPlatform(detected);
    }

    if (!normalizeUrlInput(nextUrl)) {
      fetchSeqRef.current += 1;
      setPreviewStatus('empty');
      setPreviewError(null);
      setMediaInfo(null);
      setSelectedVideoHeight(null);
    }
  }, []);

  const handleFetchInfo = useCallback(
    async (explicitUrl?: string) => {
      const targetUrl = normalizeUrlInput(explicitUrl ?? url);
      if (!targetUrl) {
        setPreviewStatus('empty');
        setPreviewError(null);
        setMediaInfo(null);
        return;
      }

      if (!isValidHttpUrl(targetUrl)) {
        setPreviewStatus('error');
        setPreviewError('Ingresá una URL válida que empiece con http:// o https://.');
        setMediaInfo(null);
        return;
      }

      const detected = detectPlatformFromUrl(targetUrl);
      if (detected) {
        setPlatform(detected);
      }

      const requestSeq = ++fetchSeqRef.current;
      setPreviewStatus('loading');
      setPreviewError(null);
      setDownloadError(null);

      try {
        const info = await service.fetchMediaInfo(targetUrl, cookieSource);
        if (requestSeq !== fetchSeqRef.current) {
          return;
        }

        setMediaInfo(info);
        setPlatform(info.platform);
        setSelectedVideoHeight(
          info.videoQualities.length > 0 ? info.videoQualities[0].height : null
        );
        setPreviewStatus('ready');
      } catch (err) {
        if (requestSeq !== fetchSeqRef.current) {
          return;
        }
        setMediaInfo(null);
        setPreviewStatus('error');
        setPreviewError(
          toErrorMessage(err, 'No se pudo obtener la información del enlace. Revisá la URL e intentá de nuevo.')
        );
      }
    },
    [cookieSource, service, url]
  );

  const handlePasteFromClipboard = useCallback(async () => {
    try {
      const text = normalizeUrlInput(await service.readClipboardText());
      if (!text) return;
      setUrl(text);
      const detected = detectPlatformFromUrl(text);
      if (detected) {
        setPlatform(detected);
      }
      await handleFetchInfo(text);
    } catch {
      setPreviewStatus('error');
      setPreviewError('No se pudo leer el portapapeles.');
    }
  }, [handleFetchInfo, service]);

  const handleClear = useCallback(() => {
    fetchSeqRef.current += 1;
    setUrl('');
    setPreviewStatus('empty');
    setPreviewError(null);
    setMediaInfo(null);
    setSelectedVideoHeight(null);
    setDownloadError(null);
  }, []);

  const handlePickFolder = useCallback(async () => {
    try {
      const picked = await service.pickDownloadDir(outputDir || undefined);
      if (picked) {
        setOutputDir(picked);
        saveOutputDir(picked);
      }
    } catch {
      // Ignore user cancellation / dialog failure
    }
  }, [outputDir, service]);

  const handleCookieSourceChange = useCallback((next: CookieSource) => {
    setCookieSource(next);
    saveCookieSource(next);
  }, []);

  const handlePickCookiesFile = useCallback(async () => {
    try {
      const picked = await service.pickCookiesFile();
      if (picked) {
        const next: CookieSource = { mode: 'file', path: picked };
        setCookieSource(next);
        saveCookieSource(next);
      }
    } catch {
      // Ignore user cancellation / dialog failure
    }
  }, [service]);

  const handleStartDownload = useCallback(async () => {
    if (!mediaInfo || isDownloading) return;

    const targetDir = outputDir.trim();
    if (!targetDir) {
      setDownloadError('Seleccioná una carpeta de destino antes de descargar.');
      return;
    }

    setDownloadError(null);
    setIsDownloading(true);
    setProgress({
      downloadId: '',
      status: 'starting',
      percent: 0,
      speed: null,
      eta: null,
      filePath: null,
      error: null,
    });

    const audioOption = AUDIO_QUALITIES.find((q) => q.value === selectedAudioBitrate);
    const qualityLabel =
      format === 'mp4'
        ? selectedVideoHeight
          ? `MP4 ${selectedVideoHeight}p`
          : 'MP4 Mejor calidad'
        : `MP3 ${audioOption?.shortLabel ?? `${selectedAudioBitrate} kbps`}`;

    activeMetaRef.current = {
      title: mediaInfo.title,
      platform: mediaInfo.platform,
      format,
      qualityLabel,
    };

    try {
      const downloadId = await service.startDownload({
        url: mediaInfo.webpageUrl || normalizeUrlInput(url),
        platform: mediaInfo.platform,
        format,
        videoHeight: format === 'mp4' ? selectedVideoHeight : null,
        audioBitrate: format === 'mp3' ? selectedAudioBitrate : null,
        outputDir: targetDir,
        cookies: cookieSource,
      });

      setActiveDownloadId(downloadId);
      activeDownloadIdRef.current = downloadId;
    } catch (err) {
      setIsDownloading(false);
      setActiveDownloadId(null);
      activeDownloadIdRef.current = null;
      activeMetaRef.current = null;
      setProgress(null);
      setDownloadError(toErrorMessage(err, 'No se pudo iniciar la descarga.'));
    }
  }, [cookieSource, format, isDownloading, mediaInfo, outputDir, selectedAudioBitrate, selectedVideoHeight, service, url]);

  const handleCancelDownload = useCallback(async () => {
    const id = activeDownloadIdRef.current;
    if (!id) return;
    try {
      await service.cancelDownload(id);
    } catch (err) {
      setDownloadError(toErrorMessage(err, 'No se pudo cancelar la descarga.'));
    }
  }, [service]);

  const handleOpenFile = useCallback(
    async (filePath: string) => {
      try {
        await service.openFile(filePath);
      } catch (err) {
        setDownloadError(toErrorMessage(err, 'No se pudo abrir el archivo.'));
      }
    },
    [service]
  );

  const handleRevealInExplorer = useCallback(
    async (filePath: string) => {
      try {
        await service.revealInExplorer(filePath);
      } catch (err) {
        setDownloadError(toErrorMessage(err, 'No se pudo abrir la carpeta.'));
      }
    },
    [service]
  );

  return {
    dependencies,
    platform,
    url,
    previewStatus,
    previewError,
    mediaInfo,
    format,
    selectedVideoHeight,
    selectedAudioBitrate,
    outputDir,
    cookieSource,
    isDownloading,
    progress,
    downloadError,
    recentDownloads,
    setFormat,
    setSelectedVideoHeight,
    setSelectedAudioBitrate,
    handlePlatformChange,
    handleUrlChange,
    handleFetchInfo,
    handlePasteFromClipboard,
    handleClear,
    handlePickFolder,
    handleCookieSourceChange,
    handlePickCookiesFile,
    handleStartDownload,
    handleCancelDownload,
    handleOpenFile,
    handleRevealInExplorer,
  };
}
