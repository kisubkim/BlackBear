#!/bin/sh
# 시험용 자체 서명 인증서를 만듭니다. 운영에는 사설 CA가 발급한 인증서를 쓰세요.
#   ./new-test-cert.sh <서버 이름> [출력 폴더, 기본 ./certs]
# 결과: <폴더>/server.crt (PC가 믿게 할 공개 인증서), <폴더>/server.key (개인 키, 600)
set -eu
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
[ $# -ge 1 ] || fail '사용법: ./new-test-cert.sh <서버 이름> [출력 폴더]'
command -v openssl >/dev/null 2>&1 || fail 'openssl이 없습니다.'
name=$1
out=${2:-./certs}
case "$name" in *[!A-Za-z0-9.-]*) fail "서버 이름에 쓸 수 없는 문자가 있습니다: $name" ;; esac
mkdir -p "$out"
umask 077
openssl req -x509 -newkey rsa:2048 -sha256 -days 365 -nodes \
  -keyout "$out/server.key" -out "$out/server.crt" \
  -subj "/CN=$name" -addext "subjectAltName=DNS:$name,DNS:localhost" 2>/dev/null
chmod 600 "$out/server.key"
chmod 644 "$out/server.crt"
printf '만들었습니다: %s/server.crt, %s/server.key (1년)\n' "$out" "$out"
printf '시험 PC가 믿게 하려면 server.crt 를 그 PC의 신뢰 저장소에 넣으세요\n'
printf '  Windows: certutil -addstore Root server.crt (관리자)\n'
printf '  Linux:   sudo cp server.crt /usr/local/share/ca-certificates/blackbear-test.crt && sudo update-ca-certificates\n'
printf '주의: 자체 서명 인증서는 시험용입니다. 운영에는 사설 CA 인증서를 쓰세요.\n'
