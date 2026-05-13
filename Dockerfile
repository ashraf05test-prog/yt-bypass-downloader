# =================================================================
# Bulk YT Downloader v3.0 — Dockerfile
#
# Stack:
#   - Node 20 (slim) + Express + googleapis
#   - yt-dlp (Python venv) — NO bgutil-pot-provider (removed)
#   - Deno 2.x — REQUIRED for YouTube JS challenge (n-sig solver)
#   - Xray-core — VMess/VLESS/Trojan/SS/SOCKS5 tunnel
#   - ffmpeg (BtbN GPL build) — kept ONLY for yt-dlp's HLS muxing/merging
# =================================================================
FROM node:20-bookworm-slim

ARG APP_VERSION=3.0.0
ARG BUST_CACHE=2026-05-09-v3.0-bulk-shorts
ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    COOKIES_FILE=/app/data/cookies/cookies.txt \
    OUTPUT_DIR=/app/data/output \
    TEMP_DIR=/tmp/waz \
    CONFIG_FILE=/app/data/config.json

RUN echo "Building Bulk YT Downloader v${APP_VERSION} (cache=${BUST_CACHE})" && \
    apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-pip python3-venv \
        curl xz-utils unzip ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# ---- BtbN ffmpeg (used by yt-dlp for HLS mux + audio extraction) ----
RUN set -eux; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64)  url="https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz" ;; \
      aarch64) url="https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz" ;; \
      *) echo "Unsupported arch: $arch"; exit 1 ;; \
    esac; \
    curl -fsSL "$url" -o /tmp/ffmpeg.tar.xz; \
    mkdir -p /tmp/ffmpeg && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp/ffmpeg --strip-components=1; \
    install -m 755 /tmp/ffmpeg/bin/ffmpeg  /usr/local/bin/ffmpeg; \
    install -m 755 /tmp/ffmpeg/bin/ffprobe /usr/local/bin/ffprobe; \
    rm -rf /tmp/ffmpeg /tmp/ffmpeg.tar.xz; \
    /usr/local/bin/ffmpeg -version | head -n 1

# ---- Xray-core ----
RUN set -eux; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64)  xarch="64" ;; \
      aarch64) xarch="arm64-v8a" ;; \
      *) echo "Unsupported arch: $arch"; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/XTLS/Xray-core/releases/latest/download/Xray-linux-${xarch}.zip" -o /tmp/xray.zip; \
    unzip -j /tmp/xray.zip xray -d /usr/local/bin/; \
    chmod +x /usr/local/bin/xray; \
    rm /tmp/xray.zip; \
    /usr/local/bin/xray version | head -1

# ---- Python venv: yt-dlp (NO bgutil-pot-provider) ----
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir --upgrade pip setuptools wheel \
 && /opt/venv/bin/pip install --no-cache-dir -U "yt-dlp[default]" \
 && /opt/venv/bin/yt-dlp --version

ENV PATH="/opt/venv/bin:${PATH}"

# ---- Deno 2.x — REQUIRED for YouTube JS challenge ----
RUN curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh \
 && deno --version

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

RUN mkdir -p /app/data/output /app/data/cookies /tmp/waz \
 && chmod -R 777 /app/data /tmp/waz

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s \
  CMD curl -fsS http://localhost:3000/health || exit 1

CMD ["sh", "-c", "echo '🔄 Updating yt-dlp...' && yt-dlp -U 2>&1 | head -3 || true; echo '⚡ Deno:'; deno --version | head -1; node src/server.js"]
