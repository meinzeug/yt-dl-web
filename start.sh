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
# yt-dlp benötigt für YouTube mindestens Node 22. Desktop-Starter erben
# gelegentlich einen anderen PATH als das Terminal; dann nvm durchsuchen.
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 22 )); then
  for node_candidate in "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node; do
    [[ -x "$node_candidate" ]] || continue
    candidate_major="$("$node_candidate" -p 'Number(process.versions.node.split(".")[0])')"
    if (( candidate_major >= 22 )); then
      export PATH="$(dirname "$node_candidate"):$PATH"
      NODE_MAJOR="$candidate_major"
    fi
  done
fi
(( NODE_MAJOR >= 22 )) || fail "Für YouTube wird Node.js 22 oder neuer benötigt."
command -v npm >/dev/null 2>&1 || fail "npm ist nicht installiert."
command -v ffmpeg >/dev/null 2>&1 || fail "ffmpeg ist nicht installiert."
command -v curl >/dev/null 2>&1 || fail "curl ist nicht installiert."

printf '\nPULL — Video Downloader\n'
printf '%s\n' '─────────────────────────'

# Apply the same local route to required package downloads, without changing
# the desktop browser or the localhost readiness probe.
read_package_proxy() {
  node --input-type=module -e "import { loadLocalMediaProxy } from './media-proxy.js'; process.stdout.write(loadLocalMediaProxy() ?? 'unconfigured');"
}
package_proxy="$(read_package_proxy)"
if [[ "$package_proxy" == unconfigured && ( ! -d node_modules/express || ! -f node_modules/hls.js/dist/hls.light.min.js || ! -f node_modules/undici/package.json || ( -z "${YTDLP_BIN:-}" && ! -x .venv/bin/yt-dlp ) ) ]]; then
  node setup.js
  package_proxy="$(read_package_proxy)"
fi
run_package_command() {
  local guard
  [[ "$package_proxy" != unconfigured ]] || return 1
  if [[ -z "$package_proxy" ]]; then
    env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy "$@"
    return
  fi
  # The same per-process guard applies to package managers and their children.
  node --input-type=module -e "import { Gateway } from './gateway.js'; import { loadLocalMediaProxy } from './media-proxy.js'; loadLocalMediaProxy(); if ((await new Gateway().refresh()).paused) process.exit(1)" || return 1
  guard="$(node --input-type=module -e "import { guardBinary } from './media-process.js'; process.stdout.write(guardBinary())")" || return 1
  env http_proxy="$package_proxy" https_proxy="$package_proxy" all_proxy="$package_proxy" \
      HTTP_PROXY="$package_proxy" HTTPS_PROXY="$package_proxy" ALL_PROXY="$package_proxy" \
      no_proxy='' NO_PROXY='' npm_config_proxy="$package_proxy" npm_config_https_proxy="$package_proxy" \
      npm_config_noproxy='' npm_config_fetch_retries=0 PIP_RETRIES=0 PIP_PROXY="$package_proxy" "$guard" "${package_proxy##*:}" "$@"
}

if [[ ! -d node_modules/express || ! -f node_modules/hls.js/dist/hls.light.min.js || ! -f node_modules/undici/package.json ]]; then
  printf 'Installiere die benötigten Pakete …\n'
  run_package_command npm install --no-audit --no-fund --loglevel=error || fail "Installation blockiert. Bitte Galaxy-Verbindung und Netzwerkschutz prüfen."
fi

# Die Anwendung verwaltet ihre eigene Version, ohne andere Programme zu ändern.
# Bei fehlender Verbindung bleibt die zuletzt installierte Version nutzbar.
if [[ -z "${YTDLP_BIN:-}" ]] && command -v python3 >/dev/null 2>&1; then
  VENV_DIR="$SCRIPT_DIR/.venv"
  if [[ ! -x "$VENV_DIR/bin/python" ]]; then
    printf 'Bereite den Downloader vor …\n'
    python3 -m venv "$VENV_DIR" || printf 'Die automatische Einrichtung ist fehlgeschlagen.\n' >&2
  fi
  if [[ -x "$VENV_DIR/bin/python" ]]; then
    UPDATE_STAMP="$VENV_DIR/.yt-dlp-updated"
    LAST_UPDATE=0
    [[ ! -f "$UPDATE_STAMP" ]] || LAST_UPDATE="$(cat "$UPDATE_STAMP" 2>/dev/null || printf 0)"
    [[ "$LAST_UPDATE" =~ ^[0-9]+$ ]] || LAST_UPDATE=0
    NOW="$(date +%s)"
    if [[ ! -x "$VENV_DIR/bin/yt-dlp" ]] || (( NOW - LAST_UPDATE >= 86400 )); then
      printf 'Prüfe den Downloader auf Aktualisierungen …\n'
      if run_package_command timeout 90 "$VENV_DIR/bin/python" -m pip install --disable-pip-version-check --quiet --upgrade 'yt-dlp[default]'; then
        printf '%s\n' "$NOW" > "$UPDATE_STAMP"
      else
        printf 'Aktualisierung nicht möglich; die vorhandene Version wird verwendet.\n' >&2
      fi
    fi
    [[ ! -x "$VENV_DIR/bin/yt-dlp" ]] || export YTDLP_BIN="$VENV_DIR/bin/yt-dlp"
  fi
fi
command -v "${YTDLP_BIN:-yt-dlp}" >/dev/null 2>&1 || fail "yt-dlp konnte nicht eingerichtet werden. Bitte Internetverbindung prüfen."

# Eine von Pull erzeugte Kopie gehört zum bestätigten Profil. Sie darf beim
# Neustart weder zur externen Vorgabe werden noch eine Abmeldung überdauern.
if [[ -z "${YTDLP_COOKIES:-}" && -z "${YTDLP_COOKIES_FROM_BROWSER:-}" ]]; then
  if [[ -f "$SCRIPT_DIR/cookies.txt" ]] && node --input-type=module -e \
      "import { cookieState } from './profile-cookies.js'; process.exitCode = cookieState('other') === 'manual' ? 0 : 1"; then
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
  printf 'Die Anmeldung für YouTube wird in den Pull-Einstellungen verwaltet.\n'
fi
printf 'Cookies für andere Plattformen: %s\n' "$COOKIE_SOURCE"
printf 'Starte Dashboard auf %s …\n\n' "$APP_URL"

node server.js &
SERVER_PID=$!

READY=0
START_DEADLINE=$((SECONDS + 120))
SLOW_NOTICE=0
while (( SECONDS < START_DEADLINE )); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    wait "$SERVER_PID" || true
    fail "Der Server konnte nicht gestartet werden."
  fi

  if curl -q --noproxy '*' --silent --fail --max-time 1 "http://127.0.0.1:$APP_PORT/api/ready" >/dev/null 2>&1; then
    READY=1
    break
  fi
  if (( ! SLOW_NOTICE && SECONDS >= START_DEADLINE - 110 )); then
    printf 'Der Start dauert länger als üblich; warte weiter auf den Server …\n'
    SLOW_NOTICE=1
  fi
  sleep 0.25
done

[[ "$READY" -eq 1 ]] || fail "Der Server antwortet auch nach 120 Sekunden nicht. Bitte Systemauslastung und freie Ressourcen prüfen."

printf '✓ Bereit: %s\n' "$APP_URL"
printf '  Zum Beenden Strg+C drücken.\n\n'

if [[ "${NO_BROWSER:-0}" != "1" ]] && command -v xdg-open >/dev/null 2>&1 && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
  xdg-open "$APP_URL" >/dev/null 2>&1 || true
fi

wait "$SERVER_PID"
