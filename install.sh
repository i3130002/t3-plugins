#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "This build requires Linux x86-64."; exit 1; }
for command in node npm python3 curl git dpkg-deb sha256sum flock; do
  command -v "$command" >/dev/null || { echo "Missing $command"; exit 1; }
done
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo "Use Node 22 or newer."; exit 1; }
mkdir -p .local
exec 9>.local/lock
flock -n 9 || { echo "Close the experimental window first."; exit 1; }
version=0.1.18-nightly.20261224.6717
deb="T3-Code-$version-amd64.deb"
if [[ ! -f "$deb" ]] || ! sha256sum --check --status digest 2>/dev/null; then
  url="https://github.com/pingdotgg/t3code/releases/download/v$version/$deb"
  curl -q -fsSL --proto '=https' --retry 2 --output ".local/download.deb" "$url"
  mv .local/download.deb "$deb"
fi
sha256sum --check digest
npm ci --prefix host --ignore-scripts --no-fund --no-audit
dpkg-deb -x "$deb" .local/desktop
node extract.mjs ".local/desktop/opt/T3 Code (Nightly)/resources/app.asar"
node host/setup.mjs
echo "Ready. Run ./start.sh to open the second window."
