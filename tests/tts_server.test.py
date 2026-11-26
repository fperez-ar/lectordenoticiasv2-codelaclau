#!/usr/bin/env python3
"""Lector — tts/server.py checks (stdlib unittest, no qwen-tts needed).

Injects a fake `qwen_tts` module, boots the real HTTP server on an ephemeral
port and exercises the JSON/WAV contract:
  1. /health reports loading, then ok after load_model()
  2. /voices lists languages + speakers from the model
  3. /synthesize returns a RIFF/WAVE 16-bit mono file, then a cache hit
  4. long text is split into several synthesis chunks
  5. 400 on blank text / unknown language / unknown speaker / unsupported instruct
  6. CORS: Access-Control-Allow-Origin on every response, OPTIONS -> 204
  7. a client that hangs up mid-request is not a server error (no traceback)

Run: python3 tests/tts_server.test.py
"""

import importlib.util
import io
import json
import socket
import math
import os
import sys
import threading
import types
import unittest
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(ROOT, "tts", "server.py")

CALLS = []


class FakeModel:
    @classmethod
    def from_pretrained(cls, model_id, **kwargs):
        return cls(model_id, **kwargs)

    def __init__(self, model_id, **kwargs):
        self.model_id = model_id
        self.kwargs = kwargs

    def get_supported_speakers(self):
        return ["Vivian", "Serena", "Ryan"]

    def get_supported_languages(self):
        return ["Chinese", "English", "Spanish", "Russian", "Japanese"]

    # mirrors Qwen3-TTS 0.6B-CustomVoice: no `instruct` parameter
    def generate_custom_voice(self, text, language=None, speaker=None, **kwargs):
        CALLS.append({"text": text, "language": language, "speaker": speaker,
                      **kwargs})
        n = 2400
        wav = [0.5 * math.sin(i / 7.0) for i in range(n)]
        return ([wav], 24000)


def install_fake_package():
    pkg = types.ModuleType("qwen_tts")
    pkg.Qwen3TTSModel = FakeModel
    sys.modules["qwen_tts"] = pkg


def load_server_module():
    spec = importlib.util.spec_from_file_location("lector_tts_server", SERVER)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


install_fake_package()
tts = load_server_module()


def request(url, data=None, method=None):
    headers = {"Content-Type": "application/json"} if data is not None else {}
    body = json.dumps(data).encode("utf-8") if data is not None else None
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = tts.make_server(port=0)
        cls.port = cls.httpd.server_address[1]
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def test_1_health_while_loading(self):
        status, headers, body = request(self.base + "/health")
        info = json.loads(body)
        self.assertEqual(status, 503)
        self.assertFalse(info["ok"])
        self.assertTrue(info["loading"])
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "*")

    def test_2_load_model(self):
        tts.load_model()
        status, _, body = request(self.base + "/health")
        info = json.loads(body)
        self.assertEqual(status, 200)
        self.assertTrue(info["ok"])
        self.assertFalse(info["loading"])
        self.assertIn("Ryan", info["speakers"])
        self.assertFalse(info["supports_instruct"], "fake model has no instruct param")
        self.assertEqual(info["sample_rate"], 24000)

    def test_3_voices(self):
        status, _, body = request(self.base + "/voices")
        info = json.loads(body)
        self.assertEqual(status, 200)
        self.assertIn("English", info["languages"])
        self.assertEqual(info["speakers"][0], {"id": "Vivian", "name": "Vivian"})
        self.assertFalse(info["supports_instruct"])

    def test_4_synthesize_and_cache(self):
        payload = {"text": "Hello there.", "language": "English", "speaker": "Ryan"}
        status, headers, body = request(self.base + "/synthesize", payload)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "audio/wav")
        self.assertEqual(headers.get("X-Cache"), "miss")
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "*")
        self.assertEqual(body[:4], b"RIFF")
        self.assertEqual(body[8:12], b"WAVE")
        # 16-bit mono PCM
        self.assertEqual(body[20:22], b"\x01\x00")
        self.assertEqual(body[22:24], b"\x01\x00")

        status2, headers2, body2 = request(self.base + "/synthesize", payload)
        self.assertEqual(status2, 200)
        self.assertEqual(headers2.get("X-Cache"), "hit")
        self.assertEqual(body2, body)

    def test_5_long_text_is_chunked(self):
        del CALLS[:]
        text = " ".join(["This is a fairly long sentence number %d." % i for i in range(30)])
        self.assertGreater(len(text), 400)
        status, _, body = request(self.base + "/synthesize",
                                  {"text": text, "language": "English", "speaker": "Ryan"})
        self.assertEqual(status, 200)
        self.assertGreater(len(CALLS), 1, "long text must be split into chunks")
        self.assertTrue(all(len(c["text"]) <= 400 for c in CALLS))
        self.assertEqual(len(body[:4]), 4)

    def test_6_validation(self):
        bad = [
            ({"text": "  ", "language": "English"}, "empty text"),
            ({"text": "hi", "language": "Klingon"}, "unknown language"),
            ({"text": "hi", "language": "English", "speaker": "Nobody"}, "unknown speaker"),
            ({"text": "hi", "language": "English", "instruct": "angry"}, "instruct unsupported"),
            ({"text": "x" * 9000, "language": "English"}, "too long"),
        ]
        for payload, label in bad:
            status, _, body = request(self.base + "/synthesize", payload)
            self.assertEqual(status, 400, label + ": " + body[:200].decode("utf-8", "replace"))
            self.assertIn("error", json.loads(body))

    def test_7_bad_json(self):
        req = urllib.request.Request(self.base + "/synthesize", data=b"not json",
                                     headers={"Content-Type": "application/json"}, method="POST")
        try:
            urllib.request.urlopen(req, timeout=10)
            self.fail("expected 400")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 400)

    def test_8_cors_preflight(self):
        status, headers, body = request(self.base + "/synthesize", method="OPTIONS")
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "*")
        self.assertIn("POST", headers.get("Access-Control-Allow-Methods", ""))


    def test_9a_broken_pipe_is_quiet(self):
        # the client (browser) aborted: writing the body raises, the handler must
        # swallow it, mark the connection closed and log one line
        written = []

        class Gone(io.RawIOBase):
            def write(self, data):
                written.append(data)
                raise BrokenPipeError(32, "Broken pipe")

            def writable(self):
                return True

        logs = []
        handler = types.SimpleNamespace(wfile=Gone(), close_connection=False,
                                        command="POST", path="/synthesize",
                                        log_message=lambda fmt, *a: logs.append(fmt % a))
        self.assertFalse(tts.Handler._write(handler, b"x" * 10))
        self.assertTrue(handler.close_connection, "broken pipe must close the connection")
        self.assertEqual(len(logs), 1, "one short line, not a traceback")
        self.assertIn("client went away", logs[0])

    def test_9b_client_hangup_end_to_end(self):
        # connect, send a request, close before reading: the server thread must
        # survive and keep answering (socketserver would otherwise print a traceback)
        payload = {"text": "Hang up on me.", "language": "English", "speaker": "Ryan"}
        body = json.dumps(payload).encode("utf-8")
        head = ("POST /synthesize HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                "Content-Type: application/json\r\nContent-Length: %d\r\n\r\n" % len(body)).encode()
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=10)
        sock.sendall(head + body)
        sock.close()
        status, _, health_body = request(self.base + "/health")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(health_body)["ok"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
