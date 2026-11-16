#!/bin/sh
# nginx로 흑곰 미러·정책 서버를 운영하도록 설정합니다(root 필요).
#   sudo ./setup-nginx.sh --server-name files.corp.local [--cert <crt> --key <key>]
#                         [--http-port 80] [--https-port 443] [--install]
# - 내줄 폴더는 settings.sh 의 BB_ROOT, 주소 경로는 BB_PREFIX 입니다.
# - 인증서를 주면 https로 내주고, http는 https로 보냅니다(흑곰에는 https 주소를 줍니다).
# - /etc/nginx/conf.d/blackbear.conf 를 쓰고, nginx -t 로 검사한 뒤 다시 읽힙니다.
# - --install 은 nginx가 없을 때 apt 또는 dnf로 설치합니다.
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
[ "$(id -u)" -eq 0 ] || fail 'root로 실행하세요: sudo ./setup-nginx.sh ...'

name=''
cert=''
key=''
http_port=80
https_port=443
install=''
while [ $# -gt 0 ]; do
  case "$1" in
    --server-name) name=$2; shift 2 ;;
    --cert) cert=$2; shift 2 ;;
    --key) key=$2; shift 2 ;;
    --http-port) http_port=$2; shift 2 ;;
    --https-port) https_port=$2; shift 2 ;;
    --install) install=1; shift ;;
    *) fail "알 수 없는 인자입니다: $1" ;;
  esac
done
[ -n "$name" ] || fail '--server-name <PC가 접속할 이름>이 필요합니다'
case "$name" in *[!A-Za-z0-9.-]*) fail "서버 이름에 쓸 수 없는 문자가 있습니다: $name" ;; esac
case "$BB_PREFIX" in /*) ;; *) fail "BB_PREFIX는 /로 시작해야 합니다: $BB_PREFIX" ;; esac
case "$BB_PREFIX" in *[!A-Za-z0-9/._-]*) fail "BB_PREFIX에 쓸 수 없는 문자가 있습니다: $BB_PREFIX" ;; esac
if [ -n "$cert$key" ]; then
  [ -r "$cert" ] || fail "인증서 파일을 읽을 수 없습니다: $cert"
  [ -r "$key" ] || fail "키 파일을 읽을 수 없습니다: $key"
fi

if ! command -v nginx >/dev/null 2>&1; then
  [ -n "$install" ] || fail 'nginx가 없습니다. 직접 설치하거나 --install 을 붙이세요.'
  if command -v apt-get >/dev/null 2>&1; then apt-get update && apt-get install -y nginx
  elif command -v dnf >/dev/null 2>&1; then dnf install -y nginx
  else fail 'apt-get·dnf가 없습니다. nginx를 직접 설치하세요.'
  fi
fi

ensure_folders
# The files are public to PCs; nginx's own account must be able to read them.
chmod -R o+rX "$BB_ROOT"
dir=$BB_ROOT
while [ "$dir" != / ]; do chmod o+x "$dir"; dir=$(dirname "$dir"); done
if command -v selinuxenabled >/dev/null 2>&1 && selinuxenabled; then
  chcon -R -t httpd_sys_content_t "$BB_ROOT" || true
fi

p=${BB_PREFIX%/}
root=${BB_ROOT%/}
block() {
  cat <<EOF
    server_tokens off;
    add_header X-Content-Type-Options nosniff always;

    location ~ ^$p/.*\.(pem|key|pfx|p12|crt|cer|previous|new|tmp)\$ { return 404; }
    location ~ ^$p/(.*/)?\. { return 404; }
    location ~ ^$p/(.*/)?web\.config\$ { return 404; }

    location ~ ^$p/(mirror/(latest\.txt|SHA256SUMS\.txt|release\.json|get\.ps1|get\.sh)|policy/(policy|policy-signing)\.json)\$ {
        alias $root/\$1;
        limit_except GET { deny all; }
        types {
            text/plain                       txt ps1 sh;
            application/json                 json;
        }
        charset utf-8;
        add_header Cache-Control "no-cache" always;
        add_header X-Content-Type-Options nosniff always;
    }

    location $p/ {
        alias $root/;
        autoindex off;
        limit_except GET { deny all; }
        types {
            text/plain                       txt ps1 sh md;
            application/json                 json;
            application/zip                  zip vsix;
            application/gzip                 gz;
            application/x-msi                msi;
        }
        default_type application/octet-stream;
        charset utf-8;
        expires 1d;
        add_header X-Content-Type-Options nosniff always;
    }
EOF
}

conf=/etc/nginx/conf.d/blackbear.conf
{
  printf '# Blackbear mirror and policy server - written by setup-nginx.sh\n'
  if [ -n "$cert" ]; then
    printf 'server {\n    listen %s;\n    server_name %s;\n    return 301 https://$host$request_uri;\n}\n\n' "$http_port" "$name"
    printf 'server {\n    listen %s ssl;\n    server_name %s;\n' "$https_port" "$name"
    printf '    ssl_certificate     %s;\n    ssl_certificate_key %s;\n    ssl_protocols       TLSv1.2 TLSv1.3;\n\n' "$cert" "$key"
  else
    printf 'server {\n    listen %s;\n    server_name %s;\n\n' "$http_port" "$name"
  fi
  block
  printf '}\n'
} >"$conf.new"
mv "$conf.new" "$conf"
if ! nginx -t; then
  mv "$conf" "$conf.failed"
  fail "nginx 설정 검사에 실패했습니다. 쓴 설정은 $conf.failed 에 남겼습니다."
fi
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files nginx.service >/dev/null 2>&1; then
  systemctl enable nginx >/dev/null 2>&1 || true
  if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl start nginx; fi
else
  # No systemd (containers, minimal servers): reload a running nginx or start one.
  nginx -s reload 2>/dev/null || nginx
fi

if [ -n "$cert" ]; then
  port=''
  [ "$https_port" = 443 ] || port=":$https_port"
  public="https://$name$port$p"
else
  port=''
  [ "$http_port" = 80 ] || port=":$http_port"
  public="http://$name$port$p"
fi
printf '\n완료. PC가 쓸 주소:\n  미러:      %s/mirror/\n  정책 서버: %s/policy/policy.json\n' "$public" "$public"
printf 'settings.sh 의 BB_PUBLIC_URL 을 %s 로 바꾸고 make-mirror.sh, check-server.sh 를 실행하세요.\n' "$public"
