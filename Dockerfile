# Stage 1: Build Vite + React frontend
FROM node:24-alpine AS frontend-builder
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# Stage 2: Python FastAPI runtime serving API + built SPA
FROM python:3.12-slim AS runtime
WORKDIR /app

LABEL org.opencontainers.image.title="Cookerer" \
      org.opencontainers.image.description="Self-hosted recipe manager and kitchen notebook with versioned recipes, diffs, lettered prep bowls, Cookbook mode, and Reels import" \
      org.opencontainers.image.source="https://github.com/AlexaBrett/cookerer" \
      org.opencontainers.image.licenses="MIT"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATABASE_PATH=/data/cookerer.db \
    STATIC_DIR=/app/static \
    LLM_PROVIDER=ollama \
    OLLAMA_BASE_URL=http://host.docker.internal:11434 \
    OLLAMA_MODEL=qwen4:32b \
    GEMINI_API_KEY="" \
    GEMINI_MODEL=gemini-2.5-flash \
    ANTHROPIC_API_KEY="" \
    ANTHROPIC_MODEL=claude-sonnet-4-5 \
    OPENAI_BASE_URL=https://api.openai.com/v1 \
    OPENAI_API_KEY="" \
    OPENAI_MODEL=gpt-4o-mini \
    WHISPER_BASE_URL="" \
    WHISPER_API_KEY="" \
    WHISPER_MODEL=Systran/faster-whisper-small \
    YTDLP_COOKIES_PATH=/data/cookies.txt \
    PUID=99 \
    PGID=100

RUN apt-get update \
    && apt-get install -y --no-install-recommends gosu ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Cache locked Python third-party dependencies before copying backend source
COPY backend/pyproject.toml backend/uv.lock /app/backend/
RUN --mount=from=ghcr.io/astral-sh/uv:0.11.16,source=/uv,target=/bin/uv \
    UV_COMPILE_BYTECODE=1 uv sync --frozen --no-dev --no-install-project --no-cache \
    --no-python-downloads --python /usr/local/bin/python \
    --directory /app/backend

ENV PATH="/app/backend/.venv/bin:$PATH" \
    PYTHONPATH="/app"

COPY backend/app /app/app

COPY --from=frontend-builder /build/frontend/dist /app/static
COPY docker/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh && mkdir -p /data && chown 99:100 /data

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.build_opener(urllib.request.ProxyHandler({})).open('http://127.0.0.1:8000/api/health/live', timeout=3)" || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--timeout-graceful-shutdown", "5"]
