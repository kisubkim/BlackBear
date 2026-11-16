#!/bin/sh
# 서명된 정책을 정책 서버 폴더($BB_ROOT/policy/policy.json)에 올립니다.
#   ./publish-policy.sh <서명된 정책 파일> [policy-signing.json] [--force]
# 서명은 관리 PC에서 blackbear policy sign 으로 합니다. 개인 키는 이 서버에 두지 마세요.
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
[ $# -ge 1 ] || fail '사용법: ./publish-policy.sh <서명된 정책 파일> [policy-signing.json] [--force]'
node=$(find_node) || fail 'Node.js가 필요합니다(흑곰을 설치하면 함께 들어 있음).'
ensure_folders
signed=$1
shift
signing=''
force=''
for a in "$@"; do
  case "$a" in
    --force) force=--force ;;
    *) signing=$a ;;
  esac
done
if [ -n "$signing" ]; then
  exec "$node" "$KIT/publish-policy.mjs" "$signed" "$BB_ROOT/policy" --signing "$signing" $force
fi
exec "$node" "$KIT/publish-policy.mjs" "$signed" "$BB_ROOT/policy" $force
