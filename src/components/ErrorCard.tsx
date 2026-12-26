import { useEffect, useState } from 'react';
import type { AppError } from '../domain/media';

interface ErrorCardProps {
  error: AppError;
  onRetry?: () => void;
}

export function ErrorCard({ error, onRetry }: ErrorCardProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [error]);

  const handleCopyReport = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(error.technicalDetail);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    } catch {
      // Ignore clipboard write errors in restricted environments
    }
  };

  return (
    <div className="error-card" role="alert">
      <div className="error-card-header">
        <div className="error-card-icon" aria-hidden="true">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
        </div>
        <div className="error-card-text">
          <div className="error-card-title">{error.title}</div>
          <div className="error-card-message">{error.message}</div>
        </div>
      </div>

      <div className="error-card-actions">
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() => void handleCopyReport()}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
          <span>{copied ? '¡Reporte copiado!' : 'Copiar reporte técnico'}</span>
        </button>

        {onRetry && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
            Reintentar
          </button>
        )}
      </div>
    </div>
  );
}
