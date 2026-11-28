"""Local speech-to-text for `wrangler dev`: mlx-whisper on Apple Silicon behind a tiny HTTP server.

    uv run -q --no-project --python 3.12 --with mlx-whisper --with numpy --with imageio-ffmpeg \\
        python scripts/local-whisper.py          # or: npm run whisper:local

POST /transcribe with the raw recording (webm/opus, mp4/aac, wav, ...) as the body -> {"text": "..."}.
POST /words?language=hu with the same kind of body -> {"words": [{"word", "start", "end"}]}: word times for aligning a
synthesized narration to its script (the worker's local-dev stand-in for Workers AI Whisper's word timestamps).
The worker uses it when LOCAL_STT_URL is set; production keeps Cloudflare Workers AI Whisper.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

HOST, PORT = "127.0.0.1", int(os.environ.get("LOCAL_WHISPER_PORT", "8792"))
MODEL = os.environ.get("LOCAL_WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo")
MAX_BYTES = 10 * 1024 * 1024

# What Whisper says over silence or room noise (same list as worker/stt.ts); a transcript made only of these is no question.
NOISE = {
    "you", "thank you", "thanks", "thank you very much", "thank you so much", "thanks for watching", "thank you for watching",
    "thank you so much for watching", "bye", "bye bye", "okay", "ok", "so", "um", "uh", "hmm", "oh", "music", "applause",
    "silence", "laughter", "blank audio", "subtitles by the amaraorg community",
}

_lock = threading.Lock()


def is_noise(text: str) -> bool:
    sentences = [re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", s)).strip() for s in re.split(r"[.!?]+", text.lower())]
    return all(s in NOISE for s in sentences if s)


def ffmpeg_bin() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def decode(audio: bytes):
    """Any container ffmpeg reads -> 16 kHz mono float32. A temp file, since mp4 keeps its index at the end."""
    import numpy as np

    with tempfile.NamedTemporaryFile(suffix=".bin") as f:
        f.write(audio)
        f.flush()
        out = subprocess.run(
            [ffmpeg_bin(), "-nostdin", "-v", "error", "-i", f.name, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
            capture_output=True,
            check=True,
        ).stdout
    return np.frombuffer(out, dtype=np.float32).copy()


def transcribe(audio_bytes: bytes) -> str:
    import mlx_whisper

    audio = decode(audio_bytes)
    if len(audio) < 1600:  # under 0.1 s
        return ""
    # No language: Whisper detects it per recording.
    with _lock:
        out = mlx_whisper.transcribe(audio, path_or_hf_repo=MODEL, condition_on_previous_text=False)
    segs = [s for s in out.get("segments", []) if not (s.get("no_speech_prob", 0) > 0.6 and s.get("avg_logprob", 0) < -1)]
    text = " ".join(s["text"].strip() for s in segs).strip()
    return "" if is_noise(text) else text


def words(audio_bytes: bytes, language: str) -> list[dict]:
    import mlx_whisper

    audio = decode(audio_bytes)
    if len(audio) < 1600:
        return []
    with _lock:
        out = mlx_whisper.transcribe(audio, path_or_hf_repo=MODEL, word_timestamps=True, language=language)
    result = []
    for seg in out.get("segments", []):
        for w in seg.get("words", []):
            word = str(w.get("word", "")).strip()
            if word:
                result.append({"word": word, "start": round(float(w["start"]), 3), "end": round(float(w["end"]), 3)})
    return result


class Handler(BaseHTTPRequestHandler):
    def _json(self, code: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        self._json(200, {"ok": True, "model": MODEL}) if self.path == "/health" else self._json(404, {"error": "not_found"})

    def do_POST(self) -> None:
        url = urlsplit(self.path)
        if url.path not in ("/transcribe", "/words"):
            return self._json(404, {"error": "not_found"})
        language = (parse_qs(url.query).get("language") or [""])[0]
        if url.path == "/words" and not re.fullmatch(r"[a-z]{2,3}", language):
            return self._json(400, {"error": "bad_language"})
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BYTES:
            return self._json(400, {"error": "bad_length"})
        audio = self.rfile.read(n)
        try:
            if url.path == "/words":
                found = words(audio, language)
                sys.stderr.write(f"{self.headers.get('Content-Type', '?')} {n} B ({language}) -> {len(found)} words\n")
                return self._json(200, {"words": found})
            text = transcribe(audio)
        except subprocess.CalledProcessError as e:
            sys.stderr.write(f"ffmpeg failed: {e.stderr.decode(errors='replace')[:500]}\n")
            return self._json(400, {"error": "undecodable"})
        except Exception as e:  # noqa: BLE001
            sys.stderr.write(f"transcribe failed: {e!r}\n")
            return self._json(500, {"error": "transcribe_failed"})
        sys.stderr.write(f"{self.headers.get('Content-Type', '?')} {n} B -> {text!r}\n")
        self._json(200, {"text": text})


if __name__ == "__main__":
    sys.stderr.write(f"local whisper ({MODEL}) on http://{HOST}:{PORT} (/transcribe, /words)\n")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
