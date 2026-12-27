import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadEvent, Update } from '@tauri-apps/plugin-updater';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import {
  UPDATER_POLL_INTERVAL_MS,
  UPDATER_RETRY_DELAY_MS,
  useAppUpdater,
} from './useAppUpdater';

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: vi.fn(),
}));

function createMockUpdate(version: string) {
  const downloadAndInstall = vi.fn<
    (onEvent?: (event: DownloadEvent) => void) => Promise<void>
  >(async (onEvent) => {
    onEvent?.({ event: 'Started', data: { contentLength: 1000 } });
    onEvent?.({ event: 'Progress', data: { chunkLength: 400 } });
    onEvent?.({ event: 'Progress', data: { chunkLength: 600 } });
    onEvent?.({ event: 'Finished' });
  });

  const close = vi.fn(async () => undefined);

  const update = {
    version,
    currentVersion: '0.1.0',
    available: true,
    rawJson: {},
    downloadAndInstall,
    close,
  } as unknown as Update;

  return { update, downloadAndInstall, close };
}

describe('useAppUpdater', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.mocked(relaunch).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('skips updater calls completely in web mode (non-Tauri runtime)', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;

    const { result } = renderHook(() => useAppUpdater());

    await act(async () => {
      await result.current.checkForUpdates(true);
    });

    expect(check).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it('stays idle on silent mount check when no update is available', async () => {
    vi.mocked(check).mockResolvedValueOnce(null);

    const { result } = renderHook(() => useAppUpdater());

    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(1);
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.availableVersion).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('silently ignores errors during startup check', async () => {
    vi.mocked(check).mockRejectedValueOnce(new Error('Network offline'));

    const { result } = renderHook(() => useAppUpdater());

    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(1);
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBeNull();
  });

  it('reports available update found during startup check', async () => {
    const { update } = createMockUpdate('0.2.0');
    vi.mocked(check).mockResolvedValueOnce(update);

    const { result } = renderHook(() => useAppUpdater());

    await waitFor(() => {
      expect(result.current.status).toBe('available');
    });

    expect(result.current.availableVersion).toBe('0.2.0');
    expect(result.current.error).toBeNull();
  });

  it('reports up-to-date on manual check when no update exists', async () => {
    vi.mocked(check).mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    const { result } = renderHook(() => useAppUpdater());

    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await result.current.checkForUpdates(true);
    });

    expect(result.current.status).toBe('up-to-date');
    expect(result.current.error).toBeNull();
  });

  it('reports error on manual check when check rejects', async () => {
    vi.mocked(check)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('GitHub unreachable'));

    const { result } = renderHook(() => useAppUpdater());

    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await result.current.checkForUpdates(true);
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe('GitHub unreachable');
  });

  it('downloads, tracks progress, installs, and relaunches the app', async () => {
    const { update, downloadAndInstall } = createMockUpdate('0.2.0');
    vi.mocked(check).mockResolvedValueOnce(update);

    const { result } = renderHook(() => useAppUpdater());

    await waitFor(() => {
      expect(result.current.status).toBe('available');
    });

    await act(async () => {
      await result.current.installUpdate();
    });

    expect(downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(result.current.progress).toBe(100);
    expect(result.current.status).toBe('installing');
    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it('dismisses banner back to idle state', async () => {
    const { update } = createMockUpdate('0.2.0');
    vi.mocked(check).mockResolvedValueOnce(update);

    const { result } = renderHook(() => useAppUpdater());

    await waitFor(() => {
      expect(result.current.status).toBe('available');
    });

    act(() => {
      result.current.dismiss();
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBeNull();
  });

  it('retries silently after 15 seconds when startup check fails', async () => {
    vi.useFakeTimers();
    const { update } = createMockUpdate('0.4.0');
    vi.mocked(check)
      .mockRejectedValueOnce(new Error('Transient network error'))
      .mockResolvedValueOnce(update);

    const { result } = renderHook(() => useAppUpdater());

    await act(async () => {
      await Promise.resolve();
    });

    expect(check).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('idle');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATER_RETRY_DELAY_MS);
    });

    expect(check).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('available');
    expect(result.current.availableVersion).toBe('0.4.0');
  });

  it('periodically checks for updates every 30 minutes and cleans up timers on unmount', async () => {
    vi.useFakeTimers();
    const { update } = createMockUpdate('0.4.0');
    vi.mocked(check).mockResolvedValueOnce(null).mockResolvedValueOnce(update);

    const { result, unmount } = renderHook(() => useAppUpdater());

    await act(async () => {
      await Promise.resolve();
    });

    expect(check).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('idle');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATER_POLL_INTERVAL_MS);
    });

    expect(check).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('available');
    expect(result.current.availableVersion).toBe('0.4.0');

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATER_POLL_INTERVAL_MS * 2);
    });

    expect(check).toHaveBeenCalledTimes(2);
  });
});
