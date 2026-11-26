# Lector app image: stdlib-only static server + /proxy passthrough.
# No build step, no dependencies — just Python and the source tree.
FROM python:3.12-slim

WORKDIR /app

COPY serve.py index.html favicon.svg news_sources.json ./
COPY css ./css
COPY js ./js

ENV LECTOR_BIND=0.0.0.0 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

EXPOSE 8093

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8093/index.html', timeout=3)"

CMD ["python3", "serve.py", "8093"]
