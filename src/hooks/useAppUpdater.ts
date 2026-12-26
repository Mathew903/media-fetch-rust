import { useCallback, useEffect, useRef, useState } from 'react';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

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

  const checkForUpdates = useCallback(async (manual = false) => {
    if (isBusyRef.current) {
      return;
    }

    isBusyRef.current = true;
    if (manual) {
      setStatus('checking');
      setError(null);
    }

    try {
      const update = await check();
      if (update) {
        if (pendingUpdateRef.current && pendingUpdateRef.current !== update) {
          void pendingUpdateRef.current.close().catch(() => undefined);
        }
        pendingUpdateRef.current = update;
        setAvailableVersion(update.version);
        setProgress(0);
        setError(null);
        setStatus('available');
      } else {
        setAvailableVersion(null);
        setError(null);
        setStatus(manual ? 'up-to-date' : 'idle');
      }
    } catch (err) {
      if (manual) {
        setError(getErrorMessage(err));
        setStatus('error');
      } else {
        setStatus('idle');
      }
    } finally {
      isBusyRef.current = false;
    }
  }, []);

  const installUpdate = useCallback(async () => {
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
    void checkForUpdates(false);
  }, [checkForUpdates]);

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
