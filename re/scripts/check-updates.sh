#!/usr/bin/env bash
# Detect upstream changes to the game without touching the local mirror.
#
# Compares live mole.61.com files against re/target/mirror/SHA256SUMS and
# re-fetches the version manifest to report entry count / max mtime drift.
# Exit code: 0 = no changes, 1 = changes detected, 2 = error.
#
# Usage: re/scripts/check-updates.sh [base-url]
set -euo pipefail

BASE="${1:-http://mole.61.com}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SUMS="$ROOT/target/mirror/SHA256SUMS"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

[ -f "$SUMS" ] || { echo "no $SUMS; run re/scripts/fetch-core.sh first" >&2; exit 2; }

changed=0
echo "== file drift =="
while read -r want path; do
  code=$(curl -sS -m 60 -o "$TMP/blob" -w '%{http_code}' "$BASE/$path") || code=000
  if [ "$code" != "200" ]; then
    printf 'MISSING  %s (HTTP %s)\n' "$path" "$code"
    changed=1
    continue
  fi
  got=$(shasum -a 256 "$TMP/blob" | cut -d' ' -f1)
  if [ "$got" != "$want" ]; then
    printf 'CHANGED  %s\n' "$path"
    changed=1
  else
    printf 'ok       %s\n' "$path"
  fi
done < "$SUMS"

echo
echo "== version manifest =="
ts_live=$(curl -sS -m 30 "$BASE/version/zzz_config.txt")
ts_local=$(cat "$ROOT/target/mirror/version/zzz_config.txt" 2>/dev/null || echo "")
printf 'zzz_config.txt: local=%s live=%s\n' "${ts_local:-none}" "${ts_live:-none}"
if [ "$ts_live" != "$ts_local" ]; then
  echo "manifest pointer moved -> inspect manually: $BASE/version/version${ts_live}.swf"
  changed=1
fi

exit $([ "$changed" = 0 ] && echo 0 || echo 1)
