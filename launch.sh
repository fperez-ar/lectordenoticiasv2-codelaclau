#!/usr/bin/env bash
# Launch Lector on a local server (static files + /proxy passthrough) and open it in the browser.
# Also starts the optional Qwen3-TTS sidecar (tts/) when its venv exists.
#
# Usage: ./launch.sh [port]        default 8093, or PORT env var
#        TTS=0 ./launch.sh         app only, no neural voice
#        ./launch.sh --tts         require the TTS venv (fail instead of skipping)
#
# TTS env: TTS_PORT (default 8094), QWEN_TTS_MODEL, QWEN_TTS_DEVICE, TTS_CACHE
set -euo pipefail

cd "$(dirname "$0")"

REQUIRE_TTS=0
PORT_ARG=""
for arg in "$@"; do
  case "$arg" in
    --tts) REQUIRE_TTS=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) PORT_ARG="$arg" ;;
  esac
done

PORT="${PORT_ARG:-${PORT:-8093}}"

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
  echo "Invalid port: $PORT" >&2
  exit 1
fi

if lsof -ti :"$PORT" &>/dev/null; then
  echo "Killing existing process on port ${PORT}…"
  lsof -ti :"$PORT" | xargs kill -9
fi

python3 serve.py "$PORT" >/dev/null 2>&1 &
SERVER_PID=$!
TTS_PID=""
cleanup() {
  kill "$SERVER_PID" 2>/dev/null
  [ -n "$TTS_PID" ] && kill "$TTS_PID" 2>/dev/null
  return 0
}
trap cleanup EXIT INT TERM

# wait until the server answers
for _ in $(seq 1 50); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/index.html"; then break; fi
  sleep 0.1
done
echo "Lector serving at http://127.0.0.1:$PORT (pid $SERVER_PID). Ctrl-C to stop."

# --- optional Qwen3-TTS sidecar ---------------------------------------
TTS_PORT="${TTS_PORT:-8094}"
if [ "${TTS:-1}" != "0" ]; then
  if [ -x "tts/.venv/bin/python" ]; then
    if lsof -ti :"$TTS_PORT" &>/dev/null; then
      echo "TTS port ${TTS_PORT} busy — leaving the running instance alone."
    else
      TTS_PORT="$TTS_PORT" tts/.venv/bin/python tts/server.py >tts/.log 2>&1 &
      TTS_PID=$!
      echo "TTS starting on http://127.0.0.1:${TTS_PORT} (pid $TTS_PID, log tts/.log)."
    fi
  elif [ "$REQUIRE_TTS" = "1" ]; then
    echo "tts/.venv is missing — run ./tts/setup.sh first." >&2
    exit 1
  else
    echo "Neural voice off (no tts/.venv). Run ./tts/setup.sh to enable Qwen3-TTS."
  fi
fi

# use localhost, not 127.0.0.1: YouTube embeds reject a 127.0.0.1 referrer
URL="http://localhost:$PORT/"
case "$(uname)" in
  Darwin) open "$URL" ;;
  Linux)  xdg-open "$URL" >/dev/null 2>&1 || echo "Open $URL" ;;
  *)      echo "Open $URL" ;;
esac

# keep the server in the foreground if we started it
if [ -n "${SERVER_PID:-}" ]; then
  wait "$SERVER_PID"
fi
