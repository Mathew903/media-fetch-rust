import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  CookieSource,
  DependenciesStatus,
  DownloadProgressEvent,
  DownloadRequest,
  MediaInfo,
} from '../domain/media';
import { isTauriRuntime } from './runtime';
import { webMediaService } from './webMediaService';

export { isTauriRuntime };

export interface MediaService {
  checkDependencies(): Promise<DependenciesStatus>;
  getDefaultDownloadDir(): Promise<string>;
  fetchMediaInfo(url: string, cookies?: CookieSource): Promise<MediaInfo>;
  startDownload(request: DownloadRequest): Promise<string>;
  cancelDownload(downloadId: string): Promise<void>;
  revealInExplorer(path: string): Promise<void>;
  openFile(path: string): Promise<void>;
  pickDownloadDir(defaultPath?: string): Promise<string | null>;
  pickCookiesFile(): Promise<string | null>;
  readClipboardText(): Promise<string>;
  onDownloadProgress(handler: (event: DownloadProgressEvent) => void): Promise<() => void>;
}

export const tauriMediaService: MediaService = {
  async checkDependencies() {
    return invoke<DependenciesStatus>('check_dependencies');
  },

  async getDefaultDownloadDir() {
    return invoke<string>('get_default_download_dir');
  },

  async fetchMediaInfo(url: string, cookies?: CookieSource) {
    return invoke<MediaInfo>('fetch_media_info', { url, cookies });
  },

  async startDownload(request: DownloadRequest) {
    return invoke<string>('start_download', { request });
  },

  async cancelDownload(downloadId: string) {
    return invoke<void>('cancel_download', { downloadId });
  },

  async revealInExplorer(path: string) {
    return invoke<void>('reveal_in_explorer', { path });
  },

  async openFile(path: string) {
    return invoke<void>('open_file', { path });
  },

  async pickDownloadDir(defaultPath?: string) {
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath: defaultPath || undefined,
    });
    if (typeof selected === 'string') {
      return selected;
    }
    return null;
  },

  async pickCookiesFile() {
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: 'Cookies', extensions: ['txt'] }],
    });
    if (typeof selected === 'string') {
      return selected;
    }
    return null;
  },

  async readClipboardText() {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      return navigator.clipboard.readText();
    }
    return '';
  },

  async onDownloadProgress(handler: (event: DownloadProgressEvent) => void) {
    const unlisten = await listen<DownloadProgressEvent>('download-progress', (event) => {
      handler(event.payload);
    });
    return unlisten;
  },
};

export const activeMediaService: MediaService = isTauriRuntime()
  ? tauriMediaService
  : webMediaService;
