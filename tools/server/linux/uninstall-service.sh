#!/bin/sh
# 서비스를 멈추고 지웁니다(root 필요). 내줄 폴더, 로그, 계정, 콘솔 계정 파일은 지우지 않습니다.
#   sudo ./uninstall-service.sh              미러·정책 서버
#   sudo ./uninstall-service.sh --console    운영 콘솔
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
service=$BB_SERVICE
[ "${1:-}" = --console ] && service=$BB_CONSOLE_SERVICE
[ "$(id -u)" -eq 0 ] || fail 'root로 실행하세요: sudo ./uninstall-service.sh'
unit=/etc/systemd/system/$service.service
if [ ! -f "$unit" ]; then printf '서비스가 없습니다: %s\n' "$service"; exit 0; fi
systemctl disable --now "$service" || true
rm -f "$unit"
systemctl daemon-reload
printf '서비스 %s 를 지웠습니다.\n' "$service"
