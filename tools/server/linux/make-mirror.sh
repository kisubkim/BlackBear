#!/bin/sh
# 릴리스 파일(GitHub 릴리스에서 받은 msi·zip·tar.gz·vsix·SHA256SUMS.txt)로 미러를 채웁니다.
#   ./make-mirror.sh <릴리스 파일 폴더> [버전]
# 결과: $BB_ROOT/mirror (체크섬 확인 후 복사, latest.txt를 이 버전으로). Node.js가 필요합니다.
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
[ $# -ge 1 ] || fail '사용법: ./make-mirror.sh <릴리스 파일 폴더> [버전]'
node=$(find_node) || fail 'Node.js가 필요합니다(흑곰을 설치하면 함께 들어 있음).'
ensure_folders
if [ $# -ge 2 ]; then
  exec "$node" "$KIT/make-mirror.mjs" --release "$1" --url "$BB_PUBLIC_URL/mirror" --out "$BB_ROOT/mirror" --version "$2"
fi
exec "$node" "$KIT/make-mirror.mjs" --release "$1" --url "$BB_PUBLIC_URL/mirror" --out "$BB_ROOT/mirror"
