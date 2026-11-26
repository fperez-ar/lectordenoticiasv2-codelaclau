# Lector TTS sidecar image: Qwen3-TTS + the stdlib HTTP wrapper in this folder.
#
# CPU by default (torch from the CPU wheel index keeps the image ~1.5 GB instead
# of ~8 GB). For an NVIDIA host build with TORCH_INDEX= (empty, i.e. default
# PyPI CUDA wheels) — see docker-compose.gpu.yml.
FROM python:3.11-slim

ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
ARG TORCH_PACKAGES="torch torchaudio"

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/models \
    TTS_HOST=0.0.0.0 \
    TTS_PORT=8094

RUN apt-get update \
 && apt-get install -y --no-install-recommends libsndfile1 sox libsox-fmt-all \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /srv/tts

COPY requirements.txt ./

RUN if [ -n "$TORCH_INDEX" ]; then \
      pip install --index-url "$TORCH_INDEX" $TORCH_PACKAGES; \
    else \
      pip install $TORCH_PACKAGES; \
    fi \
 && pip install -r requirements.txt

COPY server.py ./

VOLUME ["/models"]
EXPOSE 8094

# 503 while the model is still downloading is a valid answer: probe the port, not the status.
HEALTHCHECK --interval=20s --timeout=5s --start-period=120s --retries=10 \
  CMD python -c "import socket; socket.create_connection(('127.0.0.1', 8094), 3).close()"

CMD ["python3", "server.py"]
