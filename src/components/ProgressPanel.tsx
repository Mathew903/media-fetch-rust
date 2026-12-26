import {
  type DownloadProgressEvent,
  type MediaFormat,
  formatProgressStats,
  getProgressPhaseLabel,
} from '../domain/media';

interface ProgressPanelProps {
  progress: DownloadProgressEvent;
  format: MediaFormat;
}

export function ProgressPanel({ progress, format }: ProgressPanelProps) {
  const clampedPercent = Math.max(0, Math.min(100, progress.percent));

  return (
    <div className="progress-panel" role="status" aria-live="polite">
      <div className="progress-header">
        <span className="progress-phase">{getProgressPhaseLabel(progress.status, format)}</span>
        <span className="progress-stats">{formatProgressStats(progress)}</span>
      </div>
      <div className="progress-track">
        <div
          className="progress-fill"
          style={{ width: `${clampedPercent}%` }}
          role="progressbar"
          aria-valuenow={Math.round(clampedPercent)}
          aria-valuemin={0}
          aria-valuemax={100}
        />
      </div>
    </div>
  );
}
