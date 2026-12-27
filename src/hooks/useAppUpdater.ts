import { useCallback, useEffect, useRef, useState } from 'react';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { isTauriRuntime } from '../services/runtime';

export const UPDATER_RETRY_DELAY_MS = 15_000;
export const UPDATER_POLL_INTERVAL_MS = 30 * 60 * 1000;

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'up-to-date'
  | 'error';

export interface UseAppUpdaterResult {
  status: UpdaterStatus;
  availableVersion: string | null;
  progress: number;
  error: string | null;
  checkForUpdates: (manual?: boolean) => Promise<void>;
  installUpdate: () => Promise<void>;
  dismiss: () => void;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim().length > 0) {
    return err;
  }
  return 'No se pudo comprobar si hay actualizaciones.';
}

export function useAppUpdater(): UseAppUpdaterResult {
  const [status, setStatus] = useState<UpdaterStatus>('idle');
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const pendingUpdateRef = useRef<Update | null>(null);
  const isBusyRef = useRef(false);
  const mountedRef = useRef(true);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const performCheck = useCallback(
    async (manual = false): Promise<'available' | 'up-to-date' | 'error' | 'skipped'> => {
      if (!isTauriRuntime() || isBusyRef.current) {
        return 'skipped';
      }

      isBusyRef.current = true;
      if (manual) {
        setStatus('checking');
        setError(null);
      }

      try {
        const update = await check();
        if (!mountedRef.current) {
          return 'skipped';
        }
        if (update) {
          if (pendingUpdateRef.current && pendingUpdateRef.current !== update) {
            void pendingUpdateRef.current.close().catch(() => undefined);
          }
          pendingUpdateRef.current = update;
          setAvailableVersion(update.version);
          setProgress(0);
          setError(null);
          setStatus('available');
          return 'available';
        } else {
          setAvailableVersion(null);
          setError(null);
          setStatus(manual ? 'up-to-date' : 'idle');
          return 'up-to-date';
        }
      } catch (err) {
        if (!mountedRef.current) {
          return 'skipped';
        }
        if (manual) {
          setError(getErrorMessage(err));
          setStatus('error');
        } else {
          setStatus('idle');
        }
        return 'error';
      } finally {
        isBusyRef.current = false;
      }
    },
    []
  );

  const checkForUpdates = useCallback(
    async (manual = false) => {
      await performCheck(manual);
    },
    [performCheck]
  );

  const installUpdate = useCallback(async () => {
    if (!isTauriRuntime()) {
      return;
    }
    const update = pendingUpdateRef.current;
    if (!update || isBusyRef.current) {
      return;
    }

    isBusyRef.current = true;
    setStatus('downloading');
    setProgress(0);
    setError(null);

    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          setProgress(0);
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            const pct = Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
            setProgress(pct);
          }
        } else if (event.event === 'Finished') {
          setProgress(100);
          setStatus('installing');
        }
      });

      setStatus('installing');
      setProgress(100);
      await relaunch();
    } catch (err) {
      setError(getErrorMessage(err));
      setStatus('error');
    } finally {
      isBusyRef.current = false;
    }
  }, []);

  const dismiss = useCallback(() => {
    if (status === 'downloading' || status === 'installing') {
      return;
    }
    setStatus('idle');
    setError(null);
  }, [status]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    mountedRef.current = true;

    void performCheck(false).then((outcome) => {
      if (!mountedRef.current || outcome !== 'error') {
        return;
      }
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        if (mountedRef.current) {
          void performCheck(false);
        }
      }, UPDATER_RETRY_DELAY_MS);
    });

    intervalTimerRef.current = setInterval(() => {
      if (mountedRef.current && !pendingUpdateRef.current) {
        void performCheck(false);
      }
    }, UPDATER_POLL_INTERVAL_MS);

    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (intervalTimerRef.current !== null) {
        clearInterval(intervalTimerRef.current);
        intervalTimerRef.current = null;
      }
    };
  }, [performCheck]);

  return {
    status,
    availableVersion,
    progress,
    error,
    checkForUpdates,
    installUpdate,
    dismiss,
  };
}
