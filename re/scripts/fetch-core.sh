#!/usr/bin/env bash
# Fetch the core game artifacts from mole.61.com into re/target/mirror/.
#
# The client's version manifest (version/zzz_config.txt -> version/version<ts>.swf)
# only contains sdbm hashes of paths, so the mirror is driven by the explicit
# core file list below. Resource URLs are cache-busted with the manifest mtime
# (see re/notes/01-loader-chain.md), but the HTTP server ignores the query.
#
# Usage: re/scripts/fetch-core.sh [base-url]
set -euo pipefail

BASE="${1:-http://mole.61.com}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/target/mirror"
mkdir -p "$OUT"

FILES=(
  # Game client loader chain
  Client.swf
  config/Server.xml
  resource/xml/ext.xml
  version/zzz_config.txt
  resource/xml/logo/loadingWord.xml
  module/external/logo/randomMC.swf
  resource/ui/main_resource.swf
  # Login flow
  resource/login/LoginHome.swf
  resource/login/Login.swf
  # Core DLLs (the engine)
  dll/TaomeeCoreDLL.swf
  dll/ClientConfigDLL.swf
  dll/ClientCommonDLL.swf
  dll/ClientSocketDLL.swf
  dll/ClientAppDLL.swf
)

: > "$OUT/SHA256SUMS"
for f in "${FILES[@]}"; do
  dest="$OUT/$f"
  mkdir -p "$(dirname "$dest")"
  code=$(curl -sS -m 120 --retry 3 --retry-delay 2 -o "$dest" -w '%{http_code}' "$BASE/$f")
  size=$(stat -f%z "$dest" 2>/dev/null || stat -c%s "$dest")
  if [ "$code" != "200" ]; then
    echo "FAIL $f (HTTP $code)" >&2
    exit 1
  fi
  printf '%s  %s\n' "$(shasum -a 256 "$dest" | cut -d' ' -f1)" "$f" >> "$OUT/SHA256SUMS"
  printf '%-45s HTTP %s  %9s bytes\n' "$f" "$code" "$size"
done
echo
echo "wrote $OUT/SHA256SUMS"
