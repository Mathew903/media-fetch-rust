import { CompletionCard } from './components/CompletionCard';
import { DestinationRow } from './components/DestinationRow';
import { ErrorCard } from './components/ErrorCard';
import { FormatQualitySection } from './components/FormatQualitySection';
import { Header } from './components/Header';
import { PlatformSelector } from './components/PlatformSelector';
import { PreviewCard } from './components/PreviewCard';
import { ProgressPanel } from './components/ProgressPanel';
import { RecentDownloadsList } from './components/RecentDownloadsList';
import { SessionCookiesRow } from './components/SessionCookiesRow';
import { UpdateBanner } from './components/UpdateBanner';
import { UrlInputSection } from './components/UrlInputSection';
import { buildDownloadButtonLabel } from './domain/media';
import { useAppUpdater } from './hooks/useAppUpdater';
import { useMediaDownloader } from './hooks/useMediaDownloader';
import { useTheme } from './hooks/useTheme';
import { isTauriRuntime } from './services/runtime';

export function App() {
  const isTauri = isTauriRuntime();
  const isWebMode = !isTauri;
  const { theme, toggleTheme } = useTheme();
  const downloader = useMediaDownloader();
  const updater = useAppUpdater();

  const missingDeps: string[] = [];
  if (downloader.dependencies) {
    if (!downloader.dependencies.ytdlpFound) missingDeps.push('yt-dlp');
    if (!downloader.dependencies.ffmpegFound) missingDeps.push('FFmpeg');
  }

  const canDownload =
    downloader.previewStatus === 'ready' &&
    downloader.mediaInfo !== null &&
    !downloader.isDownloading &&
    downloader.outputDir.trim().length > 0;

  const downloadButtonLabel = buildDownloadButtonLabel({
    isDownloading: downloader.isDownloading,
    format: downloader.format,
    selectedVideoHeight: downloader.selectedVideoHeight,
    selectedAudioBitrate: downloader.selectedAudioBitrate,
    selectedImageFormat: downloader.selectedImageFormat,
  });

  return (
    <div className="app-shell">
      <Header
        theme={theme}
        onToggleTheme={toggleTheme}
        onCheckUpdates={() => void updater.checkForUpdates(true)}
        isCheckingUpdates={updater.status === 'checking'}
        showUpdateButton={isTauri}
      />

      <main className="app-main">
        {isTauri && (
          <UpdateBanner
            status={updater.status}
            availableVersion={updater.availableVersion}
            progress={updater.progress}
            error={updater.error}
            onInstall={() => void updater.installUpdate()}
            onDismiss={updater.dismiss}
          />
        )}

        {missingDeps.length > 0 && (
          <div className="dependency-warning" role="alert">
            No se encontró {missingDeps.join(' ni ')}. Algunas descargas o conversiones pueden
            fallar hasta instalar la dependencia faltante.
          </div>
        )}

        <PlatformSelector
          selected={downloader.platform}
          disabled={downloader.isDownloading}
          onSelect={downloader.handlePlatformChange}
        />

        <UrlInputSection
          platform={downloader.platform}
          url={downloader.url}
          isLoading={downloader.previewStatus === 'loading'}
          disabled={downloader.isDownloading}
          onChange={downloader.handleUrlChange}
          onClear={downloader.handleClear}
          onPasteButtonClick={downloader.handlePasteFromClipboard}
          onFetch={downloader.handleFetchInfo}
        />

        <PreviewCard
          status={downloader.previewStatus}
          mediaInfo={downloader.mediaInfo}
          error={downloader.previewError}
          onRetry={() => downloader.handleFetchInfo()}
        />

        <section className="options-section">
          <FormatQualitySection
            platform={downloader.platform}
            format={downloader.format}
            videoQualities={downloader.mediaInfo?.videoQualities ?? []}
            selectedVideoHeight={downloader.selectedVideoHeight}
            selectedAudioBitrate={downloader.selectedAudioBitrate}
            selectedImageFormat={downloader.selectedImageFormat}
            disabled={downloader.isDownloading}
            onFormatChange={downloader.setFormat}
            onVideoHeightChange={downloader.setSelectedVideoHeight}
            onAudioBitrateChange={downloader.setSelectedAudioBitrate}
            onImageFormatChange={downloader.setSelectedImageFormat}
          />

          {isTauri && (
            <>
              <DestinationRow
                outputDir={downloader.outputDir}
                disabled={downloader.isDownloading}
                onChangeFolder={downloader.handlePickFolder}
              />

              <SessionCookiesRow
                cookieSource={downloader.cookieSource}
                disabled={downloader.isDownloading}
                onChange={downloader.handleCookieSourceChange}
                onPickCookiesFile={downloader.handlePickCookiesFile}
              />
            </>
          )}

          {downloader.isDownloading && downloader.progress && (
            <ProgressPanel progress={downloader.progress} format={downloader.format} />
          )}

          {downloader.downloadError && (
            <ErrorCard
              error={downloader.downloadError}
              onRetry={
                downloader.mediaInfo && !downloader.isDownloading
                  ? downloader.handleStartDownload
                  : undefined
              }
            />
          )}

          {downloader.completedDownload && !downloader.isDownloading && (
            <CompletionCard
              download={downloader.completedDownload}
              outputDir={downloader.outputDir}
              onOpenFile={downloader.handleOpenFile}
              onRevealInExplorer={downloader.handleRevealInExplorer}
              onDismiss={downloader.handleDismissCompleted}
              isWebMode={isWebMode}
            />
          )}

          <div className="action-bar">
            {downloader.isDownloading && (
              <button
                type="button"
                className="btn btn-outline btn-lg"
                onClick={downloader.handleCancelDownload}
              >
                Cancelar
              </button>
            )}

            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!canDownload}
              onClick={downloader.handleStartDownload}
            >
              <svg
                className="icon-sm"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>{downloadButtonLabel}</span>
            </button>
          </div>
        </section>

        <RecentDownloadsList
          items={downloader.recentDownloads}
          onOpenFile={downloader.handleOpenFile}
          onRevealInExplorer={downloader.handleRevealInExplorer}
          isWebMode={isWebMode}
        />
      </main>
    </div>
  );
}

export default App;
