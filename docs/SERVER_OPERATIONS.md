# 운영 서버 가이드: 내부 미러와 정책 서버

흑곰을 회사에 퍼뜨리고 관리하는 데 쓰는 서버 두 가지를 실제로 띄우고 운영하는 방법입니다. 정책의 내용과 서명은 [관리자 매뉴얼](ADMIN_GUIDE.md)에, PC 쪽 설치는 [배포 가이드](DEPLOYMENT_GUIDE.md)에 있습니다.

| 서버          | PC가 받아 가는 것                                 | 관련 설정·문서                                     |
| ------------- | ------------------------------------------------- | -------------------------------------------------- |
| **미러 서버** | 흑곰 설치 파일, 한 줄 설치 스크립트, 새 버전 정보 | 관리자 매뉴얼 7장, 관리자 정책 `updates`(ADR 0015) |
| **정책 서버** | 서명된 관리자 정책(`policy.json`)                 | 관리자 매뉴얼 6.3, `policy-signing.json`(ADR 0016) |

둘 다 **읽기 전용 정적 파일**입니다. 서버 프로그램이 따로 필요 없고, 한 웹 서버의 한 폴더에서 함께 운영하는 것을 기본으로 합니다.

---

## 1. 무엇을 준비하나

### 1.1 서버가 지켜야 할 것

흑곰과 설치 스크립트는 다음을 전제로 합니다. 키트의 스크립트와 설정(흑곰 자체 서버, IIS `web.config`, nginx 설정)은 모두 이것을 맞춥니다.

| 항목           | 내용                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| 요청           | `GET`, `HEAD`만. 쓰기·업로드는 받지 않음                                                                  |
| 리디렉션       | **하지 않음**. 흑곰은 정책 서버와 업데이트 미러에서 리디렉션을 따르지 않습니다(다른 곳으로 끌려가지 않게) |
| 폴더 목록      | 보이지 않음                                                                                               |
| 정책 파일 크기 | 1MB 이하(흑곰이 받지 않음)                                                                                |
| 캐시           | `latest.txt`, `SHA256SUMS.txt`, `release.json`, `get.ps1`, `get.sh`, `policy.json`은 `no-cache`           |
| 비밀 파일      | 개인 키(`*.pem`, `*.key`, `*.pfx`, `*.p12`)와 설정 파일은 내주지 않음. **애초에 이 폴더에 두지 않음**     |
| 전송           | 운영은 **https**. http는 시험용                                                                           |

서명이 있어서 파일 내용이 중간에 바뀌면 PC가 거부하지만(정책 서명, 서명된 릴리스 목록), **누가 어떤 정책·버전을 받는지 숨기고, 오래된 응답을 끼워 넣는 것을 막으려면** https가 필요합니다.

### 1.2 구성 고르기

| 상황                                 | 권장                                                                                   | 장       |
| ------------------------------------ | -------------------------------------------------------------------------------------- | -------- |
| 먼저 시험해 보기                     | 흑곰 자체 서버(`start-server`), http                                                   | 3, 5.1   |
| Windows 서버, IIS가 이미 있거나 표준 | **IIS + https**                                                                        | 4.4      |
| Windows 서버, IIS 없이               | 흑곰 자체 서버 + https + 부팅 시 자동 실행                                             | 4.2, 4.3 |
| Linux 서버, 웹 서버 표준이 nginx     | **nginx + https**                                                                      | 5.4      |
| Linux 서버, 웹 서버 없이             | 흑곰 자체 서버(node 또는 python) + https + systemd                                     | 5.2, 5.3 |
| 이미 내부 웹·파일 서버가 있음        | 그 서버의 한 폴더에 `mirror`, `policy`를 올리고 1.1의 규칙만 맞춤(7장의 점검으로 확인) | 7        |

어느 구성이든 **운영 콘솔**(6.4)을 옆에 띄우면 정책 요약·통계·파일 목록을 웹에서 보고, 정책과 config.json을 웹 양식으로 만들 수 있습니다.

흑곰 자체 서버(`serve.mjs`, `serve.py`)는 의존성 없는 작은 정적 서버입니다. 흑곰과 함께 설치되는 Node.js로 돌아가므로 서버에 따로 설치할 것이 없습니다. 접속이 많거나 회사 표준 웹 서버가 있으면 IIS·nginx를 쓰세요.

### 1.3 폴더와 주소

```text
C:\BlackbearServer\            (Linux: /srv/blackbear, /opt/blackbear-server)
  kit\                          운영 서버 키트 (이 문서와 스크립트)
  www\                          서버가 내주는 폴더 = BB_ROOT
    mirror\                     설치 파일, SHA256SUMS.txt, latest.txt, get.ps1, get.sh, release.json
    policy\                     policy.json (서명된 정책)
  certs\                        인증서 (www 밖에 둠)
  logs\                         접속 기록
```

PC가 쓰는 주소(`BB_PUBLIC_URL`이 `https://files.corp.local/blackbear`일 때):

| 용도                               | 주소                                                                |
| ---------------------------------- | ------------------------------------------------------------------- |
| 한 줄 설치(Windows)                | `irm https://files.corp.local/blackbear/mirror/get.ps1 \| iex`      |
| 한 줄 설치(Linux)                  | `curl -fsSL https://files.corp.local/blackbear/mirror/get.sh \| sh` |
| 관리자 정책 `updates.source`       | `https://files.corp.local/blackbear/mirror`                         |
| `policy-signing.json` `remote.url` | `https://files.corp.local/blackbear/policy/policy.json`             |

---

## 2. 운영 서버 키트

GitHub 릴리스의 **`Blackbear-<버전>-server-kit.zip`**(Windows) 또는 **`.tar.gz`**(Linux, 실행 권한 유지)를 받아 풉니다. 저장소에서는 `tools/server/`입니다.

| 파일                                   | 하는 일                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `serve.mjs` / `serve.py`               | 흑곰 자체 정적 서버(Node.js / Python 3.8+), 1.1의 규칙을 지킴                 |
| `make-mirror.mjs`                      | 릴리스 파일로 미러 폴더 채우기. 모든 파일을 `SHA256SUMS.txt`와 대조한 뒤 복사 |
| `publish-policy.mjs`                   | 서명된 정책 올리기. 평문 정책, 만료된 정책, 낮은 버전은 거부. 한 번에 교체    |
| `check-server.mjs`                     | 운영 중인 서버를 흑곰과 같은 방식으로 점검                                    |
| `windows\*.cmd` (설정: `settings.ps1`) | 실행, 자동 시작, IIS 설정, 미러·정책·점검, 시험용 인증서                      |
| `linux/*.sh` (설정: `settings.sh`)     | 실행, systemd, nginx 설정, 미러·정책·점검, 시험용 인증서                      |

**설정 파일 하나만 고칩니다.** Windows는 `windows\settings.ps1`, Linux는 `linux/settings.sh`입니다. 다른 스크립트는 모두 그 값을 읽습니다.

| 설정                              | 뜻                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| `BB_ROOT`                         | 서버가 내줄 폴더(`mirror`, `policy`가 이 아래)                                         |
| `BB_PUBLIC_URL`                   | **PC가 접속할 주소**(끝에 `/` 없이). 미러의 설치 스크립트에 들어감                     |
| `BB_HOST`, `BB_PORT`, `BB_PREFIX` | 흑곰 자체 서버가 받을 주소·포트·경로. `BB_PREFIX`는 `BB_PUBLIC_URL`의 경로와 같아야 함 |
| `BB_LOG`                          | 접속 기록 파일                                                                         |
| `BB_CERT`·`BB_KEY` 또는 `BB_PFX`  | HTTPS 인증서(비우면 http)                                                              |
| `BB_NODE`                         | Node.js 경로(비우면 PATH의 node, 그다음 흑곰과 함께 설치된 node)                       |

Node.js: 흑곰을 서버에 설치하면 함께 들어 있습니다(Windows `node\node.exe`, Linux `node/node`). 흑곰을 설치하지 않는다면 Node.js 22 이상을 설치하거나, Linux에서는 `BB_RUNTIME=python`으로 python3을 씁니다. `make-mirror`, `publish-policy`, `check-server`는 Node.js가 필요합니다.

---

## 3. 10분 만에 시험하기 (Windows, http)

1. 서버 PC에 흑곰을 설치합니다(서버가 흑곰의 node.exe를 씀).
2. 키트를 `C:\BlackbearServer\kit`에 풉니다.
3. `kit\windows\settings.ps1`을 메모장으로 열어 `$BB_PUBLIC_URL`을 `http://<서버 이름>:8080/blackbear`로 고칩니다.
4. GitHub 릴리스에서 `Blackbear-<버전>-x64.msi`, `-win-x64.zip`, `-linux-x64.tar.gz`, `Blackbear-vscode-<버전>-win32-x64.vsix`·`-linux-x64.vsix`, `SHA256SUMS.txt`를 한 폴더(예: `C:\BlackbearServer\release`)에 받습니다.
5. 명령 프롬프트에서:

   ```bat
   cd C:\BlackbearServer\kit\windows
   make-mirror.cmd C:\BlackbearServer\release
   start-server.cmd
   ```

6. 다른 창에서 `check-server.cmd -Hash`로 확인하고, 다른 PC에서 `irm http://<서버 이름>:8080/blackbear/mirror/get.ps1 | iex`로 설치해 봅니다(방화벽이 8080을 막으면 4.3의 `-OpenFirewall`).

정책 서버까지 시험하려면 4장의 정책 올리기와 6장을 이어서 합니다.

---

## 4. Windows 서버

### 4.1 흑곰 자체 서버 (http)

`start-server.cmd`가 `settings.ps1`의 값으로 `serve.mjs`를 이 창에서 띄웁니다. 창을 닫거나 Ctrl+C로 끝납니다. 접속 기록은 창과 `BB_LOG`에 남습니다(시각, 주소, 요청, 상태, 크기. 쿼리 문자열은 남기지 않음).

### 4.2 HTTPS

> 처음이라면 [https 설정 가이드](HTTPS_SETUP.md)를 순서대로 따라 하세요.

인증서는 **사설 CA가 서버 이름으로 발급한 것**을 씁니다(8장). 두 가지 형식을 받습니다.

- **PFX**(Windows에서 흔함): `settings.ps1`에 `$BB_PFX = 'C:\BlackbearServer\certs\server.pfx'`. 암호는 파일에 적지 않고 **시스템 환경 변수** `BB_PFX_PASSWORD`(`$BB_PFX_PASSWORD_ENV`로 이름 변경 가능)에 둡니다.

  ```bat
  setx /M BB_PFX_PASSWORD "<PFX 암호>"
  ```

  시스템 환경 변수는 그 서버의 사용자 누구나 읽을 수 있습니다. 서버에 일반 사용자가 로그인한다면 PEM 방식이나 IIS를 쓰세요.

- **PEM**: `$BB_CERT`(인증서와 중간 CA 체인)와 `$BB_KEY`(개인 키, 암호 없음). 키 파일은 관리자·서비스 계정만 읽게 합니다.

  ```bat
  icacls C:\BlackbearServer\certs\server.key /inheritance:r /grant Administrators:F SYSTEM:F "NT AUTHORITY\LOCAL SERVICE":R
  ```

포트는 `$BB_PORT = 443`(다른 프로그램이 443을 쓰지 않을 때)으로 두고, `$BB_PUBLIC_URL`도 `https://...`로 바꿉니다. 시험만 할 때는 `new-test-cert.cmd`(관리자)로 자체 서명 인증서를 만들 수 있습니다. 8.2의 한계를 먼저 읽으세요.

### 4.3 부팅 시 자동 실행

관리자 명령 프롬프트에서:

```bat
install-autostart.cmd -OpenFirewall
```

- 예약 작업 `Blackbear server`가 부팅할 때 `serve.mjs`를 띄우고, 죽으면 1분 뒤 다시 띄웁니다.
- 실행 계정은 권한이 낮은 **`NT AUTHORITY\LOCAL SERVICE`**입니다(`-User`로 바꿀 수 있음). 이 계정에 `BB_ROOT`·키트 읽기, 로그 폴더 쓰기, 인증서 읽기 권한을 줍니다.
- `-OpenFirewall`은 Windows 방화벽에 `BB_PORT` 받기 규칙을 더합니다.
- 상태: `작업 스케줄러` 또는 `Get-ScheduledTask "Blackbear server"`. 멈추기·지우기: `uninstall-autostart.cmd`.

`settings.ps1`을 바꾼 뒤에는 `install-autostart.cmd`를 다시 실행해야 새 값이 예약 작업에 들어갑니다.

### 4.4 IIS (권장)

IIS는 인증서를 Windows 인증서 저장소에서 쓰므로 키 파일이나 암호를 따로 다루지 않아도 됩니다.

1. 인증서를 **로컬 컴퓨터\개인** 저장소에 가져옵니다(사설 CA가 준 PFX를 두 번 눌러 "로컬 컴퓨터"로 가져오기, 또는 `certlm.msc`). 지문(Thumbprint)을 적어 둡니다.
2. 관리자 명령 프롬프트에서:

   ```bat
   setup-iis.cmd -CertThumbprint <지문> -HostName files.corp.local -RequireHttps
   ```

   | 하는 일       | 내용                                                                                                                                                                                      |
   | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | IIS 기능      | 웹 서버, 정적 콘텐츠, 요청 필터링, 로그, 관리 도구를 켭니다(Windows Server는 `Install-WindowsFeature`, Windows 10/11은 `Enable-WindowsOptionalFeature`). 이미 켜져 있으면 `-SkipFeatures` |
   | 가상 디렉터리 | `Default Web Site`(`-Site`로 변경) 아래 `/blackbear`(`-App`)를 `BB_ROOT`로. `IIS_IUSRS`에 읽기 권한                                                                                       |
   | `web.config`  | `BB_ROOT`에 둡니다: 목록 끔, GET/HEAD만, 키 파일·`web.config` 거부, MIME 형식(`.ps1`·`.sh`·`.gz`·`.vsix`·`.msi` 등), 바뀌는 파일 `no-cache`                                               |
   | HTTPS         | `-CertThumbprint`로 https 바인딩을 만들고 인증서를 붙입니다. `-HostName`을 주면 SNI로 같은 서버의 다른 사이트와 함께 씁니다                                                               |
   | http 막기     | `-RequireHttps`는 `/blackbear`만 https로 받게 합니다(사이트의 다른 내용은 그대로)                                                                                                         |

3. 마지막에 나오는 주소로 `settings.ps1`의 `$BB_PUBLIC_URL`을 바꾸고 `make-mirror.cmd`, `check-server.cmd`를 실행합니다.

IIS를 쓸 때는 `start-server.cmd`와 `install-autostart.cmd`를 쓰지 않습니다. 미러·정책 폴더 관리(`make-mirror`, `publish-policy`)와 점검은 같습니다.

IIS 관리자에서 직접 만들 때 맞출 것: 가상 디렉터리의 실제 경로 = `BB_ROOT`, 디렉터리 검색 사용 안 함, 키트의 `web.config`를 `BB_ROOT`에 복사, https 바인딩. IIS가 모르는 확장자는 404.3으로 거부하므로 `web.config`의 MIME 형식이 꼭 필요합니다.

---

## 5. Linux 서버

키트를 `/opt/blackbear-server`에, 데이터는 `/srv/blackbear/www`에 두는 것을 기준으로 합니다(`linux/settings.sh`의 기본값). 스크립트는 `sh ./스크립트.sh`로도 실행됩니다.

### 5.1 흑곰 자체 서버 (node 또는 python)

```sh
cd /opt/blackbear-server/linux
vi settings.sh                     # BB_PUBLIC_URL 등
./make-mirror.sh ~/release         # 릴리스 파일 폴더
./start-server.sh                  # 이 터미널에서 실행, Ctrl+C로 끝
```

`BB_RUNTIME`이 비어 있으면 Node.js(흑곰과 함께 설치된 것 포함)를 먼저 찾고, 없으면 python3을 씁니다. 두 서버는 같은 규칙으로 동작합니다.

### 5.2 HTTPS

> 처음이라면 [https 설정 가이드](HTTPS_SETUP.md)를 순서대로 따라 하세요.

`settings.sh`에 PEM 파일을 적습니다. 인증서 파일에는 중간 CA까지 이어 붙입니다.

```sh
BB_CERT=/etc/blackbear-server/server.crt
BB_KEY=/etc/blackbear-server/server.key     # chmod 640, 그룹은 서비스 계정
BB_PORT=443
BB_PUBLIC_URL=https://files.corp.local/blackbear
```

PFX를 받았다면 PEM으로 바꿉니다: `openssl pkcs12 -in server.pfx -nokeys -out server.crt`, `openssl pkcs12 -in server.pfx -nocerts -nodes -out server.key`.

### 5.3 systemd 서비스

```sh
sudo ./install-service.sh --dry-run    # 만들 unit 파일 확인(아무것도 바꾸지 않음)
sudo ./install-service.sh
```

- 로그인할 수 없는 시스템 계정 `blackbear`(`BB_USER`)를 만들어 그 계정으로 실행합니다.
- 내줄 폴더는 읽기 전용(`ReadOnlyPaths`), 시스템 전체도 읽기 전용(`ProtectSystem=strict`), 쓰기는 로그 폴더만 허용합니다.
- 443·80처럼 1024 미만 포트는 그 권한(`CAP_NET_BIND_SERVICE`)만 줍니다. root로 돌지 않습니다.
- 죽으면 5초 뒤 다시 띄웁니다. 상태 `systemctl status blackbear-server`, 기록 `journalctl -u blackbear-server`.
- 지우기: `sudo ./uninstall-service.sh`. `settings.sh`를 바꾼 뒤에는 `install-service.sh`를 다시 실행합니다.

### 5.4 nginx (권장)

```sh
sudo ./setup-nginx.sh --server-name files.corp.local \
  --cert /etc/ssl/blackbear/server.crt --key /etc/ssl/blackbear/server.key [--install]
```

- `/etc/nginx/conf.d/blackbear.conf`를 쓰고 `nginx -t`로 검사한 뒤 다시 읽힙니다. 검사에 실패하면 이전 상태로 두고 실패한 설정을 `.failed`로 남깁니다.
- `BB_ROOT`를 `BB_PREFIX`(기본 `/blackbear`)로 내주고, 1.1의 규칙(목록 없음, GET/HEAD만, 키 파일·숨김 파일 거부, MIME 형식, 바뀌는 파일 `no-cache`)을 넣습니다.
- 인증서를 주면 https로 내주고, http 접속은 https로 보냅니다. 브라우저·한 줄 설치에는 편하지만 흑곰은 리디렉션을 따르지 않으므로 **흑곰에는 https 주소를 줍니다**.
- nginx 계정이 읽을 수 있게 `BB_ROOT`에 읽기 권한을 주고, SELinux가 켜져 있으면 `httpd_sys_content_t` 형식을 붙입니다.
- `--install`은 nginx가 없을 때 apt 또는 dnf로 설치합니다.

직접 설정하려면 키트의 `linux/nginx-blackbear.conf` 예시를 쓰세요. **`location ^~` 를 쓰면 키 파일을 막는 정규식 규칙이 건너뛰어지니** 예시처럼 일반 접두어 location을 씁니다. Apache 등 다른 서버도 1.1의 규칙만 맞추면 됩니다(7장으로 확인).

nginx를 쓸 때는 `start-server.sh`, `install-service.sh`를 쓰지 않습니다.

---

## 6. 운영

### 6.1 미러: 새 버전 배포

1. GitHub 릴리스(또는 개발 PC의 `dist/release`)의 파일을 한 폴더에 받습니다: `Blackbear-<버전>-x64.msi`, `-win-x64.zip`, `-linux-x64.tar.gz`, `Blackbear-vscode-<버전>-win32-x64.vsix`·`-linux-x64.vsix`, `SHA256SUMS.txt`.
2. `make-mirror.cmd <폴더>` (Linux `./make-mirror.sh <폴더>`). 버전을 고르려면 두 번째 인자로 `0.8.4`처럼 줍니다.
   - 모든 파일을 `SHA256SUMS.txt`와 대조하고, 하나라도 다르면 아무것도 바꾸지 않습니다.
   - 새 버전 파일을 더하고(예전 버전은 남음), 체크섬을 합치고, `latest.txt`를 새 버전으로, `get.ps1`·`get.sh`에 `BB_PUBLIC_URL/mirror`와 정책 서버 주소 `BB_PUBLIC_URL/policy`를 넣습니다(6.3).
3. **흑곰 자동 업데이트**: 새 버전을 넣었으면 서명된 릴리스 목록(`release.json`)도 새로 만들어야 합니다. 없거나 예전 버전이면 PC는 새 버전을 알리기만 하고 설치하지 않습니다.
   - 키가 관리 PC에만 있으면(권장): 관리 PC에서 `prepare-policy`를 실행하고, 서버에서 `publish-policy`를 실행합니다. `release.json`이 미러 폴더에 놓입니다.
   - 서버에 키가 있고 한 번 `prepare-policy -Publish`를 했다면: 이 단계의 `make-mirror`가 자동으로 서명합니다.
   - `make-mirror` 출력의 마지막 줄이 어느 쪽인지 알려 줍니다("서명했습니다" 또는 "release.json이 없습니다/예전 버전입니다").
   - 파일 세 개(`latest.txt`·`SHA256SUMS.txt`·`release.json`)와 순서는 [텔레메트리·업데이트 설정 가이드 2.1](TELEMETRY_AND_UPDATES.md#21-파일-세-개와-순서-꼭-이-순서로)에 있습니다.

4. `check-server.cmd -Hash`로 확인합니다.
5. 되돌리기: `latest.txt`를 이전 버전으로 고치면 새로 설치하는 PC는 이전 버전을 받습니다(이미 설치한 PC는 다시 설치해야 되돌아감). 서명된 릴리스 목록을 쓰면 이전 버전으로 다시 서명해 올립니다.

권장 순서는 시험 PC 몇 대 → 일부 부서 → 전체입니다(관리자 매뉴얼 7장).

### 6.2 정책 서버: 정책 바꾸기

처음 한 번: PC에 배포하는 `policy-signing.json`에 정책 서버 주소를 넣습니다(관리자 매뉴얼 6.3).

```json
"remote": { "url": "https://files.corp.local/blackbear/policy/policy.json", "refreshMinutes": 60 }
```

정책을 바꿀 때마다(처음부터의 전체 순서는 [정책 배포 가이드](POLICY_DEPLOYMENT.md)):

1. 관리 PC에서 버전을 올려 서명합니다. `prepare-policy.cmd <policy.json> <키 폴더>`가 검사·버전·서명·공개 키 파일(정책 서버 주소 포함)을 한 번에 만들고, 정책 서버와 같은 PC면 `-Publish`로 바로 올립니다. 손으로 하려면 `blackbear policy sign policy.json ./keys/corp-2026.private.pem corp-2026 <버전> <만료일>`.
2. 서명된 파일을 서버로 옮겨 올립니다.

   ```bat
   publish-policy.cmd policy.signed.json C:\path\policy-signing.json
   ```

   - 평문 정책, 만료된 정책은 거부합니다. 만료가 14일 안이면 경고합니다.
   - 공개 키 파일을 주면 서명을 확인하고, 그 파일도 `policy/policy-signing.json`으로 올립니다(**권장**, 한 줄 설치가 정책을 함께 설치하려면 필요, 6.3). 공개 키라 내줘도 됩니다. 개인 키는 필요 없고, 서버에 두지 마세요.
   - 지금 올라가 있는 것보다 **낮은 버전은 거부**합니다(PC가 롤백으로 거부하므로). 같은 버전은 `-Force`(Linux `--force`)로만 다시 올립니다.
   - 새 파일을 옆에 쓴 뒤 한 번에 바꿔치우므로, PC가 반쯤 쓴 파일을 받지 않습니다. 이전 파일은 `policy.json.previous`로 남고 서버는 이것을 내주지 않습니다.

3. 한 PC에서 `blackbear policy pull`(바로 받기)과 `blackbear doctor`로 "정책 서버 사본", 서명, 버전을 확인합니다. 다른 PC는 다음 시작 때(`refreshMinutes`가 지났으면) 받습니다.

정책 폴더의 `policy.json`(MSI·배포 도구로 둔 것)도 같은 버전으로 함께 갱신해 두면 서버가 오래 멈춰도 그 파일로 이어 갑니다. **만료 전에 다시 서명해 올리는 일정**(예: 만료 한 달 전)을 정해 두세요.

### 6.3 한 줄 설치로 정책까지 설치

키트의 `make-mirror`로 만든 미러의 `get.ps1`·`get.sh`는 프로그램을 설치하면서 정책 서버(`BB_PUBLIC_URL/policy`)의 `policy.json`과 `policy-signing.json`도 받아 설치합니다. 사용자는 주소나 정책 파일을 따로 다루지 않습니다.

| 단계      | 내용                                                                                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 받기      | 리디렉션은 따르지 않습니다. 두 파일 중 하나라도 없으면 정책 없이 프로그램만 설치합니다                                                                                                                                                                  |
| 확인      | `policy.json`이 서명된 정책인지, `policy-signing.json`에 공개 키가 있는지 봅니다. 아니면 설치하지 않습니다. 서명 자체는 흑곰이 시작할 때마다 확인합니다                                                                                                 |
| 설치      | 패키지의 `install-policy`로 관리형 폴더(Windows `C:\ProgramData\Blackbear`, Linux `/etc/blackbear`)에 둡니다. 정책은 그 PC의 모든 사용자에게 적용되므로 **관리자 권한이 필요**합니다. Windows는 승인 창(UAC)을 띄우고, Linux는 `sudo`로 암호를 묻습니다 |
| 이미 있음 | 정책이 이미 있는 PC는 그대로 둡니다. 새 정책은 흑곰이 정책 서버에서 받습니다(`remote.url`)                                                                                                                                                              |

- 사용자가 관리자가 아니어서 승인하지 못하면 프로그램만 설치되고, 관리자가 나중에 정책만 설치하는 명령이 화면에 나옵니다.

  ```powershell
  # Windows, 관리자 PowerShell
  $env:BLACKBEAR_POLICY_ONLY='1'; irm https://files.corp.local/blackbear/mirror/get.ps1 | iex
  ```

  ```sh
  # Linux
  curl -fsSL https://files.corp.local/blackbear/mirror/get.sh | sudo env BLACKBEAR_POLICY_ONLY=1 sh
  ```

- 정책 없이 프로그램만: `BLACKBEAR_NO_POLICY=1`. 다른 정책 서버: `BLACKBEAR_POLICY_BASE=<폴더 주소>`.
- 처음 설치하는 PC는 정책 서버가 내주는 공개 키를 그대로 믿습니다. 프로그램 파일을 같은 서버에서 받는 것과 같은 신뢰이므로, 미러와 정책 서버는 **https**로 운영하고 쓰기 권한을 관리자로 제한하세요. 한 번 설치된 뒤에는 그 공개 키로 서명된 정책만 받습니다.
- 공개 키 파일에 `remote.url`이 있어야 설치된 PC가 이후 정책 서버에서 새 정책을 받습니다(`publish-policy`가 없으면 알려 줌).
- `check-server`의 미러 점검이 한 줄 설치가 정책을 받을 수 있는지(`policy.json`, `policy-signing.json`)도 봅니다.
- 개발 PC의 `npm run mirror`는 `--policy-url <정책 서버 폴더 주소>`를 줄 때만 정책을 설치합니다.

### 6.4 운영 콘솔 (웹 화면)

미러·정책 서버 옆에서 도는 웹 화면입니다. 정적 서버(IIS, nginx, 흑곰 자체 서버)와 **따로** 자기 포트(기본 8090)에서 돌고, 정적 서버는 그대로 읽기 전용으로 둡니다.

| 화면               | 누가            | 보이는 것                                                                                                                                                                                                          |
| ------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 공개 화면 `/`      | 접속하는 누구나 | 한 줄 설치 명령, 지금 배포 중인 정책 요약(버전·만료·LLM 서버·모델·모드·도구·명령 실행 등), 사용 통계, 미러 파일 목록(크기·체크섬)                                                                                  |
| 관리 화면 `/admin` | 로그인한 관리자 | **정책 만들기**(양식 + JSON, 예시나 지금 정책에서 시작, 흑곰으로 검사, 서명해서 올리기), **config.json 만들기**(서버 연결·시작 모드 등, 검사, 내려받기), 회사 스킬, **사용 현황**(PC가 보낸 텔레메트리), 활동 기록 |

공개 화면의 정책은 PC가 받아 가는 `policy.json`과 같은 내용이라 새로 드러나는 것은 없습니다. 통계에는 횟수만 나오고 PC 주소는 나오지 않습니다.

<details>
<summary>화면 보기 (시험 서버에서 찍은 것, 주소는 예시)</summary>

공개 화면: 요약 카드, 설치 명령, 지금 배포 중인 정책, 사용 통계, 미러 파일

![운영 콘솔 공개 화면](images/console/public.png)

관리 화면 · 정책 만들기: 왼쪽 양식, 오른쪽 서명·올리기와 JSON

![운영 콘솔 정책 만들기](images/console/admin-policy.png)

개인 키 파일로 브라우저에서 서명해 올린 결과

![운영 콘솔 정책 올리기 결과](images/console/admin-publish.png)

관리 화면 · config.json 만들기: 서버 연결, 진행·보관 설정, 검사 결과와 JSON

![운영 콘솔 config.json 만들기](images/console/admin-config.png)

관리 화면 · 회사 스킬: 정책 서버의 `skills.zip`에 스킬 만들기·고치기·지우기([스킬 설정 가이드](SKILLS.md))

![운영 콘솔 회사 스킬](images/console/admin-skills.png)

관리 화면 · 사용 현황: PC가 콘솔로 보낸 텔레메트리의 날짜별·모델별·도구별 집계(시험 자료)

![운영 콘솔 사용 현황](images/console/admin-usage.png)

관리 화면 · 정책 만들기의 MCP 서버 칸: HTTP 서버나 이 PC의 프로그램(stdio, 파일 해시)([MCP 가이드](MCP.md))

![운영 콘솔 MCP 서버](images/console/admin-mcp.png)

</details>

**띄우기**

```bat
:: Windows
add-console-user.cmd admin          :: 관리자 계정 만들기(암호 12자 이상, 두 번)
start-console.cmd                   :: 이 창에서 실행
install-autostart.cmd -Console -OpenFirewall   :: 부팅 시 자동 실행(관리자)
```

```sh
# Linux
sudo ./add-console-user.sh admin
./start-console.sh
sudo ./install-service.sh --console      # systemd(blackbear-console)
```

설정은 `settings.ps1`·`settings.sh`의 `BB_CONSOLE_*`입니다.

| 설정                                 | 뜻                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BB_CONSOLE_PORT`, `BB_CONSOLE_HOST` | 콘솔 포트(기본 8090)와 받을 주소                                                                                                                                                                                                                                                                                                                     |
| `BB_CONSOLE_DATA`                    | 관리자 계정(`users.json`)과 활동 기록(`audit.log`). **`BB_ROOT` 밖**이어야 합니다(안이면 콘솔이 시작하지 않음)                                                                                                                                                                                                                                       |
| `BB_CONSOLE_LOGS`                    | 통계에 쓸 접속 기록. 파일이나 폴더(폴더면 최근 `*.log`). 비우면 `BB_LOG`. 흑곰 자체 서버·nginx(combined)·IIS(W3C) 형식을 읽습니다. 예: IIS `C:\inetpub\logs\LogFiles\W3SVC1`, nginx `/var/log/nginx/access.log`                                                                                                                                      |
| `BB_CONSOLE_AUTO_CERT`               | 기본 켜짐. 인증서(`BB_PFX`, `BB_CERT`·`BB_KEY`)를 정하지 않았으면 처음 시작할 때 자체 서명 인증서를 `<BB_CONSOLE_DATA>/https`에 만들어 **https로** 띄웁니다(Windows는 관리자 권한 없이, Linux는 openssl). 브라우저가 처음 한 번 경고하면 "고급 → 계속"을 누르거나, 같은 폴더의 `console.cer`(Linux `console.crt`)을 관리자 PC의 신뢰 목록에 넣으세요 |
| `BB_CONSOLE_ALLOW_HTTP`              | 기본 꺼짐. 켜면 http에서도 다른 PC의 관리자 로그인을 허용합니다(암호가 암호화되지 않고 지나가므로 시험망에서만)                                                                                                                                                                                                                                      |
| `BB_BLACKBEAR`                       | 정책·config.json 검사에 쓸 `blackbear.mjs`. 비우면 찾아 씀(서버에 흑곰이 설치돼 있으면 됨). 없으면 검사 없이 동작하고 화면에 알림                                                                                                                                                                                                                    |
| 인증서                               | 서버와 같은 `BB_CERT`·`BB_KEY` 또는 `BB_PFX`                                                                                                                                                                                                                                                                                                         |

**정책 올리기(관리 화면)**

1. "시작점"에서 지금 배포 중인 정책이나 예시를 고르고, 양식이나 오른쪽 JSON에서 고칩니다. 양식에 없는 항목(업데이트, 텔레메트리 등)은 JSON에서 고칩니다.
2. "검사"로 흑곰의 `policy check` 결과를 봅니다.
3. 정책 버전(자동으로 지금 + 1)과 만료일을 확인하고, **개인 키 파일**(`<키 ID>.private.pem`)을 고른 뒤 "서명하고 정책 서버에 올리기".
   - 서명은 **브라우저 안에서** 합니다(Web Crypto Ed25519). 개인 키는 서버로 가지 않습니다. Chrome·Edge 137 이상, Firefox 129 이상, Safari 17 이상이 필요합니다.
   - 콘솔은 **정책 서버에 이미 있는 공개 키로 확인되는 정책만** 올립니다. 공개 키 파일은 바꾸지 않습니다(키를 바꾸려면 서버에서 `publish-policy`, [정책 배포 가이드 10장](POLICY_DEPLOYMENT.md#10-키-바꾸기-키가-유출되었을-때)). 정책 서버에 공개 키가 아직 없을 때만 키 폴더의 `policy-signing.json`을 함께 고르면, 정책 서버 주소(`remote.url`)를 넣어 함께 올립니다.
   - "서명해서 배포 파일 내려받기"는 MSI `POLICYDIR`·`install-policy`용 두 파일을 내려받습니다.
4. 공개 화면에서 버전이 바뀌었는지 확인합니다.

**사용 현황(텔레메트리 수집, [ADR 0036](ADR/0036-console-otlp.md))**: 콘솔은 PC가 보내는 OpenTelemetry(OTLP/HTTP JSON)를 `/v1/traces`·`/v1/logs`·`/v1/metrics`로 받아, 관리 화면 "사용 현황"에 요청·토큰·시간·모델·도구·버전을 날짜별로 모읍니다. 따로 수집기를 두지 않아도 됩니다.

1. 정책 `telemetry.otlp.endpoint`에 콘솔 주소를 넣고 배포합니다. 예: `"endpoint": "https://files.corp.local:8090"`([텔레메트리 가이드 3장](TELEMETRY_AND_UPDATES.md#3-텔레메트리-opentelemetry)). PC는 1분마다 보냅니다.
2. (권장) 토큰: 서버에 환경 변수(예: `BB_OTLP_TOKEN`)를 두고 `BB_CONSOLE_OTLP_TOKEN_ENV = 'BB_OTLP_TOKEN'`. PC에는 정책 `"headersEnv": { "Authorization": "BLACKBEAR_OTEL_TOKEN" }`과 환경 변수 `BLACKBEAR_OTEL_TOKEN=Bearer <같은 토큰>`.
3. 자체 서명 인증서(`BB_CONSOLE_AUTO_CERT`)로 띄웠다면 PC가 그 인증서를 믿어야 https로 보낼 수 있습니다(`console.cer`을 PC 신뢰 목록에, 또는 사설 CA 인증서 사용).

| 설정                        | 뜻                                                                       |
| --------------------------- | ------------------------------------------------------------------------ |
| `BB_CONSOLE_OTLP`           | 기본 켜짐. 끄면 `/v1/...`가 404                                          |
| `BB_CONSOLE_OTLP_DAYS`      | 보관 일수(기본 90). 넘은 날은 지움                                       |
| `BB_CONSOLE_OTLP_TOKEN_ENV` | 받을 때 확인할 토큰이 든 **서버의 환경 변수 이름**. 비우면 확인하지 않음 |

남는 것은 요청·도구 호출마다 이름·개수·시간 한 줄이며(`<BB_CONSOLE_DATA>/telemetry/날짜.jsonl`), 질문·코드는 PC에서부터 오지 않습니다. PC를 구별하는 값이 없어 PC 수는 세지 않습니다.

**config.json 만들기**: 서버 연결(주소, 모델, API 키 환경 변수, 도구 호출, context)을 더하고 "처음 쓸 서버"를 고른 뒤 검사하고 내려받습니다. PC의 `%USERPROFILE%\.blackbear\config.json`(Linux `~/.blackbear/config.json`)에 두거나 배포 도구로 나눠 줍니다. 사용자 설정은 관리자 정책보다 넓힐 수 없으므로, 정책이 허용하지 않은 서버는 PC에서 거부됩니다.

**보안**

- 관리자 로그인은 **https에서** 됩니다. 인증서를 따로 정하지 않아도 `BB_CONSOLE_AUTO_CERT`(기본 켜짐)가 자체 서명 인증서를 만들어 https로 띄우므로, 다른 PC에서 바로 로그인할 수 있습니다. http로 띄우면 콘솔을 띄운 PC에서만 로그인됩니다(`BB_CONSOLE_ALLOW_HTTP`로 허용 가능, 권하지 않음).
- 계정은 scrypt 해시로만 저장하고(`users.json`, 관리자·서비스 계정만 읽기), 세션은 메모리에만 둡니다(콘솔을 다시 시작하면 모두 로그아웃). 30분 동안 쓰지 않거나 8시간이 지나면 끝납니다.
- 같은 주소나 계정으로 5번 틀리면 15분 동안 막습니다.
- 바꾸는 요청은 같은 출처에서 온 JSON만 받습니다(쿠키 SameSite=Strict, 출처 확인, 전용 헤더). 화면은 외부 스크립트를 쓰지 않습니다(CSP).
- 로그인, 로그인 실패, 정책 게시는 `audit.log`에 남습니다(암호와 정책 내용은 남기지 않음). 관리 화면의 "활동 기록"에서 봅니다.
- 콘솔은 자체 인증서로 **직접** 여세요. 리버스 프록시 뒤에 두면 로그인 제한이 프록시 주소로 계산되어 지원하지 않습니다.
- 계정 관리: `add-console-user.cmd <이름>`(암호 바꾸기도 같음), `-Remove`, `-List`(Linux `--remove`, `--list`).

---

## 7. 점검과 문제 해결

### 7.1 check-server

```bat
check-server.cmd -Hash                       :: Windows, BB_PUBLIC_URL 기준
./check-server.sh --hash https://files.corp.local/blackbear   # Linux, 주소 지정
```

미러는 `latest.txt`, `SHA256SUMS.txt`, `get.ps1`·`get.sh`(이 주소를 가리키는지), 최신 버전 파일(`--hash`면 받아서 체크섬 비교), `release.json`, 폴더 목록 여부를 봅니다. 정책은 리디렉션·404·크기·서명된 형식·만료를 봅니다. 서명이 PC의 공개 키와 맞는지는 PC에서 `blackbear doctor`로 확인합니다. 결과가 모두 통과면 종료 코드 0입니다(감시 도구에 연결할 수 있음).

### 7.2 자주 나오는 문제

| 증상                                                             | 원인과 해결                                                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 흑곰: "정책 서버가 다른 주소로 보내려 해서 따르지 않았습니다"    | 서버가 리디렉션함(http→https, 끝의 `/` 붙이기, 로드밸런서). `remote.url`·`updates.source`에 **최종 https 주소**를 씀      |
| 인증서 오류(`UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `SELF_SIGNED` 등) | 8장. 사설 CA 인증서가 PC의 신뢰 저장소에 있어야 함. 백신·프록시의 HTTPS 검사도 확인                                       |
| IIS 404.3                                                        | MIME 형식이 없음. 키트의 `web.config`가 `BB_ROOT`에 있는지 확인                                                           |
| IIS 403.14, nginx 403(폴더 주소)                                 | 정상. 폴더 목록을 보이지 않게 막은 것                                                                                     |
| 한 줄 설치가 "체크섬이 맞지 않습니다"                            | 미러의 파일이 바뀌었거나 덜 올라감. `make-mirror`로 다시 채우고 `check-server -Hash`                                      |
| 다른 PC에서 접속이 안 됨                                         | 방화벽(Windows `install-autostart.cmd -OpenFirewall`, Linux `ufw`·`firewall-cmd`), `BB_HOST`가 `127.0.0.1`인지            |
| Linux nginx 403(파일)                                            | nginx 계정이 못 읽음(폴더 권한, SELinux). `setup-nginx.sh`를 다시 실행하거나 `chmod o+rX`, `chcon -t httpd_sys_content_t` |
| 자동 시작이 안 됨(Windows)                                       | 작업 스케줄러에서 `Blackbear server`의 마지막 실행 결과. PFX 암호 환경 변수가 시스템 환경 변수에 있는지, 서비스 계정 권한 |
| `get.ps1`이 다른 주소를 가리킴                                   | `BB_PUBLIC_URL`을 바꾼 뒤 `make-mirror`를 다시 실행하지 않음                                                              |

---

## 8. 인증서

처음 하는 사람을 위한 단계별 안내(인증서 요청부터 IIS·nginx·콘솔 설정, PC 신뢰, 갱신까지)는 [https 설정 가이드](HTTPS_SETUP.md)에 있습니다.

### 8.1 사설 CA 인증서 (운영)

서버 이름(예: `files.corp.local`)을 SAN에 넣어 사설 CA에 발급받습니다. 도메인에 가입한 Windows PC는 보통 사설 CA를 이미 믿습니다. Linux PC는 CA 인증서를 `/usr/local/share/ca-certificates/`에 넣고 `update-ca-certificates`(RHEL 계열 `/etc/pki/ca-trust/source/anchors/` + `update-ca-trust`)를 실행합니다.

**흑곰은 0.8.4부터 운영체제의 인증서 저장소를 믿습니다.** Windows 인증서 저장소나 Linux의 시스템 CA에 있는 사설 CA를 별도 설정 없이 씁니다. 그 전에는 Node.js에 들어 있는 공개 CA 목록만 믿었습니다. 이것은 정책 서버, 업데이트 미러, https LLM 서버에 모두 적용됩니다.

- 끄기(Node.js 목록만 믿기): 환경 변수 `BLACKBEAR_SYSTEM_CA=0`
- 저장소에 넣지 않고 CA 하나만 더하기: `NODE_EXTRA_CA_CERTS=<CA 인증서 PEM 파일>`
- 한 줄 설치(`irm`, `curl`)는 원래 운영체제 저장소를 씁니다.

### 8.2 자체 서명 인증서 (시험용)

`new-test-cert.cmd`(Windows, 관리자)나 `new-test-cert.sh`(Linux)로 만들 수 있습니다. 접속하는 시험 PC마다 그 인증서를 신뢰 저장소에 넣어야 합니다.

**백신·보안 프록시가 HTTPS를 검사하는 PC에서는 자체 서명 인증서가 동작하지 않을 수 있습니다.** 이런 제품은 연결을 중간에서 풀어 자기 루트 인증서로 다시 서명하는데, 원래 인증서가 자체 서명이면 일부러 믿을 수 없는 인증서로 바꿔 줍니다(개발 PC의 Norton에서 확인). 이때는 사설 CA 인증서를 쓰거나 그 제품에서 서버 주소를 검사 예외로 둡니다. 사설 CA 인증서는 백신이 자기 루트로 다시 서명해도 그 루트가 시스템 저장소에 있으므로 흑곰 0.8.4 이상에서 동작합니다.

---

## 9. 보안 점검표

- [ ] 운영은 https, PC에 주는 주소는 리디렉션 없는 최종 주소
- [ ] 정책은 서명해서만 올림(`publish-policy`가 평문을 거부). 개인 키는 관리 PC에만, 서버에는 공개 키도 필요할 때만
- [ ] `BB_ROOT`에는 `mirror`, `policy`와 `web.config`(IIS)만. 인증서·키는 `BB_ROOT` 밖
- [ ] 서버 쓰기 권한은 관리자만. 서비스 계정(LOCAL SERVICE, blackbear, IIS_IUSRS, nginx)은 읽기만
- [ ] 자동 업데이트를 쓰면 서명된 릴리스 목록(`release.json`)과 `updates.keys`
- [ ] 정책 만료 전 재서명 일정, 인증서 만료 전 갱신 일정
- [ ] 접속 기록 보관(키트 서버 `BB_LOG`, IIS·nginx 로그)과 `check-server` 정기 실행
