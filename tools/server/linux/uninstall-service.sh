#!/bin/sh
# 서비스를 멈추고 지웁니다(root 필요). 내줄 폴더, 로그, 계정은 지우지 않습니다.
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
[ "$(id -u)" -eq 0 ] || fail 'root로 실행하세요: sudo ./uninstall-service.sh'
unit=/etc/systemd/system/$BB_SERVICE.service
if [ ! -f "$unit" ]; then printf '서비스가 없습니다: %s\n' "$BB_SERVICE"; exit 0; fi
systemctl disable --now "$BB_SERVICE" || true
rm -f "$unit"
systemctl daemon-reload
printf '서비스 %s 를 지웠습니다.\n' "$BB_SERVICE"
