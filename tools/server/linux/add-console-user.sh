#!/bin/sh
# 운영 콘솔의 관리자 계정을 만들거나 암호를 바꿉니다(암호를 두 번 묻습니다, 12자 이상).
#   ./add-console-user.sh <이름>
#   ./add-console-user.sh <이름> --remove
#   ./add-console-user.sh --list
# 계정은 $BB_CONSOLE_DATA/users.json 에 scrypt 해시로만 저장됩니다. 서비스로 띄웠다면 sudo로 실행하세요.
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
node=$(find_node) || fail '운영 콘솔에는 Node.js가 필요합니다(흑곰을 설치하면 함께 들어 있음).'
script="$KIT/console/console.mjs"
case "${1:-}" in
  --list) exec "$node" "$script" user list --data "$BB_CONSOLE_DATA" ;;
  '' | -*) fail '사용법: ./add-console-user.sh <이름> [--remove] 또는 --list' ;;
esac
if [ "${2:-}" = --remove ]; then
  exec "$node" "$script" user remove "$1" --data "$BB_CONSOLE_DATA"
fi
mkdir -p "$BB_CONSOLE_DATA"
"$node" "$script" user add "$1" --data "$BB_CONSOLE_DATA"
# The service account must be able to read the accounts.
if [ "$(id -u)" -eq 0 ] && id "$BB_USER" >/dev/null 2>&1; then
  chown -R "$BB_USER" "$BB_CONSOLE_DATA"
  chmod 700 "$BB_CONSOLE_DATA"
fi
