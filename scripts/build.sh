#!/usr/bin/env bash
# 从原始 dmg + src/ 组装出一个可运行的 .app（不改动原始发行包）
#
#   scripts/build.sh          组装到 dist/摩尔庄园.app
#   scripts/build.sh --dmg    再打个 dmg 到 dist/
#
# 原始 dmg 缓存在 vendor/ 下（约 88MB，不入库）。Flash 插件太大，也不入库，
# 直接从 dmg 里带过来。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DMG_URL="https://dl.61.com/mole/Mole.dmg"
DMG="$ROOT/vendor/Mole.dmg"
DIST="$ROOT/dist"
APP_NAME="摩尔庄园.app"
VOL="/Volumes/摩尔庄园 0.0.4"

log() { printf '\033[1m==>\033[0m %s\n' "$*"; }

# 1. 原始 dmg
mkdir -p "$ROOT/vendor"
if [[ ! -f "$DMG" ]]; then
  log "下载原始 dmg → vendor/Mole.dmg"
  curl -L --fail --progress-bar -o "$DMG.part" "$DMG_URL"
  mv "$DMG.part" "$DMG"
fi

# 2. 挂载
log "挂载 dmg"
hdiutil attach "$DMG" -nobrowse -noverify -quiet
trap 'hdiutil detach "$VOL" -quiet 2>/dev/null || true' EXIT

[[ -d "$VOL/$APP_NAME" ]] || { echo "dmg 里没找到 $APP_NAME" >&2; exit 1; }

# 3. 拷贝骨架（保留 Flash 插件、Frameworks 等原样）
log "组装 $APP_NAME"
rm -rf "$DIST/$APP_NAME"
mkdir -p "$DIST"
ditto "$VOL/$APP_NAME" "$DIST/$APP_NAME"

# 4. 用 src/ 覆盖外壳代码
log "注入 src/"
RES="$DIST/$APP_NAME/Contents/Resources/app"
cp "$ROOT/src/main.js" "$ROOT/src/toolbar.html" "$ROOT/src/config.json" "$RES/"
[[ -d "$RES/plugins" ]] || { echo "警告：$RES/plugins 缺失，Flash 可能不可用" >&2; }

# 5. 改过 Resources 就破坏了原签名，重新做 ad-hoc 签名
log "ad-hoc 签名"
codesign --force --deep --sign - "$DIST/$APP_NAME" 2>&1 | sed 's/^/    /'

# 6. 可选 dmg
if [[ "${1:-}" == "--dmg" ]]; then
  log "打包 dmg"
  VERSION="$(node -p "require('$ROOT/src/package.json').version")"
  OUT="$DIST/摩尔庄园-$VERSION.dmg"
  rm -f "$OUT"
  hdiutil create -volname "摩尔庄园" -srcfolder "$DIST/$APP_NAME" -ov -format UDZO -quiet "$OUT"
  log "→ $OUT"
fi

log "完成 → $DIST/$APP_NAME"
