interface DestinationRowProps {
  outputDir: string;
  disabled?: boolean;
  onChangeFolder: () => void;
}

export function DestinationRow({ outputDir, disabled, onChangeFolder }: DestinationRowProps) {
  return (
    <div className="destination-row">
      <div className="destination-info">
        <svg
          className="icon-sm destination-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
        <span className="destination-label">Guardar en:</span>
        <span className="destination-path" title={outputDir || 'Sin carpeta seleccionada'}>
          {outputDir || 'Seleccioná una carpeta...'}
        </span>
      </div>
      <button
        type="button"
        className="btn btn-outline btn-sm"
        disabled={disabled}
        onClick={onChangeFolder}
      >
        Cambiar carpeta
      </button>
    </div>
  );
}
