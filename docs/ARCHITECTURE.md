# Blackbear 아키텍처

- 문서 상태: 초안 v0.1 (2026-10-23)
- 관련 문서: [PRODUCT_REQUIREMENTS](PRODUCT_REQUIREMENTS.md) · [SECURITY_ARCHITECTURE](SECURITY_ARCHITECTURE.md) · [THREAT_MODEL](THREAT_MODEL.md) · [ADR 0001](ADR/0001-technology-stack.md) · [ADR 0002](ADR/0002-security-policy.md)

## 1. 설계 원칙

1. **코어는 UI를 모른다.** Agent Core는 TUI·CLI에 의존하지 않고, 타입이 정해진 도메인 이벤트와 포트(인터페이스)로만 바깥과 통신합니다.
2. **결정과 집행을 분리한다.** 정책 엔진은 "허용/거부/승인 필요"를 *결정*만 하고, 집행은 앱 내부 게이트(PEP)와 OS 어댑터가 맡습니다. 각 통제의 집행 수준을 문서와 `doctor`에 명시합니다.
3. **기본 거부, 실패 시 거부.** 설정이 없거나 깨지면 가장 제한적인 상태로 동작합니다.
4. **작게, 테스트 가능하게.** 모듈마다 외부 서버 없이 단위 테스트가 돌아야 합니다. 마이크로서비스나 플러그인 런타임은 만들지 않습니다(단일 프로세스 + 필요 시 격리된 자식 프로세스).
5. **내용은 기록하지 않는다.** 로그·지표·추적에는 메타데이터만 남깁니다.

## 2. 모듈 구성

요구된 14개 모듈과 패키지 배치입니다. 패키지는 npm workspaces(`packages/*`)이며, 모듈 수만큼 패키지를 만들지 않고 변경 이유가 같은 모듈을 묶습니다.

| #   | 모듈                        | 패키지                   | 핵심 인터페이스                                    | 상태(Phase 2 종료 시점)                    |
| --- | --------------------------- | ------------------------ | -------------------------------------------------- | ------------------------------------------ |
| 1   | CLI 부트스트랩·명령 라우팅  | `cli`                    | `parseCli`, `main(argv, io, deps)`                 | 구현                                       |
| 1a  | 엔진 조립·편집기 프로토콜   | `engine`                 | `loadRuntime`, `createSession`, `serve`            | 구현(ADR 0017)                             |
| 1b  | VS Code 확장                | `extensions/vscode`      | `BlackbearClient`, `ChatModel`                     | 구현(ADR 0018)                             |
| 2   | 터미널 UI·입력 편집기       | `tui`                    | `App`, `KeySource`, `SessionPort`, `ModelPort`     | 구현(여러 줄 편집기, 키 파서, 슬래시 명령) |
| 3   | 에이전트 코어·실행 루프     | `core`                   | `Agent.runTurn`, `AgentEvent`                      | 구현(모델·모드 전환 포함)                  |
| 4   | 대화·컨텍스트 관리          | `core` (`context/`)      | `ContextManager`, `Conversation`, `TokenEstimator` | 구현(토큰 예산, 요약 압축은 미구현)        |
| 5   | LLM 프로바이더 추상화       | `providers`              | `LlmProvider`                                      | 구현                                       |
| 6   | vLLM/OpenAI 호환 프로바이더 | `providers`              | `OpenAICompatibleProvider`                         | 구현                                       |
| 7   | 파일·셸·검색·Git 도구       | `tools`                  | `Tool`, `ToolRegistry`                             | 읽기 도구 8개(Phase 3), 셸 없음            |
| 8   | 권한·승인 엔진              | `policy` (`approval.ts`) | `ApprovalEngine`, `ApprovalPort`                   | 구현(범주별 allow/ask/deny, Phase 3)       |
| 9   | 보안 정책 엔진              | `policy`                 | `resolvePolicy`, `evaluate*`, `modelProfileFor`    | 구현(스키마 v2, 모델 프로필, 모드)         |
| 10  | 네트워크 정책·집행 어댑터   | `sandbox`                | `EnforcementAdapter`                               | 없음(앱 수준 검사만, Phase 5)              |
| 11  | 세션 영속화                 | `session`                | `SessionStore`                                     | 구현(node:sqlite)                          |
| 12  | 로그·지표·분산 추적         | `telemetry`              | `Logger`, `Telemetry`, `OtlpHttpExporter`          | 구현(ADR 0011)                             |
| 13  | 기업 정책 연동              | `policy` (`sources/`)    | `PolicySource`(파일/서명 파일/원격)                | 파일 로더만(Phase 7)                       |
| 14  | 진단·문제 해결              | `cli`                    | `doctor`                                           | 구현                                       |

### 2.1 패키지 의존 방향

아래 계층에서 위 계층으로만 의존합니다(왼쪽이 아래). `eslint.config.js`의 `LAYERS`가 강제하며,
위반은 `tools/compliance/test/lint-rules.test.ts`로 검증합니다.

```
shared ◄ telemetry ◄ policy ◄ providers ◄ tools ◄ session ◄ core ◄ engine ◄ tui ◄ cli
                       ▲         │                  │
                       └── 금지 ─┘    session은 providers·shared만 사용
```

- `providers`는 `policy`를 import하지 않습니다. 엔드포인트 검사는 `guard` 함수로 주입받습니다.
- `session`은 저장만 담당합니다. 보존 기간·저장 여부는 호출자(`cli`)가 정책에서 읽어 넘깁니다.
- `sandbox`(Phase 5)는 `tools` 아래 계층으로 추가합니다.

규칙

- `core`는 `tui`, `cli`, `ink`, `react`에 의존하지 않습니다(ESLint `no-restricted-imports`로 강제).
- `policy`는 네트워크·파일 I/O를 하지 않는 순수 함수 중심(로더만 파일 읽기).
- `sandbox`만 OS별 코드를 가집니다. OS 분기는 어댑터 선택 한 곳에서만 합니다.
- 조립(composition root)은 `engine`(화면과 무관한 공통 조립: 정책·로그·모델 연결·세션)과 `cli`(명령, TUI, 편집기 연동 실행)에서만 합니다. 다른 패키지는 생성자 주입으로 의존성을 받습니다([ADR 0017](ADR/0017-engine-and-editor-protocol.md)).
- `engine`은 `ink`/`react`를 쓰지 않습니다. 편집기(VS Code 등)는 `blackbear serve --stdio`로 같은 엔진을 씁니다([EDITOR_PROTOCOL.md](EDITOR_PROTOCOL.md)).
- VS Code 확장(`extensions/vscode`)은 워크스페이스 패키지가 아니고 흑곰 패키지를 가져오지 않습니다. 설치된 흑곰을 프로토콜로만 씁니다([ADR 0018](ADR/0018-vscode-extension.md)).

## 3. 도메인 이벤트와 포트

모듈 간 통신은 두 가지입니다.

1. **도메인 이벤트**(단방향 알림): 판별 유니언 타입 + 동기 디스패처. 구독자 예외는 격리합니다.
2. **포트**(요청/응답이 필요한 경우): async 인터페이스. 예) 승인 요청은 이벤트가 아니라 `ApprovalPort.request()`로 기다립니다.

| 이벤트 그룹  | 예시                                                             | 발행             | 구독               |
| ------------ | ---------------------------------------------------------------- | ---------------- | ------------------ |
| `agent.*`    | `turn_start`, `assistant_delta`, `assistant_message`, `turn_end` | core             | tui, telemetry     |
| `tool.*`     | `tool_call`, `tool_result`, `tool_denied`, `tool_output_chunk`   | core/tools       | tui, telemetry     |
| `approval.*` | `approval_requested`, `approval_resolved`                        | policy(approval) | tui, audit         |
| `policy.*`   | `policy_loaded`, `decision`                                      | policy           | audit, diagnostics |
| `session.*`  | `session_saved`, `session_restored`                              | session          | tui                |

모든 이벤트는 `opId`(턴/작업 ID)를 가지며, 텔레메트리 trace/span과 연결됩니다. 이벤트 페이로드에 내용(텍스트)이 들어갈 수 있으므로, **텔레메트리 구독자는 허용된 필드만 추출**합니다(§7).

| 포트                   | 구현                                                           | 용도               |
| ---------------------- | -------------------------------------------------------------- | ------------------ |
| `LlmProvider`          | OpenAI 호환, Mock                                              | 모델 호출          |
| `ApprovalPort`         | TUI 대화상자, 비대화형(항상 거부/정책값), 테스트용             | 승인               |
| `SessionStore`         | SQLite(`node:sqlite`), 메모리                                  | 영속화             |
| `EnforcementAdapter`   | Linux(bubblewrap/netns), Windows(조사 중), 없음(NoEnforcement) | 자식 프로세스 격리 |
| `PolicySource`         | 시스템 파일, 서명 파일(예정), 원격(예정)                       | 관리자 정책 공급   |
| `Clock`, `IdGen`, `Fs` | 실제/가짜                                                      | 테스트 결정성      |

## 4. 에이전트 실행 흐름

```
사용자 입력
  └─► Agent.runTurn(input, signal)
        ├─ ContextManager.build(history, budget)          # 컨텍스트 창 구성
        ├─ provider.streamChat(request, signal)            # 스트리밍
        │     └─ PEP: 요청마다 엔드포인트 재검사, 리다이렉트 거부
        ├─ 도구 호출마다:
        │     ├─ PolicyEngine.decide(tool, args, mode, modelProfile) → allow | deny | ask
        │     ├─ ask → ApprovalPort.request(diff/명령 미리보기) → 승인/거부
        │     ├─ Tool.execute(args, ctx)
        │     │     └─ 자식 프로세스는 EnforcementAdapter.spawn() 경유
        │     └─ 결과를 tool 메시지로 대화에 추가
        └─ 진전 감지(같은 동작 반복·연속 실패)·모델 호출 한도(정했을 때)·턴 타임아웃·취소 → turn_end
```

- 진전 감지(`StuckDetector`, 기본 켜짐): 같은 도구·같은 인자·같은 결과 4번, 두 동작 번갈아 3번, 연속 실패 5번이면 계속할지 묻고 기다림(답할 사람이 없으면 멈춤). 사람을 기다리는 동안은 턴 시간 제한을 멈춤(`DeadlineSignal.pause`). 모델 호출 한도는 관리자·사용자·모델 프로필이 정했을 때만 `min(...)`으로 적용(상한 200)하고, 대화형이면 한도에서 계속할지 묻습니다([ADR 0020](ADR/0020-iteration-limit-and-config.md)).
- 취소와 타임아웃은 구분해 보고합니다. 실패한 반복은 롤백해 대화 기록 형식(도구 호출 ↔ 결과 짝)을 유지합니다(Phase 1 구현됨).
- 도구 실패·거부는 턴을 끝내지 않고 도구 결과로 모델에 전달합니다.

### 4.1 모드 ([ADR 0007](ADR/0007-unified-modes.md))

모드 하나가 도구 범주 상한(`MODE_TOOL_CATEGORIES`)과 승인 없이 진행하는 범주(`proceedsAutomatically`), 시스템 프롬프트의 역할 지시(`MODE_INSTRUCTIONS`)를 정합니다. 결정 순서: 내장 잠금 → 관리자 정책 → 모델 프로필 → 모드 → 사용자 설정. **뒤 단계는 앞 단계를 넓힐 수 없습니다.**

| 모드      | 도구 범주 상한                        | 승인 없이 진행(관리자 규칙 `allow`일 때) |
| --------- | ------------------------------------- | ---------------------------------------- |
| research  | read, write(문서만), network          | read, write, network                     |
| plan      | read, write(문서만, `isDocumentPath`) | read                                     |
| manual    | read, write, commit, execute          | read                                     |
| auto-edit | read, write, commit, execute          | read, write                              |
| auto      | read, write, commit, execute          | read, write, commit, execute             |

예전 Ask·Plan·Architect·Code 역할 모드와 수동·편집 자동·자동 진행 방식은 plan부터 auto까지 네 모드로 합쳤습니다. 모드를 바꾸면 세션 승인을 초기화합니다.

research(자료 조사, [ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §8)는 작업 폴더와 떨어진 모드입니다.

- 도구는 능력이 `RESEARCH_CAPABILITIES`(`fs.read`, `fs.write`, `web.access`, `user.ask`, `time.read`)에 드는 것만 제공합니다(`evaluateToolPermission`). Git·명령 실행은 빠집니다.
- `Agent`가 파일 도구에 넘기는 `workspaceRoot`를 조사 폴더(`researchDir`)로 바꿉니다. 처음 쓸 때 만들고, 링크를 따라가도 작업 폴더 안이어야 합니다. 프로젝트 파일은 읽지 않고, 웹 검색은 `/search on` 없이 켜집니다.
- research와 다른 모드 사이를 오가면(`crossesResearch`) `Agent.setMode`가 대화를 비우고 `onConversationReset` 구독자에게 알립니다. `SessionRecorder`는 새 세션으로 이어 가고, `resume`은 대화의 종류에 맞는 모드로 엽니다. Shift+Tab 순환에는 넣지 않습니다.

## 5. 대화·컨텍스트 관리

- `Conversation`: 메시지 기록(시스템 프롬프트 분리). 반복 단위 체크포인트·롤백.
- `ContextManager`: 예산 안에서 요청 메시지 구성. 사용자 메시지 경계 단위로 앞에서부터 잘라내므로 도구 호출과 결과가 분리되지 않습니다.
  - `provider.contextTokens`가 있으면 토큰 예산: 창 크기 − 출력 예약(`maxTokens` 또는 창의 1/4, 최대 1024) − 도구 정의.
  - 토큰 수는 근사(한글·CJK 1자=1토큰, 그 외 3.5자=1토큰 + 메시지당 4)로 시작해, 서버가 응답에 담아 보내는 `usage.prompt_tokens`로 보정 비율을 갱신합니다(평활화, 0.5~3배로 제한).
  - vLLM `/tokenize`는 쓰지 않습니다: 서버 루트 경로라 `/v1` 허용 목록 밖이고, 턴마다 요청이 하나 더 늘어납니다.
  - `contextTokens`가 없으면 문자 예산(`agent.maxContextChars`).
  - 잘라냈으면 `context_trimmed` 이벤트로 화면에 알립니다(턴당 1회).
  - `/compact`로 오래된 교환을 모델이 쓴 요약 하나로 바꿀 수 있습니다(ADR 0010). 요약 요청은 같은 모델·엔드포인트(정책 검사를 거친 연결)로 보내고 도구는 주지 않습니다.
- 파일 내용을 컨텍스트에 넣기 전 민감 파일 검사·비밀값 가리기(§SECURITY 5, Phase 3 구현). 도구 결과는 `Agent`가 모델에 보내기 전에 `maskSecrets`를 거칩니다.
- 기본 시스템 프롬프트는 도구 결과를 데이터로만 다루라고 지시합니다. 이것은 보조 수단이며, 인젝션 대응의 실제 통제는 경로 거부·승인·도구 범위입니다.
- 시스템 프롬프트는 흑곰 기본 다음에 관리자 정책의 회사 지침(`agent.systemPrompt`)이 붙고, 사용자 설정으로는 바꾸지 않습니다([ADR 0030](ADR/0030-company-system-prompt.md)).

## 6. 세션 영속화

- 저장소: `node:sqlite`(Node 내장, 네이티브 빌드 불필요). `SessionStore` 클래스 뒤에 있어 `better-sqlite3`로 교체할 수 있습니다. 근거는 ADR 0001. 실험 기능 경고는 실행 진입점(`cli/src/warnings.ts`)에서 해당 경고만 걸러냅니다.
- 위치: `~/.blackbear/sessions/sessions.db`. 전용 폴더를 POSIX에서 0700, DB·WAL 파일을 0600으로 제한합니다. Windows는 사용자 프로필 ACL을 따릅니다.
- 스키마 버전은 `PRAGMA user_version`으로 관리합니다(현재 1). 더 새로운 버전의 DB를 열면 거부합니다.

```sql
CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER,
  model TEXT, mode TEXT, cwd_hash TEXT, cwd_label TEXT);
CREATE TABLE messages (session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE, seq INTEGER,
  role TEXT, content TEXT, tool_calls TEXT, tool_call_id TEXT, name TEXT, created_at INTEGER,
  PRIMARY KEY (session_id, seq));
```

- 승인 기록은 세션 DB에 저장하지 않고 감사 로그(`approval.*`)에만 남깁니다(Phase 3 결정). "이 세션 동안" 승인은 메모리에만 있어 재시작·`/new` 후 다시 묻습니다.
- 저장 시점: 턴 종료마다 `SessionRecorder.save()`(cli). 실패한 반복은 턴 안에서 롤백되므로 직전 저장 이후 기록은 덧붙기만 합니다. 그래서 새 메시지만 추가(append)합니다. 세션 행은 첫 저장 때 만들어 빈 세션이 남지 않습니다.
- 세션 DB에는 **대화 내용이 들어갑니다**(복원을 위해 필요). 로그·텔레메트리와 달리 로컬 사용자 데이터로 취급하고, 보존 기간(`session.retentionDays`, 관리자 상한)·삭제 명령·관리자 비활성화(`session.persistence`)·`--ephemeral`을 둡니다. 파일 암호화(DPAPI/libsecret)는 P2.
- `cwd`는 원문 대신 SHA-256 해시 앞 32자리와 표시용 폴더 이름을 저장합니다.

## 7. 관측성

- 로그: JSON Lines, 로컬 파일. 하루 한 파일, 크기 한도에서 다음 부분으로 회전, 시작할 때 보존 기간 지난 파일 삭제(`RotatingFileSink`, `pruneLogFiles`). 모든 레코드는 기록 직전에 마스킹(비밀 키 이름 → `[REDACTED]`, 내용 필드 → 길이만).
- 감사: `SecurityAuditEvent` 판별 유니언. 로그 수준과 무관하게 기록.
- 추적·지표([ADR 0011](ADR/0011-observability.md)): core의 `recordAgentTelemetry`가 에이전트 이벤트를 구독해 `Telemetry`(telemetry 패키지)에 span·지표를 기록합니다. 지표는 항상 메모리에 모아 `/status`에 보이고, 관리자 `telemetry.otlp`가 있을 때만 `OtlpHttpExporter`(OTLP/HTTP JSON, 자체 구현)가 보냅니다. OpenTelemetry SDK는 쓰지 않습니다(ADR 0011 §2).
- **속성 허용 목록 방식**: span/metric 속성은 `ATTRIBUTE_TYPES`의 키만, 문자열은 식별자 모양만 허용합니다. 그 밖의 값은 버립니다.
- 지표: `bb.turns`, `bb.turn.duration`, `bb.llm.ttft`(첫 토큰까지), `bb.llm.duration`, `bb.llm.tokens`, `bb.llm.output_rate`, `bb.tool.duration`, `bb.policy.denials`.

## 8. 터미널 UI

### 8.1 Ink 평가

| 요구                  | Ink 6 적합성 | 비고                                                                                                 |
| --------------------- | ------------ | ---------------------------------------------------------------------------------------------------- |
| 인라인(비전체화면)    | 적합         | 기본이 일반 출력 스트림. 대체 화면(alt screen) 미사용                                                |
| 긴 대화 스크롤백      | 적합         | `<Static>`으로 확정된 출력은 한 번만 출력                                                            |
| 스트리밍              | 조건부       | 동적 영역 전체를 다시 그림 → 갱신 주기 조절(Phase 1: 40ms), 동적 영역을 작게 유지                    |
| 접기/펼치기 도구 상세 | 조건부       | 동적 영역에서만 상호작용 가능. 확정(Static)된 출력은 다시 그릴 수 없음 → "최근 항목만 상호작용" 규칙 |
| 대화형 diff·승인      | 적합         | 동적 영역의 모달 컴포넌트                                                                            |
| 여러 줄 입력          | **부족**     | `ink-text-input`은 한 줄. 자체 입력 편집기 필요(커서, 줄바꿈, 기록, 붙여넣기)                        |
| 한글 IME·폭 2칸 문자  | 조건부       | Ink는 `string-width` 사용. 입력 편집기 커서 계산은 직접 검증 필요                                    |
| 터미널 크기 변경      | 조건부       | 동적 영역은 다시 계산, 이미 출력된 Static 영역은 재배치 안 됨(모든 인라인 TUI 공통 한계)             |
| Windows               | 조건부       | Windows Terminal 양호. 레거시 conhost는 ANSI·raw mode 제약                                           |
| 키 조합               | 터미널 한계  | Shift+Enter/Ctrl+Enter는 다수 터미널에서 Enter와 구분 불가 → 줄바꿈 키 설계 필요                     |

결론: **Ink를 유지**하고, 입력 편집기·키 입력 파서(bracketed paste 포함)를 자체 구현합니다(Phase 2에서 구현).

구현 방식(Phase 2)

- **키 입력은 Ink를 거치지 않습니다.** Ink에는 더미 stdin을 넘기고, `createTerminalKeySource`가 raw mode로 stdin을 직접 읽어 `KeyParser`로 해석합니다. Ink의 `useInput`은 Alt+Enter, bracketed paste, Windows Home/End 변형을 구분하지 못하기 때문입니다.
- `KeyParser`는 순수·상태 보존 파서입니다. 청크로 나뉘어 들어온 이스케이프 시퀀스와 붙여넣기를 처리하고, bracketed paste를 지원하지 않는 터미널에서는 줄바꿈을 포함한 한 청크를 붙여넣기로 간주합니다.
- 편집기 모델(`editor.ts`)은 불변 순수 함수입니다. 커서는 코드 포인트 단위이고 상하 이동은 표시 폭(한글 2칸) 기준이라 터미널 없이 테스트됩니다.
- 슬래시 명령은 `CommandRegistry`(데이터 + 핸들러)로 정의합니다. 세션·모델 조작은 `SessionPort`·`ModelPort`로 주입되어 `tui`가 `cli`를 모릅니다.

대안(필요 시 재검토): `log-update`/`ansi-escapes` 기반 자체 렌더러(MIT, 제어력 높음·작업량 큼), `terminal-kit`(MIT, 무거움), `blessed` 계열(MIT, 유지보수 정체·전체 화면 지향), OpenTUI(MIT, 네이티브 코어·Node/Windows 성숙도 미검증). 재평가 기준은 [ADR 0001](ADR/0001-technology-stack.md).

### 8.2 화면 구조 (전체 화면, [ADR 0003](ADR/0003-fullscreen-tui.md))

```
[상단 고정 질문]   뷰포트 맨 위 답변의 질문이 화면 밖일 때만, 회색 바탕 최대 2줄
[대화 뷰포트]      transcript.ts가 미리 줄바꿈한 행 중 보이는 부분(휠·PgUp/PgDn 스크롤)
[목록]             "/" 명령 목록 · 승인 질문 · 알림 목록 중 하나, 대화 아래쪽에 겹쳐 열림(대화는 움직이지 않음), 클릭 가능
[대기열]           응답 중 입력한 메시지
[작업 상태]        항상 표시. 일하는 동안 깜빡이는 ✦ + 단계(문구 위로 밝은 빛이 지나감), 쉬는 동안 "대기 중" + 마지막 작업 완료 시각, 누적 작업 시간(이번 실행 전체)
──── 구분선
[입력 편집기]      안내 문구 없음(조합 중 한글과 겹치지 않도록)
──── 구분선
[상태줄]           모드 · 모델 추론수준 · 작업 폴더 · 대화 제목 ……… 알림(클릭·F2 → 목록)
[안내 줄]          키 안내 / 목록 조작 안내 / 스크롤 중이면 아래 남은 줄 수 (화면 마지막 행, Ink 밖에서 직접 씀)
```

- 대체 화면에서 앱이 화면 전체를 그립니다. Ink 출력이 터미널 높이에 닿으면 매번 전체를 다시 그리므로 높이는 `rows - 1`로 제한합니다. Ink 6.8의 `incrementalRendering`은 1행 어긋남 결함이 있어 끄고, 동기화 갱신 안에서 프레임 전체를 다시 씁니다(ADR 0003).
- 답변은 `marked`로 구조만 읽고 `markdown.ts`가 직접 행을 만듭니다(줄바꿈·한글 폭·표 정렬을 다른 행과 같은 규칙으로). 스트리밍 중 닫히지 않은 표시는 글자 그대로 두므로 화면이 깨지지 않습니다. 저장·전송은 원문.
- 대화 행은 Ink와 같은 `wrap-ansi`로 미리 줄바꿈해 메시지별로 캐시합니다(`TranscriptRows`). 위로 스크롤한 동안에는 절대 위치를 유지해 새 출력이 와도 보던 곳이 움직이지 않습니다.
- 키와 마우스(SGR 1006)는 `KeyParser`가 해석합니다. 마우스 좌표는 렌더 직후 기록한 화면 배치(`ScreenMap`)로 목록 항목에 대응시킵니다.
- 종료 시 대체 화면을 벗어난 뒤 대화를 일반 화면에 출력해 터미널 스크롤백에 남깁니다.

슬래시 명령(구현): `/help` `/status` `/new`(`/clear`) `/model` `/mode` `/effort`(`/level`) `/sessions` `/resume` `/markdown`(`/raw`) `/alerts` `/exit`(`/quit`).

## 9. 오류 처리

- 패키지 경계를 넘는 오류는 `BlackbearError(code, message, {details, hint, opId})` 하나뿐입니다.
- `code`(`BB_*`)는 안정적인 계약. `message`는 사용자 표시용이며 프롬프트·응답 본문·비밀값을 담지 않습니다.
- 외부 시스템 문구(서버 오류 메시지)는 마스킹·길이 제한 후 `hint`로만 전달하고 로그에 쓰지 않습니다.
- 종료 코드: 0 성공, 1 실행 오류, 2 사용법, 3 설정·정책 거부, 130 취소.

## 10. 현재 구현과 목표 설계의 차이

Phase 1 코드는 이 문서보다 먼저 작성되었습니다(경위는 [DEVELOPMENT_HISTORY](DEVELOPMENT_HISTORY.md)).
Phase 1.5와 Phase 2에서 대부분을 맞췄고, 남은 차이는 다음과 같습니다.

| 영역                      | 현재                                                                                                          | 목표                                                    | 조치 시점             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------- |
| 패키지 구성               | **§2 구성으로 재배치 완료**(Phase 2)                                                                          | -                                                       | 완료                  |
| 코어-UI 분리              | **ESLint로 강제**(Phase 1.5, Phase 2에서 계층 규칙으로 확장)                                                  | -                                                       | 완료                  |
| 정책 스키마               | **v2**: 모델/도구 트래픽 분리, 모델 프로필, 세션 정책, 민감 파일·읽기 승인 규칙(Phase 3). v1 자동 변환        | 쓰기·실행 승인 규칙, MCP, 텔레메트리 전송 항목 추가     | 각 기능 단계(4·5·6·7) |
| 입력 편집기               | **자체 여러 줄 편집기**(Phase 2)                                                                              | -                                                       | 완료                  |
| 세션                      | **SQLite 저장·복원·보존 기간**(Phase 2), 평문 저장                                                            | 파일 암호화(DPAPI/libsecret)                            | P2                    |
| 컨텍스트                  | **토큰 예산 + 사용량 보정**(Phase 2), **`/compact` 요약 압축**(ADR 0010)                                      | 자동 압축(사용자 확인 후)                               | 미정                  |
| 모드                      | **자료 조사·Plan·수동·편집 자동·자동**(ADR 0007, 0021). Plan은 문서만 쓰기, 자료 조사는 웹과 조사 폴더만      | -                                                       | 완료                  |
| 승인 엔진                 | **allow/deny/ask + `ApprovalPort` + 모드별 자동 진행 + diff 미리보기**(Phase 3·4), 세션 승인은 도구 또는 파일 | 명령 미리보기, 커밋 승인(4b)                            | Phase 4b·5            |
| 읽기 도구                 | **민감 파일 거부 + 결과 비밀값 가리기**(Phase 3)                                                              | -                                                       | 완료                  |
| 네트워크 집행             | 앱 수준 검사만                                                                                                | OS 어댑터 + 수준 표시                                   | Phase 5               |
| 관측                      | **로그 회전·보존, 추적·지표, OTLP 내보내기(관리자 정책), doctor 확장**(ADR 0011)                              | -                                                       | 완료                  |
| 관리자 정책 위치 보호     | 파일 존재만 확인                                                                                              | 설치 프로그램이 ACL 설정, 신뢰 조건 검사(§SECURITY 3.4) | Phase 7               |
| 단축 실행 파일            | 미등록(문서만)                                                                                                | `bb` 충돌 검사 설치                                     | Phase 8               |
| 저작권 헤더·라이선스 검사 | **적용됨**(Phase 1.5)                                                                                         | -                                                       | 완료                  |

### 10.1 패키지 재배치 (Phase 1.5에서 계획, Phase 2에서 완료)

| 이전 위치                                            | 현재 패키지         | 비고                                                                              |
| ---------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------- |
| `shared/src/logger.ts`                               | `telemetry`         | `redact`는 shared에 남아 telemetry가 사용                                         |
| `security/src/*`                                     | `policy`            | 감사 이벤트 타입·`recordAudit`은 policy, 기록 수단(`Logger.security`)은 telemetry |
| `core/src/messages.ts`, `provider.ts`, `providers/*` | `providers`         | 메시지·도구 스펙은 LLM 프로토콜 타입                                              |
| `core/src/tools.ts`                                  | `tools`             |                                                                                   |
| `core/src/conversation.ts`                           | `core/src/context/` | ContextManager·토큰 추정과 함께                                                   |
| `cli/src/tui/App.tsx`                                | `tui`               | TUI 실행·조립 코드는 `cli/src/interactive.tsx`                                    |
| (신규)                                               | `session`           | `sandbox`는 Phase 5에서 생성                                                      |

한 패키지씩 옮기고 이동마다 `npm run validate`를 통과시킨 뒤 커밋했습니다(커밋 `1977305`~`af5729c`). 호환용 재수출은 두지 않았습니다.
