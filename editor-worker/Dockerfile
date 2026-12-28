# Editor worker image for Docker Cloud Sandboxes: Whisper transcription
# (Burmese fine-tune) + ffmpeg for the later render step.
# Build: docker build -t <dockerhub-user>/flow-editor-worker:1 editor-worker
FROM python:3.12-slim AS model
# Convert the Burmese fine-tuned Whisper (MIT) to CTranslate2 int8 once, at
# image build, so each sandbox run starts transcribing immediately.
# Vanilla Whisper is near-unusable for Burmese; do not swap in a stock model.
ARG WHISPER_HF_MODEL=ToeLay/whisper_large_v3_turbo_mm2
# Pin the verified combo: ctranslate2 4.9.5 + transformers 5 + av 13.1.0.
# The fine-tune repo ships no tokenizer files; without merging the base
# model's tokenizer in before conversion, CTranslate2 marks the model
# English-only and Burmese transcription fails.
RUN pip install --no-cache-dir "ctranslate2==4.9.5" "transformers>=5" \
 && pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu \
 && python3 -c "from huggingface_hub import snapshot_download, hf_hub_download; import shutil, os; d=snapshot_download('$WHISPER_HF_MODEL'); [shutil.copy(hf_hub_download('openai/whisper-large-v3', f), os.path.join(d, f)) for f in ['tokenizer.json','tokenizer_config.json','vocab.json','merges.txt','special_tokens_map.json','added_tokens.json','normalizer.json']]; print(d)" > /tmp/model-dir.txt \
 && ct2-transformers-converter --model "$(tail -1 /tmp/model-dir.txt)" --output_dir /opt/whisper-model \
      --copy_files tokenizer.json preprocessor_config.json --quantization int8

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /opt/editor/fonts \
 && font="$(find /usr/share/fonts -type f -name NotoSansMyanmar-Regular.ttf -print -quit)" \
 && if [ -n "$font" ]; then cp "$font" /opt/editor/fonts/NotoSansMyanmar-Regular.ttf; \
    else python3 -c "import urllib.request; urllib.request.urlretrieve('https://github.com/googlefonts/noto-fonts/raw/main/hinted/ttf/NotoSansMyanmar/NotoSansMyanmar-Regular.ttf', '/opt/editor/fonts/NotoSansMyanmar-Regular.ttf')"; \
    fi \
 && test -s /opt/editor/fonts/NotoSansMyanmar-Regular.ttf \
 && for name in NotoSansMyanmar-Bold.ttf NotoSans-Regular.ttf NotoSans-Bold.ttf NotoSansSymbols-Regular.ttf NotoSansSymbols2-Regular.ttf; do \
      font="$(find /usr/share/fonts -type f -name "$name" -print -quit)"; \
      if [ -n "$font" ]; then cp "$font" "/opt/editor/fonts/$name"; fi; \
    done \
 && pip install --no-cache-dir "faster-whisper==1.2.1" "av==13.1.0"
COPY --from=model /opt/whisper-model /opt/whisper-model
COPY transcribe.py /opt/editor/transcribe.py
ENV WHISPER_MODEL_DIR=/opt/whisper-model
WORKDIR /opt/editor
CMD ["sleep", "infinity"]
