# Editor worker image for Docker Cloud Sandboxes: Whisper transcription
# (Burmese fine-tune) + ffmpeg for the later render step.
# Build: docker build -t <dockerhub-user>/flow-editor-worker:1 editor-worker
FROM python:3.12-slim AS model
# Convert the Burmese fine-tuned Whisper (MIT) to CTranslate2 int8 once, at
# image build, so each sandbox run starts transcribing immediately.
# Vanilla Whisper is near-unusable for Burmese; do not swap in a stock model.
ARG WHISPER_HF_MODEL=ToeLay/whisper_large_v3_turbo_mm2
RUN pip install --no-cache-dir "ctranslate2>=4" "transformers>=4.40" torch --index-url https://download.pytorch.org/whl/cpu \
 && ct2-transformers-converter --model "$WHISPER_HF_MODEL" --output_dir /opt/whisper-model \
      --copy_files tokenizer.json preprocessor_config.json --quantization int8

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir "faster-whisper>=1.1"
COPY --from=model /opt/whisper-model /opt/whisper-model
COPY transcribe.py /opt/editor/transcribe.py
ENV WHISPER_MODEL_DIR=/opt/whisper-model
WORKDIR /opt/editor
CMD ["sleep", "infinity"]
