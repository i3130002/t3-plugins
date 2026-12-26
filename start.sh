#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
if [[ -f .local/installed ]]; then
  exec node desktop.mjs "$@"
fi

# Legacy isolated Linux desktop, explicitly selected with ./install.sh --isolated.
desktop="$PWD/.local/desktop/opt/T3 Code (Nightly)/t3code"
# An installed executable can use its distribution's path-specific AppArmor profile.
if [[ -L .local/t3code ]]; then
  desktop=$(readlink -f .local/t3code)
fi
[[ -x "$desktop" && -f frontend/index.html ]] || { echo "Run ./install.sh first."; exit 1; }
exec 9>.local/lock
flock -n 9 || { echo "The experimental profile is already in use."; exit 1; }
grant=""
if (( $# )); then
  [[ $# == 2 && $1 == --native ]] || { echo "Usage: ./start.sh [--native plugin-id]"; exit 1; }
  grant=$(node host/approve.mjs "$2")
fi
host=""
desktop_pid=""
cleaned=0
stop_pid() {
  local pid="$1"
  for ((i=0; i<30; i++)); do
    kill -0 "$pid" 2>/dev/null || break
    sleep .1
  done
  kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}
cleanup() {
  (( cleaned )) && return 0
  cleaned=1
  [[ -n "$host" ]] && kill -TERM "$host" 2>/dev/null || true
  [[ -n "$desktop_pid" ]] && kill -TERM "$desktop_pid" 2>/dev/null || true
  if [[ -n "$host" ]]; then
    stop_pid "$host"
    rm -f ".plugin-state/ready-$host"
  fi
  if [[ -n "$desktop_pid" ]]; then
    stop_pid "$desktop_pid"
  fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

node host/server.mjs "$grant" 9>&- &
host=$!
for ((i=0; i<100; i++)); do
  kill -0 "$host" || exit 1
  [[ -f .plugin-state/ready-$host ]] && break
  sleep .1
done
[[ -f .plugin-state/ready-$host ]] || { echo "Companion did not start."; exit 1; }
rm -f ".plugin-state/ready-$host"
unset ELECTRON_RUN_AS_NODE
export XAUTHORITY="${XAUTHORITY:-$HOME/.Xauthority}"
export HOME="$PWD/.local/profile"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache" XDG_DATA_HOME="$HOME/data"
export T3CODE_HOME="$HOME"
"$desktop" --ozone-platform=x11 9>&- &
desktop_pid=$!
rc=0
wait "$desktop_pid" || rc=$?
desktop_pid=""
exit "$rc"
