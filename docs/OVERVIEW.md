# 흑곰 전체 구조 한눈에 보기

이 문서는 흑곰(Blackbear)이 **무엇으로 이루어져 있고, 어떻게 동작하며, 어디에 무엇을 두는지**를 처음 보는 사람 기준으로 정리합니다. 세부 설계는 각 절의 링크를 따라가세요.

- 실제 설치·설정 순서는 [배포 가이드](DEPLOYMENT_GUIDE.md)
- 사용법은 [사용 설명서](USER_GUIDE.md)
- 자세한 모듈 설계는 [아키텍처](ARCHITECTURE.md)

## 1. 흑곰은 무엇인가

- 개발자 PC의 **터미널에서 실행하는 코딩 에이전트**입니다. Claude Code와 비슷하지만, 모델은 **사내 LLM 서버**(vLLM, Ollama, llama.cpp)를 씁니다.
- 모델에게 파일 읽기·수정, 검색, 명령 실행 같은 **도구**를 주고, 위험한 일은 사용자 **승인**을 받습니다.
- 회사가 **관리자 정책**으로 쓸 수 있는 서버·모델·도구·모드를 정합니다. 정책이 없으면 아무것도 허용하지 않습니다(**기본 거부**).

## 2. 전체 구성도

```mermaid
flowchart LR
  subgraph PC["개발자 PC"]
    U["사용자 (터미널)"] --> BB["흑곰 CLI/TUI"]
    BB --> FS["작업 폴더<br/>(코드, BLACKBEAR.md, .blackbear/)"]
    BB --> HOME["~/.blackbear<br/>(설정, 세션 DB, 로그)"]
    POL["관리자 정책<br/>C:\\ProgramData\\Blackbear\\policy.json<br/>/etc/blackbear/policy.json"] --> BB
  end
  BB -- "OpenAI 호환 API (/v1/chat/completions)" --> LLM["사내 LLM 서버<br/>vLLM · Ollama · llama.cpp"]
  BB -. "/search on 일 때만" .-> SX["검색 서비스<br/>SearXNG(AIBridge) · Brave · Google"]
  BB -. "관리자가 켤 때만" .-> OT["OpenTelemetry 수집기<br/>(추적·지표·감사 로그)"]
  ADM["관리자"] -- "MSI / install-policy" --> POL
```

| 구성 요소   | 어디에                     | 하는 일                       | 필수                 |
| ----------- | -------------------------- | ----------------------------- | -------------------- |
| 흑곰        | 각 개발자 PC               | 대화, 도구 실행, 승인, 기록   | 예                   |
| LLM 서버    | 사내 GPU 서버              | 모델 추론(OpenAI 호환 API)    | 예                   |
| 관리자 정책 | 각 PC의 관리자 폴더        | 허용 서버·모델·도구·모드·한도 | 예(없으면 모두 거부) |
| 검색 서비스 | 사내 SearXNG 또는 외부 API | 웹 검색                       | 아니요               |
| 수집기      | 사내 OTel Collector        | 성능 지표·감사 로그 모으기    | 아니요               |

## 3. 한 번의 질문이 처리되는 흐름

```mermaid
sequenceDiagram
  participant U as 사용자
  participant T as TUI
  participant A as 에이전트(core)
  participant P as 정책·승인(policy)
  participant M as LLM 서버
  participant X as 도구(tools)
  U->>T: 질문 입력
  T->>A: runTurn(질문)
  A->>A: 프로젝트 파일(BLACKBEAR.md, STATUS.md) 읽어 맥락에 넣기
  A->>M: 대화 + 쓸 수 있는 도구 목록
  M-->>A: 답(스트리밍) 또는 도구 호출
  A->>P: 이 도구를 써도 되나? (정책·모드·민감 파일)
  P-->>A: 허용 / 거부 / 사용자에게 묻기
  A->>T: (묻기면) diff와 함께 승인 질문
  T->>U: 1 허용 / 2 세션 동안 / 3 거부
  A->>X: 허용된 도구 실행
  X-->>A: 결과(비밀값은 가림)
  A->>M: 결과를 넣어 다시 요청 (최대 반복 수까지)
  M-->>A: 최종 답
  A->>T: 화면 표시, 세션 저장, 지표 기록
```

## 4. 소스 코드 구조 (모노레포)

`packages/` 아래 패키지가 아래 방향으로만 의존합니다(ESLint로 강제).

```
shared ◄ telemetry ◄ policy ◄ providers ◄ tools ◄ session ◄ core ◄ engine ◄ tui ◄ cli
```

| 패키지      | 역할                                                      | 대표 파일                                |
| ----------- | --------------------------------------------------------- | ---------------------------------------- |
| `shared`    | 오류 코드, 비밀값 가리기 등 공통                          | `errors.ts`, `secrets.ts`                |
| `telemetry` | 로그(회전·보존·해시 체인), 추적·지표, OTLP 전송           | `logger.ts`, `telemetry.ts`, `otlp.ts`   |
| `policy`    | 정책 스키마·해석, 승인 규칙, 서명·위치 권한, 감사 이벤트  | `schema.ts`, `policy.ts`, `signing.ts`   |
| `providers` | LLM 서버 연결(OpenAI 호환), 모의 모델                     | `openai-compatible.ts`, `mock.ts`        |
| `tools`     | 파일·Git·검색·명령 실행·웹 도구, 클립보드, 첨부           | `fs-tools.ts`, `write-tools.ts`, `exec/` |
| `session`   | 대화 저장(SQLite)                                         | `store.ts`                               |
| `core`      | 에이전트 루프, 대화·context 관리, 압축                    | `agent.ts`, `compact.ts`                 |
| `tui`       | 터미널 화면(Ink), 명령, 키 입력                           | `App.tsx`, `builtin-commands.ts`         |
| `engine`    | 화면과 무관한 조립(정책·로그·모델 연결·세션), 편집기 연동 | `runtime.ts`, `session.ts`, `server.ts`  |
| `cli`       | 실행 파일, 명령줄 명령(doctor 등), TUI 실행               | `main.ts`, `interactive.tsx`             |

`tools/build`는 배포 파일(zip, tar.gz, MSI)을 만들고, `tools/compliance`는 라이선스 검사·고지 파일·SBOM을 맡습니다.

## 5. 보안을 지키는 겹들

위에서부터 차례로 걸러집니다.

1. **내장 잠금**: 어떤 설정으로도 풀 수 없는 것. 예: 신뢰하지 않는 도구는 끔, 민감 파일 목록은 항상 적용.
2. **관리자 정책**([ADR 0002](ADR/0002-security-policy.md), [ADR 0007](ADR/0007-unified-modes.md)): 허용 엔드포인트·모델·도구·모드, 범주별 승인 규칙, 명령 실행, 웹 검색, 로그·텔레메트리.
   - 정책 파일을 관리자만 바꿀 수 있는지 검사합니다. 사용자가 바꿀 수 있으면 "비관리형"으로 표시합니다.
   - 서명을 요구하도록 설정할 수 있습니다([ADR 0012](ADR/0012-enterprise-policy.md)).
3. **모델 프로필**: 모델마다 최대 모드·도구·반복 수를 정합니다.
4. **모드**: Plan · 수동 · 편집 자동 · 자동. 묻지 않고 할 수 있는 범위를 정합니다.
5. **사용자 설정**: 더 엄격하게만 바꿀 수 있습니다. 관리자 정책을 넓히지 못합니다.
6. **실행 시 검사**:
   - 작업 폴더 경계와 민감 파일 검사
   - 쓰기 전 diff 승인과 해시 비교
   - 명령 실행 격리(WSL·AppContainer, [ADR 0006](ADR/0006-phase5-exec-sandbox.md))
   - 웹은 검색 결과와 사용자가 쓴 주소만 열기([ADR 0009](ADR/0009-web-search.md))
7. **기록**:
   - 로그에는 질문·코드·비밀값을 쓰지 않습니다.
   - 감사 기록은 해시 체인으로 잇습니다.
   - 관리자가 켜면 수집기로 사본을 보냅니다.

> 주의: 네트워크 허용 목록은 **흑곰 앱 안의 검사(L1)**입니다. 다른 프로그램의 통신까지 막으려면 방화벽·프록시가 필요합니다([보안 아키텍처](SECURITY_ARCHITECTURE.md)).

## 6. 무엇이 어디에 저장되나

| 내용               | 위치                                                                                                             | 보존            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------- |
| 프로그램           | MSI: `C:\Program Files\Blackbear` · zip: `%LOCALAPPDATA%\Programs\Blackbear` · Linux: `~/.local/share/blackbear` | 제거 시 삭제    |
| 관리자 정책        | `C:\ProgramData\Blackbear\` · `/etc/blackbear/` (`policy.json`, `policy-signing.json`)                           | 제거해도 남음   |
| 사용자 설정        | `~/.blackbear/config.json`                                                                                       | 남음            |
| 대화 세션          | `~/.blackbear/sessions/sessions.db` (내용 포함, 평문)                                                            | 기본 30일       |
| 로그·감사          | `~/.blackbear/logs/blackbear-날짜.log` (내용 없음)                                                               | 기본 30일       |
| 프로젝트 지침·상태 | 작업 폴더의 `BLACKBEAR.md`, `.blackbear/` (Git 제외)                                                             | 프로젝트와 함께 |

## 7. 문서 지도

| 알고 싶은 것                                                 | 문서                                                                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| 서버부터 PC까지 설치·설정 순서와 점검                        | [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md)                                                                  |
| 관리자 정책 항목·구성 예·서명, 네트워크로 정책·흑곰 업데이트 | [ADMIN_GUIDE.md](ADMIN_GUIDE.md)                                                                            |
| 정책 배포를 처음부터 순서대로(키, 서명 자동화, PC에 넣기)    | [POLICY_DEPLOYMENT.md](POLICY_DEPLOYMENT.md)                                                                |
| 사내 미러·정책 서버 띄우기(Windows·Linux, IIS·nginx, https)  | [SERVER_OPERATIONS.md](SERVER_OPERATIONS.md)                                                                |
| 사용법(화면, 명령, 단축키)                                   | [USER_GUIDE.md](USER_GUIDE.md)                                                                              |
| 설정 항목 전체, 명령줄                                       | [README](../README.md)                                                                                      |
| 모듈·인터페이스·이벤트 설계                                  | [ARCHITECTURE.md](ARCHITECTURE.md)                                                                          |
| 정책 모델, 결정과 집행                                       | [SECURITY_ARCHITECTURE.md](SECURITY_ARCHITECTURE.md) · [THREAT_MODEL.md](THREAT_MODEL.md)                   |
| 왜 그렇게 정했나(결정 기록)                                  | [ADR/](ADR/) 0001~0025                                                                                      |
| VS Code에서 쓰기(확장 설치·사용)                             | [extensions/vscode/README.md](../extensions/vscode/README.md)                                               |
| 편집기(VS Code 등) 연동 메시지 형식                          | [EDITOR_PROTOCOL.md](EDITOR_PROTOCOL.md)                                                                    |
| 단계별 계획과 진행                                           | [ROADMAP.md](ROADMAP.md) · [DEVELOPMENT_HISTORY.md](DEVELOPMENT_HISTORY.md)                                 |
| 실제 환경에서 확인할 것                                      | [MANUAL_CHECKS_PENDING.md](MANUAL_CHECKS_PENDING.md) · [MANUAL_TEST_CHECKLIST.md](MANUAL_TEST_CHECKLIST.md) |
| 라이선스·의존성                                              | [LICENSING_STRATEGY.md](LICENSING_STRATEGY.md)                                                              |

## 8. 개발과 배포 흐름

```mermaid
flowchart LR
  A["기능 브랜치"] --> B["npm run validate<br/>(타입·린트·형식·테스트·라이선스)"]
  B --> C["main 병합"]
  C --> D["npm run package / package:msi<br/>zip · tar.gz · MSI · vsix · SHA256SUMS"]
  D --> E["npm run test:install<br/>설치→doctor→대화→제거"]
  E --> F["GitHub 릴리스<br/>(또는 사내 미러)"]
  F --> G["PC 설치: MSI · 한 줄 설치 · zip"]
```

- 버전은 `packages/cli/package.json`의 `version`입니다.
- 원본 코드는 MIT 라이선스입니다([LICENSE](../LICENSE)). 의존성은 MIT·Apache-2.0·BSD 계열만 씁니다(`npm run license:check`).
