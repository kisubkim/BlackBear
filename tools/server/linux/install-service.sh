#!/bin/sh
# 흑곰 운영 서버를 systemd 서비스로 등록하고 띄웁니다(root 필요).
#   sudo ./install-service.sh
#   ./install-service.sh --dry-run    만들 unit 파일만 보여 줌(아무것도 바꾸지 않음)
# - 로그인할 수 없는 시스템 계정(BB_USER)으로 실행하고, 내줄 폴더는 읽기만 합니다.
# - 1024 미만 포트(80, 443)는 그 권한(CAP_NET_BIND_SERVICE)만 줍니다.
# - 서버가 죽으면 5초 뒤 다시 띄웁니다. 로그: journalctl -u <서비스>, BB_LOG
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
dry=''
[ "${1:-}" = --dry-run ] && dry=1
log_dir=$(dirname "${BB_LOG:-/var/log/blackbear/x}")
cmd=$(server_command)
caps=''
if [ "$BB_PORT" -lt 1024 ]; then
  caps='AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE'
fi

unit_text() {
  cat <<EOF
[Unit]
Description=Blackbear mirror and policy server (read-only static files)
After=network-online.target
Wants=network-online.target

[Service]
User=$BB_USER
ExecStart=$cmd
Restart=always
RestartSec=5
$caps
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
ReadOnlyPaths=$BB_ROOT
ReadWritePaths=$log_dir

[Install]
WantedBy=multi-user.target
EOF
}

if [ -n "$dry" ]; then
  unit_text
  exit 0
fi
[ "$(id -u)" -eq 0 ] || fail 'root로 실행하세요: sudo ./install-service.sh'
command -v systemctl >/dev/null 2>&1 || fail 'systemd가 없습니다. start-server.sh를 다른 방법(예: supervisor)으로 띄우세요.'
if ! id "$BB_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$BB_USER"
  printf '계정을 만들었습니다: %s\n' "$BB_USER"
fi
ensure_folders
mkdir -p "$log_dir"
chown "$BB_USER" "$log_dir"
for f in "$BB_KEY" "$BB_CERT"; do
  if [ -n "$f" ]; then chgrp "$BB_USER" "$f" && chmod g+r "$f"; fi
done
unit=/etc/systemd/system/$BB_SERVICE.service
unit_text >"$unit"
systemctl daemon-reload
systemctl enable --now "$BB_SERVICE"
sleep 2
systemctl --no-pager --lines=5 status "$BB_SERVICE" || true
printf '\n서비스 %s 를 등록했습니다. 확인: ./check-server.sh   멈추기: sudo ./uninstall-service.sh\n' "$BB_SERVICE"
printf '방화벽을 쓰면 포트 %s를 여세요(예: ufw allow %s/tcp, firewall-cmd --add-port=%s/tcp --permanent).\n' "$BB_PORT" "$BB_PORT" "$BB_PORT"
