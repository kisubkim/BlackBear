# 배포 가이드: 서버 설정부터 PC 확인까지

흑곰을 회사에 도입할 때 **누가, 무엇을, 어떤 순서로** 준비하고 확인하는지 정리한 문서입니다. 전체 구조는 [전체 구조](OVERVIEW.md)를 먼저 보세요. 정책 항목 전체, 구성 예, 네트워크로 정책·흑곰을 업데이트하는 방법은 [관리자 매뉴얼](ADMIN_GUIDE.md)에 있습니다.

| 단계                         | 담당                  | 필수   |
| ---------------------------- | --------------------- | ------ |
| 1. LLM 서버                  | 서버 관리자           | 예     |
| 2. 네트워크                  | 네트워크·보안 담당    | 예     |
| 3. 검색 서비스               | 서버 관리자           | 아니요 |
| 4. 수집기                    | 운영 담당             | 아니요 |
| 5. 관리자 정책 만들기·서명   | 보안 담당             | 예     |
| 6. 배포 파일 준비(내부 미러) | 배포 담당             | 권장   |
| 7. PC 설치와 정책 배포       | 배포 담당 / 각 사용자 | 예     |
| 8. 사용자 설정               | 각 사용자             | 예     |
| 9. 확인                      | 배포 담당 + 사용자    | 예     |
| 10. 운영(업데이트·정책 변경) | 배포·보안 담당        | —      |

---

## 1. LLM 서버

흑곰은 **OpenAI 호환 API**(`/v1/models`, `/v1/chat/completions`, 스트리밍)를 쓰는 서버면 연결할 수 있습니다. 모델이 파일을 읽고 고치려면 서버가 **도구 호출(tool calling)**을 지원해야 합니다.

| 서버      | 실행 예                                                                                                                | 도구 호출 조건                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| vLLM      | `vllm serve Qwen/Qwen2.5-Coder-32B-Instruct --enable-auto-tool-choice --tool-call-parser hermes --max-model-len 32768` | `--enable-auto-tool-choice --tool-call-parser <모델에 맞는 파서>` (Qwen2.5: `hermes`, Llama 3.1: `llama3_json`, Mistral: `mistral`) |
| Ollama    | `ollama serve` 후 `ollama pull <모델>`                                                                                 | 모델에 tools 기능이 있어야 함(`ollama show <모델>`의 Capabilities)                                                                  |
| llama.cpp | `llama-server -m <모델.gguf> --jinja -c 32768`                                                                         | `--jinja`                                                                                                                           |

점검 항목:

- [ ] `curl http://<서버>:8000/v1/models`에 모델이 보인다.
- [ ] context 길이(`--max-model-len`, `-c`)를 정했다. 같은 값을 사용자 설정 `provider.contextTokens`에 넣으면 사용량 표시가 정확해진다.
- [ ] API 키를 쓰면(vLLM `--api-key`) 키를 사용자 PC의 **환경 변수**로 나눠 준다. 정책·설정 파일에는 넣지 않는다(설정에는 `apiKeyEnv`로 변수 이름만 둔다).
- [ ] 이미지(Alt+V)를 쓰려면 이미지를 받는 모델(예: gemma4, Qwen2.5-VL)인지 확인한다.

## 2. 네트워크

- PC에서 LLM 서버 주소·포트로만 나가면 됩니다. 흑곰은 정책에 없는 주소로는 요청하지 않지만, 이 검사는 **앱 안의 검사**입니다. 회사 수준의 차단은 방화벽·프록시로 하세요.
- 권장 방화벽 규칙:
  - PC → LLM 서버(예: 8000/tcp) 허용
  - (쓰는 경우) PC → SearXNG, PC → 수집기(4318/tcp) 허용
  - 그 밖의 외부 LLM 서비스(openai.com 등)는 차단
- LLM 서버 자체의 외부 통신(모델 내려받기 등)은 서버 운영 정책으로 관리합니다.

## 3. 검색 서비스 (선택)

`/search on`일 때 모델이 웹을 검색하고 결과 페이지를 열 수 있게 합니다. 검색어는 외부로 나가므로 보안 담당과 함께 정하세요.

| 방식                              | 준비                                                            | 정책 설정                                                                         |
| --------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| SearXNG (자체 운영, 예: AIBridge) | `settings.yml`의 `search.formats`에 `json` 추가, 쓸 엔진만 켜기 | `"web": { "search": { "url": "http://<searxng>:18080", "engines": ["google"] } }` |
| Brave Search API                  | API 키 발급 → PC 환경 변수(예: `BRAVE_SEARCH_KEY`)              | `{ "provider": "brave", "apiKeyEnv": "BRAVE_SEARCH_KEY" }`                        |
| Google 검색 API                   | Programmable Search 엔진 ID(`cx`)와 API 키                      | `{ "provider": "google", "apiKeyEnv": "GOOGLE_SEARCH_KEY", "cx": "<ID>" }`        |

- 자체 SearXNG를 기본으로 두고 회사 밖용으로 `web.fallback`에 Brave·Google을 두면, SearXNG에 연결되지 않을 때 다음 서비스를 씁니다.
- 정책의 `tools.allowed`에 `web_search`, `web_fetch`를 넣어야 합니다.

## 4. 수집기 (선택)

성능 지표와 감사 로그를 회사에서 모으려면 OpenTelemetry Collector(OTLP/HTTP)를 둡니다.

```yaml
# otel-collector 최소 예: 받은 것을 파일로 저장
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  file:
    path: /var/lib/otel/blackbear.json
service:
  pipelines:
    traces: { receivers: [otlp], exporters: [file] }
    metrics: { receivers: [otlp], exporters: [file] }
    logs: { receivers: [otlp], exporters: [file] }
```

정책 설정:

```json
"telemetry": {
  "otlp": {
    "endpoint": "https://otel.corp.local:4318",
    "headersEnv": { "authorization": "OTEL_TOKEN" },
    "auditLogs": true
  }
}
```

보내는 것은 이름·상태·개수·시간과 감사 기록뿐입니다. 질문·코드·파일 내용·경로는 보내지 않습니다([ADR 0011](ADR/0011-observability.md)).

## 5. 관리자 정책 만들기와 서명

1. 예시에서 시작합니다: [`examples/admin-policy.example.json`](../examples/admin-policy.example.json).
2. 꼭 정할 것:

| 항목                               | 의미                                                 | 예                                                  |
| ---------------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| `network.model.allow`              | 쓸 LLM 서버 주소(경로 포함)                          | `http://10.0.0.5:8000/v1`                           |
| `modelProfiles`                    | 쓸 모델(이름별, 또는 `"*"`)과 모델별 최대 모드·도구  | `"Qwen/...": { "maxMode": "auto-edit" }`            |
| `tools.allowed`                    | 줄 도구                                              | 읽기·쓰기·Git, 필요하면 `run_command`, `web_search` |
| `modes.allowed` / `modes.approval` | 고를 수 있는 모드, 범주별 승인(`allow`/`ask`/`deny`) | 커밋·명령은 `ask`                                   |
| `execution`                        | 명령 실행 허용과 격리 방식                           | 기본 `"shell": "disabled"`                          |
| `files.deny`                       | 추가로 막을 민감 파일                                | `**/*.sqlite`                                       |
| `session`, `logging`               | 보존 기간 상한                                       | 30일                                                |
| `attachments`                      | Alt+V 작업 폴더 밖 파일 허용, 크기 상한              | 기본 허용, 1MB                                      |

3. 검사: `blackbear policy check policy.json`. 모드별로 무엇이 되는지 표로 보여 줍니다.
4. (권장) 서명:

```bash
blackbear policy keygen ./keys corp-2026        # 개인 키는 이 PC에만, policy-signing.json은 배포
blackbear policy sign policy.json ./keys/corp-2026.private.pem corp-2026 1 2027-06-30
# → policy.signed.json 을 policy.json 이름으로, policy-signing.json 과 함께 배포
```

- `policy-signing.json`이 있는 PC는 그 키로 서명된 정책만 받습니다. 서명이 다르거나, 만료되었거나, 버전이 낮으면 **기본 거부**됩니다.
- 정책을 바꿀 때마다 버전을 올리고, 만료 전에 다시 서명해 배포하세요. 만료 14일 전부터 사용자 화면에 경고가 나옵니다.
- 개인 키가 유출되면 키를 새로 만들고 `policy-signing.json`을 바꿔 배포하세요.

## 6. 배포 파일 준비 (내부 미러)

릴리스 파일은 다음과 같습니다(`npm run package:msi` 또는 GitHub 릴리스).

| 파일                                                        | 용도                                               |
| ----------------------------------------------------------- | -------------------------------------------------- |
| `Blackbear-<버전>-x64.msi`                                  | Windows, PC 전체 설치(관리자)                      |
| `Blackbear-<버전>-win-x64.zip`                              | Windows, 사용자 단위 설치                          |
| `Blackbear-<버전>-linux-x64.tar.gz`                         | Linux, 사용자 단위 설치                            |
| `Blackbear-vscode-<버전>-win32-x64.vsix`, `-linux-x64.vsix` | VS Code 확장(선택, 흑곰 CLI 포함: 처음 열 때 설치) |
| `Blackbear-<버전>-server-kit.zip`·`.tar.gz`                 | 운영 서버 키트(미러·정책 서버)                     |
| `SHA256SUMS.txt`                                            | 위 파일들의 체크섬                                 |

**한 줄 설치용 내부 미러와 정책 서버**: [운영 서버 가이드](SERVER_OPERATIONS.md)를 따릅니다. 서버에 운영 서버 키트를 풀고, 릴리스 파일을 받아 `make-mirror`로 미러를 채운 뒤, 흑곰 자체 서버·IIS·nginx 중 하나로 https로 내줍니다(Windows·Linux 모두).

- 개발 PC에서는 `npm run mirror -- https://files.corp.local/blackbear`로 `dist/mirror` 폴더를 만들어 웹 서버의 그 주소 폴더에 그대로 올려도 됩니다.
  - 위 파일들, `latest.txt`(최신 버전 번호), 미러 주소가 들어 있는 `get.ps1`·`get.sh`가 들어 있습니다.
  - 새 버전은 같은 폴더에 다시 실행하면 더해지고 `latest.txt`가 바뀝니다([관리자 매뉴얼 7.1](ADMIN_GUIDE.md#71-지금-되는-방법)).
- 저장소가 공개되면 미러 없이 GitHub에서 바로 받을 수 있습니다.

## 7. PC 설치와 정책 배포

### 설치 위치 (0.9.4부터, [ADR 0032](ADR/0032-one-install-location.md))

| 방식                                         | 위치                                | 업데이트                          |
| -------------------------------------------- | ----------------------------------- | --------------------------------- |
| 한 줄 설치, MSI 두 번 눌러 설치(사용자 단위) | `%LOCALAPPDATA%\Programs\Blackbear` | 흑곰이 새 MSI로 스스로(자동 설치) |
| MSI + `ALLUSERS=1` 또는 `POLICYDIR`(PC 전체) | `C:\Program Files\Blackbear`        | 알리기만, 새 MSI를 배포           |

- 권장: 사용자 단위로 설치하고, 정책은 관리자가 따로 깝니다(`install-policy.cmd` 또는 한 줄 설치의 정책 서버). 그래야 자동 업데이트가 됩니다.
- PC 전체 설치는 사용자가 프로그램을 바꾸지 못하게 해야 하거나, 배포 도구가 SYSTEM 계정으로 설치할 때 씁니다(SYSTEM으로 사용자 단위 설치를 하면 SYSTEM 계정에 설치됨).
- 예전 PC 전체 설치가 있는 PC에서 한 줄 설치를 다시 하면, 관리자 승인을 받아 그것을 지우고 사용자 설치로 옮깁니다(정책·설정은 남음). 0.9.5부터는 MSI를 두 번 눌러 설치해도 안내 창 → 승인 창 → 제거 → 사용자 설치 순서로 옮깁니다. 화면 없는 설치(`/qn`)는 예전 설치가 남아 있으면 설치하지 않습니다.

### Windows, 관리 배포 (PC 전체)

```powershell
# 관리자 권한. 배포 도구(SCCM·Intune)에서도 같은 명령. POLICYDIR을 주면 PC 전체 설치가 됩니다.
msiexec /i Blackbear-0.3.0-x64.msi /qn POLICYDIR=\\fileserver\blackbear\policy\
# 정책 없이 프로그램만 PC 전체로
msiexec /i Blackbear-0.3.0-x64.msi /qn ALLUSERS=1
```

- 프로그램은 `C:\Program Files\Blackbear`에 설치되고 시스템 PATH 끝에 추가됩니다.
- `bb`는 `C:\Program Files\Blackbear\bb`에 두고 PATH 맨 끝에 추가합니다. 같은 이름의 다른 명령이 먼저 있으면 그 명령이 그대로 쓰입니다. `BB=0`이면 `bb`를 넣지 않습니다.
- `POLICYDIR` 폴더의 `policy*.json`(`policy.json`, `policy-signing.json`)을 `C:\ProgramData\Blackbear`로 복사합니다. **이 폴더에는 배포할 두 파일만 두세요**(서명 전 원본 `policy.src.json` 같은 파일도 복사됩니다). 이 폴더는 Administrators·SYSTEM만 쓸 수 있고 Users는 읽기만 합니다(관리형).
- 제거: `msiexec /x Blackbear-0.3.0-x64.msi /qn`. 정책 폴더는 남습니다.

### Windows, 사용자 설치

```powershell
irm https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.ps1 | iex
# 내부 미러(운영 서버 키트의 make-mirror 로 만든 폴더):
irm https://files.corp.local/blackbear/mirror/get.ps1 | iex
```

- 사용자 단위로 설치합니다(`%LOCALAPPDATA%\Programs\Blackbear`, 사용자 PATH). 프로그램 설치에는 관리자 권한이 필요 없습니다.
- 내부 미러의 한 줄 설치는 **정책 서버의 정책도 함께 설치**합니다. 정책은 PC 전체에 적용되어 Windows 승인 창(Linux는 sudo)이 뜹니다. 승인하지 못하면 프로그램만 설치되고, 관리자가 정책만 설치하는 명령이 안내됩니다([운영 서버 가이드 6.3](SERVER_OPERATIONS.md#63-한-줄-설치로-정책까지-설치)).
- **PC 전체 설치(MSI)가 있는 PC**: MSI는 시스템 PATH에 들어가고 Windows는 시스템 PATH를 사용자 PATH보다 먼저 찾으므로, 사용자 설치를 더해도 MSI 쪽 흑곰이 실행됩니다. 그래서 한 줄 설치는 MSI가 있으면 사용자 설치 대신 미러의 MSI(체크섬 확인)로 PC 전체 설치를 올립니다(관리자 승인). 미러에 MSI가 있어야 합니다. 승인하지 못하면 아무것도 바꾸지 않고 관리자에게 요청할 명령을 보여 줍니다. MSI가 최신이 되면, 그동안 쓰이지 않던 사용자 설치(`%LOCALAPPDATA%\Programs\Blackbear`)는 지웁니다(설정·세션·로그는 남김). MSI 설치는 한 줄 설치가 지우지 않습니다.
- 정책을 직접 배포할 때는 zip 안의 `install-policy.cmd policy.json [policy-signing.json]`를 관리자 권한으로 실행합니다.

### Linux

```bash
curl -fsSL https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.sh | sh
sudo ./install-policy.sh policy.json policy-signing.json   # tar.gz 안의 스크립트, /etc/blackbear
# 내부 미러: 정책 서버의 정책도 함께 설치(sudo 암호를 물음)
curl -fsSL https://files.corp.local/blackbear/mirror/get.sh | sh
```

- 한 줄 설치는 체크섬(`SHA256SUMS.txt`)이 맞지 않으면 설치하지 않습니다.
- 설치가 끝나면 **새 터미널**에서 `blackbear`나 `bb`로 실행합니다.

## 8. 사용자 설정

처음 실행한 뒤 대화 화면에서 다음을 합니다.

```
/server add                                  # 입력 창에서 주소·이름·모델 등을 넣어 서버 등록(정책이 허용한 주소만)
/server add http://10.0.0.5:8000 local-vllm     # 한 줄로 등록
/model                                       # 모델 고르기
/config                                      # 내 설정(호출 한도, 시간 제한, 시작 모드, 보관 기간)을 입력 창에서
```

또는 `~/.blackbear/config.json`을 직접 고칩니다([`examples/config.example.json`](../examples/config.example.json)).

| 항목                                 | 설명                                                   |
| ------------------------------------ | ------------------------------------------------------ |
| `provider.baseUrl`, `provider.model` | 서버 주소와 모델                                       |
| `provider.toolCalling: true`         | 서버가 도구 호출을 지원할 때 켬(파일 읽기·수정에 필요) |
| `provider.contextTokens`             | 서버의 context 길이                                    |
| `provider.apiKeyEnv`                 | API 키가 든 환경 변수 이름                             |
| `agent.mode`                         | 시작 모드(`/mode default <모드>`로도 저장)             |

## 9. 확인 체크리스트

### 배포 담당 (PC 한 대에서)

- [ ] `blackbear doctor` 결과가 다음과 같다.

| 항목                        | 기대 결과                                                     |
| --------------------------- | ------------------------------------------------------------- |
| 관리자 정책                 | `[OK]` 경로 표시                                              |
| 정책 위치 권한              | `[OK] 관리형` (비관리형이면 정책 배포 방법 다시 확인)         |
| 정책 서명                   | 서명 쓰면 `서명 확인됨 · 키 · 버전 · 만료`                    |
| 엔드포인트 정책·모델 정책   | `[OK] 허용됨`                                                 |
| 도구 호출                   | `[OK] 켜짐`                                                   |
| 서버 연결                   | `[OK] 모델 N개`                                               |
| 세션 DB·로그·감사 로그 체인 | `[OK]`                                                        |
| 텔레메트리·웹 검색          | 쓰는 경우 `[OK] 연결됨` / 안 쓰면 "보내지 않음"·"정책에 없음" |

- [ ] 일반 사용자 계정으로 `C:\ProgramData\Blackbear\policy.json`을 고칠 수 없다.
- [ ] 정책에 없는 서버(`--base-url http://다른주소`)는 거부된다.

### 사용자 (각 PC)

- [ ] 작업 폴더에서 `blackbear` 실행 → 질문에 답이 온다.
- [ ] "src 폴더 구조 알려줘" → 도구(`list_dir`, `read_file`) 줄이 보인다.
- [ ] 파일 수정 요청 → diff와 함께 승인 질문이 나온다.
- [ ] `/status` → 모델·서버·정책·성능 행이 맞다.
- [ ] (쓰는 경우) `/search on` → 🌐 표시, 검색이 된다.
- [ ] (쓰는 경우) Alt+V로 캡처를 붙여 질문할 수 있다.
- [ ] `/init`으로 `BLACKBEAR.md`가 만들어진다.

## 10. 운영

| 일             | 방법                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 흑곰 업데이트  | 새 MSI를 같은 방식으로 배포(이전 버전은 자동 교체), 사용자 설치는 한 줄 설치를 다시 실행하거나 관리자 정책 `updates`를 켜고 `blackbear update`([관리자 매뉴얼 7.2](ADMIN_GUIDE.md#72-흑곰이-스스로-확인설치-updates-adr-0015))                    |
| 정책 변경      | 버전 올려 서명 → `POLICYDIR`로 MSI 재배포 또는 `install-policy` 재실행                                                                                                                                                                            |
| 서명 키 교체   | 새 키로 서명한 정책과 새 `policy-signing.json`을 함께 배포                                                                                                                                                                                        |
| 감사 로그 확인 | 각 PC `blackbear audit verify`, 또는 수집기에 모인 logs                                                                                                                                                                                           |
| 문제 조사      | 사용자에게 `blackbear doctor` 결과와 화면의 오류 코드(`BB_...`)를 받기. 로그(`~/.blackbear/logs`)에는 내용이 없으므로 그대로 받아도 됨                                                                                                            |
| 제거           | Windows: 어떤 설치든 설정 → 앱 → 설치된 앱의 Blackbear(사용자 설치는 관리자 권한 불필요, PC 전체 설치는 관리자). 명령으로는 MSI `msiexec /x`, zip 설치는 설치 폴더의 `uninstall.cmd`. Linux: `uninstall.sh`. 사용자 데이터(`~/.blackbear`)는 남음 |

자주 나오는 문제:

| 증상                                     | 원인과 조치                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------------------- |
| "관리자 정책이 없어 기본 거부"           | 정책 경로 확인(`C:\ProgramData\Blackbear\policy.json`)                           |
| 정책 위치 권한 "비관리형"                | 폴더를 일반 사용자가 쓸 수 있음. MSI(`POLICYDIR`)나 `install-policy`로 다시 배포 |
| 정책 "서명이 일치하지 않습니다" / "만료" | 서명 파일을 다시 만들어 배포(`policy sign`, 버전 올리기)                         |
| 서버 연결 실패                           | 방화벽, 주소의 `/v1` 경로, 서버 기동 여부                                        |
| 모델이 파일을 못 읽음                    | 서버 도구 호출 옵션, 설정 `provider.toolCalling: true`                           |
| 검색 실패                                | `doctor`의 웹 검색 항목(SearXNG 연결, API 키 환경 변수)                          |
