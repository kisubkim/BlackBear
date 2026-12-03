#!/bin/sh
# 운영 중인 미러와 정책 서버를 흑곰과 같은 방식으로 점검합니다.
#   ./check-server.sh [--hash] [주소, 기본 BB_PUBLIC_URL]
# 사설 CA로 발급한 HTTPS도 이 서버의 인증서 저장소로 확인합니다(--use-system-ca).
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
node=$(find_node) || fail 'Node.js가 필요합니다(흑곰을 설치하면 함께 들어 있음).'
hash=''
base=$BB_PUBLIC_URL
for a in "$@"; do
  case "$a" in
    --hash) hash=--hash ;;
    *) base=${a%/} ;;
  esac
done
code=0
printf '== 미러: %s/mirror\n' "$base"
"$node" --use-system-ca "$KIT/check-server.mjs" mirror "$base/mirror" $hash || code=1
printf '\n== 정책 서버: %s/policy/policy.json\n' "$base"
"$node" --use-system-ca "$KIT/check-server.mjs" policy "$base/policy/policy.json" || code=1
exit $code
