import type { ClipboardEvent, KeyboardEvent } from 'react';
import type { Platform } from '../domain/media';

interface UrlInputSectionProps {
  platform?: Platform;
  url: string;
  isLoading: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  onClear: () => void;
  onPasteButtonClick: () => void;
  onFetch: (explicitUrl?: string) => void;
}

export function UrlInputSection({
  platform = 'youtube',
  url,
  isLoading,
  disabled,
  onChange,
  onClear,
  onPasteButtonClick,
  onFetch,
}: UrlInputSectionProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !disabled && !isLoading) {
      event.preventDefault();
      onFetch();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData?.getData('text')?.trim();
    if (!pasted) return;
    event.preventDefault();
    onChange(pasted);
    onFetch(pasted);
  };

  return (
    <section className="field-group">
      <label htmlFor="url-input" className="field-label">
        {platform === 'youtube' ? '2. Enlace del video' : '2. Enlace de la publicación o video'}
      </label>
      <div className="url-row">
        <div className="url-input-wrap">
          <input
            id="url-input"
            type="text"
            className="text-input"
            value={url}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder="Pegá acá el enlace de YouTube, Facebook o Instagram..."
            autoComplete="off"
            spellCheck={false}
          />
          {url.length > 0 && !disabled && (
            <button
              type="button"
              className="clear-input-btn"
              onClick={onClear}
              title="Limpiar enlace"
              aria-label="Limpiar enlace"
            >
              ✕
            </button>
          )}
        </div>

        <div className="url-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={disabled || isLoading}
            onClick={onPasteButtonClick}
          >
            <svg
              className="icon-sm"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="9" y="2" width="6" height="4" rx="1" />
              <path d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2" />
            </svg>
            <span>Pegar</span>
          </button>

          <button
            type="button"
            className="btn btn-outline"
            disabled={disabled || isLoading || !url.trim()}
            onClick={() => onFetch()}
          >
            {isLoading ? 'Buscando...' : 'Buscar'}
          </button>
        </div>
      </div>
    </section>
  );
}
