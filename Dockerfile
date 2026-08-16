# ---------------------------------------------------------------------------
# MiniMax Music UI — local AI music generation, no Python, one container.
#
# Stage 1 builds the CUDA engine (our audio.cpp low-end-GPU fork).
# Stage 2 builds the React frontend.
# Stage 3 is the runtime: CUDA runtime + Node + both artefacts.
#
# Models are NOT baked in (they are ~17 GB) — mount them at /models.
# ---------------------------------------------------------------------------

# ---- Stage 1: the C++ engine ----------------------------------------------
FROM nvidia/cuda:12.8.0-devel-ubuntu24.04 AS engine
ARG ENGINE_REPO=https://github.com/fspecii/audio.cpp-lowend-gpu.git
ARG ENGINE_REF=main
# sm_86 = RTX 30xx. Override for other cards: 89 = RTX 40xx, 120 = Blackwell.
ARG CUDA_ARCH=86
RUN apt-get update && apt-get install -y --no-install-recommends \
      git cmake build-essential ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN git clone --depth 1 --branch ${ENGINE_REF} ${ENGINE_REPO} engine
WORKDIR /build/engine
RUN cmake -S . -B build \
      -DENGINE_ENABLE_CUDA=ON \
      -DCMAKE_CUDA_ARCHITECTURES=${CUDA_ARCH} \
      -DCMAKE_BUILD_TYPE=Release \
 && cmake --build build -j"$(nproc)" --target audiocpp_cli

# ---- Stage 2: the frontend -------------------------------------------------
FROM node:20-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund
COPY . .
RUN npm run build

# ---- Stage 3: runtime ------------------------------------------------------
FROM nvidia/cuda:12.8.0-runtime-ubuntu24.04
LABEL org.opencontainers.image.title="MiniMax Music UI"
LABEL org.opencontainers.image.description="Local AI music generation with MiniMax Music 3 — a self-hosted Suno alternative. No Python."
LABEL org.opencontainers.image.licenses="Apache-2.0"

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl ffmpeg \
 && curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/*

COPY --from=engine /build/engine/build/bin/audiocpp_cli /usr/local/bin/audiocpp_cli

WORKDIR /app
COPY server/package.json server/package-lock.json* ./server/
RUN cd server && (npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund)
COPY server ./server
COPY --from=web /app/dist ./dist

ENV NODE_ENV=production \
    PORT=3001 \
    MINIMAX_BIN=/usr/local/bin/audiocpp_cli \
    MINIMAX_MODEL_DIR=/models/MiniMax-Music3-GGUF \
    MINIMAX_BACKEND=cuda \
    MINIMAX_DEPTH_GGUF=rvq_depth_decoder_q4_k.gguf \
    AUDIO_DIR=/storage/audio \
    DATABASE_PATH=/storage/minimax.db \
    MM3_SOLVER=ab2 \
    MM3_AR_CFG_FRAMES=50 \
    MM3_NO_ACT_CAST=1 \
    MM3_DEPTH_B1=1 \
    GGML_CUDA_MMVQ_MAX=4

# /storage holds the SQLite database and every generated track. Declaring it a
# volume means a plain `docker run` still persists them; docker-compose.yml
# bind-mounts ./storage over it so they land next to the repo instead.
RUN mkdir -p /storage/audio

VOLUME ["/models", "/storage"]
EXPOSE 3001
# Healthy means the engine can actually generate, not merely that the process
# is listening — a container that has lost its GPU answers /health perfectly
# well while being useless. `restart: unless-stopped` does not act on health,
# so reporting the truth here costs nothing and makes `docker ps` informative.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s \
  CMD curl -fsS http://localhost:3001/health | grep -q '"ready":true' || exit 1

# tsx is the runtime loader; run from server/ so it resolves from server/node_modules.
# Static paths are __dirname-based, so /app/dist is still found correctly.
WORKDIR /app/server
CMD ["npx", "tsx", "src/index.ts"]
