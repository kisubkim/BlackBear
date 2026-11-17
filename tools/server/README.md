# 흑곰 운영 서버 키트

사내 **미러 서버**(흑곰 설치 파일과 한 줄 설치 스크립트)와 **정책 서버**(서명된 관리자 정책)를 운영하는 스크립트입니다. 두 서버 모두 읽기 전용 정적 파일이라, 한 서버에서 함께 운영합니다.

서버 운영은 [docs/SERVER_OPERATIONS.md](../../docs/SERVER_OPERATIONS.md), 정책을 처음부터 만들어 배포하는 순서는 [docs/POLICY_DEPLOYMENT.md](../../docs/POLICY_DEPLOYMENT.md)에 있습니다(키트 안에서는 같은 이름의 파일).

## 폴더

| 파일                                                                  | 하는 일                                                                                 |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `serve.mjs`                                                           | 흑곰 자체 정적 서버(Node.js). 흑곰과 함께 설치된 node로도 실행됨                        |
| `serve.py`                                                            | 같은 서버의 Python 3 판(Node.js가 없는 Linux 서버)                                      |
| `make-mirror.mjs`                                                     | 릴리스 파일로 미러 폴더 채우기(체크섬 확인)                                             |
| `publish-policy.mjs`                                                  | 서명된 정책 올리기(서명·만료·버전 확인 후 한 번에 교체)                                 |
| `prepare-policy.mjs`                                                  | 정책 원본 + 서명 키로 배포할 정책을 한 번에(검사·버전·서명·정책 서버 주소, 관리 PC에서) |
| `check-server.mjs`                                                    | 운영 중인 서버를 흑곰과 같은 방식으로 점검                                              |
| `windows\settings.ps1`                                                | Windows 설정(이 파일만 고침)                                                            |
| `windows\start-server.cmd`                                            | 서버를 이 창에서 띄우기                                                                 |
| `windows\install-autostart.cmd` · `uninstall-autostart.cmd`           | 부팅 시 자동 실행(예약 작업) 등록·해제(관리자)                                          |
| `windows\setup-iis.cmd` · `web.config`                                | IIS로 운영(관리자)                                                                      |
| `windows\make-mirror.cmd` · `publish-policy.cmd` · `check-server.cmd` | 미러 만들기, 정책 올리기, 점검                                                          |
| `windows\prepare-policy.cmd`                                          | 배포할 정책 만들기(`-Publish`면 바로 올림)                                              |
| `windows\new-test-cert.cmd`                                           | 시험용 자체 서명 인증서(관리자)                                                         |
| `linux/settings.sh`                                                   | Linux 설정(이 파일만 고침)                                                              |
| `linux/start-server.sh`                                               | 서버를 이 터미널에서 띄우기(node 또는 python)                                           |
| `linux/install-service.sh` · `uninstall-service.sh`                   | systemd 서비스 등록·해제(root), `--dry-run`은 unit 파일만 보여 줌                       |
| `linux/setup-nginx.sh` · `nginx-blackbear.conf`                       | nginx로 운영(root)                                                                      |
| `linux/make-mirror.sh` · `publish-policy.sh` · `check-server.sh`      | 미러 만들기, 정책 올리기, 점검                                                          |
| `linux/prepare-policy.sh`                                             | 배포할 정책 만들기(`--publish`면 바로 올림)                                             |
| `linux/new-test-cert.sh`                                              | 시험용 자체 서명 인증서                                                                 |
| `templates/get.ps1` · `get.sh`                                        | 한 줄 설치 스크립트 원본(make-mirror가 미러 주소를 넣어 복사)                           |
| `console/`                                                            | 운영 콘솔(웹 화면): 정책 요약·통계·파일 목록, 관리자용 정책·config.json 만들기와 게시   |
| `windows\start-console.cmd` · `add-console-user.cmd`                  | 콘솔 띄우기, 관리자 계정(자동 실행: `install-autostart.cmd -Console`)                   |
| `linux/start-console.sh` · `add-console-user.sh`                      | 콘솔 띄우기, 관리자 계정(서비스: `install-service.sh --console`)                        |
| `examples/`                                                           | 콘솔의 정책·config.json 시작점(흑곰의 예시 파일)                                        |

## 가장 빠른 시작 (Windows, http, 시험용)

1. 흑곰을 설치합니다(서버가 흑곰의 node.exe를 씁니다). 또는 Node.js 22 이상을 설치합니다.
2. 이 키트를 `C:\BlackbearServer\kit`에 풉니다.
3. `windows\settings.ps1`에서 `$BB_PUBLIC_URL`을 PC가 접속할 주소로 고칩니다.
4. GitHub 릴리스의 파일(msi, zip, tar.gz, vsix, SHA256SUMS.txt)을 한 폴더에 받아 `windows\make-mirror.cmd <그 폴더>`.
5. `windows\start-server.cmd`로 띄우고, 다른 창에서 `windows\check-server.cmd`.

운영(https, 자동 시작, IIS·nginx)은 SERVER_OPERATIONS.md를 따르세요.
