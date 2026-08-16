#!/usr/bin/env bash
#
# End-to-end check that an install actually works.
#
# Run it after ./setup.sh, or any time something feels wrong — it exercises the
# same path a user does (health → auth → generate → fetch the wav) and measures
# the result, so a failure points at a specific stage instead of "it's broken".
#
#   ./test/smoke.sh                     against http://localhost:3001
#   ./test/smoke.sh http://host:3001    against another instance
#   ./test/smoke.sh --quick             skip the generation (fast, no GPU time)
#
# Exit code is 0 only if every stage passed.

set -uo pipefail

BASE="http://localhost:3001"
QUICK=0
for a in "$@"; do
  case "$a" in
    --quick) QUICK=1 ;;
    --help|-h) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    http*) BASE="$a" ;;
    *) echo "Unknown argument: $a" >&2; exit 1 ;;
  esac
done

pass=0; fail=0
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; pass=$((pass+1)); }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$*"; fail=$((fail+1)); }
info() { printf '    %s\n' "$*"; }
rule() { printf '\n\033[1m%s\033[0m\n' "$*"; }

echo
echo "Smoke test against $BASE"

# ── 1. Is it up, and can the engine actually run? ───────────────────────────
rule "1  Health"
HEALTH=$(curl -sf --max-time 10 "$BASE/health" 2>/dev/null)
if [[ -z "$HEALTH" ]]; then
  bad "no response from $BASE/health — is it running? (docker compose ps)"
  echo; echo "1 stage failed."; exit 1
fi
ok "server responding"

STATUS=$(echo "$HEALTH" | python3 -c "import json,sys;print(json.load(sys.stdin).get('status',''))" 2>/dev/null)
READY=$(echo "$HEALTH" | python3 -c "import json,sys;print(json.load(sys.stdin).get('engine',{}).get('ready'))" 2>/dev/null)
GPU=$(echo "$HEALTH" | python3 -c "import json,sys;print(json.load(sys.stdin).get('engine',{}).get('gpu',''))" 2>/dev/null)

if [[ "$READY" == "True" ]]; then
  ok "engine ready"
  [[ -n "$GPU" ]] && info "$GPU"
else
  bad "engine not ready (status: $STATUS)"
  echo "$HEALTH" | python3 -c "
import json,sys
for p in json.load(sys.stdin).get('engine',{}).get('problems',[]): print('    · '+p)
" 2>/dev/null
fi

# ── 2. Auth ─────────────────────────────────────────────────────────────────
rule "2  Auth"
TOKEN=$(curl -sf --max-time 10 "$BASE/api/auth/auto" 2>/dev/null \
        | python3 -c "import json,sys;print(json.load(sys.stdin).get('token',''))" 2>/dev/null)
if [[ -z "$TOKEN" ]]; then
  # A fresh install has no user yet — that is the normal first-run state.
  TOKEN=$(curl -sf --max-time 10 -X POST "$BASE/api/auth/setup" \
            -H 'Content-Type: application/json' -d '{"username":"smoketest"}' 2>/dev/null \
          | python3 -c "import json,sys;print(json.load(sys.stdin).get('token',''))" 2>/dev/null)
  [[ -n "$TOKEN" ]] && ok "created the first user (fresh install)" || bad "could not obtain a token"
else
  ok "signed in"
fi

# ── 3. The endpoints the UI needs on load ───────────────────────────────────
rule "3  API surface"
for ep in /api/songs /api/playlists /api/generate/history /api/generate/limits; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$BASE$ep" -H "Authorization: Bearer $TOKEN")
  [[ "$code" == "200" ]] && ok "$ep" || bad "$ep returned $code"
done

# Locally generated artwork — no third-party request should be needed anywhere.
ctype=$(curl -s -o /dev/null -w '%{content_type}' --max-time 10 "$BASE/api/cover/smoke")
[[ "$ctype" == image/svg+xml* ]] && ok "/api/cover (local artwork)" || bad "/api/cover returned '$ctype'"

if (( QUICK )); then
  rule "Skipped generation (--quick)"
  echo; printf '%d passed, %d failed\n\n' "$pass" "$fail"; exit $(( fail > 0 ))
fi

# ── 4. Generate something and look at it ────────────────────────────────────
rule "4  Generation"
[[ "$READY" != "True" ]] && { bad "skipping — the engine is not ready"; echo; printf '%d passed, %d failed\n\n' "$pass" "$fail"; exit 1; }

JOB=$(curl -sf --max-time 30 -X POST "$BASE/api/generate" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"style":"simple acoustic guitar, slow, warm","lyrics":"[verse]\nTesting one two, the wire is warm\nEverything is running as it should","duration":20}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin).get('jobId',''))" 2>/dev/null)

if [[ -z "$JOB" ]]; then
  bad "the server would not accept the job"
  echo; printf '%d passed, %d failed\n\n' "$pass" "$fail"; exit 1
fi
ok "queued ($JOB)"
info "generating — a 20s track takes roughly a minute on a 3060"

STATE=""; ERR=""
for _ in $(seq 1 60); do
  R=$(curl -s --max-time 10 "$BASE/api/generate/status/$JOB" -H "Authorization: Bearer $TOKEN")
  STATE=$(echo "$R" | python3 -c "import json,sys;print(json.load(sys.stdin).get('status',''))" 2>/dev/null)
  [[ "$STATE" == succeeded || "$STATE" == failed ]] && break
  sleep 10
done

if [[ "$STATE" != "succeeded" ]]; then
  ERR=$(echo "$R" | python3 -c "import json,sys;print(json.load(sys.stdin).get('error',''))" 2>/dev/null)
  bad "generation $STATE"
  [[ -n "$ERR" ]] && info "$ERR"
  echo; printf '%d passed, %d failed\n\n' "$pass" "$fail"; exit 1
fi
ok "generation succeeded"

URL=$(echo "$R" | python3 -c "import json,sys;print(json.load(sys.stdin)['result']['audioUrls'][0])" 2>/dev/null)
WAV=$(mktemp --suffix=.wav)
curl -sf --max-time 60 -o "$WAV" "$BASE$URL" || bad "could not download the audio"

# ── 5. Is the audio actually usable? ────────────────────────────────────────
rule "5  Audio"
python3 - "$WAV" <<'PY'
import sys, struct, wave, math

# Read with the standard library so the test needs nothing installed.
try:
    w = wave.open(sys.argv[1], 'rb')
except Exception as e:
    print(f'  \033[31m✗\033[0m not a readable wav: {e}'); sys.exit(1)

ch, width, rate, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
raw = w.readframes(n)
if width != 2:
    print(f'  \033[33m!\033[0m unexpected sample width {width}, skipping analysis'); sys.exit(0)

samples = struct.unpack(f'<{len(raw)//2}h', raw)
mono = samples[::ch] if ch > 1 else samples
peak = max(abs(s) for s in mono) / 32768
rms  = math.sqrt(sum(s*s for s in mono) / len(mono)) / 32768
clipped = sum(1 for s in mono if abs(s) >= 32700) / len(mono) * 100
dur = n / rate
db = 20 * math.log10(rms) if rms > 0 else -999

print(f'    {dur:.1f}s · {rate} Hz · RMS {db:.1f} dBFS · peak {peak:.3f} · clipped {clipped:.2f}%')

fails = []
if dur < 5:                fails.append(f'only {dur:.1f}s of audio')
if db < -40:               fails.append(f'almost silent ({db:.1f} dBFS)')
if db > -6:                fails.append(f'far too hot ({db:.1f} dBFS) — check guidance_scale')
if clipped > 0.1:          fails.append(f'{clipped:.2f}% of samples clipped')

for f in fails:
    print(f'  \033[31m✗\033[0m {f}')
if not fails:
    print('  \033[32m✓\033[0m audio is in the expected range')
    print('    (a number in range is not proof it sounds right — listen to it)')
sys.exit(1 if fails else 0)
PY
[[ $? -eq 0 ]] && pass=$((pass+1)) || fail=$((fail+1))
info "saved: $WAV"

echo
if (( fail == 0 )); then
  printf '\033[32mAll %d checks passed.\033[0m Listen to the track before trusting it.\n\n' "$pass"
else
  printf '\033[31m%d of %d checks failed.\033[0m\n\n' "$fail" "$((pass+fail))"
fi
exit $(( fail > 0 ))
