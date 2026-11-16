# 흑곰 운영 서버 설정 (Linux). 이 파일만 고치면 다른 스크립트가 따라갑니다.
# 자세한 설명: docs/SERVER_OPERATIONS.md

# 서버가 내줄 폴더. 아래에 mirror(설치 파일)와 policy(서명된 정책)가 생깁니다.
BB_ROOT=/srv/blackbear/www

# PC가 접속할 주소(끝에 / 없이). nginx나 다른 이름으로 열면 그 주소를 적습니다.
#   미러:     $BB_PUBLIC_URL/mirror/
#   정책 서버: $BB_PUBLIC_URL/policy/policy.json
BB_PUBLIC_URL=http://localhost:8080/blackbear

# --- 흑곰 자체 서버(serve.mjs·serve.py)로 띄울 때만 쓰는 값 (nginx를 쓰면 무시) ---
BB_HOST=0.0.0.0          # 0.0.0.0 = 모든 네트워크에서 받기, nginx 뒤에 둘 때는 127.0.0.1
BB_PORT=8080
BB_PREFIX=/blackbear     # 주소의 경로 부분. BB_PUBLIC_URL의 경로와 같아야 합니다
BB_LOG=/var/log/blackbear/access.log

# HTTPS(PEM 파일). 비워 두면 http. 키 파일은 서비스 계정만 읽게 두세요(chmod 600).
BB_CERT=                 # 예: /etc/blackbear-server/server.crt (체인 포함)
BB_KEY=                  # 예: /etc/blackbear-server/server.key

# 서버 실행기: node 또는 python (비우면 node가 있으면 node, 없으면 python3)
BB_RUNTIME=
# Node.js 위치. 비우면 PATH의 node, 그다음 흑곰과 함께 설치된 node
BB_NODE=

# systemd 서비스 이름과 실행 계정(install-service.sh)
BB_SERVICE=blackbear-server
BB_USER=blackbear
