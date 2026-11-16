# 흑곰 운영 서버 설정 (Windows). 이 파일만 고치면 다른 스크립트가 따라갑니다.
# 자세한 설명: docs/SERVER_OPERATIONS.md

# 서버가 내줄 폴더. 아래에 mirror(설치 파일)와 policy(서명된 정책)가 생깁니다.
$BB_ROOT = 'C:\BlackbearServer\www'

# PC가 접속할 주소(끝에 / 없이). IIS나 다른 이름으로 열면 그 주소를 적습니다.
#   미러:     <BB_PUBLIC_URL>/mirror/
#   정책 서버: <BB_PUBLIC_URL>/policy/policy.json
$BB_PUBLIC_URL = 'http://localhost:8080/blackbear'

# --- 흑곰 자체 서버(serve.mjs)로 띄울 때만 쓰는 값 (IIS를 쓰면 무시) ---
$BB_HOST = '0.0.0.0'        # 0.0.0.0 = 모든 네트워크에서 받기
$BB_PORT = 8080
$BB_PREFIX = '/blackbear'   # 주소의 경로 부분. BB_PUBLIC_URL의 경로와 같아야 합니다
$BB_LOG = 'C:\BlackbearServer\logs\access.log'

# HTTPS (둘 중 하나). 비워 두면 http.
#  1) PEM 파일: 인증서(체인 포함)와 개인 키. 키 파일은 관리자·SYSTEM만 읽게 두세요.
$BB_CERT = ''               # 예: 'C:\BlackbearServer\certs\server.crt'
$BB_KEY = ''                # 예: 'C:\BlackbearServer\certs\server.key'
#  2) PFX 파일과 그 암호가 든 환경 변수 이름
$BB_PFX = ''                # 예: 'C:\BlackbearServer\certs\server.pfx'
$BB_PFX_PASSWORD_ENV = 'BB_PFX_PASSWORD'

# Node.js 위치. 비우면 PATH의 node, 그다음 흑곰과 함께 설치된 node.exe를 씁니다.
$BB_NODE = ''

# 부팅 시 자동 실행(install-autostart)으로 띄울 때 쓸 예약 작업 이름
$BB_TASK_NAME = 'Blackbear server'
