"""Lector — Qwen3-TTS sidecar service.

Loads a Qwen3-TTS CustomVoice checkpoint and exposes a tiny JSON/WAV HTTP API
so the browser app can read articles with a local neural voice. Stdlib only
(plus whatever `qwen-tts` pulls in: torch, transformers, soundfile).

Endpoints (all CORS-open, OPTIONS -> 204):
    GET  /health      -> service + model state (503 while loading)
    GET  /voices      -> supported languages, speakers, instruct support
    POST /synthesize  -> {"text","language","speaker","instruct"} -> audio/wav

Env:
    TTS_HOST           bind address            (default 127.0.0.1)
    TTS_PORT           port                    (default 8094)
    QWEN_TTS_MODEL     HF id or local dir      (default ...-0.6B-CustomVoice)
    QWEN_TTS_DEVICE    cuda | cuda:0 | mps | cpu (default: first available)
    TTS_CACHE          cached WAVs kept        (default 256)

Usage: python3 tts/server.py
"""

import array
import hashlib
import inspect
import json
import os
import re
import sys
import threading
import traceback
import wave
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from urllib.parse import urlsplit

MODEL_ID = os.environ.get("QWEN_TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice")
HOST = os.environ.get("TTS_HOST", "127.0.0.1")
PORT = int(os.environ.get("TTS_PORT", "8094"))
CACHE_SIZE = int(os.environ.get("TTS_CACHE", "256"))

MAX_TEXT = 8000          # characters per request (longer is split server-side)
CHUNK_CHARS = 400        # synthesis chunk size for long sentences
GAP_MS = 60              # silence inserted between chunks
PEAK = 0.89              # peak normalization target
DEFAULT_LANGUAGE = "English"

STATE = {
    "model": None,
    "loading": True,
    "error": "",
    "model_id": MODEL_ID,
    "device": "",
    "sample_rate": 24000,
    "languages": [],
    "speakers": [],
    "supports_instruct": False,
    "queue": 0,
}

STATE_LOCK = threading.Lock()
INFER_LOCK = threading.Lock()
CACHE = OrderedDict()


# --------------------------------------------------------------------------
# audio helpers (no numpy: torch tensors / numpy arrays / lists all flatten)


def _flatten(wav):
    if hasattr(wav, "detach"):
        wav = wav.detach().to("cpu").float().numpy()
    if hasattr(wav, "tolist"):
        wav = wav.tolist()
    out = []
    for v in wav:
        if isinstance(v, (list, tuple)):
            out.extend(float(x) for x in v)
        else:
            out.append(float(v))
    return out


def _pcm16(samples):
    """float samples in [-1,1] -> mono 16-bit PCM bytes, peak-normalized."""
    peak = 0.0
    for v in samples:
        a = -v if v < 0 else v
        if a > peak:
            peak = a
    scale = (PEAK / peak) if peak > 0 else 1.0
    ints = array.array("h")
    for v in samples:
        x = int(round(v * scale * 32767.0))
        if x > 32767:
            x = 32767
        elif x < -32768:
            x = -32768
        ints.append(x)
    if sys.byteorder == "big":  # WAV is little-endian
        ints.byteswap()
    return ints.tobytes()


def _wav_bytes(samples, rate):
    buf = BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(rate))
        w.writeframes(_pcm16(samples))
    return buf.getvalue()


_SPLIT_RE = re.compile(r"(?<=[.!?\u2026\u3002\uff01\uff1f;:])\s+")


def split_text(text, limit=CHUNK_CHARS):
    """Split text into <= limit char chunks at sentence, then word bounds."""
    text = re.sub(r"\s+", " ", text or "").strip()
    if not text:
        return []
    if len(text) <= limit:
        return [text]
    pieces = []
    for part in _SPLIT_RE.split(text):
        part = part.strip()
        while len(part) > limit:
            cut = part.rfind(" ", 0, limit)
            if cut <= 0:
                cut = limit
            pieces.append(part[:cut].strip())
            part = part[cut:].strip()
        if part:
            pieces.append(part)
    # merge tiny pieces so short fragments are not synthesized alone
    merged = []
    for p in pieces:
        if merged and len(merged[-1]) + 1 + len(p) <= limit and len(merged[-1]) < 40:
            merged[-1] = merged[-1] + " " + p
        else:
            merged.append(p)
    return merged


# --------------------------------------------------------------------------
# model loading


def pick_device():
    if os.environ.get("QWEN_TTS_DEVICE"):
        return os.environ["QWEN_TTS_DEVICE"]
    try:
        import torch
    except Exception:
        return "cpu"
    try:
        if torch.cuda.is_available():
            return "cuda:0"
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def _dtype_for(device):
    try:
        import torch
    except Exception:
        return None
    # bf16 is reliable on CUDA; MPS/CPU stay float32
    return torch.bfloat16 if str(device).startswith("cuda") else torch.float32


def load_model():
    try:
        from qwen_tts import Qwen3TTSModel
        _quiet_transformers()
    except Exception as e:
        with STATE_LOCK:
            STATE["loading"] = False
            STATE["error"] = "qwen-tts is not installed (%s). Run ./tts/setup.sh" % e
        return

    device = pick_device()
    dtype = _dtype_for(device)
    try:
        kwargs = {"device_map": device}
        if dtype is not None:
            kwargs["dtype"] = dtype
        model = Qwen3TTSModel.from_pretrained(MODEL_ID, **kwargs)
        speakers = [str(s) for s in (model.get_supported_speakers() or [])]
        languages = [str(l) for l in (model.get_supported_languages() or [])]
        supports_instruct = False
        try:
            params = inspect.signature(model.generate_custom_voice).parameters
            supports_instruct = "instruct" in params
        except Exception:
            supports_instruct = False
    except BaseException as e:  # noqa: BLE001 - report anything to /health
        traceback.print_exc()
        with STATE_LOCK:
            STATE["loading"] = False
            STATE["error"] = "model load failed: %s" % str(e)[:300]
        return

    with STATE_LOCK:
        STATE.update(
            model=model,
            loading=False,
            error="",
            device=device,
            speakers=speakers,
            languages=languages,
            supports_instruct=supports_instruct,
        )
    print(
        "TTS model ready: %s on %s (%d speakers, %d languages, instruct=%s)"
        % (MODEL_ID, device, len(speakers), len(languages), supports_instruct),
        flush=True,
    )
    # warm up so the first article sentence is not slow (MPS/CUDA kernels)
    try:
        lang = DEFAULT_LANGUAGE if DEFAULT_LANGUAGE in languages else (languages[0] if languages else None)
        speaker = speakers[0] if speakers else None
        if lang and speaker:
            synthesize("Ready.", lang, speaker, "")
    except Exception:
        traceback.print_exc()


def _quiet_transformers():
    """Silence the bookkeeping chatter transformers prints on every generate
    (e.g. "Setting `pad_token_id` ..."); real errors still surface via /health."""
    try:
        import transformers
        transformers.logging.set_verbosity_error()
    except Exception:
        pass


def model_ready():
    with STATE_LOCK:
        return STATE["model"] is not None


def health():
    with STATE_LOCK:
        cfg = dict(STATE)
    ok = cfg["model"] is not None
    body = {
        "ok": ok,
        "loading": bool(cfg["loading"]),
        "model": cfg["model_id"],
        "device": cfg["device"],
        "sample_rate": cfg["sample_rate"],
        "languages": cfg["languages"],
        "speakers": cfg["speakers"],
        "supports_instruct": cfg["supports_instruct"],
        "queue": cfg["queue"],
        "cache": len(CACHE),
    }
    if cfg["error"]:
        body["error"] = cfg["error"]
    return (200 if ok else 503), body


def voices():
    with STATE_LOCK:
        languages = list(STATE["languages"])
        speakers = list(STATE["speakers"])
        supports_instruct = bool(STATE["supports_instruct"])
    return {
        "languages": languages,
        "speakers": [{"id": s, "name": s.replace("_", " ")} for s in speakers],
        "supports_instruct": supports_instruct,
    }


# --------------------------------------------------------------------------
# synthesis


def _canonical(value, options):
    """Case-insensitive match against a list of canonical option names."""
    if value is None:
        return None
    v = str(value).strip().lower()
    for opt in options:
        if opt.lower() == v:
            return opt
    return None


def synthesize(text, language, speaker, instruct):
    """Return (wav_bytes, cache_hit). Raises ValueError on invalid input."""
    with STATE_LOCK:
        model = STATE["model"]
        languages = list(STATE["languages"])
        speakers = list(STATE["speakers"])
        supports_instruct = bool(STATE["supports_instruct"])
        rate = STATE["sample_rate"]

    if model is None:
        raise RuntimeError("model not loaded")
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    if not text:
        raise ValueError("text is empty")
    if len(text) > MAX_TEXT:
        raise ValueError("text exceeds %d characters" % MAX_TEXT)

    lang = _canonical(language, languages) if languages else (language or None)
    if languages and lang is None:
        raise ValueError("unsupported language: %r" % (language,))
    lang = lang or DEFAULT_LANGUAGE
    spk = _canonical(speaker, speakers) if speaker else (speakers[0] if speakers else None)
    if speaker and speakers and spk is None:
        raise ValueError("unsupported speaker: %r" % (speaker,))
    if spk is None:
        raise ValueError("no speaker available")
    style = str(instruct or "").strip()
    if style and not supports_instruct:
        raise ValueError("this model does not support 'instruct'")

    key = hashlib.sha1(
        "\x1f".join([MODEL_ID, text, lang, spk, style]).encode("utf-8")
    ).hexdigest()
    hit = CACHE.get(key)
    if hit is not None:
        CACHE.move_to_end(key)
        return hit, True

    chunks = split_text(text)
    with STATE_LOCK:
        STATE["queue"] += 1
    try:
        with INFER_LOCK:
            hit = CACHE.get(key)
            if hit is not None:
                CACHE.move_to_end(key)
                return hit, True
            samples = []
            gap = [0.0] * max(1, int(rate * GAP_MS / 1000.0))
            for i, chunk in enumerate(chunks):
                kwargs = {"text": chunk, "language": lang, "speaker": spk}
                if style:
                    kwargs["instruct"] = style
                wavs, sr = model.generate_custom_voice(**kwargs)
                rate = int(sr)
                samples.extend(_flatten(wavs[0]))
                if i + 1 < len(chunks):
                    samples.extend(gap)
    finally:
        with STATE_LOCK:
            STATE["queue"] = max(0, STATE["queue"] - 1)

    data = _wav_bytes(samples, rate)
    CACHE[key] = data
    while len(CACHE) > max(1, CACHE_SIZE):
        CACHE.popitem(last=False)
    return data, False


# --------------------------------------------------------------------------
# HTTP


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "lector-tts/1.0"

    # -- helpers ----------------------------------------------------------

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Expose-Headers", "X-Cache, X-Sample-Rate")

    def _write(self, data):
        """Send a response body. A client that hung up first (aborted fetch,
        tab closed, playback stopped) is normal traffic, not a server error:
        swallow it, close the connection and say so in one line."""
        try:
            self.wfile.write(data)
            return True
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
            self.log_message('client went away before reading %s %s',
                             getattr(self, 'command', '?'), getattr(self, 'path', '?'))
            return False

    def _json(self, status, obj):
        body = json.dumps(obj).encode("utf-8")
        try:
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
            return
        self._write(body)

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ValueError("bad Content-Length")
        if length <= 0:
            raise ValueError("empty request body")
        if length > 256 * 1024:
            raise ValueError("request body too large")
        raw = self.rfile.read(length)
        try:
            obj = json.loads(raw.decode("utf-8"))
        except Exception:
            raise ValueError("body is not valid JSON")
        if not isinstance(obj, dict):
            raise ValueError("body must be a JSON object")
        return obj

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    # -- routes -----------------------------------------------------------

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path.rstrip("/") or "/"
        if path == "/health":
            status, body = health()
            return self._json(status, body)
        if path in ("/voices", "/v1/voices"):
            return self._json(200, voices())
        if path == "/":
            return self._json(200, {"service": "lector-tts", "model": MODEL_ID,
                                    "endpoints": ["/health", "/voices", "/synthesize"]})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        path = urlsplit(self.path).path.rstrip("/") or "/"
        if path not in ("/synthesize", "/v1/synthesize"):
            return self._json(404, {"error": "not found"})
        try:
            body = self._read_json()
        except ValueError as e:
            return self._json(400, {"error": str(e)})

        if not model_ready():
            status, info = health()
            return self._json(503, {"error": info.get("error") or "model is loading",
                                    "loading": info.get("loading", False)})
        try:
            data, cached = synthesize(
                body.get("text"),
                body.get("language"),
                body.get("speaker"),
                body.get("instruct"),
            )
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            return self._json(500, {"error": "synthesis failed: %s" % str(e)[:300]})

        with STATE_LOCK:
            rate = STATE["sample_rate"]
        try:
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Cache", "hit" if cached else "miss")
            self.send_header("X-Sample-Rate", str(rate))
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
            self.log_message('client went away before reading %s %s', "POST", self.path)
            return
        self._write(data)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        """socketserver prints a full traceback for anything that escapes the
        handler; a client hang-up is expected here, so only real faults get one."""
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError)):
            return
        traceback.print_exc()


def make_server(port=None, host=None):
    return Server((host or HOST, PORT if port is None else port), Handler)


def main():
    server = make_server()
    print(
        "Lector TTS serving on http://%s:%d (model %s, loading in background)"
        % (HOST, server.server_address[1], MODEL_ID),
        flush=True,
    )
    threading.Thread(target=load_model, name="tts-loader", daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
