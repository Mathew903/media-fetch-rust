#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/proyectos/mediafetch"
VERSION_FILE="${APP_DIR}/VERSION"
TMP_DIR="/var/tmp/mediafetch-update"
RELEASE_API="https://api.github.com/repos/Mathew903/media-fetch-rust/releases/latest"
ASSET_NAME="mediafetch-web.tar.gz"

cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

upgrade_ytdlp() {
  local pip_bin="${APP_DIR}/.venv/bin/pip"
  if [ -x "${pip_bin}" ]; then
    "${pip_bin}" install --quiet --upgrade --only-binary=:all: yt-dlp || true
  fi
}

RELEASE_INFO="$(
  python3 - "${RELEASE_API}" "${ASSET_NAME}" <<'PY'
import json
import sys
import urllib.request

api_url, asset_name = sys.argv[1], sys.argv[2]
req = urllib.request.Request(
    api_url,
    headers={
        "Accept": "application/vnd.github+json",
        "User-Agent": "mediafetch-updater",
    },
)
with urllib.request.urlopen(req, timeout=30) as resp:
    data = json.loads(resp.read().decode("utf-8"))

tag = (data.get("tag_name") or "").strip()
download_url = ""
for asset in data.get("assets") or []:
    if asset.get("name") == asset_name:
        download_url = (asset.get("browser_download_url") or "").strip()
        break

print(tag)
print(download_url)
PY
)"

LATEST_TAG="$(printf '%s\n' "${RELEASE_INFO}" | sed -n '1p')"
ASSET_URL="$(printf '%s\n' "${RELEASE_INFO}" | sed -n '2p')"

if [ -z "${LATEST_TAG}" ]; then
  echo "Failed to determine latest release tag from GitHub." >&2
  exit 1
fi

CURRENT_TAG=""
if [ -f "${VERSION_FILE}" ]; then
  CURRENT_TAG="$(tr -d '[:space:]' < "${VERSION_FILE}")"
fi

if [ "${LATEST_TAG}" = "${CURRENT_TAG}" ]; then
  upgrade_ytdlp
  echo "Already up to date (${LATEST_TAG})"
  exit 0
fi

if [ -z "${ASSET_URL}" ]; then
  echo "Release ${LATEST_TAG} does not contain ${ASSET_NAME}." >&2
  exit 1
fi

rm -rf "${TMP_DIR}"
mkdir -p "${TMP_DIR}/extracted"

ARCHIVE_PATH="${TMP_DIR}/${ASSET_NAME}"
python3 - "${ASSET_URL}" "${ARCHIVE_PATH}" <<'PY'
import sys
import urllib.request

url, dest = sys.argv[1], sys.argv[2]
req = urllib.request.Request(url, headers={"User-Agent": "mediafetch-updater"})
with urllib.request.urlopen(req, timeout=120) as resp, open(dest, "wb") as out:
    while True:
        chunk = resp.read(65536)
        if not chunk:
            break
        out.write(chunk)
PY

tar -xzf "${ARCHIVE_PATH}" -C "${TMP_DIR}/extracted"

EXTRACTED_DIR="${TMP_DIR}/extracted"
NEW_APP="${EXTRACTED_DIR}/app.py"
if [ ! -f "${NEW_APP}" ] && [ -f "${EXTRACTED_DIR}/server/app.py" ]; then
  NEW_APP="${EXTRACTED_DIR}/server/app.py"
fi

NEW_DIST="${EXTRACTED_DIR}/dist"
NEW_RULES="${EXTRACTED_DIR}/shared/media-rules.json"

if [ ! -f "${NEW_APP}" ] || [ ! -d "${NEW_DIST}" ] || [ ! -f "${NEW_RULES}" ]; then
  echo "Downloaded archive is missing required files (app.py, dist/, shared/media-rules.json)." >&2
  exit 1
fi

python3 -m py_compile "${NEW_APP}"

mkdir -p "${APP_DIR}/shared"

cp "${NEW_APP}" "${APP_DIR}/app.py.new"
mv -f "${APP_DIR}/app.py.new" "${APP_DIR}/app.py"

cp "${NEW_RULES}" "${APP_DIR}/shared/media-rules.json.new"
mv -f "${APP_DIR}/shared/media-rules.json.new" "${APP_DIR}/shared/media-rules.json"

rm -rf "${APP_DIR}/dist.new" "${APP_DIR}/dist.old"
cp -a "${NEW_DIST}" "${APP_DIR}/dist.new"
if [ -d "${APP_DIR}/dist" ]; then
  mv "${APP_DIR}/dist" "${APP_DIR}/dist.old"
fi
mv "${APP_DIR}/dist.new" "${APP_DIR}/dist"
rm -rf "${APP_DIR}/dist.old"

printf '%s\n' "${LATEST_TAG}" > "${VERSION_FILE}"

upgrade_ytdlp

if [ "$(id -u)" -eq 0 ]; then
  chown -R matias:matias "${APP_DIR}"
fi

systemctl restart mediafetch-web.service
echo "Updated MediaFetch to ${LATEST_TAG}"
