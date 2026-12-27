import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AUDIO_QUALITIES,
  type AppError,
  type AudioBitrate,
  type CookieBrowser,
  type CookieSource,
  type DependenciesStatus,
  type DownloadProgressEvent,
  type ImageFormat,
  type MediaFormat,
  type MediaInfo,
  type Platform,
  type RecentDownload,
  classifyMediaError,
  detectPlatformFromUrl,
  extractFilename,
  isValidHttpUrl,
  normalizeUrlInput,
} from '../domain/media';
import { type MediaService, activeMediaService, isTauriRuntime } from '../services/tauriMediaService';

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

function extractRawError(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

export function useMediaDownloader(service: MediaService = activeMediaService) {
  const [dependencies, setDependencies] = useState<DependenciesStatus | null>(null);
  const [platform, setPlatform] = useState<Platform>('youtube');
  const [url, setUrl] = useState<string>('');
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>('empty');
  const [previewError, setPreviewError] = useState<AppError | null>(null);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [format, setFormat] = useState<MediaFormat>('mp4');
  const [selectedVideoHeight, setSelectedVideoHeight] = useState<number | null>(null);
  const [selectedAudioBitrate, setSelectedAudioBitrate] = useState<AudioBitrate>(320);
  const [selectedImageFormat, setSelectedImageFormat] = useState<ImageFormat>('jpg');
  const [outputDir, setOutputDir] = useState<string>(() => {
    const stored = getStoredOutputDir();
    if (stored) return stored;
    return isTauriRuntime() ? '' : 'web';
  });
  const [cookieSource, setCookieSource] = useState<CookieSource>(getStoredCookieSource);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const [activeDownloadId, setActiveDownloadId] = useState<string | null>(null);
  const [progress, setProgress] = useState<DownloadProgressEvent | null>(null);
  const [downloadError, setDownloadError] = useState<AppError | null>(null);
  const [completedDownload, setCompletedDownload] = useState<RecentDownload | null>(null);
  const [recentDownloads, setRecentDownloads] = useState<RecentDownload[]>([]);

  const fetchSeqRef = useRef(0);
  const activeDownloadIdRef = useRef<string | null>(null);
  const outputDirRef = useRef<string>(outputDir);
  const activeMetaRef = useRef<{
    title: string;
    platform: Platform;
    format: MediaFormat;
    qualityLabel: string;
    ext: string;
    url: string;
  } | null>(null);

  useEffect(() => {
    activeDownloadIdRef.current = activeDownloadId;
  }, [activeDownloadId]);

  useEffect(() => {
    outputDirRef.current = outputDir;
  }, [outputDir]);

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
          const rawPath = event.filePath?.trim() ?? '';
          const resolvedPath = rawPath || outputDirRef.current;
          const isApiFileUrl = rawPath.startsWith('/api/file/');
          const displayTitle =
            rawPath && !isApiFileUrl
              ? extractFilename(rawPath)
              : meta
                ? `${meta.title}.${meta.ext}`
                : 'Descarga completada';

          const recentItem: RecentDownload = {
            id: event.downloadId || `dl-${Date.now()}`,
            title: displayTitle,
            platform: meta?.platform ?? 'youtube',
            format: meta?.format ?? 'mp4',
            qualityLabel: meta?.qualityLabel ?? '',
            filePath: resolvedPath,
            completedAt: Date.now(),
          };
          setCompletedDownload(recentItem);
          setRecentDownloads((prev) => [recentItem, ...prev]);
          activeMetaRef.current = null;
        } else if (event.status === 'cancelled') {
          setIsDownloading(false);
          setActiveDownloadId(null);
          activeDownloadIdRef.current = null;
          activeMetaRef.current = null;
          setProgress(null);
        } else if (event.status === 'error') {
          const meta = activeMetaRef.current;
          setIsDownloading(false);
          setActiveDownloadId(null);
          activeDownloadIdRef.current = null;
          activeMetaRef.current = null;
          setDownloadError(
            classifyMediaError(
              event.error || 'No se pudo completar la descarga.',
              {
                platform: meta?.platform,
                format: meta?.format,
                url: meta?.url,
              }
            )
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
    if (nextPlatform === 'youtube') {
      setFormat((prev) => (prev === 'image' ? 'mp4' : prev));
    }
  }, []);

  const handleUrlChange = useCallback((nextUrl: string) => {
    setUrl(nextUrl);
    setDownloadError(null);

    const detected = detectPlatformFromUrl(nextUrl);
    if (detected) {
      setPlatform(detected);
      if (detected === 'youtube') {
        setFormat((prev) => (prev === 'image' ? 'mp4' : prev));
      }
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
      setCompletedDownload(null);

      if (!targetUrl) {
        setPreviewStatus('empty');
        setPreviewError(null);
        setMediaInfo(null);
        return;
      }

      if (!isValidHttpUrl(targetUrl)) {
        setPreviewStatus('error');
        setPreviewError(
          classifyMediaError('Invalid URL format', {
            platform,
            format,
            url: targetUrl,
          })
        );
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
        if (info.mediaKind === 'image') {
          setFormat('image');
        } else if (info.platform === 'youtube') {
          setFormat((prev) => (prev === 'image' ? 'mp4' : prev));
        }
        setPreviewStatus('ready');
      } catch (err) {
        if (requestSeq !== fetchSeqRef.current) {
          return;
        }
        setMediaInfo(null);
        setPreviewStatus('error');
        setPreviewError(
          classifyMediaError(
            extractRawError(
              err,
              'No se pudo obtener la información del enlace.'
            ),
            {
              platform: detected ?? platform,
              format,
              url: targetUrl,
            }
          )
        );
      }
    },
    [cookieSource, format, platform, service, url]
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
    } catch (err) {
      setPreviewStatus('error');
      setPreviewError(
        classifyMediaError(extractRawError(err, 'No se pudo leer el portapapeles.'), {
          platform,
          format,
        })
      );
    }
  }, [format, handleFetchInfo, platform, service]);

  const handleClear = useCallback(() => {
    fetchSeqRef.current += 1;
    setUrl('');
    setPreviewStatus('empty');
    setPreviewError(null);
    setMediaInfo(null);
    setSelectedVideoHeight(null);
    setDownloadError(null);
    setCompletedDownload(null);
  }, []);

  const handleDismissCompleted = useCallback(() => {
    setCompletedDownload(null);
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
      setDownloadError(
        classifyMediaError('Output directory is empty', {
          platform: mediaInfo.platform,
          format,
          url: mediaInfo.webpageUrl || normalizeUrlInput(url),
        })
      );
      return;
    }

    setDownloadError(null);
    setCompletedDownload(null);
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
      format === 'image'
        ? `Imagen ${selectedImageFormat.toUpperCase()}`
        : format === 'mp4'
          ? selectedVideoHeight
            ? `MP4 ${selectedVideoHeight}p`
            : 'MP4 Mejor calidad'
          : `MP3 ${audioOption?.shortLabel ?? `${selectedAudioBitrate} kbps`}`;

    const ext = format === 'image' ? selectedImageFormat : format;
    const targetUrl = mediaInfo.webpageUrl || normalizeUrlInput(url);

    activeMetaRef.current = {
      title: mediaInfo.title,
      platform: mediaInfo.platform,
      format,
      qualityLabel,
      ext,
      url: targetUrl,
    };

    try {
      const downloadId = await service.startDownload({
        url: targetUrl,
        platform: mediaInfo.platform,
        format,
        videoHeight: format === 'mp4' ? selectedVideoHeight : null,
        audioBitrate: format === 'mp3' ? selectedAudioBitrate : null,
        outputDir: targetDir,
        cookies: cookieSource,
        imageFormat: format === 'image' ? selectedImageFormat : null,
        imageUrl: format === 'image' ? (mediaInfo.imageUrl ?? mediaInfo.thumbnailUrl ?? null) : null,
        title: mediaInfo.title,
      });

      setActiveDownloadId(downloadId);
      activeDownloadIdRef.current = downloadId;
    } catch (err) {
      setIsDownloading(false);
      setActiveDownloadId(null);
      activeDownloadIdRef.current = null;
      activeMetaRef.current = null;
      setProgress(null);
      setDownloadError(
        classifyMediaError(extractRawError(err, 'No se pudo iniciar la descarga.'), {
          platform: mediaInfo.platform,
          format,
          url: targetUrl,
        })
      );
    }
  }, [
    cookieSource,
    format,
    isDownloading,
    mediaInfo,
    outputDir,
    selectedAudioBitrate,
    selectedImageFormat,
    selectedVideoHeight,
    service,
    url,
  ]);

  const handleCancelDownload = useCallback(async () => {
    const id = activeDownloadIdRef.current;
    if (!id) return;
    try {
      await service.cancelDownload(id);
    } catch (err) {
      setDownloadError(
        classifyMediaError(extractRawError(err, 'No se pudo cancelar la descarga.'), {
          platform,
          format,
        })
      );
    }
  }, [format, platform, service]);

  const handleOpenFile = useCallback(
    async (filePath: string) => {
      try {
        await service.openFile(filePath);
      } catch (err) {
        setDownloadError(
          classifyMediaError(extractRawError(err, 'No se pudo abrir el archivo.'), {
            platform,
            format,
          })
        );
      }
    },
    [format, platform, service]
  );

  const handleRevealInExplorer = useCallback(
    async (filePath: string) => {
      try {
        await service.revealInExplorer(filePath);
      } catch (err) {
        setDownloadError(
          classifyMediaError(extractRawError(err, 'No se pudo abrir la carpeta.'), {
            platform,
            format,
          })
        );
      }
    },
    [format, platform, service]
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
    selectedImageFormat,
    outputDir,
    cookieSource,
    isDownloading,
    progress,
    downloadError,
    completedDownload,
    recentDownloads,
    setFormat,
    setSelectedVideoHeight,
    setSelectedAudioBitrate,
    setSelectedImageFormat,
    handlePlatformChange,
    handleUrlChange,
    handleFetchInfo,
    handlePasteFromClipboard,
    handleClear,
    handleDismissCompleted,
    handlePickFolder,
    handleCookieSourceChange,
    handlePickCookiesFile,
    handleStartDownload,
    handleCancelDownload,
    handleOpenFile,
    handleRevealInExplorer,
  };
}
