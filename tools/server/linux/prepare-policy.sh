#!/bin/sh
# 정책 파일과 서명 키로 배포할 정책을 한 번에 만듭니다(docs/POLICY_DEPLOYMENT.md). 관리 PC에서 실행합니다.
#   ./prepare-policy.sh <policy.json> <키 폴더> [--version N] [--expires YYYY-MM-DD | --days N] [--kid 키ID] [--out 폴더] [--config config.json] [--mirror URL|none] [--skills 폴더] [--publish]
# 결과: <policy.json 폴더>/deploy/policy.json (검사·서명), policy-signing.json (공개 키 + 정책 서버 주소)
#   - 정책 서버 주소는 settings.sh 의 $BB_PUBLIC_URL/policy/policy.json (--url 로 바꿈)
#   - 버전은 이전 배포·정책 서버보다 1 큰 값(--version 으로 지정)
#   - --publish: 이 PC가 정책 서버이면 바로 $BB_ROOT/policy 에 올림
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
[ $# -ge 2 ] || fail '사용법: ./prepare-policy.sh <policy.json> <키 폴더> [--version N] [--expires YYYY-MM-DD] [--publish]'
node=$(find_node) || fail 'Node.js가 필요합니다(흑곰을 설치하면 함께 들어 있음).'
policy=$1
keys=$2
shift 2
# Options other than --publish go through as they are (a later --url wins).
set -- --url "$BB_PUBLIC_URL/policy/policy.json" "$@"
publish=''
for a in "$@"; do
  shift
  if [ "$a" = --publish ]; then publish=1; else set -- "$@" "$a"; fi
done
if [ -n "$publish" ]; then
  ensure_folders
  set -- "$@" --publish "$BB_ROOT/policy"
  # Automatic updates (ADR 0028): sign this server's mirror release list with the same key.
  set -- "$@" --mirror-folder "$BB_ROOT/mirror"
fi
exec "$node" --use-system-ca "$KIT/prepare-policy.mjs" "$policy" --keys "$keys" "$@"
