# Editor worker (Docker Cloud Sandbox)

Runs inside a Docker Cloud Sandbox triggered by Flow Studio:

1. **Transcribe** — `transcribe.py <signed-audio-url> <out.json> [language]`
   Burmese fine-tuned Whisper (`ToeLay/whisper_large_v3_turbo_mm2`, MIT,
   CER ~15.6% on its eval) via faster-whisper int8 on CPU. Vanilla Whisper
   scores ~94% character error on Burmese and often returns empty text, so
   the fine-tune is required. Audio is cut at pauses into <=15s pieces.
2. **Render** (later) — ffmpeg motion graphics + subtitles -> MP4 to R2.

Storyboard/timeline is NOT done here: Flow Studio sends the transcript to
GPT-6.3 Astra (text) through the chosen gateway.

## Image

Build and push to Docker Hub, then Flow Studio launches it with
`client.create({ imageRef: "<user>/flow-editor-worker:1", resources: "medium" })`
through `@docker/sandboxes`, authenticated with a PAT (`sandbox:use` scope)
stored in the server `.env` as `DOCKER_ID` / `DOCKER_PAT`.

Network policy must allow: the R2 endpoint (signed audio download / MP4
upload) only.

## Render backend

Editor rendering uses Docker Cloud Sandbox by default. Set `RENDER_BACKEND=cpanel`
only as an operational fallback; it runs the same `render.py` and FFmpeg in the
cPanel process and therefore uses cPanel memory. The Docker credentials remain
required for editor analysis/transcription.

Required server environment variables:

- `DOCKER_ID`
- `DOCKER_PAT`
- `EDITOR_WORKER_SNAPSHOT` (optional; the existing snapshot is the default)
- `RENDER_BACKEND` (`docker` by default, or `cpanel` for the local fallback)
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET`
