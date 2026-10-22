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

| #   | 모듈                        | 패키지(목표)           | 핵심 인터페이스                     | Phase 1 현재 위치                               |
| --- | --------------------------- | ---------------------- | ----------------------------------- | ----------------------------------------------- |
| 1   | CLI 부트스트랩·명령 라우팅  | `cli`                  | `parseCli`, `main(argv, io, deps)`  | `cli/src/args.ts`, `main.ts`                    |
| 2   | 터미널 UI·입력 편집기       | `tui`                  | `UiPort`(이벤트 구독, 승인 응답)    | `cli/src/tui/*`                                 |
| 3   | 에이전트 코어·실행 루프     | `core`                 | `Agent.runTurn`, `AgentEvent`       | `core/src/agent.ts`                             |
| 4   | 대화·컨텍스트 관리          | `core` (`context/`)    | `ContextManager`, `Conversation`    | `core/src/conversation.ts`                      |
| 5   | LLM 프로바이더 추상화       | `providers`            | `LlmProvider`                       | `core/src/provider.ts`                          |
| 6   | vLLM/OpenAI 호환 프로바이더 | `providers`            | `OpenAICompatibleProvider`          | `core/src/providers/*`                          |
| 7   | 파일·셸·검색·Git 도구       | `tools`                | `Tool`, `ToolRegistry`              | `core/src/tools.ts`(읽기 도구 2개)              |
| 8   | 권한·승인 엔진              | `policy` (`approval/`) | `ApprovalEngine`, `ApprovalPort`    | 없음                                            |
| 9   | 보안 정책 엔진              | `policy`               | `resolvePolicy`, `evaluate*`        | `security/src/*`                                |
| 10  | 네트워크 정책·집행 어댑터   | `sandbox`              | `EnforcementAdapter`                | 없음(앱 수준 검사만)                            |
| 11  | 세션 영속화                 | `session`              | `SessionStore`                      | 없음                                            |
| 12  | 로그·지표·분산 추적         | `telemetry`            | `Logger`, `Telemetry`, `AuditSink`  | `shared/src/logger.ts`, `security/src/audit.ts` |
| 13  | 기업 정책 연동              | `policy` (`sources/`)  | `PolicySource`(파일/서명 파일/원격) | `security/src/loader.ts`(파일만)                |
| 14  | 진단·문제 해결              | `cli` (`diagnostics/`) | `DiagnosticCheck`                   | `cli/src/commands/doctor.ts`                    |

### 2.1 패키지 의존 방향 (목표)

```
cli ─► tui ─► core ─► providers ─► policy ─► telemetry ─► shared
  │            │  └─► tools ─────► sandbox ─┘
  │            └─► session
  └─► (모든 패키지를 조립하는 유일한 곳)
```

규칙

- `core`는 `tui`, `cli`, `ink`, `react`에 의존하지 않습니다(ESLint `no-restricted-imports`로 강제 예정).
- `policy`는 네트워크·파일 I/O를 하지 않는 순수 함수 중심(로더만 파일 읽기).
- `sandbox`만 OS별 코드를 가집니다. OS 분기는 어댑터 선택 한 곳에서만 합니다.
- 조립(composition root)은 `cli`에서만 합니다. 다른 패키지는 생성자 주입으로 의존성을 받습니다.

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
        └─ 반복 한도·턴 타임아웃·취소 처리 → turn_end
```

- 반복 한도: `min(사용자, 관리자, 모델 프로필, 하드 상한 50)`.
- 취소와 타임아웃은 구분해 보고합니다. 실패한 반복은 롤백해 대화 기록 형식(도구 호출 ↔ 결과 짝)을 유지합니다(Phase 1 구현됨).
- 도구 실패·거부는 턴을 끝내지 않고 도구 결과로 모델에 전달합니다.

### 4.1 에이전트 모드

모드는 `ModeProfile = { allowedToolCategories, approvalOverrides, systemPromptAddendum }`입니다. 결정 순서: 내장 잠금 → 관리자 정책 → 모델 프로필 → 모드 → 사용자 설정. **뒤 단계는 앞 단계를 넓힐 수 없습니다.**

| 모드      | 도구 범주 상한                            |
| --------- | ----------------------------------------- |
| Ask       | read                                      |
| Plan      | read                                      |
| Architect | read, write(docs 경로, 승인)              |
| Code      | read, write(승인), git-read               |
| Debug     | Code + execute(승인, OS 격리 어댑터 필수) |

## 5. 대화·컨텍스트 관리

- `Conversation`: 메시지 기록(시스템 프롬프트 분리). 반복 단위 체크포인트·롤백.
- `ContextManager`: 토큰 예산 안에서 요청 메시지 구성.
  - Phase 1: 문자 수 근사, 사용자 메시지 경계 단위로 앞에서 잘라냄.
  - Phase 2: 서버 토크나이저 사용 가능 시 `/tokenize`(vLLM) 활용, 불가 시 근사. 오래된 교환은 모델 요약으로 압축(요약 요청도 같은 정책 적용).
- 파일 내용을 컨텍스트에 넣기 전 민감 파일 검사·비밀값 검출(§SECURITY 5).

## 6. 세션 영속화

- 저장소: SQLite. 1안 `node:sqlite`(Node 내장, 네이티브 빌드 불필요), 2안 `better-sqlite3`(MIT, 네이티브 애드온). `SessionStore` 인터페이스 뒤에 숨겨 교체 가능하게 합니다. 근거는 ADR 0001.
- 위치: `~/.blackbear/sessions.db` (권한 0600 / Windows는 사용자 프로필 ACL).
- 스키마(초안):

```sql
CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER, updated_at INTEGER,
  cwd_hash TEXT, title TEXT, model TEXT, mode TEXT, schema_version INTEGER);
CREATE TABLE messages (session_id TEXT, seq INTEGER, role TEXT, content TEXT,
  tool_calls TEXT, created_at INTEGER, PRIMARY KEY (session_id, seq));
CREATE TABLE approvals (session_id TEXT, seq INTEGER, tool TEXT, decision TEXT, scope TEXT, created_at INTEGER);
```

- 세션 DB에는 **대화 내용이 들어갑니다**(복원을 위해 필요). 로그·텔레메트리와 달리 로컬 사용자 데이터로 취급하고, 보존 기간(`session.retentionDays`)·삭제 명령·관리자 비활성화 옵션을 둡니다. 저장 시 암호화(DPAPI/libsecret)는 P2.
- `cwd`는 원문 대신 해시 + 표시용 basename을 저장합니다.

## 7. 관측성

- 로그: JSON Lines, 로컬 파일, 수준·보존 기간 설정. 모든 레코드는 기록 직전에 마스킹(비밀 키 이름 → `[REDACTED]`, 내용 필드 → 길이만).
- 감사: `SecurityAuditEvent` 판별 유니언. 로그 수준과 무관하게 기록.
- OpenTelemetry(Phase 6): `@opentelemetry/api`로 계측, SDK·익스포터는 `telemetry` 패키지에만 둡니다. 기본 익스포터는 **없음**(또는 로컬 파일). OTLP 익스포트는 관리자 정책으로만 켜며, 수집기 엔드포인트도 네트워크 허용 목록 검사를 받습니다.
- **속성 허용 목록 방식**: span/metric 속성은 사전에 정의한 키만 허용(예: `bb.model`, `bb.tool.name`, `bb.status`, `http.status_code`, 토큰 수, 소요 시간). 임의 문자열 속성은 버립니다.
- 지표 예: `bb.turn.duration`, `bb.llm.ttft`(첫 토큰까지), `bb.llm.tokens`, `bb.tool.duration`, `bb.policy.denials`.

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

결론: **Ink를 유지**하고, 입력 편집기·키 입력 파서(bracketed paste 포함)를 자체 구현합니다. UI는 `UiPort` 뒤에 두어 렌더러 교체 비용을 제한합니다.

대안(필요 시 재검토): `log-update`/`ansi-escapes` 기반 자체 렌더러(MIT, 제어력 높음·작업량 큼), `terminal-kit`(MIT, 무거움), `blessed` 계열(MIT, 유지보수 정체·전체 화면 지향), OpenTUI(MIT, 네이티브 코어·Node/Windows 성숙도 미검증). 재평가 기준은 [ADR 0001](ADR/0001-technology-stack.md).

### 8.2 화면 구조

```
[Static] 배너 · 확정된 대화 · 접힌 도구 요약
[동적]   스트리밍 중 응답 | 승인 모달(diff/명령) | 진행 상태
[동적]   상태줄: 모드 · 모델 · 정책 상태 · 격리 수준
[동적]   입력 편집기(여러 줄) · 슬래시 명령 자동완성
```

단축키(초안): Enter 전송 · Ctrl+J 또는 Alt+Enter 줄바꿈 · Esc 응답 취소 · Ctrl+C 취소/종료 · Shift+Tab 모드 순환 · ↑/↓ 입력 기록 · Ctrl+O 도구 상세 펼치기.

## 9. 오류 처리

- 패키지 경계를 넘는 오류는 `BlackbearError(code, message, {details, hint, opId})` 하나뿐입니다.
- `code`(`BB_*`)는 안정적인 계약. `message`는 사용자 표시용이며 프롬프트·응답 본문·비밀값을 담지 않습니다.
- 외부 시스템 문구(서버 오류 메시지)는 마스킹·길이 제한 후 `hint`로만 전달하고 로그에 쓰지 않습니다.
- 종료 코드: 0 성공, 1 실행 오류, 2 사용법, 3 설정·정책 거부, 130 취소.

## 10. 현재 구현(Phase 1 프로토타입)과 목표 설계의 차이

Phase 1 코드는 이 문서보다 먼저 작성되었습니다(경위는 [DEVELOPMENT_HISTORY](DEVELOPMENT_HISTORY.md)). 유지할 부분과 고칠 부분은 다음과 같습니다.

| 영역                      | 현재                                                                              | 목표                                                              | 조치 시점                            |
| ------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------ |
| 패키지 구성               | shared/security/core/cli 4개 + tools/compliance                                   | §2 구성 (재배치 계획은 §10.1)                                     | Phase 2 시작 시                      |
| 코어-UI 분리              | **ESLint `no-restricted-imports`로 강제됨**(Phase 1.5)                            | -                                                                 | 완료                                 |
| 정책 스키마               | v1: 엔드포인트·모델·도구·반복                                                     | v2: 모델 프로필, 도구/모델 트래픽 분리, MCP, 민감 파일, 승인 규칙 | Phase 2                              |
| 승인 엔진                 | 없음(정책 허용/거부만)                                                            | allow/deny/ask + `ApprovalPort`                                   | Phase 3                              |
| `read_file` 도구          | 작업 디렉터리 제한만, **민감 파일 차단 없음**                                     | 민감 파일 차단 목록 + 비밀값 검출                                 | Phase 3 전까지 관리자 허용 금지 권고 |
| 네트워크 집행             | 앱 수준 검사만                                                                    | OS 어댑터 + 수준 표시                                             | Phase 5                              |
| 관측                      | 자체 Logger(JSON Lines)                                                           | Logger 유지 + OTel 브리지, 보존 기간                              | Phase 6                              |
| 관리자 정책 위치 보호     | 파일 존재만 확인                                                                  | 설치 프로그램이 ACL 설정, 신뢰 조건 검사(§SECURITY 3.4)           | Phase 7                              |
| 입력 편집기               | `ink-text-input`(한 줄)                                                           | 자체 여러 줄 편집기                                               | Phase 2                              |
| 단축 실행 파일            | 미등록(문서만)                                                                    | `bb` 충돌 검사 설치                                               | Phase 8                              |
| 저작권 헤더·라이선스 검사 | **적용됨**(Phase 1.5): 헤더 린트 규칙, `npm run license:check`, `npm run notices` | -                                                                 | 완료                                 |

### 10.1 패키지 재배치 계획 (Phase 1.5에서 확정, Phase 2 시작 시 실행)

| 현재 위치                                            | 목표 패키지                                   | 비고                                                                                    |
| ---------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------- |
| `shared/src/{errors,ids,abort,redact}.ts`            | `shared`                                      | 그대로                                                                                  |
| `shared/src/logger.ts`                               | `telemetry`                                   | OTel 브리지(Phase 6)와 함께 둠. `redact`는 shared에 남겨 telemetry가 사용               |
| `security/src/*`                                     | `policy` (패키지 이름 변경)                   | 감사 이벤트 **타입**과 `recordAudit`은 policy, 기록 수단(`Logger.security`)은 telemetry |
| `core/src/messages.ts`, `provider.ts`, `providers/*` | `providers`                                   | 메시지·도구 스펙 타입은 LLM 프로토콜 타입이므로 providers가 소유, core가 의존           |
| `core/src/tools.ts`                                  | `tools`                                       | 승인 엔진 도입(Phase 3) 전 이동                                                         |
| `core/src/{agent,events,conversation}.ts`            | `core` (`conversation` → `core/src/context/`) |                                                                                         |
| `cli/src/tui/*`                                      | `tui`                                         | `cli`는 조립·명령만                                                                     |
| (신규)                                               | `session`, `sandbox`                          | 해당 단계(Phase 2, 5)에서 생성. 빈 패키지를 미리 만들지 않음                            |

실행 원칙

- 한 번에 한 패키지씩 옮기고, 이동마다 `npm run validate`를 통과시킨 뒤 커밋합니다.
- 내부 저장소이므로 호환용 재수출(re-export)은 두지 않고 import를 직접 고칩니다.
- 이동과 동시에 `eslint.config.js`의 `BOUNDARIES` 표를 §2.1 목표 방향으로 갱신합니다.
