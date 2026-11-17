#!/bin/sh
# 흑곰 운영 서버를 systemd 서비스로 등록하고 띄웁니다(root 필요).
#   sudo ./install-service.sh              미러·정책 서버(serve.mjs·serve.py)
#   sudo ./install-service.sh --console    운영 콘솔(console.mjs)
#   ./install-service.sh [--console] --dry-run   만들 unit 파일만 보여 줌(아무것도 바꾸지 않음)
# - 로그인할 수 없는 시스템 계정(BB_USER)으로 실행합니다.
#   서버: 내줄 폴더는 읽기만. 콘솔: 정책 폴더(게시)와 콘솔 폴더만 쓰기.
# - 1024 미만 포트(80, 443)는 그 권한(CAP_NET_BIND_SERVICE)만 줍니다.
# - 죽으면 5초 뒤 다시 띄웁니다. 로그: journalctl -u <서비스>
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
dry=''
console=''
for a in "$@"; do
  case "$a" in
    --dry-run) dry=1 ;;
    --console) console=1 ;;
    *) fail "알 수 없는 인자: $a (--console, --dry-run)" ;;
  esac
done
log_dir=$(dirname "${BB_LOG:-/var/log/blackbear/x}")
if [ -n "$console" ]; then
  cmd=$(console_command) || exit 1
  service=$BB_CONSOLE_SERVICE
  port=$BB_CONSOLE_PORT
  description='Blackbear operations console (policy, mirror and usage pages)'
  paths="ReadOnlyPaths=$BB_ROOT
ReadWritePaths=$BB_ROOT/policy $BB_CONSOLE_DATA"
else
  cmd=$(server_command) || exit 1
  service=$BB_SERVICE
  port=$BB_PORT
  description='Blackbear mirror and policy server (read-only static files)'
  paths="ReadOnlyPaths=$BB_ROOT
ReadWritePaths=$log_dir"
fi
caps=''
if [ "$port" -lt 1024 ]; then
  caps='AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE'
fi
# nginx writes its log for group adm; the console reads it from there.
groups=''
if [ -n "$console" ] && getent group adm >/dev/null 2>&1; then groups='SupplementaryGroups=adm'; fi

unit_text() {
  cat <<EOF
[Unit]
Description=$description
After=network-online.target
Wants=network-online.target

[Service]
User=$BB_USER
$groups
ExecStart=$cmd
Restart=always
RestartSec=5
$caps
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
$paths

[Install]
WantedBy=multi-user.target
EOF
}

if [ -n "$dry" ]; then
  unit_text
  exit 0
fi
[ "$(id -u)" -eq 0 ] || fail 'root로 실행하세요: sudo ./install-service.sh'
command -v systemctl >/dev/null 2>&1 || fail 'systemd가 없습니다. start-server.sh·start-console.sh를 다른 방법(예: supervisor)으로 띄우세요.'
if ! id "$BB_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$BB_USER"
  printf '계정을 만들었습니다: %s\n' "$BB_USER"
fi
ensure_folders
if [ -n "$console" ]; then
  mkdir -p "$BB_CONSOLE_DATA"
  chown -R "$BB_USER" "$BB_CONSOLE_DATA"
  chmod 700 "$BB_CONSOLE_DATA"
  # Publishing writes the policy folder; the files stay readable for the web server.
  chgrp "$BB_USER" "$BB_ROOT/policy"
  chmod g+rwx "$BB_ROOT/policy"
  for f in "$BB_ROOT/policy"/*; do
    if [ -f "$f" ]; then chgrp "$BB_USER" "$f" && chmod g+rw "$f"; fi
  done
else
  mkdir -p "$log_dir"
  chown "$BB_USER" "$log_dir"
fi
for f in "$BB_KEY" "$BB_CERT"; do
  if [ -n "$f" ]; then chgrp "$BB_USER" "$f" && chmod g+r "$f"; fi
done
unit=/etc/systemd/system/$service.service
unit_text >"$unit"
systemctl daemon-reload
systemctl enable --now "$service"
sleep 2
systemctl --no-pager --lines=5 status "$service" || true
if [ -n "$console" ]; then
  printf '\n서비스 %s 를 등록했습니다. 계정: sudo ./add-console-user.sh <이름>   멈추기: sudo ./uninstall-service.sh --console\n' "$service"
else
  printf '\n서비스 %s 를 등록했습니다. 확인: ./check-server.sh   멈추기: sudo ./uninstall-service.sh\n' "$service"
fi
printf '방화벽을 쓰면 포트 %s를 여세요(예: ufw allow %s/tcp, firewall-cmd --add-port=%s/tcp --permanent).\n' "$port" "$port" "$port"
