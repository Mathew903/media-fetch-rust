import {
  AUDIO_QUALITIES,
  type AudioBitrate,
  DEFAULT_VIDEO_QUALITY_LABEL,
  type MediaFormat,
  type VideoQuality,
  formatVideoQualityOption,
} from '../domain/media';

interface FormatQualitySectionProps {
  format: MediaFormat;
  videoQualities: VideoQuality[];
  selectedVideoHeight: number | null;
  selectedAudioBitrate: AudioBitrate;
  disabled?: boolean;
  onFormatChange: (format: MediaFormat) => void;
  onVideoHeightChange: (height: number | null) => void;
  onAudioBitrateChange: (bitrate: AudioBitrate) => void;
}

export function FormatQualitySection({
  format,
  videoQualities,
  selectedVideoHeight,
  selectedAudioBitrate,
  disabled,
  onFormatChange,
  onVideoHeightChange,
  onAudioBitrateChange,
}: FormatQualitySectionProps) {
  const isVideo = format === 'mp4';

  return (
    <div className="options-grid">
      <div className="field-group">
        <span className="field-label">3. Formato</span>
        <div className="segmented-control segmented-2" role="radiogroup" aria-label="Formato">
          <button
            type="button"
            role="radio"
            aria-checked={isVideo}
            disabled={disabled}
            className={`segmented-btn segmented-btn-compact${isVideo ? ' is-active' : ''}`}
            onClick={() => onFormatChange('mp4')}
          >
            MP4 (Video)
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!isVideo}
            disabled={disabled}
            className={`segmented-btn segmented-btn-compact${!isVideo ? ' is-active' : ''}`}
            onClick={() => onFormatChange('mp3')}
          >
            MP3 (Audio)
          </button>
        </div>
      </div>

      <div className="field-group">
        <label htmlFor="quality-select" className="field-label">
          {isVideo ? '4. Calidad de video' : '4. Calidad de audio'}
        </label>
        {isVideo ? (
          <select
            id="quality-select"
            className="select-input"
            disabled={disabled}
            value={selectedVideoHeight === null ? '' : String(selectedVideoHeight)}
            onChange={(e) => {
              const val = e.target.value;
              onVideoHeightChange(val ? Number(val) : null);
            }}
          >
            {videoQualities.length === 0 ? (
              <option value="">{DEFAULT_VIDEO_QUALITY_LABEL}</option>
            ) : (
              videoQualities.map((quality) => (
                <option key={quality.height} value={String(quality.height)}>
                  {formatVideoQualityOption(quality)}
                </option>
              ))
            )}
          </select>
        ) : (
          <select
            id="quality-select"
            className="select-input"
            disabled={disabled}
            value={String(selectedAudioBitrate)}
            onChange={(e) => onAudioBitrateChange(Number(e.target.value) as AudioBitrate)}
          >
            {AUDIO_QUALITIES.map((option) => (
              <option key={option.value} value={String(option.value)}>
                {option.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
