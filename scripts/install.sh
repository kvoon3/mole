#!/usr/bin/env bash
# 把 dist/ 里组装好的 app 装到 /Applications，并清掉旧缓存后启动
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="摩尔庄园.app"
SRC="$ROOT/dist/$APP"
DEST="/Applications/$APP"

[[ -d "$SRC" ]] || { echo "先跑 scripts/build.sh" >&2; exit 1; }

echo "==> 退出正在运行的实例"
pkill -f "MacOS/摩尔庄园" 2>/dev/null || true
sleep 1

echo "==> 安装到 /Applications"
rm -rf "$DEST"
ditto "$SRC" "$DEST"

echo "==> 清理 Electron 缓存（改过加载地址后必须清，否则可能命中旧页面）"
rm -rf "$HOME/Library/Application Support/TaomeeMole"

echo "==> 启动"
open "$DEST"
