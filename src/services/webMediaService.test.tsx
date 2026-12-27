import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { DownloadProgressEvent, MediaInfo } from '../domain/media';
import { CompletionCard } from '../components/CompletionCard';
import { RecentDownloadsList } from '../components/RecentDownloadsList';
import { isTauriRuntime } from './runtime';
import { webMediaService } from './webMediaService';

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  emit(payload: DownloadProgressEvent) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  close() {
    this.closed = true;
  }
}

describe('webMediaService & web mode', () => {
  const originalFetch = globalThis.fetch;
  const originalEventSource = globalThis.EventSource;

  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource as unknown as typeof EventSource);
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    globalThis.EventSource = originalEventSource;
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('detects Tauri vs Web runtime via __TAURI_INTERNALS__', () => {
    expect(isTauriRuntime()).toBe(false);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    expect(isTauriRuntime()).toBe(true);
  });

  it('returns browser download label and null pickers in web mode', async () => {
    expect(await webMediaService.getDefaultDownloadDir()).toBe('Descargas del navegador');
    expect(await webMediaService.pickDownloadDir()).toBeNull();
    expect(await webMediaService.pickCookiesFile()).toBeNull();
  });

  it('checks backend dependencies via GET /api/health', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        ytdlpFound: true,
        ytdlpVersion: '2025.03.01',
        ffmpegFound: true,
        nodeFound: true,
        cookiesConfigured: true,
      }),
    }) as unknown as typeof fetch;

    const deps = await webMediaService.checkDependencies();
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/health', expect.objectContaining({ method: 'GET' }));
    expect(deps).toEqual({
      ytdlpFound: true,
      ytdlpVersion: '2025.03.01',
      ffmpegFound: true,
    });
  });

  it('fetches media info via POST /api/info', async () => {
    const sample: MediaInfo = {
      id: 'abc',
      title: 'Sample video',
      uploader: 'Creator',
      durationSeconds: 42,
      thumbnailUrl: 'https://example.com/thumb.jpg',
      platform: 'youtube',
      webpageUrl: 'https://www.youtube.com/watch?v=abc',
      videoQualities: [{ height: 720, label: '720p HD', filesizeApprox: 123456 }],
      mediaKind: 'video',
      imageUrl: null,
    };

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => sample,
    }) as unknown as typeof fetch;

    const info = await webMediaService.fetchMediaInfo('https://www.youtube.com/watch?v=abc');
    expect(info).toEqual(sample);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/info',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=abc' }),
      })
    );
  });

  it('starts download, streams SSE progress, closes on completion, and triggers browser download', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ downloadId: 'dl-web-1' }),
    }) as unknown as typeof fetch;

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const received: DownloadProgressEvent[] = [];
    const unsubscribe = await webMediaService.onDownloadProgress((evt) => {
      received.push(evt);
    });

    const downloadId = await webMediaService.startDownload({
      url: 'https://www.youtube.com/watch?v=abc',
      platform: 'youtube',
      format: 'mp4',
      videoHeight: 720,
      audioBitrate: null,
      outputDir: 'web',
    });

    expect(downloadId).toBe('dl-web-1');
    expect(MockEventSource.instances).toHaveLength(1);
    expect(MockEventSource.instances[0].url).toBe('/api/progress/dl-web-1');

    MockEventSource.instances[0].emit({
      downloadId: 'dl-web-1',
      status: 'downloading',
      percent: 50,
      speed: '2.0MiB/s',
      eta: '00:05',
      filePath: null,
      error: null,
    });

    MockEventSource.instances[0].emit({
      downloadId: 'dl-web-1',
      status: 'completed',
      percent: 100,
      speed: null,
      eta: null,
      filePath: '/api/file/dl-web-1',
      error: null,
    });

    expect(received).toHaveLength(2);
    expect(MockEventSource.instances[0].closed).toBe(true);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it('renders single Descargar button in CompletionCard and RecentDownloadsList in web mode', () => {
    const item = {
      id: 'dl-1',
      title: 'Me at the zoo.mp4',
      platform: 'youtube' as const,
      format: 'mp4' as const,
      qualityLabel: 'MP4 720p',
      filePath: '/api/file/dl-1',
      completedAt: Date.now(),
    };

    render(
      <>
        <CompletionCard
          download={item}
          outputDir="Descargas del navegador"
          onOpenFile={vi.fn()}
          onRevealInExplorer={vi.fn()}
          onDismiss={vi.fn()}
          isWebMode={true}
        />
        <RecentDownloadsList
          items={[item]}
          onOpenFile={vi.fn()}
          onRevealInExplorer={vi.fn()}
          isWebMode={true}
        />
      </>
    );

    expect(screen.getAllByRole('button', { name: 'Descargar' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Abrir' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver carpeta' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Carpeta' })).toBeNull();
  });
});
