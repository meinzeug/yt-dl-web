#!/usr/bin/env bash

set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

SERVER_PID=""

cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}

trap cleanup EXIT INT TERM

fail() {
  printf '\nFehler: %s\n' "$1" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || fail "Node.js ist nicht installiert."
command -v npm >/dev/null 2>&1 || fail "npm ist nicht installiert."
command -v yt-dlp >/dev/null 2>&1 || fail "yt-dlp ist nicht installiert."
command -v ffmpeg >/dev/null 2>&1 || fail "ffmpeg ist nicht installiert."

printf '\nPULL — Video Downloader\n'
printf '%s\n' '─────────────────────────'

if [[ ! -d node_modules/express || ! -f node_modules/hls.js/dist/hls.light.min.js ]]; then
  printf 'Installiere die benötigten Pakete …\n'
  npm install
fi

# Diese automatische Auswahl gilt nur für andere Plattformen. Für YouTube
# lässt der Server ausschließlich die separat angegebene Cookie-Datei zu.
if [[ -z "${YTDLP_COOKIES:-}" && -z "${YTDLP_COOKIES_FROM_BROWSER:-}" ]]; then
  if [[ -f "$SCRIPT_DIR/cookies.txt" ]]; then
    export YTDLP_COOKIES="$SCRIPT_DIR/cookies.txt"
    COOKIE_SOURCE="cookies.txt"
  elif command -v google-chrome >/dev/null 2>&1 || command -v google-chrome-stable >/dev/null 2>&1; then
    export YTDLP_COOKIES_FROM_BROWSER="chrome"
    export YTDLP_COOKIES_AUTO="1"
    COOKIE_SOURCE="Chrome"
  elif command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1; then
    export YTDLP_COOKIES_FROM_BROWSER="chromium"
    export YTDLP_COOKIES_AUTO="1"
    COOKIE_SOURCE="Chromium"
  elif command -v brave-browser >/dev/null 2>&1; then
    export YTDLP_COOKIES_FROM_BROWSER="brave"
    export YTDLP_COOKIES_AUTO="1"
    COOKIE_SOURCE="Brave"
  elif command -v firefox >/dev/null 2>&1; then
    export YTDLP_COOKIES_FROM_BROWSER="firefox"
    export YTDLP_COOKIES_AUTO="1"
    COOKIE_SOURCE="Firefox"
  else
    COOKIE_SOURCE="keine Browser-Cookies gefunden"
  fi
elif [[ -n "${YTDLP_COOKIES:-}" ]]; then
  COOKIE_SOURCE="explizite Cookie-Datei"
else
  COOKIE_SOURCE="explizit gewählter Browser"
fi

port_is_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

if [[ -n "${PORT:-}" ]]; then
  APP_PORT="$PORT"
  port_is_busy "$APP_PORT" && fail "Port $APP_PORT wird bereits verwendet."
else
  APP_PORT=3080
  while port_is_busy "$APP_PORT"; do
    APP_PORT=$((APP_PORT + 1))
    [[ "$APP_PORT" -le 3100 ]] || fail "Zwischen Port 3080 und 3100 ist kein freier Port verfügbar."
  done
fi
export PORT="$APP_PORT"

APP_URL="http://localhost:$APP_PORT"

if [[ -n "${PULL_YOUTUBE_COOKIES:-}" ]]; then
  printf 'YouTube verwendet nur die separat angegebene Cookie-Datei.\n'
else
  printf 'YouTube läuft ohne Cookies und ohne Zugriff auf Browserprofile.\n'
fi
printf 'Cookies für andere Plattformen: %s\n' "$COOKIE_SOURCE"
printf 'Starte Dashboard auf %s …\n\n' "$APP_URL"

node server.js &
SERVER_PID=$!

READY=0
for _attempt in $(seq 1 40); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    wait "$SERVER_PID" || true
    fail "Der Server konnte nicht gestartet werden."
  fi

  if command -v curl >/dev/null 2>&1 && curl --silent --fail "$APP_URL/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.25
done

[[ "$READY" -eq 1 ]] || fail "Der Server antwortet nicht."

printf '✓ Bereit: %s\n' "$APP_URL"
printf '  Zum Beenden Strg+C drücken.\n\n'

if [[ "${NO_BROWSER:-0}" != "1" ]] && command -v xdg-open >/dev/null 2>&1 && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
  xdg-open "$APP_URL" >/dev/null 2>&1 || true
fi

wait "$SERVER_PID"
