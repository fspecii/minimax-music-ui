#!/usr/bin/env bash
#
# Every check, in one command.
#
#   ./test/all.sh                    everything, including a real generation
#   ./test/all.sh --quick            skip anything that needs the GPU
#   ./test/all.sh http://host:3001   point the live checks elsewhere
#
# Static checks run first because they need nothing running; the live ones come
# last and are skipped with a clear note if the server is not up, rather than
# reported as failures.

set -uo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

BASE="http://localhost:3001"
QUICK=0
for a in "$@"; do
  case "$a" in
    --quick) QUICK=1 ;;
    --help|-h) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    http*) BASE="$a" ;;
    *) echo "Unknown argument: $a" >&2; exit 1 ;;
  esac
done

pass=0; fail=0; skip=0
run() { # name, command...
  local name="$1"; shift
  printf '\033[1m▸ %s\033[0m\n' "$name"
  if "$@" > /tmp/mm3-check.log 2>&1; then
    printf '  \033[32mpass\033[0m\n\n'; pass=$((pass+1))
  else
    printf '  \033[31mFAIL\033[0m\n'; sed 's/^/    /' /tmp/mm3-check.log | tail -20; echo
    fail=$((fail+1))
  fi
}

echo
echo "════════════════════════════════════════════════"
echo "  MiniMax Music UI — full check"
echo "════════════════════════════════════════════════"
echo

run "types (frontend)"        npx tsc --noEmit -p tsconfig.json
run "types (server)"          bash -c 'cd server && ./node_modules/.bin/tsc --noEmit -p tsconfig.json'
run "capability gates"        ./test/gates.sh
run "GPU tier decisions"      ./test/gpu-detect.sh
run "parameter clamping"      bash -c 'cd server && ./node_modules/.bin/tsx src/scripts/mm3-edgecases.ts'
run "engine failure messages" bash -c 'cd server && ./node_modules/.bin/tsx src/scripts/mm3-failtest.ts'
run "runtime estimate"        bash -c 'cd server && ./node_modules/.bin/tsx src/scripts/mm3-eta.ts'

# Live checks need a running instance; absence is a skip, not a failure.
if curl -sf --max-time 5 "$BASE/health" >/dev/null 2>&1; then
  if (( QUICK )); then
    run "live API (no GPU)"   ./test/smoke.sh --quick "$BASE"
  else
    run "end to end"          ./test/smoke.sh "$BASE"
  fi
else
  printf '\033[1m▸ live checks\033[0m\n  \033[33mskipped\033[0m — nothing answering at %s\n' "$BASE"
  printf '    start it with: docker compose up -d\n\n'
  skip=$((skip+1))
fi

echo "════════════════════════════════════════════════"
if (( fail == 0 )); then
  printf '  \033[32m%d passed\033[0m' "$pass"
  (( skip )) && printf ', %d skipped' "$skip"
  printf '\n'
  (( skip == 0 )) && printf '  Numbers in range are not proof it sounds right — listen.\n'
else
  printf '  \033[31m%d failed\033[0m, %d passed\n' "$fail" "$pass"
fi
echo "════════════════════════════════════════════════"
echo
exit $(( fail > 0 ))
