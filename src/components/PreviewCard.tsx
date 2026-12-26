import { useEffect, useState } from 'react';
import {
  type AppError,
  type MediaInfo,
  formatDuration,
  getPlatformLabel,
} from '../domain/media';
import type { PreviewStatus } from '../hooks/useMediaDownloader';
import { ErrorCard } from './ErrorCard';

interface PreviewCardProps {
  status: PreviewStatus;
  mediaInfo: MediaInfo | null;
  error: AppError | null;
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

  if (status === 'error' && error) {
    return <ErrorCard error={error} onRetry={onRetry} />;
  }

  if (!mediaInfo) {
    return null;
  }

  const isImage = mediaInfo.mediaKind === 'image';
  const durationText = formatDuration(mediaInfo.durationSeconds);
  const maxQuality = mediaInfo.videoQualities[0]?.height;
  const authorParts = [mediaInfo.uploader || 'Sin autor'];
  if (isImage) {
    authorParts.push('Imagen en alta resolución');
  } else if (maxQuality) {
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
            {isImage ? (
              <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            ) : (
              <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
            )}
          </div>
        )}
        {durationText && <span className="preview-duration">{durationText}</span>}
      </div>

      <div className="preview-meta">
        <div className="preview-badges">
          <span className="platform-badge">{getPlatformLabel(mediaInfo.platform)}</span>
          {isImage && <span className="type-badge">Imagen</span>}
          <span className="ready-label">Listo para descargar</span>
        </div>
        <h3 className="preview-title">{mediaInfo.title}</h3>
        <div className="preview-author">{authorParts.join(' · ')}</div>
      </div>
    </div>
  );
}
