#!/bin/sh
# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Removes Blackbear installed by install.sh. User data in ~/.blackbear is kept.
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
BIN=${BLACKBEAR_BIN_DIR:-$HOME/.local/bin}
if [ ! -f "$DIR/blackbear.mjs" ]; then
  echo "오류: $DIR 는 Blackbear 설치 폴더가 아닙니다." >&2
  exit 1
fi
for link in "$BIN/blackbear" "$BIN/bb"; do
  if [ -L "$link" ] && [ "$(readlink -f "$link")" = "$DIR/blackbear" ]; then rm -f "$link"; fi
done
rm -rf "$DIR"
echo "Blackbear를 제거했습니다: $DIR"
echo "설정·세션·로그(~/.blackbear)는 남겨 두었습니다. 필요 없으면 직접 지우세요."
