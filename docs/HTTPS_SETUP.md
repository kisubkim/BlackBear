# 운영 서버 https 설정하기 (처음 하는 사람용)

흑곰의 미러·정책 서버와 운영 콘솔을 **https**로 여는 방법을 처음부터 끝까지 순서대로 적었습니다. 명령은 그대로 복사해 쓰되, `files.corp.local` 같은 예시 이름은 우리 회사 것으로 바꾸세요. 짧은 참고 설명은 [운영 서버 가이드 4·5·8장](SERVER_OPERATIONS.md)에 있습니다.

## 0. 먼저 알아 둘 것

### 0.1 https에 필요한 것

| 이름              | 뜻                                                                                | 파일 예                    |
| ----------------- | --------------------------------------------------------------------------------- | -------------------------- |
| **서버 이름**     | PC가 서버를 부르는 이름. 인증서에 이 이름이 들어 있어야 합니다                    | `files.corp.local`         |
| **인증서**        | "이 서버가 files.corp.local이 맞다"는 증명서. 누구에게 보여 줘도 됩니다           | `server.crt`, `server.cer` |
| **개인 키**       | 인증서와 짝인 비밀 열쇠. **서버 밖으로 내보내면 안 됩니다**                       | `server.key`               |
| **PFX**           | 인증서 + 개인 키를 암호로 묶은 파일(Windows에서 흔함)                             | `server.pfx`               |
| **CA(인증 기관)** | 인증서를 발급해 주는 곳. 회사에는 보통 **사설 CA**가 있습니다(IT·보안 담당 부서)  | -                          |
| **신뢰**          | PC가 그 CA를 믿어야 인증서를 받아들입니다. 회사 PC는 보통 사설 CA를 이미 믿습니다 | -                          |

### 0.2 어떤 인증서를 쓸까

| 경우            | 인증서                                | PC 쪽 할 일                                    |
| --------------- | ------------------------------------- | ---------------------------------------------- |
| **운영 (권장)** | 사설 CA가 서버 이름으로 발급한 인증서 | 보통 없음(회사 PC는 사설 CA를 이미 믿음)       |
| 시험·작은 팀    | 키트가 만드는 **자체 서명 인증서**    | 접속하는 PC마다 그 인증서를 "신뢰"에 넣어야 함 |

자체 서명 인증서는 **백신·보안 프록시가 https를 검사하는 PC에서 동작하지 않을 수 있습니다**([8.2](SERVER_OPERATIONS.md#82-자체-서명-인증서-시험용)). 운영에서는 사설 CA 인증서를 쓰세요.

### 0.3 https로 열 곳

| 무엇           | 기본 포트 | 설정                                   | 이 문서                  |
| -------------- | --------- | -------------------------------------- | ------------------------ |
| 미러·정책 서버 | 443       | IIS·nginx(권장) 또는 흑곰 자체 서버    | 2·3장(Win), 5·6장(Linux) |
| 운영 콘솔      | 8090      | 자체 서명 자동 또는 서버와 같은 인증서 | 2.6장, 6.5장             |

### 0.4 시작 전 확인

1. **서버 이름을 정하고 DNS에 등록합니다**(IT에 요청). 회사 PC에서 이름으로 찾아지는지 봅니다.

   ```bat
   nslookup files.corp.local
   ```

   서버의 IP 주소가 나오면 됩니다. 안 나오면 DNS 등록부터 합니다(IP 주소만으로는 사설 CA 인증서를 받기 어렵습니다).

2. **방화벽에서 443(서버), 8090(콘솔)을 열어야 합니다.** 서버 자체 방화벽은 아래 단계에서 엽니다. 네트워크 방화벽은 IT에 요청합니다.
3. 운영 서버 키트를 받아 두고 기본 설정을 마친 상태를 기준으로 합니다([운영 서버 가이드 3장](SERVER_OPERATIONS.md#3-10분-만에-시험하기-windows-http)).

---

## 1. Windows: 인증서 받기

**관리자** 권한 PowerShell에서 합니다(시작 메뉴 → PowerShell → 마우스 오른쪽 → "관리자로 실행").

### 1.1 사설 CA 인증서 (운영)

회사 IT가 정한 방식이 있으면 그것을 따르세요. 없으면 아래처럼 "요청 파일"을 만들어 IT에 보냅니다.

1. 작업 폴더를 만듭니다.

   ```powershell
   New-Item -ItemType Directory -Force C:\BlackbearServer\certs
   cd C:\BlackbearServer\certs
   ```

2. 요청 설정 파일 `request.inf`를 만듭니다. `files.corp.local`을 서버 이름으로 바꾸세요.

   ```powershell
   @'
   [Version]
   Signature = "$Windows NT$"

   [NewRequest]
   Subject = "CN=files.corp.local"
   KeyLength = 2048
   KeyAlgorithm = RSA
   HashAlgorithm = SHA256
   MachineKeySet = TRUE
   Exportable = TRUE
   RequestType = PKCS10
   KeyUsage = 0xa0

   [EnhancedKeyUsageExtension]
   OID = 1.3.6.1.5.5.7.3.1

   [Extensions]
   2.5.29.17 = "{text}"
   _continue_ = "dns=files.corp.local&"
   '@ | Set-Content -Encoding ascii request.inf
   ```

   - `2.5.29.17`은 "주체 대체 이름(SAN)"입니다. 요즘 브라우저와 흑곰은 이 칸의 이름을 봅니다. 다른 이름으로도 부른다면 `_continue_ = "dns=다른이름&"` 줄을 더합니다.
   - `MachineKeySet = TRUE`: 키를 "이 컴퓨터"에 둡니다(IIS·서비스가 씀). `Exportable = TRUE`: 나중에 PFX로 내보낼 수 있게 합니다.

3. 요청 파일(CSR)을 만듭니다.

   ```powershell
   certreq -new request.inf request.csr
   ```

   `request.csr`이 생깁니다. **이 파일만** IT(사설 CA 담당)에 보내고 "웹 서버 인증서(서버 인증)"로 발급을 요청합니다. 개인 키는 이 서버의 인증서 저장소에 남아 있고, 밖으로 나가지 않습니다.

   - 도메인에 가입된 서버이고 사설 CA에 바로 요청할 권한이 있으면 IT 대신 직접 할 수 있습니다: `certreq -submit -attrib "CertificateTemplate:WebServer" request.csr server.cer` (템플릿 이름은 IT에 확인).

4. 발급된 인증서 파일(`server.cer` 또는 `.crt`)을 받으면 같은 폴더에 두고 요청과 짝을 맞춥니다.

   ```powershell
   certreq -accept server.cer
   ```

5. 잘 들어갔는지, **지문(Thumbprint)**을 확인합니다. IIS 설정에 씁니다.

   ```powershell
   Get-ChildItem Cert:\LocalMachine\My | Where-Object Subject -like '*files.corp.local*' |
     Format-List Subject, NotAfter, HasPrivateKey, Thumbprint
   ```

   `HasPrivateKey : True`여야 합니다. `Thumbprint`(40자리)를 적어 둡니다.

> IT가 **PFX 파일과 암호**를 바로 준 경우: 1~4단계 대신 PFX를 두 번 눌러 "로컬 컴퓨터"를 고르고 "개인" 저장소에 가져오면 됩니다. 그다음 5단계로 지문을 확인합니다.

### 1.2 자체 서명 인증서 (시험)

키트의 `windows` 폴더에서(관리자):

```bat
new-test-cert.cmd -HostName files.corp.local
```

- 로컬 컴퓨터\개인 저장소에 인증서가 생기고, 지문이 출력됩니다.
- `C:\BlackbearServer\certs\server.pfx`(흑곰 자체 서버용, 암호는 시스템 환경 변수 `BB_PFX_PASSWORD`에 자동으로 들어감)와 `server.cer`(PC에 나눠 줄 공개 인증서)이 생깁니다.

---

## 2. Windows: 서버에 붙이기

### 2.1 어떤 방법으로 열까

| 방법                        | 좋은 점                                             | 언제                    |
| --------------------------- | --------------------------------------------------- | ----------------------- |
| **IIS (권장)**              | 인증서를 Windows가 관리, 키 파일·암호를 다루지 않음 | Windows Server라면 이것 |
| 흑곰 자체 서버(`serve.mjs`) | IIS 없이 Node.js만으로                              | IIS를 쓸 수 없을 때     |

둘 중 **하나만** 씁니다.

### 2.2 IIS로 (권장)

1. 키트의 `windows` 폴더에서 관리자 명령 프롬프트로(지문은 1.1의 5단계 값):

   ```bat
   setup-iis.cmd -CertThumbprint 0123456789ABCDEF0123456789ABCDEF01234567 -HostName files.corp.local -RequireHttps
   ```

   - IIS 기능을 켜고, `/blackbear` 가상 디렉터리를 만들고, 보안 규칙(`web.config`)을 넣고, 443 https 바인딩에 인증서를 붙입니다.
   - `-RequireHttps`: `/blackbear`는 https로만 받습니다.

2. Windows 방화벽에서 443을 엽니다(IIS가 보통 이미 열어 둠. 확인 겸):

   ```powershell
   New-NetFirewallRule -DisplayName 'Blackbear https' -Direction Inbound -Protocol TCP -LocalPort 443 -Action Allow
   ```

3. 2.5로 갑니다.

### 2.3 흑곰 자체 서버로

1. **PFX 준비**
   - 시험 인증서(1.2)라면 이미 `C:\BlackbearServer\certs\server.pfx`와 `BB_PFX_PASSWORD`가 있습니다.
   - 사설 CA 인증서(1.1)라면 저장소에서 PFX로 내보냅니다.

     ```powershell
     $pw = Read-Host 'PFX 암호' -AsSecureString
     $c = Get-ChildItem Cert:\LocalMachine\My | Where-Object Subject -like '*files.corp.local*' | Select-Object -First 1
     Export-PfxCertificate -Cert $c -FilePath C:\BlackbearServer\certs\server.pfx -Password $pw -ChainOption BuildChain
     [Environment]::SetEnvironmentVariable('BB_PFX_PASSWORD', [Net.NetworkCredential]::new('', $pw).Password, 'Machine')
     ```

     `-ChainOption BuildChain`은 중간 CA 인증서까지 함께 넣습니다(빠지면 PC가 "체인을 만들 수 없음" 오류).

2. **PFX를 관리자·서비스 계정만 읽게** 합니다.

   ```bat
   icacls C:\BlackbearServer\certs\server.pfx /inheritance:r /grant Administrators:F SYSTEM:F "NT AUTHORITY\LOCAL SERVICE":R
   ```

3. **`settings.ps1`을 고칩니다**(메모장으로 열기).

   ```powershell
   $BB_PUBLIC_URL = 'https://files.corp.local/blackbear'
   $BB_PORT = 443
   $BB_PFX = 'C:\BlackbearServer\certs\server.pfx'
   $BB_PFX_PASSWORD_ENV = 'BB_PFX_PASSWORD'
   ```

   443을 다른 프로그램(IIS 등)이 쓰고 있으면 `8443` 같은 다른 포트를 쓰고 주소에도 넣습니다: `https://files.corp.local:8443/blackbear`.

4. **자동 실행과 방화벽**을 다시 등록합니다(설정을 바꾸면 매번):

   ```bat
   install-autostart.cmd -OpenFirewall
   ```

5. 2.5로 갑니다.

### 2.4 시스템 환경 변수를 바꾼 뒤

`BB_PFX_PASSWORD`처럼 시스템 환경 변수를 새로 넣었으면, 예약 작업이 새 값을 보도록 **서버를 한 번 다시 시작**하거나 `install-autostart.cmd`를 다시 실행합니다.

### 2.5 주소를 https로 바꾼 뒤 꼭 할 것

주소가 바뀌었으므로 미러의 설치 스크립트와 정책의 서버 주소를 새로 만듭니다.

```bat
make-mirror.cmd C:\BlackbearServer\release        :: get.ps1·get.sh 안의 주소가 https로
prepare-policy.cmd C:\BlackbearAdmin\policy.json C:\BlackbearAdmin\keys -Publish   :: 정책 서버 주소(remote.url)가 https로
```

- 정책에서 https만 쓰게 하려면 정책 원본에 `"network": { "model": { "requireTls": true } }`를 넣습니다(LLM 서버·텔레메트리·MCP 주소도 https만 허용됩니다. http인 로컬 LLM 서버가 있다면 넣지 마세요).
- 이미 http 주소로 설치한 PC는 정책 서버에서 새 정책을 받으면 그 안의 https 주소를 따릅니다. 한 줄 설치를 새로 할 때는 https 주소를 씁니다: `irm https://files.corp.local/blackbear/mirror/get.ps1 | iex`.

### 2.6 운영 콘솔 https

콘솔은 **기본으로 https**입니다(`BB_CONSOLE_AUTO_CERT = $true`). 처음 시작할 때 자체 서명 인증서를 콘솔 폴더에 만듭니다. 운영에서는 서버와 같은 사설 CA 인증서를 쓰는 것이 좋습니다.

- **사설 CA 인증서를 쓰려면**: 2.3의 1~2단계로 PFX를 만들고 `settings.ps1`에 `$BB_PFX`·`$BB_PFX_PASSWORD_ENV`를 적습니다. 콘솔은 이 값이 있으면 그것을 씁니다(IIS를 쓰더라도 콘솔용으로 PFX를 만들어 둡니다).
- **자체 서명을 쓰면**: 관리자 PC의 브라우저가 처음 한 번 경고합니다. "고급 → 계속"을 누르거나, `C:\BlackbearServer\console\https\console.cer`을 관리자 PC에 신뢰로 넣습니다(4.1).
  - 콘솔로 텔레메트리를 받는다면([ADR 0036](ADR/0036-console-otlp.md)) **모든 PC가 그 인증서를 믿어야** 합니다. 이때는 사설 CA 인증서를 권합니다.
- 등록과 방화벽:

  ```bat
  install-autostart.cmd -Console -OpenFirewall
  ```

- 확인: 브라우저에서 `https://files.corp.local:8090/`.

---

## 3. Windows: 확인하기

1. **서버에서** 키트의 점검:

   ```bat
   check-server.cmd -Hash
   ```

   미러와 정책 서버 모두 "OK"면 됩니다. 이 점검은 서버의 인증서 저장소로 확인하므로 사설 CA 인증서도 그대로 됩니다.

2. **회사 PC에서**(PowerShell):

   ```powershell
   Invoke-WebRequest https://files.corp.local/blackbear/mirror/latest.txt -UseBasicParsing | Select-Object StatusCode, Content
   ```

   `200`과 버전 번호가 나오면 됩니다.

3. **흑곰이 설치된 PC에서**:

   ```bat
   blackbear policy pull
   blackbear doctor
   ```

   `doctor`의 "정책 서버", "업데이트" 줄이 OK면 끝입니다.

4. 브라우저에서 주소를 열어 주소창의 자물쇠 표시와 인증서의 이름·만료일을 봅니다.

---

## 4. Windows: PC가 인증서를 믿게 하기

### 4.1 자체 서명 인증서

접속하는 **모든 PC**에 `server.cer`(콘솔은 `console.cer`)을 넣어야 합니다.

- 한 대씩(관리자 명령 프롬프트):

  ```bat
  certutil -addstore -f Root server.cer
  ```

- 여러 대(도메인): IT에 요청해 **그룹 정책**으로 배포합니다. 그룹 정책 관리 → 컴퓨터 구성 → 정책 → Windows 설정 → 보안 설정 → 공개 키 정책 → **신뢰할 수 있는 루트 인증 기관** → 가져오기.

### 4.2 사설 CA 인증서

도메인에 가입된 회사 PC는 보통 이미 믿습니다. 3장의 2번이 오류 없이 되면 됩니다. 안 되면 IT에 "내부 루트 CA 인증서 배포 여부"를 확인합니다. 흑곰(0.8.4 이상)은 Windows 인증서 저장소를 그대로 씁니다.

---

## 5. Linux: 인증서 받기

root 권한(`sudo`)으로 합니다. 키트는 `/opt/blackbear-server`, 인증서는 `/etc/blackbear-server`에 두는 것을 기준으로 합니다.

### 5.1 사설 CA 인증서 (운영)

1. 폴더를 만들고 권한을 막습니다.

   ```sh
   sudo mkdir -p /etc/blackbear-server
   sudo chmod 750 /etc/blackbear-server
   cd /etc/blackbear-server
   ```

2. 개인 키와 요청 파일(CSR)을 한 번에 만듭니다. `files.corp.local`을 서버 이름으로 바꾸세요.

   ```sh
   sudo openssl req -new -newkey rsa:2048 -nodes -sha256 \
     -keyout server.key -out request.csr \
     -subj "/CN=files.corp.local" \
     -addext "subjectAltName=DNS:files.corp.local" \
     -addext "extendedKeyUsage=serverAuth"
   sudo chmod 600 server.key
   ```

   - `server.key`(개인 키)는 **절대 밖으로 보내지 않습니다**.
   - `request.csr`만 IT(사설 CA)에 보내 "웹 서버 인증서" 발급을 요청합니다.
   - 요청 내용 확인: `openssl req -in request.csr -noout -text | grep -A1 'Subject Alternative'`

3. 받은 인증서를 둡니다. **중간 CA 인증서가 따로 왔다면 이어 붙입니다**(서버 인증서가 먼저).

   ```sh
   sudo sh -c 'cat issued.crt intermediate.crt > /etc/blackbear-server/server.crt'
   sudo chmod 644 /etc/blackbear-server/server.crt
   ```

4. 짝이 맞는지 확인합니다(두 값이 같아야 함).

   ```sh
   sudo openssl x509 -noout -modulus -in server.crt | openssl md5
   sudo openssl rsa  -noout -modulus -in server.key | openssl md5
   ```

> IT가 **PFX**를 준 경우 PEM으로 바꿉니다:
>
> ```sh
> sudo openssl pkcs12 -in server.pfx -nokeys -out server.crt
> sudo openssl pkcs12 -in server.pfx -nocerts -nodes -out server.key
> sudo chmod 600 server.key
> ```

### 5.2 자체 서명 인증서 (시험)

```sh
cd /opt/blackbear-server/linux
sudo ./new-test-cert.sh files.corp.local /etc/blackbear-server
```

`server.crt`(PC에 나눠 줄 공개 인증서)와 `server.key`가 생깁니다.

---

## 6. Linux: 서버에 붙이기

### 6.1 어떤 방법으로 열까

| 방법                    | 언제                                |
| ----------------------- | ----------------------------------- |
| **nginx (권장)**        | 대부분. http 접속을 https로 넘겨 줌 |
| 흑곰 자체 서버(systemd) | nginx를 쓸 수 없을 때               |

### 6.2 nginx로 (권장)

1. nginx 계정이 키를 읽을 수 있게 합니다(nginx 마스터는 root로 키를 읽으므로 보통 그대로 됩니다).
2. 설정 스크립트를 실행합니다.

   ```sh
   cd /opt/blackbear-server/linux
   sudo ./setup-nginx.sh --server-name files.corp.local \
     --cert /etc/blackbear-server/server.crt --key /etc/blackbear-server/server.key --install
   ```

   - `--install`: nginx가 없으면 apt·dnf로 설치합니다.
   - 설정을 검사(`nginx -t`)한 뒤 적용하고, 실패하면 이전 상태로 둡니다.

3. 방화벽을 엽니다.

   ```sh
   # Ubuntu·Debian(ufw)
   sudo ufw allow 443/tcp
   # RHEL·Rocky(firewalld)
   sudo firewall-cmd --permanent --add-service=https && sudo firewall-cmd --reload
   ```

4. `settings.sh`의 주소를 바꿉니다: `BB_PUBLIC_URL=https://files.corp.local/blackbear`. 6.4로 갑니다.

### 6.3 흑곰 자체 서버로

1. 서비스 계정이 키를 읽게 합니다.

   ```sh
   sudo chgrp blackbear /etc/blackbear-server/server.key /etc/blackbear-server
   sudo chmod 640 /etc/blackbear-server/server.key
   ```

   (계정은 `install-service.sh`가 처음 실행될 때 만들어집니다. 없으면 이 단계를 6.3의 4번 뒤에 다시 합니다.)

2. `settings.sh`를 고칩니다.

   ```sh
   BB_PUBLIC_URL=https://files.corp.local/blackbear
   BB_PORT=443
   BB_CERT=/etc/blackbear-server/server.crt
   BB_KEY=/etc/blackbear-server/server.key
   ```

3. 방화벽(6.2의 3번).
4. 서비스를 다시 등록합니다(설정을 바꾸면 매번).

   ```sh
   sudo ./install-service.sh
   systemctl status blackbear-server
   ```

### 6.4 주소를 https로 바꾼 뒤 꼭 할 것

2.5와 같습니다.

```sh
./make-mirror.sh ~/release
./prepare-policy.sh ~/admin/policy.json ~/admin/keys --publish
```

### 6.5 운영 콘솔 https

- 기본(`BB_CONSOLE_AUTO_CERT=1`)이면 처음 시작할 때 openssl로 자체 서명 인증서를 `BB_CONSOLE_DATA/https`에 만듭니다.
- `settings.sh`에 `BB_CERT`·`BB_KEY`가 있으면 콘솔도 그 인증서를 씁니다(권장). 콘솔 서비스 계정도 키를 읽을 수 있어야 합니다.
- 등록과 방화벽:

  ```sh
  sudo ./install-service.sh --console
  sudo ufw allow 8090/tcp        # 또는 firewall-cmd --permanent --add-port=8090/tcp && firewall-cmd --reload
  ```

---

## 7. Linux: 확인하고 PC가 믿게 하기

1. 서버에서:

   ```sh
   ./check-server.sh --hash
   curl -sS https://files.corp.local/blackbear/mirror/latest.txt
   openssl s_client -connect files.corp.local:443 -servername files.corp.local </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -enddate
   ```

   마지막 명령은 서버가 내보내는 인증서의 이름·발급자·만료일을 보여 줍니다.

2. Linux PC가 자체 서명 또는 사설 CA를 믿게 하기:

   ```sh
   # Ubuntu·Debian
   sudo cp server.crt /usr/local/share/ca-certificates/blackbear.crt && sudo update-ca-certificates
   # RHEL·Rocky
   sudo cp server.crt /etc/pki/ca-trust/source/anchors/blackbear.crt && sudo update-ca-trust
   ```

   흑곰(0.8.4 이상)은 이 시스템 인증서 목록을 그대로 씁니다.

3. Windows PC는 4장과 같습니다.

---

## 8. 인증서 갱신

인증서에는 만료일이 있습니다(보통 1~2년). **만료 한 달 전**에 다시 받습니다.

| 서버              | 할 일                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Windows IIS       | 1.1을 다시 해서 새 인증서를 넣고 `setup-iis.cmd -CertThumbprint <새 지문> -HostName ... -RequireHttps -SkipFeatures`                    |
| Windows 자체 서버 | 새 PFX로 2.3의 1~2단계 → `install-autostart.cmd` 다시 실행                                                                              |
| Linux nginx       | 같은 파일 이름으로 `server.crt`·`server.key`를 바꾸고 `sudo nginx -t && sudo systemctl reload nginx`                                    |
| Linux 자체 서버   | 같은 파일 이름으로 바꾸고 `sudo systemctl restart blackbear-server`                                                                     |
| 운영 콘솔         | 서버 인증서를 쓰면 콘솔도 다시 시작. 자체 서명은 `BB_CONSOLE_DATA/https` 폴더를 지우고 다시 시작하면 새로 만듦(PC·브라우저 신뢰도 다시) |

만료일 확인: Windows `Get-ChildItem Cert:\LocalMachine\My | Format-List Subject, NotAfter`, Linux `openssl x509 -in server.crt -noout -enddate`.

---

## 9. 문제 해결

| 증상                                                       | 원인과 해결                                                                                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| PC에서 "인증서 이름이 맞지 않음"                           | PC가 쓴 주소의 이름이 인증서 SAN에 없음. 주소를 인증서의 이름으로 쓰거나, 그 이름을 넣어 다시 발급                                                   |
| "신뢰할 수 없는 인증서", `UNABLE_TO_VERIFY_LEAF_SIGNATURE` | 중간 CA가 빠짐(Windows: `-ChainOption BuildChain`, Linux: `server.crt`에 중간 CA 이어 붙이기) 또는 PC가 CA를 믿지 않음(4장, 7장 2번)                 |
| 자체 서명인데 PC에 넣어도 안 됨                            | 백신·보안 프록시의 https 검사. 사설 CA 인증서를 쓰거나 그 제품에서 서버 주소를 예외로                                                                |
| 서버가 시작하지 않음, 443 사용 중                          | IIS·다른 서버가 443을 씀. `netstat -ano \| findstr :443`(Windows), `sudo ss -ltnp \| grep :443`(Linux)로 확인하고 다른 포트(8443)를 쓰거나 하나만 씀 |
| Windows 자체 서버: "PFX 암호가 틀림"                       | 시스템 환경 변수 `BB_PFX_PASSWORD` 확인. 바꾼 뒤 서버를 다시 시작(2.4)                                                                               |
| Linux 자체 서버: 키를 읽을 수 없음                         | 6.3의 1번 권한. `sudo -u blackbear cat /etc/blackbear-server/server.key >/dev/null`로 확인                                                           |
| 흑곰이 http에서 https로 넘어가지 않음                      | 흑곰은 리디렉션을 따르지 않습니다. 정책과 미러를 https 주소로 다시 만듭니다(2.5)                                                                     |
| 브라우저는 되는데 흑곰만 안 됨                             | 흑곰 0.8.4 이상인지(시스템 인증서 저장소 사용). `blackbear doctor`의 오류 문구 확인. 시험용으로는 `NODE_EXTRA_CA_CERTS=<CA 파일>`                    |
