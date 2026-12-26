import { type CookieBrowser, type CookieSource, extractFilename } from '../domain/media';

interface SessionCookiesRowProps {
  cookieSource: CookieSource;
  disabled?: boolean;
  onChange: (next: CookieSource) => void;
  onPickCookiesFile: () => void;
}

type SelectValue = 'none' | CookieBrowser | 'file';

function toSelectValue(source: CookieSource): SelectValue {
  if (source.mode === 'browser') {
    return source.browser;
  }
  return source.mode;
}

export function SessionCookiesRow({
  cookieSource,
  disabled,
  onChange,
  onPickCookiesFile,
}: SessionCookiesRowProps) {
  const selectValue = toSelectValue(cookieSource);
  const selectedFilename =
    cookieSource.mode === 'file' && cookieSource.path.trim()
      ? extractFilename(cookieSource.path)
      : 'Sin archivo';

  const handleSelectChange = (value: string) => {
    if (value === 'none') {
      onChange({ mode: 'none' });
      return;
    }
    if (value === 'file') {
      onChange({
        mode: 'file',
        path: cookieSource.mode === 'file' ? cookieSource.path : '',
      });
      return;
    }
    onChange({ mode: 'browser', browser: value as CookieBrowser });
  };

  return (
    <div className="destination-row session-row">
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
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
        <label className="destination-label" htmlFor="session-cookies-select">
          Sesión:
        </label>
        <select
          id="session-cookies-select"
          className="select-input session-select"
          value={selectValue}
          disabled={disabled}
          onChange={(e) => handleSelectChange(e.target.value)}
        >
          <option value="none">Sin sesión</option>
          <option value="firefox">Firefox</option>
          <option value="edge">Edge</option>
          <option value="chrome">Chrome</option>
          <option value="brave">Brave</option>
          <option value="file">Archivo cookies.txt</option>
        </select>

        {cookieSource.mode === 'file' && (
          <span
            className="destination-path"
            title={cookieSource.path || 'Sin archivo seleccionado'}
          >
            {selectedFilename}
          </span>
        )}
      </div>

      {cookieSource.mode === 'file' && (
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={disabled}
          onClick={onPickCookiesFile}
        >
          Elegir
        </button>
      )}
    </div>
  );
}
