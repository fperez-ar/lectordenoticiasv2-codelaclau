# tts/ — Qwen3-TTS sidecar

Local neural read-aloud voice for Lector. A tiny stdlib HTTP service wraps
[Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) `CustomVoice` models and returns
WAV audio per sentence; `js/playback.js` plays it when **Settings → Playback →
Speech engine** is set to `Qwen3-TTS`. The default engine is still the browser's
free OS voices — nothing here is required to use the app.

## Install

```sh
./tts/setup.sh            # tts/.venv + pip install -r tts/requirements.txt
./tts/setup.sh --fetch    # also pre-download the weights (several GB)
```

`qwen-tts` is installed from PyPI (pinned in `requirements.txt`); no model code
is vendored here. Weights download on first load unless `--fetch` was used.

## Run

```sh
./launch.sh               # starts serve.py :8093 + this service :8094
TTS=0 ./launch.sh         # app only, browser voices
./launch.sh --tts         # fail if the venv is missing instead of skipping
./tts/.venv/bin/python tts/server.py   # run the service alone
```

Logs go to `tts/.log` when started by `launch.sh`.

## Docker

The root `docker-compose.yml` runs this service from `tts/Dockerfile` (CPU torch
wheels by default, `TORCH_INDEX` build arg for CUDA):

```sh
docker compose up -d --build      # from the repo root; app :8093 + this :8094
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build   # NVIDIA
```

In a container set `TTS_HOST=0.0.0.0` (already the image default) and publish the
port; the browser calls the service directly, so CORS stays `*`. Weights live in
the `hf-cache` volume (`HF_HOME=/models`). CPU synthesis is slow — roughly 30×
real time on an M-series Mac (no MPS inside Docker) — so prefer the venv path
there and Docker on Linux/GPU hosts.

## API

```sh
curl -s localhost:8094/health
# {"ok":true,"model":"Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice","device":"mps",...}

curl -s -X POST localhost:8094/synthesize \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hola, esto es una prueba.","language":"Spanish","speaker":"Serena"}' \
  -o out.wav
```

- `GET /health` — `ok`, `loading`, `model`, `device`, `sample_rate`, `languages`,
  `speakers`, `supports_instruct`, `queue`, `cache`; `503` while loading.
- `GET /voices` — languages + speakers + whether `instruct` is supported
  (0.6B‑CustomVoice: no; 1.7B‑CustomVoice: yes).
- `POST /synthesize` — `{text, language, speaker, instruct?}` → `audio/wav`,
  `X-Cache: hit|miss`. `400` on blank text, unknown language/speaker, `instruct`
  on a model without it, or text over 8000 chars. Sentences longer than 400
  chars are split server-side and joined with 60 ms of silence; output is
  peak-normalized to 0.89 so sentence loudness stays even.
- Repeats are cached in memory (`TTS_CACHE`, default 256 entries), so re-reading
  a sentence or stepping back is instant.

## Env

| var | default | meaning |
| --- | --- | --- |
| `TTS_HOST` | `127.0.0.1` | bind address (loopback only by default) |
| `TTS_PORT` | `8094` | port; also used by `launch.sh` |
| `QWEN_TTS_MODEL` | `Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice` | HF id or local dir |
| `QWEN_TTS_DEVICE` | auto: `cuda:0` → `mps` → `cpu` | device; bf16 on CUDA, fp32 elsewhere |
| `TTS_CACHE` | `256` | WAVs kept in memory |

## Notes

- 0.6B is the default for latency and memory; `QWEN_TTS_MODEL=Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`
  gives better quality and gains instruction control (style prompts).
- Supported languages: Chinese, English, Japanese, Korean, German, French,
  Russian, Portuguese, Spanish, Italian — Lector detects en/es/ru/ja and maps
  anything else to English.
- Each speaker has a native language (Ryan/Aiden → English, Serena/Vivian →
  Chinese, Ono_Anna → Japanese); native speakers sound best, but every speaker
  can speak every language.
- Inference is serialized behind one lock (torch safety); `/health` stays
  responsive while a sentence synthesizes, and the JSON `queue` field shows
  pending work.
- On Apple Silicon the first request after load is the slow one; the server
  warms up with a short utterance at startup.
