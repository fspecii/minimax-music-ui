#!/usr/bin/env bash
#
# Capability gates must actually hide things.
#
# Unsupported features are gated on the CAPS map. Two ways to do that, and only
# one of them is safe:
#
#   {CAPS.x && (<div .../>)}      conditional render — nothing can override it
#   <div hidden={!CAPS.x}>        relies on the UA rule [hidden]{display:none}
#
# The second loses to *any* Tailwind display utility on the same element,
# because a class selector outranks the UA stylesheet. That is not theoretical:
# the CoT Caption toggle carried `className="flex ..."` and stayed on screen for
# several iterations while looking gated in the source.
#
# This refuses the combination. It is a source check, not a rendering check —
# see test/smoke.sh and the browser for the rest.
#
#   ./test/gates.sh

set -uo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail=0
DISPLAY_CLASSES='flex|grid|block|inline-block|inline-flex|inline-grid|inline|table|contents|flow-root'

echo
echo "Capability gate check"
echo

while IFS= read -r hit; do
  file="${hit%%:*}"; rest="${hit#*:}"; line="${rest%%:*}"
  # Only the element's own class attribute matters; a nested one is fine.
  own_class=$(sed -n "${line}p" "$file" | grep -oE 'className="[^"]*"' | head -1)
  if echo "$own_class" | grep -qE "\"([^\"]* )?($DISPLAY_CLASSES)( [^\"]*)?\""; then
    printf '  \033[31m✗\033[0m %s:%s\n' "$file" "$line"
    printf '      hidden={} on an element with a display class — the class wins.\n'
    printf '      %s\n' "$(sed -n "${line}p" "$file" | sed 's/^[[:space:]]*//' | cut -c1-100)"
    printf '      Use {CAPS.x && (...)} instead.\n\n'
    fail=$((fail+1))
  fi
done < <(grep -rn "hidden={" --include=*.tsx . 2>/dev/null | grep -v node_modules | grep -v '/dist/')

total=$(grep -rn "hidden={" --include=*.tsx . 2>/dev/null | grep -v node_modules | grep -v '/dist/' | wc -l)
cond=$(grep -rn "CAPS\.[a-zA-Z]* &&" --include=*.tsx . 2>/dev/null | grep -v node_modules | grep -v '/dist/' | wc -l)

if (( fail == 0 )); then
  printf '  \033[32m✓\033[0m %s hidden={} gates, none on an element with a display class\n' "$total"
  printf '  \033[32m✓\033[0m %s conditionally rendered gates\n\n' "$cond"
  exit 0
else
  printf '  \033[31m%d unsafe gate(s).\033[0m\n\n' "$fail"
  exit 1
fi
