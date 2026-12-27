import { type RecentDownload, extractFolderName } from '../domain/media';

interface CompletionCardProps {
  download: RecentDownload;
  outputDir: string;
  onOpenFile: (path: string) => void;
  onRevealInExplorer: (path: string) => void;
  onDismiss: () => void;
  isWebMode?: boolean;
}

export function CompletionCard({
  download,
  outputDir,
  onOpenFile,
  onRevealInExplorer,
  onDismiss,
  isWebMode = false,
}: CompletionCardProps) {
  const folderName = extractFolderName(outputDir || download.filePath);

  return (
    <div className="completion-card" role="status" aria-live="polite">
      <div className="completion-card-body">
        <div className="completion-icon" aria-hidden="true">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
        <div className="completion-info">
          <div className="completion-title">Descarga completada</div>
          <div className="completion-subtitle" title={download.filePath}>
            {isWebMode
              ? `${download.title} · Descargado en el navegador`
              : `${download.title} · Guardado en ${folderName}`}
          </div>
        </div>
      </div>

      <div className="completion-actions">
        {isWebMode ? (
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => onOpenFile(download.filePath)}
          >
            Descargar
          </button>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => onOpenFile(download.filePath)}
            >
              Abrir
            </button>
            <button
              type="button"
              className="btn btn-outline btn-xs"
              onClick={() => onRevealInExplorer(download.filePath)}
            >
              Ver carpeta
            </button>
          </>
        )}
        <button
          type="button"
          className="completion-dismiss"
          onClick={onDismiss}
          title="Cerrar aviso"
          aria-label="Cerrar aviso"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
