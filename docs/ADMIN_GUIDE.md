# 관리자 매뉴얼: 정책, 배포, 업데이트

흑곰을 회사에 배포하고 운영하는 관리자를 위한 문서입니다. 관리자 정책의 모든 항목, 자주 쓰는 구성 예, 정책 서명, 그리고 **네트워크로 정책과 흑곰을 업데이트하는 방법**을 다룹니다.

- 서버(LLM·검색·수집기) 준비와 PC별 확인 순서는 [배포 가이드](DEPLOYMENT_GUIDE.md)에 있습니다. 이 문서는 정책과 운영에 집중합니다.
- 사용자 화면 사용법은 [사용 설명서](USER_GUIDE.md), 보안 설계는 [보안 아키텍처](SECURITY_ARCHITECTURE.md)를 보세요.
- 이 문서에서 **"지금 됨"**은 구현되고 테스트된 기능, **"아직 없음"**은 계획만 있는 기능입니다. 아직 없는 기능을 보안 장치로 믿고 배포하지 마세요.

목차

1. [정책의 기본 원리](#1-정책의-기본-원리)
2. [정책 항목 전체](#2-정책-항목-전체)
3. [자주 쓰는 구성 예](#3-자주-쓰는-구성-예)
4. [검사와 서명](#4-검사와-서명)
5. [처음 배포하기](#5-처음-배포하기)
6. [네트워크로 정책 업데이트](#6-네트워크로-정책-업데이트)
7. [네트워크로 흑곰 업데이트](#7-네트워크로-흑곰-업데이트)
8. [감사와 관측](#8-감사와-관측)
9. [점검표와 문제 해결](#9-점검표와-문제-해결)

---

## 1. 정책의 기본 원리

### 기본 거부

정책에 **적힌 것만** 허용됩니다. 정책 파일이 없거나, 형식이 틀리거나, 서명이 맞지 않으면 흑곰은 어떤 LLM 서버에도 연결하지 않고 도구도 주지 않습니다.

### 누가 무엇을 정하나

우선순위(위가 강함):

| 순서 | 정하는 곳                                 | 내용                                                                        |
| ---- | ----------------------------------------- | --------------------------------------------------------------------------- |
| 1    | 내장 잠금                                 | 코드에 고정. 민감 파일 기본 목록, 모델 호출 한도 상한 200 등 누구도 못 바꿈 |
| 2    | **관리자 정책** (`policy.json`)           | 이 문서의 대상. 허용 범위의 상한                                            |
| 3    | 모델 프로필                               | 관리자 정책 안에서 모델별로 더 좁힘                                         |
| 4    | 모드 (자료 조사·Plan·수동·편집 자동·자동) | 사용자가 고름, 관리자가 허용한 것만                                         |
| 5    | 사용자 설정 (`~/.blackbear/config.json`)  | **좁히기만** 가능. 넓히려는 값은 무시되고 알림이 뜸                         |

`blackbear policy show`는 이 순서로 합친 최종 결과를 보여 줍니다.

### 정책 파일 위치

| OS      | 경로                                                 |
| ------- | ---------------------------------------------------- |
| Windows | `C:\ProgramData\Blackbear\policy.json`               |
| Linux   | `/etc/blackbear/policy.json`                         |
| macOS   | `/Library/Application Support/Blackbear/policy.json` |

- 같은 폴더에 `policy-signing.json`(서명 공개 키)을 두면 서명된 정책만 받습니다([4장](#4-검사와-서명)).
- **관리형 위치 검사**: 정책 파일과 폴더를 관리자(Windows: SYSTEM·Administrators·TrustedInstaller, Linux: root)만 고칠 수 있어야 "관리형"입니다. 일반 사용자가 고칠 수 있으면 정책은 적용하되 `doctor`·`/status`·시작 화면에 "보안 보장 없음"을 표시하고 감사 로그에 `policy.unmanaged`를 남깁니다.
- 개발·시험용 환경 변수 `BLACKBEAR_ADMIN_POLICY=<파일>`은 시스템 정책이 없을 때만 쓰이고 항상 비관리형입니다. 운영 PC에서는 쓰지 마세요.

### 집행 수준

| 수준 | 의미                                         | 해당 항목                            |
| ---- | -------------------------------------------- | ------------------------------------ |
| L1   | 흑곰 프로그램 안에서 검사                    | LLM 서버 주소, 모델, 도구, 파일 경로 |
| L2   | OS 격리(WSL bubblewrap, AppContainer)로 강제 | 명령 실행의 파일·네트워크 접근       |
| L0   | 격리 없음                                    | `execution.isolation`의 `none`       |

L1은 흑곰 자체를 우회하는 프로그램을 막지 못합니다. 정책만으로 PC의 네트워크를 막는다고 생각하지 마세요. PC 전체 차단은 방화벽·프록시의 일입니다.

---

## 2. 정책 항목 전체

맨 위에는 항상 `"schemaVersion": 3`이 있어야 합니다. 예전 형식(1·2)은 자동 변환되며, `blackbear policy check <파일> --json`으로 새 형식을 얻을 수 있습니다. 시작점은 [`examples/admin-policy.example.json`](../examples/admin-policy.example.json)입니다. 모든 기능을 연 시험용 예시는 [`examples/admin-policy.allow-all.example.json`](../examples/admin-policy.allow-all.example.json)입니다([3.7](#37-모든-기능-허용-시험용-보안상-가장-위험)).

### `network.model`: LLM 서버

| 항목         | 기본  | 설명                                                                                                                      |
| ------------ | ----- | ------------------------------------------------------------------------------------------------------------------------- |
| `allow`      | `[]`  | 연결해도 되는 서버. `{ "url": "http://10.0.0.5:8000/v1", "description": "..." }`. 비어 있으면 아무 서버에도 연결하지 않음 |
| `deny`       | `[]`  | 허용 목록과 관계없이 막을 주소(예: `"openai.com"`)                                                                        |
| `requireTls` | false | true면 `https`만 허용                                                                                                     |

사용자가 `/server add`로 서버를 저장해도 쓸 때마다 이 목록으로 다시 검사합니다.

### `modelProfiles`: 쓸 수 있는 모델

모델 허용 목록이기도 합니다. 프로필이 있는 모델만 쓸 수 있고, `"*"` 프로필이 있으면 모든 모델이 그 설정으로 허용됩니다.

| 항목            | 기본   | 설명                                         |
| --------------- | ------ | -------------------------------------------- |
| `maxMode`       | `auto` | 이 모델이 쓸 수 있는 가장 넓은 모드          |
| `tools`         | 전체   | `tools.allowed` 중 이 모델에 줄 도구         |
| `maxIterations` | 정책값 | 한 질문에서 도구를 부르는 최대 횟수(상한 50) |

작은 모델은 `maxMode: "manual"`과 읽기 도구만 주는 식으로 좁히세요.

### `tools.allowed`: 도구

| 도구                                                                 | 범주     | 내용                                                                                                                              |
| -------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `current_time`, `read_file`, `list_dir`, `glob_files`, `search_text` | 읽기     | 작업 폴더 읽기·찾기                                                                                                               |
| `git_status`, `git_diff`, `git_log`                                  | 읽기     | Git 조회(프로세스 실행 없음)                                                                                                      |
| `edit_file`, `create_file`                                           | 쓰기     | 작업 폴더 파일 수정·생성                                                                                                          |
| `git_commit`                                                         | 커밋     | 커밋 만들기                                                                                                                       |
| `run_command`                                                        | 실행     | 명령 실행. `execution.shell`도 켜야 함                                                                                            |
| `web_search`, `web_fetch`                                            | 네트워크 | 웹 검색·페이지 열기. `web.search`도 있어야 함                                                                                     |
| `ask_user`                                                           | 읽기     | 모델이 선택지를 주고 사용자에게 묻기(대화 화면에서만, [ADR 0019](ADR/0019-ask-user.md)). **기본으로 켜짐**, 목록에 적지 않아도 됨 |
| `delegate_tasks`                                                     | 읽기     | 읽기 전용 하위 에이전트 여러 개에게 동시에 나눠 맡기기([ADR 0024](ADR/0024-subagents.md)). 기본 꺼짐                              |

`delegate_tasks`(읽기 범주)는 큰 요청을 **하위 에이전트 여러 개**에게 동시에 나눠 맡깁니다([ADR 0024](ADR/0024-subagents.md)). 기본으로 꺼져 있어 `allowed`에 적어야 켜집니다.

`edit_file`이나 `create_file`도 함께 허용하면 하위 에이전트가 **작업 폴더의 복사본**에서 파일을 고칠 수 있고, 그 변경은 `apply_changes`(쓰기 범주, 따로 적지 않아도 따라옴)로 사용자 승인을 거쳐 합쳐집니다. 백그라운드 작업(`/task`)도 수정 모드면 복사본에서 돌고 `/task apply`로 합칩니다. 복사본은 사용자 폴더에 생기고(파일 2만 개, 500MB 한도, 민감 파일 제외), 쓰기 승인(`modes.approval.write`)이 `deny`면 합치지 않습니다([ADR 0026](ADR/0026-workcopies.md)).

- 하위 에이전트는 이 목록의 **읽기·웹 도구만** 받습니다. 파일 쓰기·커밋·명령 실행·`ask_user`·다시 맡기기는 받지 않습니다.
- 모드는 Plan이고, 대화가 자료 조사 모드면 조사 모드입니다. 같은 모델 프로필과 승인 규칙을 따릅니다.
- 동시 수와 한도는 `agent.subagents`로 정합니다(아래 "그 밖의 항목").
- 같은 LLM 서버에 요청이 동시에 가므로 서버가 동시 처리를 할 수 있는지 확인하세요. vLLM은 기본으로 되고, Ollama는 `OLLAMA_NUM_PARALLEL`을 설정합니다.

`ask_user`는 파일·명령·네트워크에 접근하지 않아 기본으로 켜져 있습니다. 끄려면 `"tools": { "askUser": false }`로 둡니다. 이때는 `allowed`에 적어도 켜지지 않습니다.

### `modes`: 모드와 승인

| 항목               | 기본      | 설명                                                                    |
| ------------------ | --------- | ----------------------------------------------------------------------- |
| `allowed`          | 모든 모드 | 사용자가 고를 수 있는 모드. Plan은 항상 가능                            |
| `approval.read`    | `allow`   | 범주별 규칙: `allow`(모드가 결정), `ask`(항상 물음), `deny`(항상 거부)  |
| `approval.write`   | `allow`   |                                                                         |
| `approval.commit`  | `allow`   |                                                                         |
| `approval.execute` | `allow`   | `allow`이면 자동 모드에서 명령을 묻지 않고 실행. 그 외 모드는 항상 물음 |
| `approval.network` | `allow`   | 웹 검색·페이지 열기                                                     |

모드 이름: `research`(자료 조사), `plan`, `manual`(수동), `auto-edit`(편집 자동), `auto`(자동).

**자료 조사 모드(`research`, [ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §8)** 는 인터넷 자료를 찾아 문서로 정리하는 모드입니다. 밖으로 나가는 통신이 본업이라, 통신을 막는 대신 **내 PC의 자료를 맥락에 들이지 않는 방식**으로 지킵니다.

- 쓸 수 있는 도구: 웹 검색·페이지 열기, 조사 폴더(사용자 설정 `research.outputDir`, 기본 `research/`) 안의 읽기·목록·검색·문서 쓰기, `ask_user`. Git 도구, 명령 실행, 커밋은 제공하지 않습니다. 파일 도구는 조사 폴더를 작업 폴더처럼 다루므로 그 밖의 파일에 닿지 않고, 조사 폴더가 링크로 작업 폴더 밖을 가리키면 거부합니다. `BLACKBEAR.md` 같은 프로젝트 파일도 읽지 않습니다.
- 질문 없이 진행합니다(모드를 고른 것이 웹 검색 동의). 관리자가 `approval.network`·`write`를 `ask`로 두면 그대로 묻습니다.
- 들어가거나 나올 때 새 대화로 시작합니다. 작업 폴더에서 읽은 내용이 검색어로 나가거나, 웹 페이지의 글(프롬프트 인젝션)이 쓰기·명령 도구가 있는 대화에 남지 않게 하려는 것입니다.
- `web.search`가 없으면 고를 수 없습니다. `modes.allowed`를 적지 않은 정책은 이 모드도 허용하고, 적은 정책은 `"research"`를 넣어야 합니다.
- 내부 자료는 범위가 아닙니다(페이지 열기는 내부망 주소를 거부).

### `files.deny`: 민감 파일

내장 목록(`.env`, `*.pem`, `*.key`, `*.keystore` 등)에 **더할** 패턴입니다. 내장 목록은 뺄 수 없습니다. 민감 파일은 읽기·쓰기·첨부·명령 격리 안에서 모두 가려집니다.

### `execution`: 명령 실행

| 항목                  | 기본              | 설명                                                                                            |
| --------------------- | ----------------- | ----------------------------------------------------------------------------------------------- |
| `shell`               | `disabled`        | `enabled`일 때만 명령 실행 가능                                                                 |
| `isolation`           | `["wsl","linux"]` | 쓸 수 있는 실행 위치. 앞의 것이 기본. `appcontainer`, `none`(격리 없음)은 넣어야만 고를 수 있음 |
| `wslDistro`           | WSL 기본          | WSL 배포판 이름                                                                                 |
| `sandbox.writable`    | `["."]`           | 격리 안에서 쓸 수 있는 폴더(작업 폴더 기준)                                                     |
| `sandbox.gitWritable` | false             | `.git` 쓰기 허용                                                                                |
| `sandbox.showHome`    | false             | 홈 폴더 보이기(WSL·Linux)                                                                       |
| `sandbox.readable`    | `[]`              | AppContainer가 읽고 실행할 수 있는 도구 폴더(예: Python, Node 설치 폴더)                        |

실행 위치별 차이:

| 실행 위치      | 수준 | 명령 셸        | 비고                                                                                                                                      |
| -------------- | ---- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `wsl`          | L2   | WSL bash       | Windows 프로그램(`cmd.exe`, `powershell.exe`) 실행 불가(격리 탈출 방지)                                                                   |
| `linux`        | L2   | bash           | Linux PC                                                                                                                                  |
| `appcontainer` | L2   | `cmd.exe`      | WSL 없이 Windows 격리. 네트워크는 허용 목록 프록시로만(이 PC 포트 전달 없음). PowerShell은 [3.4](#34-격리된-powershell-appcontainer) 참고 |
| `none`         | L0   | `cmd.exe`/bash | 격리 없음. 화면에 항상 빨간 "격리 없음"                                                                                                   |

### `network.tools`: 명령의 네트워크(격리 안)

| 항목        | 기본 | 설명                                                                                                                                                                                        |
| ----------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`      | 없음 | 없으면: `policy-signing.json`에 미러가 있을 때 `auto`(정책 키로 서명 확인), 없으면 꺼짐 · `off` 접속 안 함 · `notify` 시작할 때 확인해서 입력창 위에 알림 · `auto` 흑곰을 끝낼 때 자동 설치 |
| `allow`     | `[]` | `{ "host": "registry.npmjs.org", "ports": [443] }`                                                                                                                                          |
| `hostPorts` | `[]` | 격리 안 127.0.0.1로 전달할 이 PC의 포트(예: DB)                                                                                                                                             |

격리 없음(`none`)에서는 걸러낼 수 없습니다.

AppContainer의 허용 목록(0.8.2부터, [ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §4.3): AppContainer는 바깥 네트워크와 이 PC의 127.0.0.1을 모두 막으므로, 흑곰이 컨테이너 밖에 프록시를, 안에 작은 전달기를 띄우고 둘을 명명된 파이프로 잇습니다.

- 명령에는 `HTTP_PROXY`·`HTTPS_PROXY`가 컨테이너 안 전달기 주소로 설정됩니다. npm, pip, git, curl처럼 이 환경 변수를 따르는 도구는 `allow`의 주소에만 나갑니다. 따르지 않는 도구는 네트워크가 없는 것처럼 실패합니다(예: 시스템 프록시 설정을 보는 Windows PowerShell 5.1의 `Invoke-WebRequest`).
- 허용 목록 검사와 `unlisted`(묻기/거부)는 컨테이너 밖 프록시가 합니다. 파이프는 실행마다 새 이름이고, 열 수 있는 것은 현재 사용자와 그 작업 폴더의 컨테이너뿐입니다. 관리자 권한은 필요 없습니다.
- `hostPorts`(이 PC의 포트 전달)는 AppContainer에서 지원하지 않습니다. 컨테이너가 이 PC와 같은 포트 공간을 쓰기 때문입니다. 필요하면 WSL 격리를 쓰세요.
- 기업 프록시나 백신이 HTTPS를 가로채는 환경에서는 도구가 그 루트 인증서를 믿어야 합니다(npm `cafile`, pip `cert` 등). 흑곰이 인증서를 바꾸지는 않습니다.

| 항목       | 기본   | 설명                                                                                                       |
| ---------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| `unlisted` | `deny` | 허용 목록에 없는 주소: `deny`는 묻지 않고 거부, `ask`는 주소마다 사용자에게 물음(`mode: "allowlist"`일 때) |

`unlisted: "ask"` ([ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §3):

- WSL·Linux·AppContainer 격리에서 명령이 목록 밖 주소(호스트와 포트)에 연결하려 하면 "명령의 네트워크 연결: example.org:443"을 묻습니다. "이번만 허용"은 그 명령 동안, "이 세션 동안 … 연결 허용"은 그 주소만 대화가 끝날 때까지 엽니다. 다른 주소나 웹 검색은 열리지 않습니다.
- 답할 사람이 없는 실행(`blackbear ask`, 질문을 못 보여 주는 편집기)에서는 거부합니다. 사용자는 `execution.unlisted: "deny"`로 묻기를 끌 수 있고, 관리자가 `deny`면 켤 수 없습니다.
- 질문과 답은 격리 밖의 실행 폴더에서 실행마다 바뀌는 무작위 값과 함께 주고받습니다. 그래서 격리 안의 명령이 스스로 허용할 수 없습니다. 감사 기록(`exec.network_asked`)에는 주소의 해시, 포트, 결과만 남습니다.
- 질문에 답하는 동안에도 명령의 시간 제한은 흐릅니다. 오래 두면 명령이 시간 제한으로 끝날 수 있습니다.
- 질문이 잦아지므로 자동 진행을 원하는 조직은 `deny`로 두고 필요한 주소를 `allow`에 넣는 편이 낫습니다.

### `web`: 웹 검색

| 항목                                                     | 설명                                                  |
| -------------------------------------------------------- | ----------------------------------------------------- |
| `search.provider`                                        | `searxng`(내부 서버, `url` 필요) / `brave` / `google` |
| `search.url`, `engines`, `apiKeyEnv`, `cx`, `maxResults` | 서비스별 설정. API 키는 **환경 변수 이름**만 적음     |
| `fallback`                                               | 앞 서비스가 실패하면 차례로 쓸 서비스(최대 3)         |
| `fetch.enabled`                                          | 검색 결과·사용자가 준 주소의 페이지 열기(기본 true)   |
| `fetch.deny`                                             | 열지 않을 도메인                                      |
| `fetch.maxBytes`                                         | 페이지 크기 상한(기본 2MB)                            |

`search`가 없으면 웹 도구는 아예 제공되지 않습니다.

### 그 밖의 항목

| 항목                            | 기본                 | 설명                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.persistence`           | true                 | 대화를 PC에 저장할지                                                                                                                                                                                                                                                                                                                               |
| `session.maxRetentionDays`      | 30                   | 대화 보관 상한(일)                                                                                                                                                                                                                                                                                                                                 |
| `logging.maxRetentionDays`      | 30                   | 로그 보관 상한(일)                                                                                                                                                                                                                                                                                                                                 |
| `attachments.outsideWorkspace`  | true                 | Alt+V로 작업 폴더 밖 파일 첨부 허용                                                                                                                                                                                                                                                                                                                |
| `attachments.maxTextKB`         | 1024                 | 첨부 텍스트 크기 상한(KB)                                                                                                                                                                                                                                                                                                                          |
| `agent.maxIterations`           | 없음                 | 한 요청에서 묻지 않고 모델을 부르는 최대 횟수(상한 200). 적지 않으면 세지 않음. 같은 동작 반복·연속 실패는 항상 따로 막음([ADR 0020](ADR/0020-iteration-limit-and-config.md))                                                                                                                                                                      |
| `agent.askToContinue`           | true                 | 한도에 닿으면 대화형 실행에서 "계속할까요?"를 물음. false면 멈춤([ADR 0020](ADR/0020-iteration-limit-and-config.md))                                                                                                                                                                                                                               |
| `agent.subagents.maxParallel`   | 3                    | 하위 에이전트(`delegate_tasks`, 읽기 전용)가 동시에 도는 수(1~8). LLM 서버가 동시 요청을 처리할 수 있는 만큼. Ollama는 `OLLAMA_NUM_PARALLEL`. 사용자는 낮추기만([ADR 0024](ADR/0024-subagents.md))                                                                                                                                                 |
| `agent.subagents.maxTasks`      | 6                    | 한 번에 맡길 수 있는 작업 수(1~16)                                                                                                                                                                                                                                                                                                                 |
| `agent.subagents.maxIterations` | 20                   | 하위 에이전트 하나의 모델 호출 한도. 닿으면 묻지 않고 멈춤                                                                                                                                                                                                                                                                                         |
| `agent.subagents.model`         | 없음                 | 하위 에이전트가 쓸 모델(같은 서버, `modelProfiles`에 있어야 함). 없으면 대화와 같은 모델                                                                                                                                                                                                                                                           |
| `agent.tasks.maxParallel`       | 2                    | 백그라운드 작업(`/task`)이 동시에 도는 수(0~8, 0이면 끔). 작업마다 따로 대화가 같은 정책·승인 규칙으로 진행되고 같은 LLM 서버에 요청이 갑니다. 사용자는 낮추기만([ADR 0025](ADR/0025-task-queue.md))                                                                                                                                               |
| `agent.systemPrompt`            | 없음                 | 회사 시스템 프롬프트(2만 자까지). 흑곰 기본 다음에 붙어 모든 요청·하위 에이전트·백그라운드 작업에 들어감. 안내일 뿐 강제력은 없으니 꼭 막을 것은 정책·격리로. 확인: `blackbear policy prompt`, 운영 콘솔 정책 화면([ADR 0030](ADR/0030-company-system-prompt.md))                                                                                  |
| `telemetry.otlp`                | 없음                 | 수집기로 지표·추적·감사 기록 보내기([8장](#8-감사와-관측))                                                                                                                                                                                                                                                                                         |
| `updates`                       | 자동(미러가 있을 때) | 새 버전 확인·설치. 정책에 적지 않아도 `policy-signing.json`에 미러(`updates.source`, prepare-policy가 넣음)가 있으면 정책 키로 서명된 릴리스 목록의 새 버전을 흑곰을 끝낼 때 설치(사용자 단위 설치만). 없으면 하지 않음. 끄려면 `"mode": "off"`([7.2](#72-흑곰이-스스로-확인설치-updates-adr-0015), [ADR 0028](ADR/0028-update-notice-default.md)) |
| `defaults.provider`             | 없음                 | 사용자 설정에 LLM 서버가 없거나 정책이 허용하지 않는 주소일 때 쓰는 기본 서버(`server`, `baseUrl`, `model`, `toolCalling`, `contextTokens`, `apiKeyEnv`). `network.model` 안이어야 함. 사용자 기본 설정 `config.json`은 정책 옆에 평문으로([ADR 0027](ADR/0027-admin-defaults.md), [정책 배포 가이드](POLICY_DEPLOYMENT.md#2-정책-원본-쓰기))      |
| `mcp.servers`                   | `{}`                 | 모델이 쓸 MCP 서버(HTTP). 서버마다 `url`, `category`(`read`·`write`·`execute`·`network`, 기본 `execute`: 모드와 승인이 따름), `tools`(이것만), `apiKeyEnv`(토큰 환경 변수 이름), `timeoutMs`. 사용자는 `mcp.disabled`로 빼기만([MCP.md](MCP.md), [ADR 0035](ADR/0035-mcp.md))                                                                      |
| `skills.sources`                | `["admin", "user"]`  | 읽을 스킬 폴더: `admin`(정책 폴더의 `skills`), `user`(`~/.blackbear/skills`), `project`(저장소의 `.blackbear/skills`, 저장소에 딸려 오는 글이라 기본 제외). `[]`이면 끔. 스킬이 있으면 `use_skill` 도구가 따라옴. 사용자는 좁히기만([ADR 0029](ADR/0029-skills.md))                                                                                |

---

## 3. 자주 쓰는 구성 예

필요한 부분만 바꿔 예시 파일에 합치세요. 바꾼 뒤에는 항상 `blackbear policy check`로 확인합니다.

### 3.1 읽기 전용 상담

코드를 읽고 설명만 합니다. 파일을 바꾸거나 명령을 실행하지 않습니다.

```json
"tools": { "allowed": ["current_time", "read_file", "list_dir", "glob_files", "search_text", "git_status", "git_diff", "git_log"] },
"modes": { "allowed": ["plan", "manual"] }
```

### 3.2 일반 개발자 (권장 시작점)

수정은 편집 자동까지, 커밋은 항상 묻습니다. 명령 실행은 끕니다.

```json
"modes": {
  "allowed": ["plan", "manual", "auto-edit"],
  "approval": { "read": "allow", "write": "allow", "commit": "ask", "execute": "ask" }
},
"execution": { "shell": "disabled" }
```

### 3.3 명령 실행 허용 (WSL 격리)

테스트·빌드를 모델이 실행합니다. 명령마다 승인을 받습니다.

```json
"tools": { "allowed": ["...", "run_command"] },
"modes": { "approval": { "execute": "ask" } },
"execution": {
  "shell": "enabled",
  "isolation": ["wsl"],
  "sandbox": { "writable": ["."], "gitWritable": false }
},
"network": { "tools": { "mode": "allowlist", "allow": [{ "host": "registry.npmjs.org", "ports": [443] }] } }
```

PC 준비: WSL에 `sudo apt install bubblewrap`(허용 목록을 쓰면 python3도). `blackbear doctor`가 격리 안에서 바깥 연결이 끊기는지 시험합니다.

### 3.4 격리된 PowerShell (AppContainer)

WSL 없이 Windows 명령과 PowerShell을 격리해 실행합니다.

```json
"execution": {
  "shell": "enabled",
  "isolation": ["appcontainer"],
  "sandbox": { "readable": ["C:\\Program Files\\nodejs"] }
}
```

- 명령은 `cmd.exe`로 실행되고, 모델은 `powershell -NoProfile -Command "..."` 형태로 PowerShell을 부를 수 있습니다(Windows PowerShell 5.1, Windows 기본 설치).
- 실행하는 동안 작업 폴더에 **임시 드라이브 문자**(R:부터 D:쪽으로, 없으면 S:~Z: 중 비어 있는 문자)가 붙고, 명령은 그 드라이브의 루트에서 시작합니다. PowerShell은 현재 위치를 확인하려고 위쪽 폴더를 모두 읽는데 컨테이너는 그 폴더들을 읽을 수 없기 때문입니다. 드라이브 문자는 같은 작업 폴더를 가리킬 뿐이라 **컨테이너가 볼 수 있는 범위는 늘지 않고**, 실행이 끝나면 지웁니다. 실행 중에는 탐색기에도 잠깐 보입니다.
- 그래서 명령 출력의 경로가 `Z:\src\...`처럼 보일 수 있습니다. `..`로 작업 폴더 위로 올라갈 수 없습니다.
- 그대로 적용되는 제한: 네트워크 없음(`network.tools.mode: "allowlist"`면 허용 목록 주소만, [`network.tools`](#networktools-명령의-네트워크격리-안) 참고), 작업 폴더(와 `writable`) 밖 쓰기 불가, `.git` 읽기 전용, 민감 파일 읽기 불가. 실기 자동 테스트로 확인합니다.
- PowerShell 모듈 중 사용자 폴더나 네트워크가 필요한 것(예: `Install-Module`, 프로필 스크립트)은 동작하지 않습니다. `-NoProfile`을 쓰게 하세요.
- PowerShell 7(`pwsh`, 2026-10-31 확인): **zip판**은 그 폴더를 `sandbox.readable`에 넣으면 격리 안에서 동작합니다(작업 폴더 위치·쓰기·목록 정상, `.env`·네트워크 차단 유지). MSI판(같은 실행 파일)도 같을 것으로 보지만 직접 확인하지는 않았습니다. 명령에는 전체 경로를 쓰게 하세요(예: `"C:Toolspwsh7pwsh.exe" -NoProfile -Command ...`). `C:Program FilesPowerShell`(MSI판)은 Node와 같이 관리자 권한으로 한 번 `icacls "C:Program FilesPowerShell" /grant *S-1-15-2-1:(OI)(CI)RX`가 필요합니다. **Microsoft Store·winget 기본 설치(MSIX)판은 쓸 수 없습니다**: 패키지 폴더(`WindowsApps`)는 컨테이너에 열리지 않고 `pwsh` 별칭도 보이지 않습니다.

### 3.5 격리 없이 실행 (예외적인 경우만)

```json
"execution": { "shell": "enabled", "isolation": ["appcontainer", "none"] }
```

- 사용자가 `/sandbox use none`을 골라야 격리 없이 실행됩니다. 상태줄에 빨간 "격리 없음"이 뜹니다.
- 명령이 PC의 모든 파일과 네트워크에 닿습니다. `approval.execute`를 `ask`로 두어 명령마다 확인하게 하세요.

### 3.6 웹 검색

```json
"tools": { "allowed": ["...", "web_search", "web_fetch"] },
"web": {
  "search": { "provider": "searxng", "url": "http://searxng.corp.local:8080" },
  "fallback": [{ "provider": "brave", "apiKeyEnv": "BRAVE_API_KEY" }],
  "fetch": { "deny": ["internal.corp.local"] }
}
```

`network.model.allow`와 별개로, 검색 서비스 주소는 `web` 설정에만 적습니다.

### 3.7 모든 기능 허용 (시험용, 보안상 가장 위험)

[`examples/admin-policy.allow-all.example.json`](../examples/admin-policy.allow-all.example.json)은 정책에 있는 스위치를 모두 연 예시입니다. 어떤 항목을 어떻게 적어야 기능이 열리는지 찾을 때, 그리고 혼자 쓰는 시험 PC에서 기능을 확인할 때 씁니다. **기업 배포용이 아닙니다.** 배포할 정책은 [`admin-policy.example.json`](../examples/admin-policy.example.json)이나, 묻지 않고 계속 진행하게 하려면 [3.8](#38-묻지-않고-계속-진행-경계-안에서-권장)에서 시작하고, 필요한 부분만 이 파일에서 가져오세요.

`blackbear policy check`와 `blackbear doctor`는 이 파일에 "위험한 조합" 경고를 표시합니다(자동 모드 + 격리 없는 명령 실행).

이 파일이 여는 것과 위험:

| 항목                 | 값                                                    | 위험                                                                                            |
| -------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `modelProfiles`      | `"*": { "maxMode": "auto" }`                          | 허용한 서버의 모든 모델이 모든 도구와 자동 모드를 씀                                            |
| `tools.allowed`      | 내장 도구 전부(`run_command`, 웹 포함)                | 모델이 파일 쓰기, 커밋, 명령 실행, 웹 검색을 모두 할 수 있음                                    |
| `modes`              | 네 모드 모두, 모든 범주 `allow`                       | 자동 모드에서는 승인 질문 없이 모두 진행                                                        |
| `execution`          | `shell: enabled`, `isolation: ["none"]`               | **격리 없음(L0)**: 명령이 PC의 모든 파일과 네트워크에 닿음. 화면에 빨간 "격리 없음"이 표시됨    |
| `execution.sandbox`  | `.git` 쓰기, 홈 폴더 보임                             | 격리를 쓸 때(`isolation`에 `wsl` 등을 넣었을 때) 가장 넓은 값                                   |
| `network.tools`      | `allowlist`(npm, PyPI, GitHub), 5432, 목록 밖은 `ask` | 격리 없음에서는 쓰이지 않음. 격리로 바꿨을 때 명령이 나갈 수 있는 곳과 목록 밖 주소 묻기의 예시 |
| `network.model`      | 이 PC의 Ollama·llama.cpp·vLLM, 내부 예시              | 모델 서버는 적은 주소만 허용(와일드카드 없음). `10.0.0.5`는 실제 주소로 바꾸기                  |
| `web`                | 이 PC의 SearXNG(`127.0.0.1:18080`)                    | 검색어가 검색 서버를 거쳐 밖으로 나감. 사용자가 `/search on`을 해야 동작                        |
| `files.deny`         | 비움                                                  | 내장 민감 파일 목록(`.env`, 키 파일 등)은 그대로 막힘                                           |
| `session`, `logging` | 보관 3650일                                           | 대화와 로그가 PC에 오래 남음                                                                    |
| `agent`              | 호출 한도 없음, `askToContinue: true`                 | 진전이 없을 때만 계속할지 물음. `false`로 바꾸면 묻지 않고 멈춤(더 넓어지지 않음)               |

이 파일로도 열리지 않는 것:

- 내장 잠금: 민감 파일 목록, 비밀값 가리기, 페이지 열기는 검색 결과·사용자 메시지의 주소만, 내부망 주소의 페이지 열기 거부
- 설정 없이 켜지지 않는 것: 업데이트(`updates`, 미러 주소가 필요), 수집기 전송(`telemetry.otlp`), 대체 검색 서비스(`web.fallback`, API 키 필요)
- 사용자는 여전히 자기 설정으로 좁힐 수만 있습니다.

격리를 쓰면서 나머지는 모두 열려면 `isolation`을 `["wsl", "appcontainer", "linux", "none"]`처럼 바꿉니다. 이때 기본 실행 위치는 이 PC에서 쓸 수 있는 격리(Windows는 WSL)가 되고, 사용자가 `/sandbox use none`을 골라야 격리 없이 실행됩니다. 이 파일 그대로는 실행 위치가 "격리 없음" 하나뿐이라 `/sandbox` 창의 실행 위치를 바꿀 수 없습니다(창에 "고를 수 있는 것이 이것뿐"으로 표시).

### 3.8 묻지 않고 계속 진행 (경계 안에서, 권장)

사용자는 승인 질문 없이 끝까지 진행하고, 보안은 질문 대신 **경계**로 지키는 구성입니다([ADR 0021](ADR/0021-boundaries-instead-of-questions.md)). 시작점은 [`examples/admin-policy.auto-bounded.example.json`](../examples/admin-policy.auto-bounded.example.json)입니다.

원칙: 경계 안은 묻지 않고 진행하고, 경계 밖은 묻지 않고 거부합니다. 경계는 관리자가 허용 목록으로 정합니다.

| 항목            | 값                                            | 효과                                                                                                     |
| --------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `modes`         | 자동 모드까지 허용, 모든 범주 `allow`         | 자동 모드에서 읽기·쓰기·커밋·명령·웹을 묻지 않고 진행                                                    |
| `execution`     | `isolation: ["wsl", "appcontainer", "linux"]` | 명령은 **항상 격리 안에서** 실행. `none`(격리 없음)은 넣지 않음                                          |
| `network.tools` | `allowlist`에 내부 미러만                     | 명령은 내부 미러에만 나감(WSL·Linux는 중계기, AppContainer는 프록시). 그 밖의 주소는 묻지 않고 거부      |
| `network.model` | 로컬 LLM 서버만                               | 대화 내용은 내부 서버로만 감                                                                             |
| `web`           | 자체 SearXNG                                  | 사용자가 `/search on`을 하면 검색어가 SearXNG를 거쳐 밖으로 나감. 열 수 있는 페이지는 검색 결과의 주소뿐 |
| `agent`         | 호출 한도 없음, `askToContinue: true`         | 진전이 없을 때(같은 동작 반복, 연속 실패)만 계속할지 물음                                                |

Windows에서 실행 위치 고르기:

- **WSL(기본)**: 패키지 설치처럼 네트워크가 필요한 명령도 내부 미러로 실행됩니다. PC 준비는 [3.3](#33-명령-실행-허용-wsl-격리)을 보세요.
- **AppContainer**: WSL이 없는 PC용입니다. 0.8.2부터 같은 허용 목록으로 내부 미러에 나갈 수 있어(프록시를 따르는 도구만), 패키지 설치도 됩니다. 사용자가 `/sandbox use appcontainer`로 고르고, 쓰는 도구 폴더(Node, Python 등)를 `sandbox.readable`에 넣습니다([3.4](#34-격리된-powershell-appcontainer)).
- WSL 격리를 쓸 수 없는 PC에서 WSL이 기본이면 명령 실행이 실패합니다. 그런 PC가 많으면 `isolation`을 `["appcontainer"]`로 두세요.

모델이 막힌 곳에 계속 부딪히지 않도록, 차단된 도구와 명령의 연결 오류에는 "같은 시도를 되풀이하지 말라"는 안내가 붙고, 기본 시스템 프롬프트도 같은 내용을 알립니다. 그래도 차단이 되풀이되면 진전 감지가 계속할지 묻습니다.

예시 주소(`10.0.0.5`, `*.corp.local`)는 실제 주소로 바꾸고, `blackbear policy check`로 "위험한 조합" 경고가 없는지 확인하세요.

---

## 4. 검사와 서명

### 검사

```bash
blackbear policy check policy.json          # 모드별로 무엇이 자동·승인·금지인지 표
blackbear policy check old-policy.json --json > policy.json   # 예전 형식을 새 형식으로
```

`policy check`는 서명 전 원본(평문 JSON)을 검사합니다. 서명된 파일은 PC에 둔 뒤 `blackbear doctor`로 확인합니다.

### 서명 (권장)

서명하면 정책이 중간에 바뀌거나 예전 버전으로 되돌려지는 것을 막을 수 있습니다.

> 처음부터 순서대로 하는 방법과, 정책 원본과 키 폴더만 주면 검사·버전·서명·정책 서버 주소까지 한 번에 하는 `prepare-policy` 스크립트는 [정책 배포 가이드](POLICY_DEPLOYMENT.md)에 있습니다. 아래는 손으로 하는 방법입니다.

```bash
# 1) 키 만들기 (한 번). 개인 키는 이 관리 PC에만 보관
blackbear policy keygen ./keys corp-2026
#    → ./keys/corp-2026.private.pem (비밀), ./keys/policy-signing.json (배포)

# 2) 정책 서명: 버전은 바꿀 때마다 올리고, 만료일은 6~12개월 뒤
blackbear policy sign policy.json ./keys/corp-2026.private.pem corp-2026 1 2027-06-30
#    → policy.signed.json 을 PC에 policy.json 이름으로 배포
```

서명된 정책이 거부되는 경우(모두 **기본 거부**로 처리):

| 사유               | 원인                                                              |
| ------------------ | ----------------------------------------------------------------- |
| 서명 불일치        | 파일이 바뀜, 다른 키로 서명                                       |
| 모르는 키          | `policy-signing.json`에 없는 키 ID                                |
| 만료               | 만료일이 지남. 만료 14일 전부터 화면에 경고                       |
| 아직 유효하지 않음 | 발급 시각이 미래(PC 시계 5분 이상 차이)                           |
| 버전이 낮음        | `minPolicyVersion`보다 낮거나, 이 PC가 본 가장 높은 버전보다 낮음 |
| 서명 없음          | `policy-signing.json`이 있는데 평문 정책                          |

운영 규칙:

- 정책을 바꿀 때마다 **버전을 1씩 올립니다.** 같은 버전으로 다른 내용을 배포하지 마세요.
- **만료 전에 다시 서명**해 배포합니다. 내용이 같아도 버전을 올려 서명합니다.
- 오래된 정책을 확실히 막으려면 `policy-signing.json`의 `minPolicyVersion`을 올려 배포합니다.
- 개인 키가 유출되면: 새 키를 만들고, 새 `policy-signing.json`과 새 키로 서명한 정책을 함께 배포합니다.

---

## 5. 처음 배포하기

| 방법                                                         | 프로그램                                                                                                                      | 정책                                                                                                                                                                       |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **MSI, PC 전체**                                             | `msiexec /i Blackbear-<버전>-x64.msi /qn POLICYDIR=\\서버\blackbear\policy\`                                                  | `POLICYDIR`의 `policy*.json`을 `C:\ProgramData\Blackbear`로 복사(관리형 권한). `POLICYDIR`이나 `ALLUSERS=1`이 있으면 PC 전체 설치(`Program Files`), 업데이트는 새 MSI 배포 |
| 배포 도구 (Intune·SCCM·GPO)                                  | 위 MSI 명령을 그대로 등록                                                                                                     | 같음                                                                                                                                                                       |
| **사용자 설치 (권장)**: 한 줄 설치, MSI 두 번 눌러 설치, zip | `%LOCALAPPDATA%\Programs\Blackbear`, 관리자 권한 불필요, 흑곰이 스스로 업데이트([ADR 0032](ADR/0032-one-install-location.md)) | 관리자가 `install-policy.cmd policy.json policy-signing.json` 실행, 또는 한 줄 설치의 정책 서버                                                                            |
| Linux                                                        | tar.gz의 `install.sh` 또는 한 줄 설치                                                                                         | `sudo ./install-policy.sh policy.json policy-signing.json` (`/etc/blackbear`)                                                                                              |

- `POLICYDIR` 폴더에는 배포할 두 파일(`policy.json`, `policy-signing.json`)만 두세요. 서명 전 원본도 이름이 `policy`로 시작하면 함께 복사됩니다.
- **개인 모드**([ADR 0033](ADR/0033-personal-mode.md)): 정책 폴더에 회사 정책도, 공개 키(`policy-signing.json`)도 없는 PC에서는 사용자가 `blackbear personal on`으로 자기 정책을 켤 수 있습니다. 정책이나 공개 키가 있으면 쓸 수 없습니다. 정책을 깔기 전에도 막으려면 정책 폴더(`C:\ProgramData\Blackbear`, `/etc/blackbear`)에 빈 파일 `no-personal-mode`를 두세요(관리자만 쓸 수 있는 폴더).
- 설치 직후 한 PC에서 `blackbear doctor`로 "관리형", "서명 확인됨"을 확인한 뒤 전체로 넓히세요.

자세한 명령은 [배포 가이드 7장](DEPLOYMENT_GUIDE.md#7-pc-설치와-정책-배포)에 있습니다.

---

## 6. 네트워크로 정책 업데이트

정책 변경을 PC마다 손으로 하지 않고 네트워크로 보내는 방법입니다.

### 6.1 원칙

1. **정책은 서명해서 보냅니다.** 서명이 있으면 전달 경로(파일 서버, 배포 도구)가 뚫려도 바뀐 정책은 기본 거부됩니다.
2. **공개 키 파일(`policy-signing.json`)은 정책과 같은 경로로 자동 갱신하지 않습니다.** 같은 경로로 키까지 바꿀 수 있으면 서명의 의미가 없어집니다. 키는 MSI나 배포 도구로, 키를 바꿀 때만 따로 보냅니다.
3. **PC에 쓰는 일은 관리자 권한(SYSTEM)이 합니다.** 정책 폴더는 일반 사용자가 쓸 수 없어야 관리형입니다.
4. **실패하면 막힙니다(fail closed).** 잘못된 정책이 가면 그 PC의 흑곰은 아무것도 하지 못합니다. 한두 대에 먼저 보내 확인하세요.
5. 흑곰은 시작할 때 정책을 읽습니다. 새 정책은 **흑곰을 다시 시작하면** 적용됩니다.

### 6.2 지금 되는 방법

| 방법                      | 어떻게                                                                                                          | 맞는 곳                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| A. 배포 도구로 파일 배포  | Intune(Win32 앱·스크립트)·SCCM(패키지)·GPO(파일 기본 설정)로 `policy.json`을 `C:\ProgramData\Blackbear\`에 복사 | 이미 배포 도구가 있는 회사   |
| B. MSI와 함께             | 새 버전 MSI를 배포할 때 `POLICYDIR`을 함께 지정                                                                 | 버전 업데이트와 함께 바꿀 때 |
| C. 예약 작업으로 가져오기 | SYSTEM 예약 작업이 내부 파일 서버에서 주기적으로 `policy.json`을 복사                                           | 배포 도구가 없는 회사        |
| D. Linux                  | 구성 관리 도구(Ansible 등)나 root cron으로 `/etc/blackbear/policy.json` 교체                                    | Linux PC                     |

**C. 예약 작업 예** (Windows, 관리자 PowerShell에서 한 번 등록):

```powershell
# 파일 서버의 서명된 정책을 4시간마다 가져옵니다. 키 파일은 가져오지 않습니다.
$script = @'
$src = '\\fileserver\blackbear\policy\policy.json'
$dst = Join-Path $env:ProgramData 'Blackbear\policy.json'
if ((Test-Path $src) -and ((Get-FileHash $src).Hash -ne (Get-FileHash $dst -ErrorAction SilentlyContinue).Hash)) {
  Copy-Item $src "$dst.new" -Force
  Move-Item "$dst.new" $dst -Force
}
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
$action  = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -EncodedCommand $encoded"
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 4)
Register-ScheduledTask -TaskName 'Blackbear policy sync' -Action $action -Trigger $trigger -User 'SYSTEM' -RunLevel Highest
```

- 파일 서버 폴더는 **관리자만 쓸 수 있게** 하고, PC 계정(도메인 컴퓨터)은 읽기만 줍니다.
- 예약 작업이 SYSTEM으로 쓰므로 정책 폴더의 관리형 권한이 유지됩니다.
- 복사한 뒤 한 PC에서 `blackbear doctor`로 서명·버전을 확인하세요.

### 6.3 흑곰이 정책 서버에서 직접 받기 (ADR 0016)

내부 웹 서버에 서명된 정책 파일 하나를 올려 두면, 각 PC의 흑곰이 시작할 때 받아 옵니다. 서버 프로그램은 필요 없습니다(정적 파일). 서버를 띄우고 정책을 올리는 방법(Windows·Linux, IIS·nginx·흑곰 자체 서버, https)은 [운영 서버 가이드](SERVER_OPERATIONS.md)에 있습니다.

1. 정책 서버 주소를 **서명 공개 키 파일**(`policy-signing.json`)에 넣어 배포합니다(처음 한 번, MSI `POLICYDIR`이나 배포 도구로):

   ```json
   {
     "keys": [{ "kid": "corp-2026", "publicKey": "..." }],
     "minPolicyVersion": 0,
     "remote": { "url": "https://policy.corp.local/blackbear/policy.json", "refreshMinutes": 60 }
   }
   ```

2. 정책을 바꿀 때마다 버전을 올려 서명하고(`blackbear policy sign`), 그 결과 파일을 서버의 그 주소에 올립니다.
3. 각 PC는 마지막 확인에서 `refreshMinutes`(5~1440, 기본 60)가 지났으면 흑곰을 시작할 때 **최대 3초** 기다려 받습니다. 넘거나 실패하면 가진 사본으로 바로 시작합니다. `blackbear policy pull`은 지금 바로 받습니다. `doctor`는 항상 받아 보고 결과를 보여 줍니다.

동작 규칙:

- 받은 파일은 **서명·만료·롤백 검사를 통과해야만** 사용자 폴더(`~/.blackbear/policy-remote.json`)에 저장됩니다. 리디렉션은 따르지 않고 1MB를 넘으면 받지 않습니다.
- 정책 폴더의 `policy.json`과 서버 사본 중 **검사를 통과한 것 가운데 버전이 높은 쪽**을 씁니다. `doctor`·`policy show`·`/status`에 "정책 서버 사본"으로 표시됩니다.
- 서버에 못 닿으면 마지막 사본을 만료 전까지 씁니다. 만료되면 정책 폴더의 파일로 돌아가지만, 그 파일이 이미 본 버전보다 낮으면 롤백으로 거부되어 기본 거부가 됩니다. **정책 폴더의 파일도 같은 버전으로 함께 갱신해 두면** 서버가 오래 멈춰도 그 파일로 이어 갑니다.
- 서버가 뚫려도 개인 키 없이는 유효한 정책을 만들 수 없고, 사용자가 사본을 지우거나 바꿔도 정책이 넓어지지 않습니다.
- 급히 권한을 회수해야 할 때를 대비해 만료 기간과 `refreshMinutes`를 짧게 두는 것이 좋습니다. 서버가 응답을 숨기면 마지막 사본이 만료될 때까지 그 정책이 유지되기 때문입니다.
- 감사 로그: `security.policy.remote_fetched`(성공 여부, 버전, 실패 사유). 주소는 남기지 않습니다.

---

## 7. 네트워크로 흑곰 업데이트

### 7.1 지금 되는 방법

| 설치 방식    | 업데이트 방법                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| MSI, PC 전체 | 새 버전 MSI를 같은 방식(배포 도구 또는 `msiexec /i ... /qn`)으로 배포. 이전 버전은 자동으로 교체되고, 낮은 버전으로 되돌리는 설치는 거부됨 |
| 사용자 설치  | 정책 `updates`가 켜져 있으면 흑곰이 스스로(사용자 MSI는 새 MSI로). 또는 한 줄 설치를 다시 실행(내부 미러의 `latest.txt`가 가리키는 버전)   |
| Linux        | 한 줄 설치 재실행 또는 구성 관리 도구로 tar.gz 배포                                                                                        |

**내부 미러 만들기**: 운영 서버 키트(릴리스의 `server-kit.zip`)의 `make-mirror`로 릴리스 파일에서 바로 만들 수 있습니다. 서버 실행, https, IIS·nginx, 자동 시작은 [운영 서버 가이드](SERVER_OPERATIONS.md)를 따르세요. 개발 PC(저장소)에서는 다음처럼 미러 폴더를 만들어 웹 서버 한 폴더(예: `https://files.corp.local/blackbear/`)에 그대로 올립니다.

```bash
npm run package:msi                                            # dist/release 에 배포 파일
npm run mirror -- https://files.corp.local/blackbear          # dist/mirror 에 미러 폴더
```

같은 폴더에 다시 실행하면 새 버전 파일이 더해지고(예전 버전 파일·체크섬은 유지) `latest.txt`가 새 버전으로 바뀝니다. 폴더 내용:

| 파일                              | 내용                                           |
| --------------------------------- | ---------------------------------------------- |
| `latest.txt`                      | 배포할 버전 한 줄(예: `0.3.0`)                 |
| `Blackbear-<버전>-win-x64.zip` 등 | 릴리스 파일                                    |
| `SHA256SUMS.txt`                  | 체크섬. 맞지 않으면 설치하지 않음              |
| `get.ps1`, `get.sh`               | 한 줄 설치 스크립트. **미러 주소가 들어 있음** |

- 새 버전을 배포하려면 파일을 올리고 **`latest.txt`만 바꾸면** 됩니다. 문제가 있으면 `latest.txt`를 이전 버전으로 돌립니다(이미 설치한 PC는 다시 설치해야 되돌아감).
- 사용자 PC: `irm https://files.corp.local/blackbear/get.ps1 | iex` (Linux: `curl -fsSL https://files.corp.local/blackbear/get.sh | sh`). 특정 버전은 `$env:BLACKBEAR_VERSION='0.3.0'`를 먼저 지정합니다.
- 미러 주소는 `https`를 권장합니다. 설치 파일과 체크섬을 같은 서버에서 받으므로, 미러 서버 자체가 바뀌면 막지 못합니다. 흑곰의 `blackbear update`는 서명된 릴리스 목록으로 이것을 막을 수 있습니다(7.2).
- 정책은 업데이트와 무관하게 유지됩니다(`C:\ProgramData\Blackbear`는 MSI 제거·교체 때도 남음).

**권장 순서**: 시험 PC 몇 대 → 일부 부서 → 전체. 새 버전이 정책 형식을 바꾸는 경우는 릴리스 설명에 적습니다(지금까지 형식 변경은 예전 형식을 자동 변환).

### 7.2 흑곰이 스스로 확인·설치 (`updates`, ADR 0015)

흑곰은 내부 미러에서 새 버전을 확인합니다. 정책에 `updates`를 적지 않아도 `policy-signing.json`에 미러(`updates.source`, `prepare-policy`가 넣음)가 있으면 **자동 설치(`auto`)가 기본**입니다([ADR 0028](ADR/0028-update-notice-default.md)). 미러가 없거나 `"mode": "off"`면 흑곰은 업데이트를 찾으러 어디에도 접속하지 않습니다. 처음부터 순서대로 하는 방법은 [텔레메트리·업데이트 설정 가이드](TELEMETRY_AND_UPDATES.md)에 있습니다.

```json
"updates": {
  "mode": "notify",
  "source": "https://files.corp.local/blackbear",
  "keys": [{ "kid": "corp-2026", "publicKey": "<policy-signing.json의 publicKey>" }],
  "version": "0.4.0",
  "checkIntervalHours": 1
}
```

| 항목                 | 기본                                     | 설명                                                                                                                                                                                        |
| -------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`               | 없음                                     | 없으면: `policy-signing.json`에 미러가 있을 때 `auto`(정책 키로 서명 확인), 없으면 꺼짐 · `off` 접속 안 함 · `notify` 시작할 때 확인해서 입력창 위에 알림 · `auto` 흑곰을 끝낼 때 자동 설치 |
| `source`             | `policy-signing.json`의 `updates.source` | `npm run mirror`로 만든 미러 폴더 주소. 이 주소 밖으로는 접속하지 않고, 리디렉션도 따르지 않음                                                                                              |
| `keys`               | 없음(기본 auto면 정책 공개 키)           | 릴리스 목록 서명 공개 키. 있으면 서명된 `release.json`만 믿음. **`auto`는 키가 있어야 함**                                                                                                  |
| `version`            | 없음                                     | 이 버전까지만(버전 고정). 시험이 끝난 버전만 퍼뜨릴 때                                                                                                                                      |
| `checkIntervalHours` | 1                                        | 확인 간격(1~168시간). 확인이 실패하면 10분 뒤 다시 시도                                                                                                                                     |

**서명된 릴리스 목록(`release.json`)**: 미러 서버가 뚫려도 바뀐 파일을 설치하지 않게 하는 목록입니다. 자동 설치(`auto`)에 꼭 필요합니다.

- 서버 키트를 쓰면 손으로 만들 필요가 없습니다.
  1. 서버에서 `make-mirror`를 실행합니다.
  2. 관리 PC에서 `prepare-policy`를 실행합니다.
  3. 서버에서 `publish-policy`를 실행합니다.
- 이 순서로 하면 정책 키로 서명한 목록이 미러 폴더에 놓입니다. **새 버전마다 이 순서를 지키세요**([텔레메트리·업데이트 설정 가이드 2.1](TELEMETRY_AND_UPDATES.md#21-파일-세-개와-순서-꼭-이-순서로)).
- 서버 키트 없이 직접 만들 때만 아래 명령을 씁니다.

```bash
blackbear release sign <미러 폴더> ./keys/corp-2026.private.pem corp-2026 2027-06-30
# → <미러 폴더>/release.json. latest.txt·SHA256SUMS.txt가 있는 폴더여야 하며, 새 버전마다 다시 서명
```

**사용자에게 보이는 것**:

- `auto`이고 사용자 설치이면, 흑곰 시작 시 화면이 뜨기 전에 확인하고(5초 제한, 10분 안에 실패했으면 건너뜀) 서명된 새 버전이 있으면 바로 설치한 뒤 새 버전으로 다시 시작합니다(0.10.2부터, [ADR 0039](ADR/0039-update-at-start.md)). 설치하지 못하면(다른 흑곰 창이 열려 있음 등) 지금 버전으로 시작합니다.
- 그 밖에는 시작 시 확인 간격이 지났으면 백그라운드에서 확인하고(시작을 늦추지 않음, 5초 제한), 새 버전이 있으면 입력창 위 오른쪽에 "새 버전 x.y.z 준비됨 · 다시 시작하면 적용"(자동 설치, 사용자 설치) 또는 "새 버전 x.y.z 있음"(MSI·notify).
- `blackbear update check`: 확인만. `blackbear update`: 받아서 확인(서명·체크섬)한 뒤 바로 설치합니다. 다른 흑곰 창이 열려 있으면(Windows) 설치하지 않고 닫으라고 알립니다. 설치에 실패하면 이전 버전을 그대로 둡니다.
- `auto`: 흑곰을 시작할 때와 끝낼 때 같은 과정을 묻지 않고 실행합니다.
- 사용자 설정 `updates.notify: false`로 알림만 끌 수 있습니다(확인을 켜거나 미러를 바꿀 수는 없음).
- `doctor`, `/status`, `policy show`에 설정과 상태가 나옵니다. 감사 로그에는 버전·서명 여부·결과만 남습니다(주소 없음).

**설치 방식별**:

| 설치 방식              | `blackbear update`                                                    |
| ---------------------- | --------------------------------------------------------------------- |
| 사용자 설치(zip·한 줄) | 설치 폴더에 새 버전 설치. PATH는 바꾸지 않음                          |
| MSI(관리자)            | 설치하지 않음. "관리자 배포로 업데이트됩니다" 안내 → 7.1의 MSI 재배포 |
| 저장소에서 개발 실행   | 설치하지 않음                                                         |

MSI로 배포한 회사는 `mode: "notify"`로 새 버전 소식만 알리고, 실제 교체는 배포 도구로 하는 구성을 권장합니다.

### 7.3 코드 서명

지금 MSI와 실행 파일에는 Windows 코드 서명(Authenticode)이 없습니다. 내려받아 실행하면 SmartScreen 경고가 뜨거나 보안 솔루션이 막을 수 있습니다. 배포 도구로 설치하면 대개 문제가 없지만, 회사 정책상 서명된 프로그램만 허용한다면 코드 서명 인증서가 필요합니다.

---

## 8. 감사와 관측

| 일                | 방법                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| 감사 기록 위치    | 각 PC `~/.blackbear/logs`. 해시·개수·시간·이름만 있고 질문·코드·파일 내용은 없음                   |
| 변조 검사         | `blackbear audit verify`(이상 시 종료 코드 1). 기록마다 앞 기록의 해시를 이어 붙인 체인            |
| PC 밖에 사본 두기 | `telemetry.otlp.auditLogs: true` → 감사 기록을 수집기(OTLP logs)로도 보냄                          |
| 지표·추적         | `telemetry.otlp.endpoint`(예: `https://otel.corp.local:4318`), 토큰은 `headersEnv`로 환경 변수에서 |

```json
"telemetry": {
  "otlp": {
    "endpoint": "https://otel.corp.local:4318",
    "headersEnv": { "Authorization": "OTEL_TOKEN" },
    "auditLogs": true
  }
}
```

감사 체인은 비밀 키가 없어 모든 기록을 다시 계산해 쓰는 것까지는 막지 못합니다. 중요한 환경이면 `auditLogs`로 PC 밖에 사본을 두세요.

---

## 9. 점검표와 문제 해결

### 정책을 바꿀 때마다

- [ ] `blackbear policy check policy.json`으로 모드별 동작 확인
- [ ] 버전을 올려 서명(`policy sign`), 만료일 확인
- [ ] 시험 PC 한 대에 배포 → 흑곰 재시작 → `blackbear doctor`에서 "관리형", "서명 확인됨 · 버전 N"
- [ ] 바꾼 기능을 직접 시험(예: 막은 도구가 안 보이는지 `/status`)
- [ ] 전체 배포

### 자주 나오는 문제

| 증상                                                | 원인과 조치                                                                                                                                                                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "관리자 정책이 없어 기본 거부"                      | 정책 경로·파일 이름 확인                                                                                                                                                                                                                  |
| "비관리형" 경고                                     | 정책 폴더를 일반 사용자가 쓸 수 있음. MSI·`install-policy`·SYSTEM 작업으로 다시 배포                                                                                                                                                      |
| "서명이 일치하지 않습니다"                          | 전달 중 파일이 바뀌었거나 다른 키로 서명. 다시 서명해 배포                                                                                                                                                                                |
| "만료"                                              | 다시 서명(버전 올림)해 배포. 만료 14일 전부터 경고가 뜸                                                                                                                                                                                   |
| "버전이 낮음"(rollback)                             | 예전 파일이 배포됨. 최신 서명 파일로 교체                                                                                                                                                                                                 |
| 정책을 바꿨는데 그대로                              | 흑곰을 다시 시작하지 않음, 또는 예약 작업이 아직 돌지 않음                                                                                                                                                                                |
| 명령 실행이 안 됨                                   | `execution.shell: "enabled"`, `tools.allowed`에 `run_command`, 모드가 Plan이 아님, `doctor`의 격리 항목                                                                                                                                   |
| AppContainer 명령이 업무용 앱과 충돌(드라이브 문자) | 흑곰은 쓰고 있는 문자와 **기억된 네트워크 드라이브**(연결이 끊겨 있어도)는 쓰지 않고 R:부터 고릅니다. 업무용 앱이 그때그때 만드는 문자와 겹치면, 환경 변수 `BLACKBEAR_APPCONTAINER_DRIVES`로 쓸 문자를 정하세요(예: `PQ`, 그 문자들만 씀) |
| AppContainer에서 도구(node 등)를 못 찾음            | `sandbox.readable`에 설치 폴더 추가, `C:\Program Files` 아래면 한 번 권한 부여([README](../README.md#명령-실행-run_command-adr-0006))                                                                                                     |

사용자에게 문제를 받을 때는 `blackbear doctor` 결과와 화면의 오류 코드(`BB_...`)를 받으세요. 로그에는 대화 내용이 없으므로 그대로 받아도 됩니다.
