#!/usr/bin/env bash
# Decompile every SWF in re/target/mirror/ with JPEXS FFDec.
#
# Output: re/target/mirror-export/<relative-path>/ containing
#   scripts/**      ActionScript sources (AS1/AS2/AS3)
#   binaryData/     DefineBinaryData payloads (embedded XML/config blobs)
#   shapes/ images/ sounds/ sprites/   exported assets
#
# Requirements: OpenJDK (brew install openjdk) and re/tools/ffdec (fetched in
# re/notes/00-workspace.md). Override with FFDEC_JAR / JAVA_HOME if needed.
#
# Usage: re/scripts/decompile.sh [path-to-swf ...]   (default: all in mirror)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FFDEC_JAR="${FFDEC_JAR:-$ROOT/tools/ffdec/FFDec.app/Contents/Resources/ffdec.jar}"
JAVA="${JAVA:-/opt/homebrew/opt/openjdk/bin/java}"
MIRROR="$ROOT/target/mirror"
OUT="$ROOT/target/mirror-export"

if [ ! -f "$FFDEC_JAR" ]; then
  echo "missing $FFDEC_JAR — see re/notes/00-workspace.md" >&2
  exit 1
fi

count_files() { # count_files <dir> [find args...]
  [ -d "$1" ] || { echo 0; return 0; }
  find "$@" 2>/dev/null | wc -l | tr -d ' '
}

if [ "$#" -gt 0 ]; then
  SWFS=()
  for arg in "$@"; do SWFS+=("$(cd "$(dirname "$arg")" && pwd)/$(basename "$arg")"); done
else
  SWFS=()
  while IFS= read -r f; do SWFS+=("$f"); done < <(find "$MIRROR" -name '*.swf' | sort)
fi

for swf in "${SWFS[@]}"; do
  case "$swf" in
    "$MIRROR"/*) rel="${swf#"$MIRROR"/}" ;;
    *)            rel="$(basename "$swf")" ;;
  esac
  dest="$OUT/$rel"
  mkdir -p "$dest"
  printf '%-45s ' "$rel"
  "$JAVA" -jar "$FFDEC_JAR" \
    -export script,binaryData,shape,image,sound,sprite,font "$dest" "$swf" \
    > "$dest/ffdec.log" 2>&1 || { echo "FAILED (see $dest/ffdec.log)"; continue; }
  scripts=$(count_files "$dest/scripts" "$dest/scripts" -name '*.as')
  bins=$(count_files "$dest/binaryData" "$dest/binaryData" -type f)
  echo "ok: ${scripts} .as files, ${bins} binaryData"
done
