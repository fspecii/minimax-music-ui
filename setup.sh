#!/usr/bin/env bash
# MiniMax Music UI — one-command setup.
#
#   ./setup.sh              detect the GPU, write .env, fetch models, build, start
#   ./setup.sh --detect     print what would be detected and exit
#   ./setup.sh --no-start   set everything up but do not launch
#   ./setup.sh --quality Q  override the auto-picked quant tier (speed|balanced|quality)
#   ./setup.sh --help
#
# Everything it decides lands in .env, so re-running is safe and any choice can
# be overridden by editing that file.

set -euo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

MODEL_REPO="audio-cpp/MiniMax-Music3-GGUF"
ENV_FILE=".env"

# Reuse an existing download instead of fetching tens of GB again:
#   MODELS_HOST_DIR=/path/to/gguf ./setup.sh
# The path is bind-mounted read-only at /models inside the container.
if [[ -f "$ENV_FILE" ]] && [[ -z "${MODELS_HOST_DIR:-}" ]]; then
  MODELS_HOST_DIR="$(grep '^MODELS_HOST_DIR=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2-)"
fi
if [[ -n "${MODELS_HOST_DIR:-}" ]]; then
  MODEL_DIR="$MODELS_HOST_DIR"          # weights sit directly in that directory
  MODEL_MOUNT="$MODELS_HOST_DIR"
  MODEL_CONTAINER_DIR="/models"
else
  MODEL_DIR="./models/MiniMax-Music3-GGUF"
  MODEL_MOUNT="./models"
  MODEL_CONTAINER_DIR="/models/MiniMax-Music3-GGUF"
fi

DETECT_ONLY=0; NO_START=0; FORCE_QUALITY=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --detect)    DETECT_ONLY=1; shift ;;
    --no-start)  NO_START=1; shift ;;
    --quality)   FORCE_QUALITY="${2:-}"; shift 2 ;;
    --help|-h)
      sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "Unknown option: $1  (try --help)" >&2; exit 1 ;;
  esac
done

say()  { printf '  %s\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
rule() { printf '\n\033[1m%s\033[0m\n' "$*"; }

echo
echo "╔═══════════════════════════════════════════════════════════╗"
echo "║             MiniMax Music UI — setup                      ║"
echo "╚═══════════════════════════════════════════════════════════╝"

# ── 1. GPU detection ────────────────────────────────────────────────────────
rule "1/5  Detecting GPU"

command -v nvidia-smi >/dev/null 2>&1 \
  || die "nvidia-smi not found. An NVIDIA GPU with a working driver is required."

GPU_LINE="$(nvidia-smi --query-gpu=name,compute_cap,memory.total \
            --format=csv,noheader,nounits 2>/dev/null | head -1)" \
  || die "nvidia-smi failed — check that the driver is loaded."
[[ -n "$GPU_LINE" ]] || die "No NVIDIA GPU reported by nvidia-smi."

GPU_NAME="$(echo "$GPU_LINE" | cut -d, -f1 | xargs)"
COMPUTE_CAP="$(echo "$GPU_LINE" | cut -d, -f2 | xargs)"     # e.g. 8.6
VRAM_MB="$(echo "$GPU_LINE" | cut -d, -f3 | xargs)"         # e.g. 12288

# ggml wants the capability without the dot: 8.6 -> 86
CUDA_ARCH="${COMPUTE_CAP//./}"
# Round to nearest, do not truncate: a "16 GB" card reports 16380 MiB, and
# integer division would call that 15 and quietly drop it a tier.
VRAM_GB=$(( (VRAM_MB + 512) / 1024 ))

ok "$GPU_NAME — compute ${COMPUTE_CAP} (sm_${CUDA_ARCH}), ${VRAM_GB} GB VRAM"

# The engine's CUDA kernels need at least Pascal; below that there is no path.
if (( 10#$CUDA_ARCH < 60 )); then
  die "compute capability ${COMPUTE_CAP} is below the sm_60 minimum for the CUDA backend."
fi

# ── 2. Quant tier ───────────────────────────────────────────────────────────
rule "2/5  Choosing model quantisation"

# The three stages load one at a time, so peak VRAM is set by the largest
# resident stage (the language model) plus its KV cache and activations.
if [[ -n "$FORCE_QUALITY" ]]; then
  TIER="$FORCE_QUALITY"
  say "tier forced to '$TIER' via --quality"
elif   (( VRAM_GB >= 16 )); then TIER="quality"
elif   (( VRAM_GB >= 11 )); then TIER="balanced"
elif   (( VRAM_GB >= 8  )); then TIER="speed"
else
  warn "${VRAM_GB} GB VRAM is below the 8 GB floor this has been run at."
  warn "Continuing with the smallest quants, but generation may fail."
  TIER="speed"
fi

# bf16 arrived with Ampere. On Pascal, Turing or Volta the bf16 depth decoder
# has no hardware path and gets emulated, which is slower than the q4_k it was
# supposed to improve on — so a big older card (a 24 GB P40, say) takes the
# quality tier's larger language model but keeps the quantised decoder.
if [[ "$TIER" == "quality" ]] && (( 10#$CUDA_ARCH < 80 )); then
  TIER="quality-nobf16"
fi

case "$TIER" in
  quality)  LM_GGUF="language_model_q5_k.gguf";  DEPTH_GGUF="rvq_depth_decoder_bf16.gguf"
            TIER_NOTE="highest fidelity — needs ~16 GB" ;;
  quality-nobf16)
            LM_GGUF="language_model_q5_k.gguf";  DEPTH_GGUF="rvq_depth_decoder_q4_k.gguf"
            TIER_NOTE="large language model, quantised decoder — bf16 needs Ampere (sm_80+), this card is sm_${CUDA_ARCH}" ;;
  balanced) LM_GGUF="language_model_q4_0.gguf";  DEPTH_GGUF="rvq_depth_decoder_q4_k.gguf"
            TIER_NOTE="the tuned RTX 3060 preset — the configuration this fork was optimised and listened-to on" ;;
  speed)    LM_GGUF="language_model_q4_0.gguf";  DEPTH_GGUF="rvq_depth_decoder_q4_k.gguf"
            TIER_NOTE="smallest footprint" ;;
  *) die "--quality must be one of: speed, balanced, quality" ;;
esac

ok "tier '$TIER' — $TIER_NOTE"
say "language model : $LM_GGUF"
say "depth decoder  : $DEPTH_GGUF"

if [[ "$TIER" != "balanced" ]]; then
  warn "Only the 'balanced' tier has been verified by ear on this fork."
  warn "Other tiers load and run, but their output quality is untested."
fi

if (( DETECT_ONLY )); then
  rule "Detection only — nothing written."
  echo
  exit 0
fi

# ── 3. Write .env ───────────────────────────────────────────────────────────
rule "3/5  Writing $ENV_FILE"

# Preserve a JWT secret across re-runs so existing logins keep working.
if [[ -f "$ENV_FILE" ]] && grep -q '^JWT_SECRET=' "$ENV_FILE"; then
  JWT_SECRET="$(grep '^JWT_SECRET=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
  say "reusing the existing JWT secret"
else
  JWT_SECRET="$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=' | head -c 48)"
  say "generated a new JWT secret"
fi

[[ -f "$ENV_FILE" ]] && cp "$ENV_FILE" "$ENV_FILE.bak" && say "previous .env saved to .env.bak"

cat > "$ENV_FILE" <<ENV
# Generated by setup.sh — re-run it to refresh, or edit anything here by hand.
# Detected: $GPU_NAME, compute $COMPUTE_CAP, ${VRAM_GB} GB VRAM

# Build the engine's CUDA kernels for this card only (much faster than building
# every architecture, and what makes the image portable across GPUs).
CUDA_ARCH=$CUDA_ARCH

# Where the weights live on this machine, and where they appear in the container.
MODELS_HOST_DIR=$MODEL_MOUNT
MINIMAX_MODEL_DIR=$MODEL_CONTAINER_DIR

# Quant tier: $TIER ($TIER_NOTE)
MINIMAX_LM_GGUF=$LM_GGUF
MINIMAX_DEPTH_GGUF=$DEPTH_GGUF
MINIMAX_BACKEND=cuda

# Persistent storage. Accounts, job history and generated audio live here —
# deleting this directory resets the instance.
DATABASE_PATH=/storage/minimax.db
AUDIO_DIR=/storage/audio

# Signs login tokens. Keep it secret; changing it logs everyone out.
JWT_SECRET=$JWT_SECRET
ENV

ok "wrote $ENV_FILE"

# ── 4. Models ───────────────────────────────────────────────────────────────
rule "4/5  Fetching models"

need_model() { [[ ! -f "$MODEL_DIR/$1" ]]; }

say "model directory: $MODEL_DIR"
if need_model "$LM_GGUF" || need_model "$DEPTH_GGUF" || need_model "vocoder.gguf"; then
  command -v hf >/dev/null 2>&1 || command -v huggingface-cli >/dev/null 2>&1 \
    || die "Need the HuggingFace CLI to download models:  pip install -U 'huggingface_hub[cli]'"
  HF_BIN="$(command -v hf || command -v huggingface-cli)"
  say "downloading from $MODEL_REPO (this is tens of GB on a cold start)"
  mkdir -p "$MODEL_DIR"
  "$HF_BIN" download "$MODEL_REPO" --local-dir "$MODEL_DIR" \
    --include "config/*" "tokenizer/*" \
             "$LM_GGUF" "$DEPTH_GGUF" \
             "transformer_q4_k.gguf" "condition_encoder.gguf" "vocoder.gguf"
  ok "models in $MODEL_DIR"
else
  ok "models already present in $MODEL_DIR"
fi

# ── 5. Build and start ──────────────────────────────────────────────────────
rule "5/5  Building the container"

command -v docker >/dev/null 2>&1 || die "docker not found."
docker compose version >/dev/null 2>&1 \
  || die "The docker compose plugin is required (docker compose v2)."

docker info 2>/dev/null | grep -qi 'runtimes.*nvidia' \
  || warn "The NVIDIA container runtime was not detected. If the container cannot
     see the GPU, install nvidia-container-toolkit and restart docker."

mkdir -p storage

say "compiling the CUDA kernels for sm_${CUDA_ARCH} — the first build takes a while"
docker compose build

if (( NO_START )); then
  rule "Set up. Start it with:  docker compose up -d"
  echo
  exit 0
fi

docker compose up -d

printf '  waiting for the server'
for i in $(seq 1 120); do
  if curl -sf http://localhost:3001/health >/dev/null 2>&1; then
    echo; ok "server is up"
    break
  fi
  (( i % 5 == 0 )) && printf '.'
  sleep 2
done

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
echo "╔═══════════════════════════════════════════════════════════╗"
echo "║  MiniMax Music UI is running                              ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo
say "local    http://localhost:3001"
[[ -n "$LAN_IP" ]] && say "network  http://$LAN_IP:3001"
echo
say "logs     docker compose logs -f"
say "stop     docker compose down"
echo
