import type { UpdaterStatus } from '../hooks/useAppUpdater';

interface UpdateBannerProps {
  status: UpdaterStatus;
  availableVersion: string | null;
  progress: number;
  error: string | null;
  onInstall: () => void;
  onDismiss: () => void;
}

export function UpdateBanner({
  status,
  availableVersion,
  progress,
  error,
  onInstall,
  onDismiss,
}: UpdateBannerProps) {
  const shouldRender =
    status === 'available' ||
    status === 'downloading' ||
    status === 'installing' ||
    status === 'up-to-date' ||
    status === 'error';

  if (!shouldRender) {
    return null;
  }

  const isError = status === 'error';
  const isBusy = status === 'downloading' || status === 'installing';

  return (
    <div
      className={`update-banner${isError ? ' update-banner-error' : ''}`}
      role={isError ? 'alert' : 'status'}
    >
      <div className="update-banner-content">
        {status === 'available' && (
          <span className="update-banner-text">
            Nueva versión v{availableVersion} disponible
          </span>
        )}

        {status === 'downloading' && (
          <div className="update-banner-progress-wrap">
            <div className="update-banner-progress-header">
              <span className="update-banner-text">
                Descargando v{availableVersion}...
              </span>
              <span className="update-banner-percent">{progress}%</span>
            </div>
            <div className="update-banner-track" aria-hidden="true">
              <div
                className="update-banner-fill"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        {status === 'installing' && (
          <div className="update-banner-progress-wrap">
            <div className="update-banner-progress-header">
              <span className="update-banner-text">
                Instalando actualización y reiniciando...
              </span>
              <span className="update-banner-percent">100%</span>
            </div>
            <div className="update-banner-track" aria-hidden="true">
              <div className="update-banner-fill" style={{ width: '100%' }} />
            </div>
          </div>
        )}

        {status === 'up-to-date' && (
          <span className="update-banner-text">
            Estás usando la última versión.
          </span>
        )}

        {status === 'error' && (
          <span className="update-banner-text">
            {error ?? 'No se pudo comprobar si hay actualizaciones.'}
          </span>
        )}
      </div>

      <div className="update-banner-actions">
        {status === 'available' && (
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={onInstall}
          >
            Actualizar y reiniciar
          </button>
        )}

        {!isBusy && (
          <button
            type="button"
            className="update-banner-dismiss"
            onClick={onDismiss}
            title="Cerrar"
            aria-label="Cerrar notificación de actualización"
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}
