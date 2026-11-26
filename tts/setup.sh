#!/usr/bin/env bash
# Install the Qwen3-TTS runtime for Lector's neural read-aloud voice.
#
#   ./tts/setup.sh            create tts/.venv + install qwen-tts
#   ./tts/setup.sh --fetch    ... and pre-download the model weights
#
# Env: PYTHON=python3.12 (interpreter used to build the venv)
#      QWEN_TTS_MODEL=Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VENV="$HERE/.venv"
PY="${PYTHON:-python3}"
MODEL="${QWEN_TTS_MODEL:-Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice}"
FETCH=0
[ "${1:-}" = "--fetch" ] && FETCH=1

if ! "$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'; then
  echo "qwen-tts needs Python 3.9+ (found: $("$PY" -c 'import sys; print(sys.version.split()[0])'))" >&2
  echo "Set PYTHON=/path/to/python3.12 and retry." >&2
  exit 1
fi

echo "Creating venv at $VENV"
"$PY" -m venv "$VENV"

echo "Installing qwen-tts (this pulls torch + gradio, a few GB)…"
"$VENV/bin/python" -m pip install --upgrade pip
"$VENV/bin/python" -m pip install -r "$HERE/requirements.txt"

if [ "$FETCH" = "1" ]; then
  echo "Pre-downloading $MODEL (several GB)…"
  "$VENV/bin/python" - "$MODEL" <<'EOF'
import sys
from huggingface_hub import snapshot_download
print("model cached at", snapshot_download(sys.argv[1]))
EOF
fi

cat <<EOF

Done. Next:
  ./launch.sh                 # also starts the TTS server (port 8094)
  ./tts/.venv/bin/python tts/server.py   # or run it alone
  curl -s http://127.0.0.1:8094/health   # model state

In Lector: Settings → Playback → Speech engine → "Qwen3-TTS (local server)".
The first launch downloads/loads the model (~10-60 s on Apple Silicon).
EOF
