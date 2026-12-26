import { useEffect, useState } from 'react';
import {
  type MediaInfo,
  formatDuration,
  getPlatformLabel,
} from '../domain/media';
import type { PreviewStatus } from '../hooks/useMediaDownloader';

interface PreviewCardProps {
  status: PreviewStatus;
  mediaInfo: MediaInfo | null;
  error: string | null;
  onRetry: () => void;
}

export function PreviewCard({ status, mediaInfo, error, onRetry }: PreviewCardProps) {
  const [thumbFailed, setThumbFailed] = useState(false);

  useEffect(() => {
    setThumbFailed(false);
  }, [mediaInfo?.thumbnailUrl]);

  if (status === 'empty') {
    return (
      <div className="preview-empty">
        <div className="preview-empty-text">Pegá una URL para ver la vista previa</div>
      </div>
    );
  }

  if (status === 'loading') {
    return (
      <div className="preview-card" aria-busy="true" aria-label="Cargando vista previa">
        <div className="preview-thumb skeleton" />
        <div className="preview-meta">
          <div className="skeleton skeleton-pill" />
          <div className="skeleton skeleton-title" />
          <div className="skeleton skeleton-subtitle" />
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="preview-error" role="alert">
        <div className="preview-error-message">{error || 'No se pudo cargar la vista previa.'}</div>
        <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
          Reintentar
        </button>
      </div>
    );
  }

  if (!mediaInfo) {
    return null;
  }

  const durationText = formatDuration(mediaInfo.durationSeconds);
  const maxQuality = mediaInfo.videoQualities[0]?.height;
  const authorParts = [mediaInfo.uploader || 'Sin autor'];
  if (maxQuality) {
    authorParts.push(`${maxQuality}p disponible`);
  }

  return (
    <div className="preview-card">
      <div className="preview-thumb">
        {mediaInfo.thumbnailUrl && !thumbFailed ? (
          <img
            src={mediaInfo.thumbnailUrl}
            alt={mediaInfo.title}
            className="preview-thumb-img"
            onError={() => setThumbFailed(true)}
          />
        ) : (
          <div className="preview-thumb-placeholder" aria-hidden="true">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
              <polygon points="6 4 20 12 6 20 6 4" />
            </svg>
          </div>
        )}
        {durationText && <span className="preview-duration">{durationText}</span>}
      </div>

      <div className="preview-meta">
        <div className="preview-badges">
          <span className="platform-badge">{getPlatformLabel(mediaInfo.platform)}</span>
          <span className="ready-label">Listo para descargar</span>
        </div>
        <h3 className="preview-title">{mediaInfo.title}</h3>
        <div className="preview-author">{authorParts.join(' · ')}</div>
      </div>
    </div>
  );
}
