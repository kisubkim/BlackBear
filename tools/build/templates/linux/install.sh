#!/bin/sh
# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Blackbear installer for Linux (per user, no root).
#   - Copies the program to ~/.local/share/blackbear (or $BLACKBEAR_INSTALL_DIR).
#   - Links ~/.local/bin/blackbear (or $BLACKBEAR_BIN_DIR), and "bb" only when no other bb exists.
#   - Leaves the user config alone: the first run starts from the admin's config.json
#     next to the policy, or with the "/server add" guide (ADR 0027, 0031).
# User data in ~/.blackbear (settings, sessions, logs) is never removed.
set -eu

SRC=$(cd "$(dirname "$0")" && pwd)
DIR=${BLACKBEAR_INSTALL_DIR:-$HOME/.local/share/blackbear}
BIN=${BLACKBEAR_BIN_DIR:-$HOME/.local/bin}

echo "Blackbear 설치 위치: $DIR"
# Only a previous Blackbear installation (or an empty folder) is replaced.
if [ -d "$DIR" ] && [ -n "$(ls -A "$DIR")" ] && [ ! -f "$DIR/blackbear.mjs" ]; then
  echo "오류: $DIR 에 Blackbear가 아닌 파일이 있어 설치하지 않았습니다. BLACKBEAR_INSTALL_DIR로 다른 폴더를 지정하세요." >&2
  exit 1
fi
rm -rf "$DIR"
mkdir -p "$DIR" "$BIN"
for item in blackbear.mjs blackbear node examples docs assets COPYRIGHT THIRD_PARTY_NOTICES.txt sbom.cdx.json uninstall.sh README-설치.txt; do
  cp -R "$SRC/$item" "$DIR/"
done
chmod 755 "$DIR/blackbear" "$DIR/node/node" "$DIR/uninstall.sh"
ln -sf "$DIR/blackbear" "$BIN/blackbear"

# "bb" only when it does not shadow or get shadowed by another command (e.g. babashka).
existing=$(command -v bb 2>/dev/null || true)
if [ -n "$existing" ] && [ "$(readlink -f "$existing")" != "$DIR/blackbear" ]; then
  echo "이미 다른 bb 명령이 있어($existing) bb는 등록하지 않았습니다. blackbear 로 실행하세요."
else
  ln -sf "$DIR/blackbear" "$BIN/bb"
fi

# Settings: not created here. The first run copies the company config.json
# next to the policy, or starts with the "/server add" guide (ADR 0031).
if [ -f "$HOME/.blackbear/config.json" ]; then
  echo "기존 설정 파일을 그대로 둡니다: $HOME/.blackbear/config.json"
else
  echo "설정 파일은 처음 실행할 때 만들어집니다(회사 기본 설정이 있으면 그것으로, 없으면 /server add 안내)."
fi

case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "주의: $BIN 이 PATH에 없습니다. ~/.bashrc 등에 export PATH=\"$BIN:\$PATH\" 를 추가하세요." ;;
esac

echo ""
echo "설치 완료. 다음을 실행하세요:"
echo "  blackbear doctor     점검(정책, 설정, 서버 연결)"
echo "  blackbear            대화 시작"
if [ ! -f "${BLACKBEAR_POLICY_DIR:-/etc/blackbear}/policy.json" ]; then
  echo ""
  echo "관리자 정책이 없으면 모든 서버가 거부됩니다(기본 거부). 받은 정책 파일을 다음 중 하나로 적용하세요:"
  echo "  - sudo ./install-policy.sh <policy.json> [policy-signing.json] (정식, root 소유 0644로 배포)"
  echo "  - export BLACKBEAR_ADMIN_POLICY=<정책 파일 경로> (시스템 정책이 없을 때만, 시험용)"
fi
