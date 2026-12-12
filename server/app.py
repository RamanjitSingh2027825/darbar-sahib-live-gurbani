"""
Darbar Sahib Live: free, self-hosted Whisper transcription for shabad recognition.

The app sends 15-30 s of 16 kHz mono WAV and receives Punjabi text; all matching
against Gurbani happens in the app, so this server stays small and stateless.

    pip install -r requirements.txt
    WHISPER_MODEL=large-v3-turbo uvicorn app:app --host 0.0.0.0 --port 7860

Endpoints (multipart form, field "file"):
    POST /transcribe                 this app's format
    POST /v1/audio/transcriptions    OpenAI-compatible alias
    GET  /health
"""
import io
import os
import wave

import numpy as np

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from faster_whisper import WhisperModel

MODEL_NAME = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")  # "cuda" if you have a GPU with cuBLAS
COMPUTE = os.environ.get("WHISPER_COMPUTE", "int8")
API_KEY = os.environ.get("API_KEY", "")  # optional shared secret
MAX_BYTES = 8 * 1024 * 1024  # ~4 minutes of 16 kHz mono WAV

# Tested on the live Darbar Sahib stream: an initial prompt and the VAD filter both made
# Whisper worse on sung kirtan (it repeated the prompt / dropped the singing), so both
# are off unless you opt in.
PROMPT = os.environ.get("WHISPER_PROMPT") or None
VAD = os.environ.get("WHISPER_VAD", "0") == "1"

app = FastAPI(title="Darbar Sahib Live transcription")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

model = WhisperModel(MODEL_NAME, device=DEVICE, compute_type=COMPUTE)


def _check_key(auth: str | None):
    if API_KEY and auth != f"Bearer {API_KEY}":
        raise HTTPException(status_code=401, detail="Missing or wrong API key")


def _read_wav(data: bytes) -> np.ndarray:
    """16-bit PCM WAV -> float32 mono at 16 kHz (what the app sends)."""
    try:
        with wave.open(io.BytesIO(data)) as w:
            if w.getsampwidth() != 2:
                raise ValueError("expected 16-bit PCM")
            rate, ch = w.getframerate(), w.getnchannels()
            pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    except (wave.Error, ValueError, EOFError) as e:
        raise HTTPException(status_code=400, detail=f"Send 16-bit PCM WAV: {e}")
    if ch > 1:
        pcm = pcm.reshape(-1, ch).mean(axis=1)
    if rate != 16000:
        n = int(len(pcm) * 16000 / rate)
        pcm = np.interp(np.linspace(0, len(pcm) - 1, n), np.arange(len(pcm)), pcm).astype(np.float32)
    return pcm


def _transcribe(data: bytes, language: str):
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Audio too long")
    audio = _read_wav(data)
    segments, info = model.transcribe(
        audio,
        language=language or "pa",
        task="transcribe",
        beam_size=5,
        initial_prompt=PROMPT,
        vad_filter=VAD,
        condition_on_previous_text=False,  # avoids repeating hallucinations
        temperature=[0.0, 0.2, 0.4],
    )
    segs = [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segments]
    return {
        "text": " ".join(s["text"] for s in segs).strip(),
        "language": info.language,
        "segments": segs,
        "model": MODEL_NAME,
    }


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_NAME}


@app.post("/transcribe")
async def transcribe(file: UploadFile = File(...), language: str = Form("pa"),
                     authorization: str | None = Header(None)):
    _check_key(authorization)
    return _transcribe(await file.read(), language)


@app.post("/v1/audio/transcriptions")
async def openai_compatible(file: UploadFile = File(...), language: str = Form("pa"),
                            model_name: str = Form("whisper-1", alias="model"),
                            authorization: str | None = Header(None)):
    _check_key(authorization)
    return _transcribe(await file.read(), language)
