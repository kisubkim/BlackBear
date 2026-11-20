#!/bin/sh
# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Deploys the admin policy for all users of this machine (ADR 0012). Run as root.
#   sudo ./install-policy.sh <policy.json> [policy-signing.json]
#   - /etc/blackbear (or $BLACKBEAR_POLICY_DIR): root owned, 0755.
#   - policy.json and policy-signing.json: root owned, 0644 (nobody else can change them).
#   - config.json next to <policy.json> (or $BLACKBEAR_DEFAULT_CONFIG), if any: the users'
#     starting config, copied on first run (ADR 0027). Plain, unsigned; 0644.
# Blackbear then reports the policy as "managed" (blackbear doctor).
set -eu

POLICY=${1:-}
SIGNING=${2:-}
DIR=${BLACKBEAR_POLICY_DIR:-/etc/blackbear}

if [ "$(id -u)" -ne 0 ]; then
  echo "오류: root로 실행하세요(sudo $0 ...)." >&2
  exit 1
fi
if [ -z "$POLICY" ] || [ ! -f "$POLICY" ]; then
  echo "사용법: sudo $0 <policy.json> [policy-signing.json]" >&2
  exit 1
fi
if [ -n "$SIGNING" ] && [ ! -f "$SIGNING" ]; then
  echo "오류: 공개 키 파일이 없습니다: $SIGNING" >&2
  exit 1
fi

CONFIG=${BLACKBEAR_DEFAULT_CONFIG:-$(dirname "$POLICY")/config.json}
if [ -n "${BLACKBEAR_DEFAULT_CONFIG:-}" ] && [ ! -f "$CONFIG" ]; then
  echo "오류: 기본 설정 파일이 없습니다: $CONFIG" >&2
  exit 1
fi

install -d -o root -g root -m 0755 "$DIR"
install -o root -g root -m 0644 "$POLICY" "$DIR/policy.json"
if [ -n "$SIGNING" ]; then
  install -o root -g root -m 0644 "$SIGNING" "$DIR/policy-signing.json"
fi

SKILLS=$(dirname "$POLICY")/skills.zip
if [ -f "$SKILLS" ]; then
  install -o root -g root -m 0644 "$SKILLS" "$DIR/skills.zip"
  echo "회사 스킬(skills.zip)도 두었습니다."
fi

if [ -f "$CONFIG" ]; then
  install -o root -g root -m 0644 "$CONFIG" "$DIR/config.json"
  echo "사용자 기본 설정(config.json)도 두었습니다. 처음 실행하는 사용자의 설정으로 복사됩니다."
fi

echo "정책을 배포했습니다: $DIR (root 소유, 0644)"
echo "  확인: 일반 사용자로 blackbear doctor -> \"정책 위치 권한 [OK] 관리형\""
