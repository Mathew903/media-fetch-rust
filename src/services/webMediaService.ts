import type {
  DependenciesStatus,
  DownloadProgressEvent,
  DownloadRequest,
  MediaInfo,
} from '../domain/media';
import type { MediaService } from './tauriMediaService';

type ProgressHandler = (event: DownloadProgressEvent) => void;

const progressHandlers = new Set<ProgressHandler>();
const activeEventSources = new Map<string, EventSource>();

const TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'error']);

export function triggerBrowserDownload(fileUrl: string): void {
  if (typeof document === 'undefined' || !fileUrl.trim()) {
    return;
  }
  const link = document.createElement('a');
  link.href = fileUrl;
  link.download = '';
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const data = (await response.json()) as { error?: unknown; message?: unknown };
      if (typeof data.error === 'string' && data.error.trim()) {
        return data.error.trim();
      }
      if (typeof data.message === 'string' && data.message.trim()) {
        return data.message.trim();
      }
    }
    const text = (await response.text()).trim();
    if (text) {
      return text;
    }
  } catch {
    // Fall through to fallback
  }
  return `${fallback} (HTTP ${response.status})`;
}

function emitProgress(event: DownloadProgressEvent): void {
  for (const handler of progressHandlers) {
    handler(event);
  }
}

function closeEventSource(downloadId: string): void {
  const existing = activeEventSources.get(downloadId);
  if (existing) {
    existing.close();
    activeEventSources.delete(downloadId);
  }
}

export const webMediaService: MediaService = {
  async checkDependencies(): Promise<DependenciesStatus> {
    const response = await fetch('/api/health', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'No se pudo verificar el servidor'));
    }
    const data = (await response.json()) as Partial<DependenciesStatus>;
    return {
      ytdlpFound: Boolean(data.ytdlpFound),
      ytdlpVersion: typeof data.ytdlpVersion === 'string' ? data.ytdlpVersion : null,
      ffmpegFound: Boolean(data.ffmpegFound),
    };
  },

  async getDefaultDownloadDir(): Promise<string> {
    return 'Descargas del navegador';
  },

  async fetchMediaInfo(url: string): Promise<MediaInfo> {
    const response = await fetch('/api/info', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ url }),
    });
    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'No se pudo obtener la información'));
    }
    return (await response.json()) as MediaInfo;
  },

  async startDownload(request: DownloadRequest): Promise<string> {
    const response = await fetch('/api/download', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'No se pudo iniciar la descarga'));
    }

    const data = (await response.json()) as { downloadId?: string };
    const downloadId = data.downloadId?.trim();
    if (!downloadId) {
      throw new Error('El servidor no devolvió un identificador de descarga válido.');
    }

    closeEventSource(downloadId);

    if (typeof EventSource !== 'undefined') {
      const source = new EventSource(`/api/progress/${encodeURIComponent(downloadId)}`);
      activeEventSources.set(downloadId, source);
      let settled = false;

      source.onmessage = (messageEvent) => {
        try {
          const parsed = JSON.parse(messageEvent.data) as DownloadProgressEvent;
          emitProgress(parsed);

          if (TERMINAL_STATUSES.has(parsed.status)) {
            settled = true;
            closeEventSource(downloadId);
            if (parsed.status === 'completed') {
              const targetUrl =
                parsed.filePath?.trim() || `/api/file/${encodeURIComponent(downloadId)}`;
              triggerBrowserDownload(targetUrl);
            }
          }
        } catch {
          // Ignore malformed keepalive chunks
        }
      };

      source.onerror = () => {
        if (settled) {
          return;
        }
        settled = true;
        closeEventSource(downloadId);
        emitProgress({
          downloadId,
          status: 'error',
          percent: 0,
          speed: null,
          eta: null,
          filePath: null,
          error: 'Se perdió la conexión con el servidor durante la descarga.',
        });
      };
    }

    return downloadId;
  },

  async cancelDownload(downloadId: string): Promise<void> {
    const response = await fetch(`/api/cancel/${encodeURIComponent(downloadId)}`, {
      method: 'POST',
    });
    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'No se pudo cancelar la descarga'));
    }
  },

  async revealInExplorer(fileUrl: string): Promise<void> {
    triggerBrowserDownload(fileUrl);
  },

  async openFile(fileUrl: string): Promise<void> {
    triggerBrowserDownload(fileUrl);
  },

  async pickDownloadDir(): Promise<string | null> {
    return null;
  },

  async pickCookiesFile(): Promise<string | null> {
    return null;
  },

  async readClipboardText(): Promise<string> {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      return navigator.clipboard.readText();
    }
    return '';
  },

  async onDownloadProgress(handler: ProgressHandler): Promise<() => void> {
    progressHandlers.add(handler);
    return () => {
      progressHandlers.delete(handler);
    };
  },
};
