#!/bin/sh
# 운영 콘솔을 이 터미널에서 띄웁니다. 끝내려면 Ctrl+C.
#   공개 화면: 지금 배포 중인 정책, 미러 파일, 사용 통계
#   관리자 화면(로그인): 정책·config.json 만들기, 서명해서 올리기
# 설정: settings.sh (BB_CONSOLE_*) · 계정: ./add-console-user.sh · 서비스: sudo ./install-service.sh --console
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
ensure_folders
mkdir -p "$BB_CONSOLE_DATA" || fail "콘솔 폴더를 만들 수 없습니다: $BB_CONSOLE_DATA"
chmod 700 "$BB_CONSOLE_DATA" 2>/dev/null || true
cmd=$(console_command) || exit 1
# shellcheck disable=SC2086
exec $cmd
