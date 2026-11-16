#!/bin/sh
# 흑곰 운영 서버(미러·정책)를 이 터미널에서 띄웁니다. 끝내려면 Ctrl+C.
# 설정: settings.sh · 부팅 시 자동 실행: sudo ./install-service.sh · nginx로 운영: sudo ./setup-nginx.sh
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
ensure_folders
cmd=$(server_command)
printf '미러:      %s/mirror/\n정책 서버: %s/policy/policy.json\n' "$BB_PUBLIC_URL" "$BB_PUBLIC_URL"
# shellcheck disable=SC2086
exec $cmd
