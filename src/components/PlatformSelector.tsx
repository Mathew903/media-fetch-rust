import { PLATFORMS, type Platform } from '../domain/media';

interface PlatformSelectorProps {
  selected: Platform;
  disabled?: boolean;
  onSelect: (platform: Platform) => void;
}

function PlatformIcon({ platform }: { platform: Platform }) {
  if (platform === 'youtube') {
    return (
      <svg className="icon-sm" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z" />
      </svg>
    );
  }

  if (platform === 'facebook') {
    return (
      <svg className="icon-sm" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.95.93-1.95 1.88v2.26h3.32l-.53 3.49h-2.79V24C19.61 23.1 24 18.1 24 12.07z" />
      </svg>
    );
  }

  return (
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
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

export function PlatformSelector({ selected, disabled, onSelect }: PlatformSelectorProps) {
  return (
    <section className="field-group">
      <span className="field-label">1. Plataforma</span>
      <div className="segmented-control segmented-3" role="tablist" aria-label="Plataforma">
        {PLATFORMS.map((item) => {
          const isActive = item.id === selected;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              disabled={disabled}
              className={`segmented-btn${isActive ? ' is-active' : ''}`}
              onClick={() => onSelect(item.id)}
            >
              <PlatformIcon platform={item.id} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
