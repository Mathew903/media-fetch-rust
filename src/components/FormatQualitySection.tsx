import {
  AUDIO_QUALITIES,
  type AudioBitrate,
  DEFAULT_VIDEO_QUALITY_LABEL,
  IMAGE_FORMATS,
  type ImageFormat,
  type MediaFormat,
  type Platform,
  type VideoQuality,
  formatVideoQualityOption,
} from '../domain/media';

interface FormatQualitySectionProps {
  platform: Platform;
  format: MediaFormat;
  videoQualities: VideoQuality[];
  selectedVideoHeight: number | null;
  selectedAudioBitrate: AudioBitrate;
  selectedImageFormat: ImageFormat;
  disabled?: boolean;
  onFormatChange: (format: MediaFormat) => void;
  onVideoHeightChange: (height: number | null) => void;
  onAudioBitrateChange: (bitrate: AudioBitrate) => void;
  onImageFormatChange: (imageFormat: ImageFormat) => void;
}

export function FormatQualitySection({
  platform,
  format,
  videoQualities,
  selectedVideoHeight,
  selectedAudioBitrate,
  selectedImageFormat,
  disabled,
  onFormatChange,
  onVideoHeightChange,
  onAudioBitrateChange,
  onImageFormatChange,
}: FormatQualitySectionProps) {
  const supportsImage = platform === 'facebook' || platform === 'instagram';
  const isVideo = format === 'mp4';
  const isAudio = format === 'mp3';
  const isImage = format === 'image';

  const qualityLabel = isImage
    ? '4. Formato de imagen'
    : isAudio
      ? '4. Calidad de audio'
      : '4. Calidad de video';

  return (
    <div className="options-grid">
      <div className="field-group">
        <span className="field-label">3. Formato</span>
        <div
          className={`segmented-control ${supportsImage ? 'segmented-3' : 'segmented-2'}`}
          role="radiogroup"
          aria-label="Formato"
        >
          <button
            type="button"
            role="radio"
            aria-checked={isVideo}
            disabled={disabled}
            className={`segmented-btn segmented-btn-compact${isVideo ? ' is-active' : ''}`}
            onClick={() => onFormatChange('mp4')}
          >
            {supportsImage ? 'MP4' : 'MP4 (Video)'}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={isAudio}
            disabled={disabled}
            className={`segmented-btn segmented-btn-compact${isAudio ? ' is-active' : ''}`}
            onClick={() => onFormatChange('mp3')}
          >
            {supportsImage ? 'MP3' : 'MP3 (Audio)'}
          </button>
          {supportsImage && (
            <button
              type="button"
              role="radio"
              aria-checked={isImage}
              disabled={disabled}
              className={`segmented-btn segmented-btn-compact${isImage ? ' is-active' : ''}`}
              onClick={() => onFormatChange('image')}
            >
              Imagen
            </button>
          )}
        </div>
      </div>

      <div className="field-group">
        <label htmlFor="quality-select" className="field-label">
          {qualityLabel}
        </label>
        {isImage ? (
          <select
            id="quality-select"
            className="select-input"
            disabled={disabled}
            value={selectedImageFormat}
            onChange={(e) => onImageFormatChange(e.target.value as ImageFormat)}
          >
            {IMAGE_FORMATS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : isVideo ? (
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
