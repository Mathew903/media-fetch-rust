import { type RecentDownload, getPlatformLabel } from '../domain/media';

interface RecentDownloadsListProps {
  items: RecentDownload[];
  onOpenFile: (path: string) => void;
  onRevealInExplorer: (path: string) => void;
  isWebMode?: boolean;
}

export function RecentDownloadsList({
  items,
  onOpenFile,
  onRevealInExplorer,
  isWebMode = false,
}: RecentDownloadsListProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section className="recent-section">
      <div className="field-label">Descargas recientes</div>
      <div className="recent-list">
        {items.map((item) => (
          <div key={item.id} className="recent-item">
            <div className="recent-item-info">
              <div className="recent-item-title" title={item.title}>
                {item.title}
              </div>
              <div className="recent-item-meta">
                {getPlatformLabel(item.platform)}
                {item.qualityLabel ? ` · ${item.qualityLabel}` : ''}
              </div>
            </div>
            <div className="recent-item-actions">
              {isWebMode ? (
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  onClick={() => onOpenFile(item.filePath)}
                >
                  Descargar
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => onOpenFile(item.filePath)}
                  >
                    Abrir
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => onRevealInExplorer(item.filePath)}
                  >
                    Carpeta
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
