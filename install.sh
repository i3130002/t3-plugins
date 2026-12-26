#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
if [[ ${1:-stable} != --isolated ]]; then
  exec node desktop.mjs install "${1:-stable}" "${@:2}"
fi
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "Isolated mode requires Linux x86-64."; exit 1; }
for command in node npm python3 curl dpkg-deb sha256sum flock; do
  command -v "$command" >/dev/null || { echo "Missing $command"; exit 1; }
done
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo "Use Node 22 or newer."; exit 1; }
mkdir -p .local
exec 9>.local/lock
flock -n 9 || { echo "Close the experimental window first."; exit 1; }
# Keep the separate experimental profile available for side-by-side testing.
version=0.1.18-nightly.20261224.6717
deb="T3-Code-$version-amd64.deb"
if [[ ! -f "$deb" ]] || ! sha256sum --check --status digest 2>/dev/null; then
  url="https://github.com/pingdotgg/t3code/releases/download/v$version/$deb"
  curl -q -fsSL --proto '=https' --proto-redir '=https' --retry 2 --output ".local/download.deb" "$url"
  mv .local/download.deb "$deb"
fi
sha256sum --check digest
npm ci --prefix host --ignore-scripts --no-fund --no-audit

stage=$(mktemp -d .local/stage.XXXXXX)
stage_desktop="$stage/desktop"
stage_frontend="$stage/frontend"
backup_desktop="$stage/backup-desktop"
backup_frontend="$stage/backup-frontend"
had_desktop=0
had_frontend=0
swapped_desktop=0
swapped_frontend=0
committed=0

cleanup() {
  if (( ! committed )); then
    if (( had_frontend )); then
      if [[ -e "$backup_frontend" ]]; then
        rm -rf frontend
        mv "$backup_frontend" frontend
      fi
    elif (( swapped_frontend )); then
      rm -rf frontend
    fi
    if (( had_desktop )); then
      if [[ -e "$backup_desktop" ]]; then
        rm -rf .local/desktop
        mv "$backup_desktop" .local/desktop
      fi
    elif (( swapped_desktop )); then
      rm -rf .local/desktop
    fi
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

dpkg-deb -x "$deb" "$stage_desktop"
node extract.mjs "$stage_desktop/opt/T3 Code (Nightly)/resources/app.asar" "$stage_frontend"

[[ -e .local/desktop ]] && had_desktop=1
swapped_desktop=1
(( had_desktop )) && mv .local/desktop "$backup_desktop"
mv "$stage_desktop" .local/desktop

[[ -e frontend ]] && had_frontend=1
swapped_frontend=1
(( had_frontend )) && mv frontend "$backup_frontend"
mv "$stage_frontend" frontend

node host/setup.mjs
rm -f .local/installed
committed=1
echo "Ready. Run ./start.sh to open the second window."
