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

# --- 운영 콘솔(start-console): 정책·미러·통계 웹 화면과 관리자용 정책·config.json 만들기 ---
# HTTPS는 위의 인증서(BB_CERT·BB_KEY 또는 BB_PFX)를 함께 씁니다. http면 관리자 로그인은 이 PC에서만 됩니다.
$BB_CONSOLE_HOST = '0.0.0.0'
$BB_CONSOLE_PORT = 8090
# 인증서를 정하지 않았으면 처음 시작할 때 자체 서명 인증서를 콘솔 폴더에 만들어 https로 띄웁니다
# (관리자 권한 필요 없음). 브라우저가 처음 한 번 경고하면 "고급 → 계속". $false면 만들지 않음.
$BB_CONSOLE_AUTO_CERT = $true
# $true면 다른 PC에서도 http로 관리자 로그인을 허용합니다. 암호가 암호화되지 않고 지나가므로 권하지 않습니다.
$BB_CONSOLE_ALLOW_HTTP = $false
# 관리자 계정(users.json)과 활동 기록(audit.log). BB_ROOT 밖에 두세요(공개되면 안 됨).
$BB_CONSOLE_DATA = 'C:\BlackbearServer\console'
# 통계에 쓸 접속 기록(파일 또는 폴더 여러 개). 비우면 BB_LOG.
#   IIS 예: 'C:\inetpub\logs\LogFiles\W3SVC1' (폴더면 최근 *.log 파일들을 읽음)
$BB_CONSOLE_LOGS = @()
# 정책·config.json 검사에 쓸 blackbear.mjs. 비우면 PATH와 흑곰 설치 폴더에서 찾음
$BB_BLACKBEAR = ''
$BB_CONSOLE_TASK_NAME = 'Blackbear console'
# 텔레메트리 수집(ADR 0036): PC가 정책 telemetry.otlp.endpoint 로 이 콘솔 주소를 쓰면 /v1/... 로 받아
# 관리자 화면 "사용 현황"에 모읍니다. $false면 받지 않음. 보관 일수.
$BB_CONSOLE_OTLP = $true
$BB_CONSOLE_OTLP_DAYS = 90
# 받을 때 확인할 토큰이 든 이 서버의 환경 변수 이름(비우면 확인 안 함). PC에는 정책 headersEnv 로
# Authorization 에 'Bearer <같은 토큰>'이 든 환경 변수를 둡니다.
$BB_CONSOLE_OTLP_TOKEN_ENV = ''
