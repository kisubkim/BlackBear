# Blackbear 보안 아키텍처

- 문서 상태: 초안 v0.1 (2026-10-23)
- 관련: [THREAT_MODEL](THREAT_MODEL.md) · [ADR 0002](ADR/0002-security-policy.md)

## 1. 용어: 결정과 집행

| 용어                           | 의미                                            | Blackbear 구성 요소                      |
| ------------------------------ | ----------------------------------------------- | ---------------------------------------- |
| PDP (Policy Decision Point)    | 요청을 보고 allow / deny / ask를 **결정**       | `policy` 패키지(순수 함수)               |
| PEP (Policy Enforcement Point) | 결정을 **앱 코드 안에서** 적용하는 관문         | 프로바이더 요청 직전 검사, 도구 디스패처 |
| OS 집행 어댑터                 | 커널·방화벽·샌드박스로 **프로세스 밖에서** 강제 | `sandbox` 패키지(플랫폼별)               |

### 1.1 집행 수준

모든 통제에 다음 수준 중 하나를 붙이고, `doctor`와 `policy show`에 표시합니다.

| 수준             | 의미                                                   | 우회 가능성                                                                  |
| ---------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| L0 문서          | 설계만 있음                                            | 강제 없음                                                                    |
| L1 앱 내부       | Blackbear 코드가 스스로 지킴                           | Blackbear 프로세스 안의 다른 코드(의존성), 자식 프로세스, 사용자가 우회 가능 |
| L2 자식 격리     | Blackbear가 띄운 자식 프로세스를 OS가 제한             | Blackbear 본 프로세스 자체는 제한하지 않음                                   |
| L3 프로세스 트리 | 관리자가 설치한 OS 정책이 Blackbear와 모든 자식을 제한 | 관리자 권한 사용자만 해제 가능                                               |

**원칙: L1 통제를 "차단한다"고 표현하지 않습니다.** 사용자 문구는 "Blackbear는 요청을 보내지 않습니다"처럼 행위 주체를 분명히 합니다. 통제는 해당 수준의 집행이 *구현되고 자동 테스트가 있을 때*만 효과가 있다고 기재합니다.

## 2. 통제 현황표

Phase 3 종료 시점(2026-10-24) 기준입니다.

| 통제                                          | 목표 수준         | 현재 수준                           | 테스트                 | 비고                                                                    |
| --------------------------------------------- | ----------------- | ----------------------------------- | ---------------------- | ----------------------------------------------------------------------- |
| LLM 엔드포인트 허용 목록(모델 트래픽)         | L1 + (관리형) L3  | L1                                  | 있음                   | 요청마다 재검사, 리다이렉트 거부                                        |
| 정책 없음/무효 시 전체 거부                   | L1                | L1                                  | 있음                   |                                                                         |
| 사용자 설정이 관리자 제한을 못 넓힘           | L1                | L1                                  | 있음(속성 테스트 포함) |                                                                         |
| v1 → v2 정책 변환이 넓어지지 않음             | L1                | L1                                  | 있음(속성 테스트)      | 모든 모델 최대 모드 plan, 쓰기·커밋·실행 deny                           |
| 모델 허용 목록·모델 보안 프로필               | L1                | L1                                  | 있음                   | 프로필 없는 모델 사용 불가, `/model` 전환도 검사·감사                   |
| 모드에 따른 도구 범주 제한                    | L1                | L1                                  | 있음                   | Plan은 문서만 쓰기, 명령·커밋 없음(ADR 0007)                            |
| 명령 실행 기본 비활성                         | L1                | L1                                  | 있음                   | 관리자 `execution.shell: "enabled"`일 때만 `run_command` 제공(ADR 0006) |
| 명령 실행 격리(파일·`.git`·민감 파일·interop) | L2                | L2(WSL·Linux bubblewrap)            | 있음(WSL 실기 테스트)  | 격리 없음(`none`)은 관리자가 허용할 때만, L0으로 표시                   |
| 웹 검색·페이지 열기 기본 꺼짐                 | L1                | L1                                  | 있음                   | 관리자 `web.search` + 사용자 `/search on`일 때만(ADR 0009)              |
| 페이지 열기 주소 제한·사내망 주소 거부        | L1                | L1                                  | 있음(가짜 서버 테스트) | 검색 결과·사용자 메시지의 주소만, DNS 고정, 검색어는 해시만 기록        |
| 자식 프로세스 네트워크 제한(도구 트래픽)      | L2                | L2(격리 시), L0(`none`)             | 있음(WSL 실기 테스트)  | 기본 차단, 허용 목록은 프록시·지정 포트 전달(ADR 0006)                  |
| 도구 실행 승인(allow/deny/ask)                | L1                | L1                                  | 있음                   | 범주별 규칙(현재 read), 비대화형은 ask → 거부                           |
| 민감 파일 접근 거부(읽기·목록·검색·Git)       | L1                | L1                                  | 있음(우회 시나리오)    | 경로 이름 기준. 하드 링크·복사본은 못 막음                              |
| 도구 결과 비밀값 가리기                       | L1                | L1                                  | 있음                   | 패턴 기반, 완전하지 않음(경로 거부가 1차 방어)                          |
| Git 조회 시 저장소 설정 기반 명령 실행 없음   | L1(프로세스 부재) | L1                                  | 있음                   | git 실행 파일을 쓰지 않음(ADR 0004)                                     |
| 로그 마스킹                                   | L1                | L1                                  | 있음                   |                                                                         |
| 세션 저장 관리자 비활성화·보존 기간           | L1                | L1                                  | 있음                   | 저장 거부·자동 삭제                                                     |
| 세션 DB 파일 보호                             | L3(OS 권한)       | POSIX 0700/0600, Windows 프로필 ACL | 일부                   | 평문 저장, 암호화 없음                                                  |
| 감사 이벤트                                   | L1                | L1                                  | 일부                   | 무결성(변조 방지) 없음                                                  |
| 관리자 정책 파일 보호                         | L3(OS ACL)        | 미검증                              | 없음                   | 설치 프로그램 필요                                                      |
| 서명된 관리자 정책                            | L1                | L0                                  | 없음                   | 향후 기업판                                                             |

## 3. 정책 모델

### 3.1 계층과 우선순위

```
1. 내장 잠금 (코드 상수, 변경 불가)
2. 관리자 정책 (시스템 경로, 향후 서명)
3. 모델 보안 프로필 (관리자 정책 안에 정의)
4. 모드 (Plan/수동/편집 자동/자동, ADR 0007)
5. 사용자 설정 (좁히기만)
6. 기본값 = 거부
```

결정 규칙

- 아래 계층은 위 계층이 허용한 범위의 **부분집합**만 만들 수 있습니다.
- 같은 계층 안에서는 deny > ask > allow.
- 결정은 결정적(deterministic)입니다. 입력 목록은 정규화·정렬 후 평가합니다.
- 관리자 정책이 _존재하지만 무효_(스키마 위반, 서명 불일치, 만료)면 기본 거부로 동작하고 감사 이벤트를 남깁니다.

### 3.2 정책 스키마 v2

원칙: **집행하는 항목만 스키마에 둡니다.** 정책 파일에 적었는데 실제로는 지켜지지 않는 항목이 있으면 관리자가 보호받는다고 오해하기 때문입니다. 알 수 없는 키는 오류(=기본 거부)이므로, 미래 항목을 미리 적은 정책은 거부됩니다.

구현된 v3 ([ADR 0007](ADR/0007-unified-modes.md), `packages/policy/src/schema.ts`. v1·v2는 `policy-file.ts`에서 같은 의미로 변환)

```jsonc
{
  "schemaVersion": 3,
  "network": {
    "model": {
      "allow": [{ "url": "https://llm.corp.local/v1" }],
      "deny": ["openai.com"],
      "requireTls": true,
    },
    "tools": { "mode": "deny-all" }, // 자식 프로세스: deny-all | allowlist (ADR 0006)
  },
  "modelProfiles": {
    // 모델 허용 목록 겸 프로필
    "Qwen/Qwen2.5-Coder-32B-Instruct": {
      "maxMode": "auto", // research | plan | manual | auto-edit | auto (기본 auto)
      "tools": ["current_time", "read_file", "search_text"],
      "maxIterations": 8,
    },
    "*": { "maxMode": "plan", "tools": [] }, // 그 밖의 모든 모델(생략하면 목록 밖 모델 사용 불가)
  },
  "tools": {
    "allowed": ["current_time", "read_file", "list_dir", "glob_files", "search_text", "git_status"],
  },
  "modes": {
    "allowed": ["plan", "manual", "auto-edit"], // 생략 = 전부, plan은 항상
    "approval": { "read": "ask" }, // read·write·commit·execute: allow(기본, 모드대로) | ask | deny
  },
  "files": { "deny": ["**/*.sqlite", "/infra/secrets/**"] }, // Phase 3: 내장 목록에 추가
  "session": { "persistence": true, "maxRetentionDays": 30 },
  "agent": { "maxIterations": 8 },
}
```

- 진전이 없는 요청(같은 동작이 같은 결과를 4번, 두 동작을 번갈아 되풀이, 연속 실패 5번)은 사용자에게 계속할지 묻고 기다립니다. 답할 사람이 없거나 관리자가 묻기를 끄면(`agent.askToContinue: false`) 멈춥니다. 모델 호출 한도(`agent.maxIterations`)는 정했을 때만 세는 선택 항목이고, 대화형 실행에서 한도에 닿으면 사용자에게 계속할지 묻고 동의한 만큼만 더 진행합니다. 관리자는 `agent.askToContinue: false`로 한도를 멈춤으로 바꿀 수 있습니다([ADR 0020](ADR/0020-iteration-limit-and-config.md)).
- `ask_user`(모델의 선택지 질문)는 관리자 정책이 있으면 기본으로 켜집니다(`tools.askUser`, 기본 `true`). 파일·명령·네트워크 접근이 없는 도구라서입니다. 관리자는 `false`로, 사용자는 `restrictions.disabledTools`로 끌 수 있습니다([ADR 0019](ADR/0019-ask-user.md)).
- 명령의 네트워크에서 허용 목록 밖 주소는 기본으로 묻지 않고 거부합니다. 관리자가 `network.tools.unlisted: "ask"`로 두면 WSL·Linux 격리에서 주소마다 사용자에게 묻고, 답할 사람이 없으면 거부합니다. 질문과 답은 격리 밖에서 실행마다 바뀌는 무작위 값과 함께 주고받아 명령이 스스로 허용할 수 없습니다([ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §3).
- 자료 조사 모드(`research`)는 웹이 본업이라 통신을 막는 대신 PC의 자료를 맥락에 들이지 않습니다. 파일 도구는 조사 폴더 안에서만, Git·명령 실행·프로젝트 파일은 없음, 모드를 오가면 새 대화([ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §8). 남는 통로는 사용자가 직접 쓴 메시지와 Alt+V로 붙인 내용입니다.
- 질문 대신 경계로 지키는 것이 원칙입니다([ADR 0021](ADR/0021-boundaries-instead-of-questions.md)). 자동 모드 + 격리 없는 명령 실행 + 명령 승인 `allow`처럼 경계가 전혀 없는 조합은 `policy check`·`policy show`·`doctor`가 "위험한 조합"으로 경고합니다(막지는 않음, `packages/policy/src/risks.ts`).
- 프로필의 `tools`는 전역 `tools.allowed`의 부분집합으로 잘리고, `maxIterations`는 전역 상한으로 잘립니다(벗어난 항목은 `notes`에 기록).
- 고를 수 있는 모드 = 관리자 `modes.allowed` ∩ 프로필 `maxMode` 이하, Plan은 항상.
- 셸·비신뢰 도구 잠금은 내장 상수입니다. v2의 `tools.shell`·`tools.untrusted`(값이 `"disabled"`만 가능)는 정보가 없어 v3에서 없앴고, 명령 실행은 `execution.shell`이 정합니다.

v2 호환: v2 파일은 v2의 의미(적지 않은 쓰기·커밋·명령 규칙은 `ask`, 진행 방식은 수동만)를 그대로 v3로 옮깁니다(ADR 0007 §3). `blackbear policy check <파일> --json`으로 변환 결과를 저장할 수 있습니다.

v1 호환: v1 파일은 v2를 거쳐 v3로 변환합니다. 모델 목록이 없으면 `"*"` 프로필, 있으면 모델별 프로필을 만들고 모두 `maxMode: "plan"`으로 두며, 쓰기·커밋·명령 실행 규칙은 `deny`입니다. 변환 결과가 v1보다 넓어지지 않고, 엔드포인트·모델 허용은 v1과 같음을 시드 고정 속성 테스트(`packages/policy/test/v1-conversion.property.test.ts`)로 검증합니다. 이 테스트는 변환 코드에 결함을 일부러 넣었을 때 실패하는 것도 확인했습니다.

이후 단계에서 추가할 항목(추가 시 해당 단계의 집행·테스트와 함께)

```jsonc
{
  "network": {
    "tools": { "mode": "allowlist", "allow": [{ "host": "registry.corp.local", "ports": [443] }] }, // Phase 5
  },
  "modelProfiles": { "<id>": { "dataClasses": ["internal"], "allowSecretsInContext": false } }, // 미정
  "tools": {
    "mcp": { "servers": [] },
  }, // Phase 7
}
```

Phase 6에서 추가한 항목([ADR 0011](ADR/0011-observability.md)): `logging.maxRetentionDays`(로그 파일 보존 상한), `telemetry.otlp`(`endpoint`, `headersEnv`, `timeoutMs`, `intervalMs`). 수집기 주소는 따로 허용 목록을 두지 않고 `telemetry.otlp.endpoint` 하나만 받으며, `network.model.requireTls`·`deny`를 함께 적용합니다.

### 3.3 모델 트래픽과 도구 트래픽의 분리

| 트래픽        | 출발                                | 목적지         | 정책                    | 집행                                                                        |
| ------------- | ----------------------------------- | -------------- | ----------------------- | --------------------------------------------------------------------------- |
| 모델 트래픽   | Blackbear 프로세스(Node `fetch`)    | LLM 엔드포인트 | `network.model`         | L1(PEP), 관리형은 L3 방화벽 규칙 권장                                       |
| 도구 트래픽   | 셸·git·npm·MCP 등 **자식 프로세스** | 임의           | `network.tools`         | L2 어댑터 필수. 어댑터 없으면 셸 도구 비활성                                |
| 텔레메트리    | Blackbear 프로세스                  | OTel 수집기    | `telemetry.otlp`        | L1 (없으면 전송 0건, 테스트로 확인)                                         |
| 모델 프로세스 | vLLM 서버(별도 호스트/프로세스)     | 임의           | 범위 밖(서버 운영 정책) | Blackbear가 로컬 모델 서버를 띄우는 기능을 만들면 L2 어댑터로 이그레스 거부 |

자식 프로세스는 부모의 앱 수준 검사를 상속하지 않습니다. 따라서 **도구 트래픽에 대해 L1 통제는 무의미**하며, 셸 도구는 L2 어댑터가 동작·검증된 플랫폼에서만 활성화합니다.

### 3.4 관리자 정책 신뢰 조건

구현(Phase 7, [ADR 0012](ADR/0012-enterprise-policy.md)): 로드할 때 정책 파일과 폴더의 권한을 검사해 관리형·비관리형을 판정하고(Windows ACL·SID, POSIX 소유자·모드), 비관리형이면 적용하되 "보안 보장 없음"을 표시합니다. 서명 정책은 아래와 같이 구현했습니다. 조건은 다음과 같습니다.

- Windows: `%ProgramData%`는 기본 ACL상 일반 사용자가 하위 폴더·파일을 **만들 수 있습니다.** 설치 프로그램이 `%ProgramData%\Blackbear`를 미리 만들고 `Administrators/SYSTEM` 쓰기, `Users` 읽기만 허용해야 합니다. Blackbear는 로드 시 소유자·ACL을 검사해 조건 불충족이면 "비관리형"으로 표시합니다(Phase 7).
- Linux: `/etc/blackbear/policy.json`은 root 소유, 0644 이하.
- 비관리형(조건 불충족·개발용 `BLACKBEAR_ADMIN_POLICY`)에서는 정책을 사용자가 바꿀 수 있으므로 **보안 보장이 없다고 표시**합니다.
- 서명 정책(구현): Ed25519 서명(JWS flattened JSON), 정책 폴더의 `policy-signing.json`에 고정한 공개 키, `issuedAt`/`expiresAt`, 단조 증가 `policyVersion`(관리자 하한 `minPolicyVersion` + PC에서 본 최고 버전으로 롤백 방지). 서명 검증 실패 = 무효 = 기본 거부. 감사 로그는 해시 체인(`audit verify`)과 수집기 전송(`telemetry.otlp.auditLogs`).

## 4. 승인 엔진

구현(Phase 3, `packages/policy/src/approval.ts`, 연결은 `core`의 `Agent`)

- 순서: 내장 잠금·관리자 허용 목록·모델 프로필·모드 검사(`evaluateToolPermission`) → 승인 규칙(`ApprovalEngine`) → 실행 → 결과 비밀값 가리기.
- 규칙은 범주별 `allow | ask | deny`(관리자 `modes.approval`). 범주는 `read`·`write`·`commit`·`execute`이고 모두 기본 `allow`(= 모드가 정함, ADR 0007). 관리자 `modes.approval`이 상한이고 사용자 `restrictions.approval.*`는 더 엄격하게만. 규칙이 없는 범주는 `ask`.
- 모드([ADR 0007](ADR/0007-unified-modes.md)): `plan`/`manual`/`auto-edit`/`auto`. 규칙 `allow`는 "모드가 그 범주를 자동으로 진행할 때만 묻지 않음"(쓰기는 편집 자동·자동, 커밋·명령은 자동)이고 `ask`는 모드와 관계없이 묻습니다. 고를 수 있는 모드는 관리자 `modes.allowed`(기본 전부)와 모델 프로필 `maxMode`로 제한. Plan은 문서가 아닌 쓰기를 승인 전에 거부합니다.
- `ApprovalPort`: TUI(입력창 위 선택 목록, 1/2/3·클릭·Esc), 비대화형(`ask` 명령: 항상 거부), 테스트 대역.
- 승인 범위: 이번 1회 / 이 세션 동안 같은 종류(모든 읽기, 모든 파일 쓰기, 커밋, 웹). 명령 실행은 매번 묻습니다. `/new`와 모드 변경 시 초기화. 턴 취소 시 대기 중 승인은 거부로 끝남([ADR 0020](ADR/0020-iteration-limit-and-config.md)).
- 쓰기는 먼저 준비(`prepare`: 검사·새 내용·diff·해시)해 승인 질문에 **실제로 쓸 diff**를 보여 주고, 승인 후 쓰기 직전에 해시를 다시 비교합니다. 화면에 그리는 diff의 제어 문자는 `�`로 바꿔 이스케이프 시퀀스로 diff를 숨길 수 없게 합니다.
- 감사: `approval.requested`, `approval.resolved`(도구·범주·결정·주체 `policy|auto|session|user`·범위), `file.write_requested`·`file.written`·`file.write_rejected`·`file.undone`(경로 대신 경로 SHA-256 앞 12자, 줄 수). 인자·경로·내용 없음.

목표 설계(쓰기·실행 도구 단계에서 확장)

- 입력: `{ tool, category, args 요약, mode, modelProfile, cwd }` → 출력: `allow | deny | ask(preview)`.
- 범주: `read`, `write`, `execute`, `network`, `git-write`, `sensitive`(민감 파일 경로 접근 시 자동 상향).
- 승인 범위: 이번 1회 / 이 세션에서 같은 도구·같은 인자 패턴. **"항상 허용"은 관리자가 허용한 범주에만**, 셸은 1회 승인만.
- 미리보기: 쓰기는 diff, 실행은 명령 원문·작업 디렉터리·격리 수준, 네트워크는 대상 호스트.
- 비대화형 실행(`ask` 명령, CI)에서는 `ask` 결정을 **거부**로 처리합니다.
- 모든 승인/거부는 감사 이벤트(도구 이름·범주·결정·범위; 인자 원문은 제외).

## 5. 비밀값·민감 파일 보호

1. **경로 거부**(구현, L1): 내장 목록(`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `.ssh/**`, `.aws/**`, `.npmrc`, `.git/**` 등, `packages/policy/src/files.ts`) + 관리자 `files.deny` + 사용자 `restrictions.deniedFiles`(추가만). 적어 준 경로와 `realpath` 결과를 **둘 다** 검사(심볼릭 링크·정션·8.3 짧은 이름 우회 방지), 모든 플랫폼에서 대소문자 무시, Windows 대체 데이터 스트림(`file:stream`) 거부. 목록·glob·검색·Git status/diff에서도 제외하고 개수만 알림. 하드 링크와 복사본은 경로가 달라 막지 못합니다.
2. **내용 검사**(구현, L1): 모델로 보내는 도구 결과에서 개인 키 블록, 알려진 토큰 형식(AWS, GitHub, GitLab, Slack, Google, npm, JWT, Bearer), URL 비밀번호, 비밀값 이름의 대입(`DB_PASSWORD=...`, `api_key: "..."`)을 `[REDACTED]`로 바꾸고 개수를 화면에 알립니다(`packages/shared/src/secrets.ts`). 패턴 검출은 완전하지 않으므로 경로 거부가 1차 방어입니다.
3. **API 키**: 설정 파일에 저장 금지(환경 변수 이름만). 향후 OS 자격 증명 저장소(Windows Credential Manager, libsecret) 연동.
4. **출력 경로**: 로그·텔레메트리·오류 메시지에는 내용 필드가 들어가지 않습니다(Logger 마스킹 + 속성 허용 목록).

## 6. OS 집행 어댑터

공통 인터페이스

```ts
interface EnforcementAdapter {
  readonly id: string; // 'linux-bwrap', 'windows-appcontainer', 'none'
  readonly level: 'L0' | 'L2' | 'L3';
  probe(): Promise<ProbeResult>; // 사용 가능 여부와 이유 (doctor 표시)
  spawn(cmd: CommandSpec, net: ToolNetworkPolicy, fs: FsPolicy): Promise<ChildHandle>;
}
```

### 6.1 Linux (WSL 포함)

| 수단                                             | 효과                                                                                       | 제약                                                                                                                                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bubblewrap`(`bwrap --unshare-net`, 마운트 제한) | 자식에게 루프백만 있는 네트워크 네임스페이스, 파일 시스템 제한                             | 외부 실행 파일(LGPL-2.0-or-later) - **번들 배포 전 라이선스 검토**, 호출만 함. 비특권 user namespace 필요: Ubuntu 23.10+는 AppArmor로 제한(`kernel.apparmor_restrict_unprivileged_userns`) - 배포판별 검증 필요 |
| 허용 목록 프록시                                 | 네임스페이스 안에서 유일한 출구를 로컬 프록시(유닉스 소켓 중계)로 두고 CONNECT 호스트 검사 | 프록시를 무시하는 프로그램은 네트워크 없음(= 거부, 안전한 실패)                                                                                                                                                 |
| Landlock                                         | 파일 시스템 접근 제한, ABI v4(커널 6.7+)부터 TCP bind/connect **포트** 제한                | IP/호스트 단위 제한 불가                                                                                                                                                                                        |
| seccomp                                          | 소켓 패밀리 제한 등                                                                        | 세밀한 목적지 제어 불가                                                                                                                                                                                         |
| nftables + cgroup v2 매칭                        | 프로세스 그룹 단위 이그레스 규칙(L3)                                                       | root 필요 → 관리형 설치에서만                                                                                                                                                                                   |

구현(Phase 5, ADR 0006): `bwrap --unshare-net` + 허용 목록 중계기(격리 밖 python3, 유닉스 소켓). 격리가 실제로 바깥 연결을 끊는지 시험 실행(probe)으로 확인하고, 실패하면 그 실행 위치를 쓰지 않습니다(격리 없음으로 바꾸지 않음).

### 6.2 Windows 11

비특권 프로세스가 자식의 네트워크를 목적지 단위로 제한하는 표준 수단이 없습니다.

| 수단                     | 효과                                                       | 제약                                                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AppContainer로 자식 실행 | `internetClient` 등 capability를 주지 않으면 네트워크 불가 | 네이티브 도우미 필요(CreateProcess + SECURITY_CAPABILITIES), 작업 폴더에 AppContainer SID ACL 부여 필요, 많은 개발 도구가 AppContainer에서 비정상 동작 가능 - **구현됨**(아래) |
| Job Object               | 프로세스 트리 추적·일괄 종료, 자원 제한                    | 네트워크 제한 기능 없음                                                                                                                                                        |
| Windows 방화벽/WFP 규칙  | 프로그램 경로·사용자·AppContainer 단위 이그레스 규칙(L3)   | 관리자 권한. 경로 기준 규칙은 `node.exe`처럼 공용 실행 파일에 대해 부정확                                                                                                      |
| WSL에서 도구 실행        | Linux 어댑터 사용                                          | WSL 필요, Windows 쪽 파일 경로 매핑                                                                                                                                            |

권장(Phase 5): Windows는 기본적으로 셸 도구 비활성. (a) AppContainer 도우미 PoC, (b) WSL 경유 실행 중 검증된 쪽을 채택. 관리형 설치는 WFP/방화벽 규칙(L3)을 설치 프로그램이 배포.

구현: AppContainer 도우미와 WSL 경유 실행이 모두 동작합니다(ADR 0006). AppContainer의 허용 목록([ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §4.3, 0.8.2)은 관리자 권한 없이 다음처럼 만듭니다.

- 컨테이너 안: 127.0.0.1의 전달기. 판단하지 않고 연결을 넘기기만 합니다.
- 통로: 명명된 파이프. ACL에는 현재 사용자와 그 작업 폴더의 컨테이너 SID만 넣습니다.
- 컨테이너 밖: 실행기 프로세스 안의 프록시가 허용 목록과 `unlisted` 규칙을 검사합니다.
- 프록시를 따르지 않는 프로그램은 네트워크가 없습니다. 다른 작업 폴더의 컨테이너는 이 파이프를 열지 못하는 것을 실기로 확인했습니다.

### 6.3 WSL 특이 사항

- WSL2 Linux 프로세스는 interop으로 **Windows 실행 파일을 실행할 수 있어** Linux 샌드박스를 벗어날 수 있습니다. 샌드박스 안에서는 `/init`·`binfmt_misc` interop 경로를 차단하거나 `wsl.conf`의 `[interop] enabled=false`를 요구합니다.
- Windows 11의 WSL용 Hyper-V 방화벽(관리자 설정)으로 WSL VM 이그레스를 L3로 제한할 수 있습니다.
- 네트워크 모드(NAT/mirrored)에 따라 `localhost` 의미가 달라지므로, 엔드포인트 허용 목록에서 루프백 사용 시 주의 문구를 표시합니다.

## 7. MCP

구현 1단계(2026-11-25, [ADR 0035](ADR/0035-mcp.md), 사용법 [MCP.md](MCP.md)):

- 기본 거부. 관리자 정책 `mcp.servers`에 등록된 서버만 씁니다. 사용자는 빼기만 할 수 있습니다.
- 1단계는 HTTP(Streamable HTTP)만 됩니다. 주소는 `network.model.requireTls`와 차단 호스트를 따르고, 리다이렉트는 따르지 않습니다.
- MCP 도구는 `trust: mcp`입니다. 승인은 **모드대로**(사람의 결정)이고, 관리자가 서버마다 정한 범주(기본 `execute`)를 따릅니다. 처음 설계의 "MCP는 기본 `ask`"를 바꾼 것입니다.
- 도구 설명과 결과는 서버가 준 글로 표시하고, 결과는 비밀값 가리기를 거칩니다.
- stdio 서버(2단계, [ADR 0037](ADR/0037-mcp-stage2.md)): 관리자 정책의 명령만, 정책에 적힌 파일(실행 파일 포함)의 SHA-256이 같을 때만 띄웁니다. 셸 없이, 정해진 환경 변수만 넘깁니다. 사람의 결정으로 **격리하지 않으며**(관리자가 설치한 프로그램과 같은 권한) `/mcp`·`doctor`에 "격리 없음"으로 표시합니다. 서버가 보내는 요청(sampling 등)은 받지 않습니다.

## 8. 감사

- 이벤트 타입은 판별 유니언으로 고정(현재: `policy.loaded`, `policy.invalid`, `policy.override_ignored`, `endpoint.allowed`, `endpoint.denied`, `endpoint.redirect_blocked`, `model.denied`, `tool.allowed`, `tool.denied`, `approval.requested`, `approval.resolved`, `file.sensitive_blocked`(일치한 패턴만, 경로 없음), `tool.secret_masked`(개수), `file.write_requested`, `file.written`, `file.write_rejected`, `file.undone`(경로 해시·줄 수), `secret.missing`). 추가 예정: `sandbox.unavailable`, `policy.signature_invalid`.
- 필드는 식별자·개수만. 인자·내용 금지.
- 무결성: 현재 없음(로컬 사용자가 수정 가능). 향후 해시 체인 + 수집기 전송.

## 9. 보안 테스트 전략

- 정책 엔진: 우선순위·결정성·실패 시 거부 단위 테스트(현재 있음).
- PEP: 가짜 서버로 "허용 목록 밖 요청 0건" 검증(현재 있음).
- 어댑터: 플랫폼별 통합 테스트 - 샌드박스 안에서 허용 목록 밖으로 `curl`/소켓 연결 시도 → 실패해야 함. CI 러너(Windows, Ubuntu, WSL)별 실행.
- 누출 테스트: 정해진 표식 문자열을 질문·파일 이름·파일 내용·도구 인자·지어낸 도구 이름·답변·오류 메시지에 넣고, 로그·OTLP 본문·지표 전체에 표식이 없음을 확인(`packages/core/test/telemetry.test.ts`, ADR 0011). 표식은 식별자 모양이라 속성 허용 목록에 가장 불리한 경우입니다.
- 수집기: 관리자 정책에 수집기가 없거나 TLS·차단 규칙에 걸리거나 사용자가 끄면 전송 0건(`packages/cli/test/telemetry.test.ts`).
