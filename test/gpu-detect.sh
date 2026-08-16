#!/usr/bin/env bash
#
# What setup.sh decides for GPUs we do not have.
#
# The tier logic makes claims about cards nobody here can plug in, so it is
# checked against a stubbed nvidia-smi instead of taken on faith. This is a test
# of the *decision*, not of output quality — only the balanced tier has been
# listened to.
#
#   ./test/gpu-detect.sh
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STUB="$(mktemp -d)/bin"
mkdir -p "$STUB"

check() { # name, csvline, expect-arch, expect-tier
  cat > "$STUB/nvidia-smi" <<SMI
#!/bin/sh
echo "$2"
SMI
  chmod +x "$STUB/nvidia-smi"
  out=$(cd "$APP" && PATH="$STUB:$PATH" ./setup.sh --detect 2>&1 | sed 's/\x1b\[[0-9;]*m//g')
  arch=$(echo "$out" | grep -o 'sm_[0-9]*' | head -1 | cut -d_ -f2)
  tier=$(echo "$out" | grep -o "tier '[a-z]*'" | head -1 | cut -d"'" -f2)
  if [ "$arch" = "$3" ] && [ "$tier" = "$4" ]; then
    printf '  ok   %-28s sm_%-4s %-9s\n' "$1" "$arch" "$tier"
  else
    printf '  FAIL %-28s got sm_%s/%s expected sm_%s/%s\n' "$1" "$arch" "$tier" "$3" "$4"
    echo "$out" | tail -4 | sed 's/^/         /'
  fi
}

echo "GPU autodetect decision matrix"
check "RTX 3060 12GB"      "NVIDIA GeForce RTX 3060, 8.6, 12288"   86  balanced
check "RTX 3060 8GB"       "NVIDIA GeForce RTX 3060, 8.6, 8192"    86  speed
check "RTX 3080 10GB"      "NVIDIA GeForce RTX 3080, 8.6, 10240"   86  speed
check "RTX 4090 24GB"      "NVIDIA GeForce RTX 4090, 8.9, 24564"   89  quality
check "RTX 4060 Ti 16GB"   "NVIDIA GeForce RTX 4060 Ti, 8.9, 16380" 89 quality
check "RTX 5090 32GB"      "NVIDIA GeForce RTX 5090, 12.0, 32768"  120 quality
check "RTX 2080 Ti 11GB"   "NVIDIA GeForce RTX 2080 Ti, 7.5, 11264" 75 balanced
check "GTX 1080 Ti 11GB"   "NVIDIA GeForce GTX 1080 Ti, 6.1, 11264" 61 balanced
check "A100 40GB"          "NVIDIA A100-SXM4-40GB, 8.0, 40960"     80  quality
check "T4 15GiB"           "Tesla T4, 7.5, 15360"                  75  balanced

echo
echo "Rejections (these must refuse, not silently proceed):"
for spec in "GTX 750 Ti (sm_50, too old)|NVIDIA GeForce GTX 750 Ti, 5.0, 2048" ; do
  name="${spec%%|*}"; line="${spec#*|}"
  cat > "$STUB/nvidia-smi" <<SMI
#!/bin/sh
echo "$line"
SMI
  chmod +x "$STUB/nvidia-smi"
  out=$(cd "$APP" && PATH="$STUB:$PATH" ./setup.sh --detect 2>&1 | sed 's/\x1b\[[0-9;]*m//g')
  echo "$out" | grep -q "below the sm_60 minimum" \
    && printf '  ok   %-28s refused\n' "$name" \
    || printf '  FAIL %-28s did not refuse\n' "$name"
done

# no GPU at all
rm -f "$STUB/nvidia-smi"
cat > "$STUB/nvidia-smi" <<'SMI'
#!/bin/sh
exit 1
SMI
chmod +x "$STUB/nvidia-smi"
out=$(cd "$APP" && PATH="$STUB:$PATH" ./setup.sh --detect 2>&1 | sed 's/\x1b\[[0-9;]*m//g')
echo "$out" | grep -qi "nvidia-smi failed\|No NVIDIA GPU" \
  && echo "  ok   driver present but no GPU     refused" \
  || { echo "  FAIL no-GPU case"; echo "$out" | tail -3 | sed 's/^/         /'; }

echo
echo "bf16 availability (quality tier must not hand bf16 to a pre-Ampere card):"
bfcheck() { # name, csvline, expect-depth-substring
  cat > "$STUB/nvidia-smi" <<SMI
#!/bin/sh
echo "$2"
SMI
  chmod +x "$STUB/nvidia-smi"
  out=$(cd "$APP" && PATH="$STUB:$PATH" ./setup.sh --detect 2>&1 | sed 's/\x1b\[[0-9;]*m//g')
  depth=$(echo "$out" | grep "depth decoder" | awk '{print $NF}')
  [ "$depth" = "$3" ] && printf '  ok   %-28s %s\n' "$1" "$depth" \
                      || printf '  FAIL %-28s got %s expected %s\n' "$1" "$depth" "$3"
}
bfcheck "Tesla P40 24GB (sm_61)"  "Tesla P40, 6.1, 24576"                 rvq_depth_decoder_q4_k.gguf
bfcheck "RTX 2080 Ti 22GB (sm_75)" "NVIDIA GeForce RTX 2080 Ti, 7.5, 22528" rvq_depth_decoder_q4_k.gguf
bfcheck "A100 40GB (sm_80)"       "NVIDIA A100-SXM4-40GB, 8.0, 40960"     rvq_depth_decoder_bf16.gguf
bfcheck "RTX 4090 24GB (sm_89)"   "NVIDIA GeForce RTX 4090, 8.9, 24564"   rvq_depth_decoder_bf16.gguf
