# Whisper server for shabad recognition (engine C)

The app records 15–30 s of kirtan, sends it here as 16 kHz mono WAV, and gets Punjabi text
back. Matching the text to a shabad happens in the app, so this server only transcribes.

## Choosing where to run it

| Where | Cost | Speed for 15 s of audio | Notes |
|---|---|---|---|
| Your PC with an NVIDIA GPU | Free | a few seconds with `large-v3-turbo` (estimate, not measured) | Best accuracy and speed. Needs CUDA 12 + cuBLAS. |
| Your PC, CPU only | Free | ~2–3 min with `large-v3-turbo`, ~1 min with `small` | Fine for one-off identification, too slow to follow live. |
| Hugging Face Space (free CPU, 2 vCPU) | Free | likely slower than a laptop CPU (not measured) | Use `WHISPER_MODEL=small` or `base`; accuracy drops. |

What we measured on the live SGPC stream: `small` mostly produced garbage on sung kirtan;
`large-v3-turbo` produced noisy but usable Gurmukhi that the app matched to the right shabad.
Use `large-v3-turbo` (or `large-v3`) whenever the hardware allows.

## Run on your PC

```bash
cd server
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
WHISPER_MODEL=large-v3-turbo WHISPER_DEVICE=cuda uvicorn app:app --host 0.0.0.0 --port 7860   # GPU
WHISPER_MODEL=large-v3-turbo uvicorn app:app --host 0.0.0.0 --port 7860                       # CPU
```

The app only talks to **https** addresses. To reach your PC from the phone, put it behind
an https tunnel (for example Cloudflare Tunnel or Tailscale Funnel) and use
`https://<your-tunnel>/transcribe` in **Settings → Shabad recognition → Your server**.

## Run on Hugging Face Spaces (free)

1. Create a Space, SDK **Docker**, hardware **CPU basic (free)**.
2. Upload `app.py`, `requirements.txt` and `Dockerfile` from this folder.
3. In the Space settings add the variable `WHISPER_MODEL=small` (CPU) and, optionally, a
   secret `API_KEY`.
4. In the app use `https://<user>-<space>.hf.space/transcribe` and the same API key.

Free Spaces sleep after inactivity; the first request after that takes a minute.

## Settings

| Variable | Default | |
|---|---|---|
| `WHISPER_MODEL` | `large-v3-turbo` | Any faster-whisper model: `tiny`, `base`, `small`, `medium`, `large-v3`, `large-v3-turbo` |
| `WHISPER_DEVICE` | `cpu` | `cuda` for an NVIDIA GPU |
| `WHISPER_COMPUTE` | `int8` | `float16` on GPU |
| `API_KEY` | empty | If set, the app must send it (Settings → API key) |
| `WHISPER_PROMPT` | empty | Optional initial prompt (made results worse in our tests) |
| `WHISPER_VAD` | `0` | `1` enables voice-activity filtering (dropped singing in our tests) |

## API

`POST /transcribe` (or the OpenAI-compatible `POST /v1/audio/transcriptions`), multipart
form with `file` (WAV) and `language` (`pa`). Response: `{ "text": "...", "segments": [...] }`.
`GET /health` returns `{ "ok": true }`.
