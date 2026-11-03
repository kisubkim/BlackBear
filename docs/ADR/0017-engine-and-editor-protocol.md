# ADR 0017: 엔진 패키지 분리와 편집기 연동 프로토콜

- 상태: 채택 (2026-11-03)
- 관련: ARCHITECTURE §2·§3, ADR 0006(명령 실행), ADR 0007(모드), ADR 0011(관측), ADR 0016(정책 서버)

## 맥락

- 나중에 VS Code 같은 편집기에서 흑곰을 쓰려고 합니다.
- 에이전트 루프(`core`), 정책(`policy`), 도구와 격리(`tools`)는 이미 화면과 분리되어 있었습니다. 하지만 이것들을 묶는 조립 코드(정책 읽기, 로그, 모델 연결, 세션)가 `cli` 패키지 안에 있었고, `cli`는 Ink·React에 묶여 있었습니다.
- 편집기가 흑곰과 주고받을 통로도 없었습니다. `blackbear ask`는 한 번 묻고 끝나며 승인을 받을 수 없습니다.
- 사람의 결정: 진행. 단, 지금 동작하는 기능(TUI, ask, doctor 등)은 그대로 동작해야 합니다.

## 결정

### 1. `@blackbear/engine` 패키지

- `cli`에서 화면과 무관한 조립 코드를 옮겼습니다.
  - `runtime.ts`: 관리자 정책·사용자 설정 읽기, 로그와 감사 기록, 모델 연결(`createProvider`), 텔레메트리
  - `session.ts`: 에이전트·세션 저장 조립(`createSession`, `SessionRecorder`)
  - `remote-policy.ts`: 정책 서버에서 받기(ADR 0016)
  - `io.ts`: `Io` 타입
- 계층: `shared ◄ telemetry ◄ policy ◄ providers ◄ tools ◄ session ◄ core ◄ engine ◄ tui ◄ cli`. `engine`은 Ink·React를 쓰지 않습니다(ESLint로 강제).
- 옮긴 코드는 동작을 바꾸지 않았습니다. 바뀐 것은 둘뿐입니다.
  - `loadRuntime`은 CLI의 `GlobalOptions` 대신 그 일부인 `RuntimeOptions`(설정 파일, mock, 모델, 서버 주소, 로그 수준, 모드)를 받습니다.
  - 제품 버전은 `cli`가 넘깁니다(`RuntimeDeps.version` → `Runtime.version`). 엔진이 `cli`의 package.json을 읽지 않게 하려는 것입니다.
- 호환용 재수출은 두지 않았습니다. `cli`는 `@blackbear/engine`에서 직접 가져옵니다.
- TUI용 포트 구현(`connections.ts`, `model-port.ts`, `sandbox-port.ts` 등)은 `cli`에 남았습니다. 편집기 연동에 필요해지면 그때 옮깁니다.

### 2. `blackbear serve --stdio`

- 편집기 확장은 설치된 흑곰을 하위 프로세스로 띄우고, 표준 입출력으로 **JSON-RPC 2.0 메시지를 한 줄에 하나씩** 주고받습니다. 형식은 [EDITOR_PROTOCOL.md](../EDITOR_PROTOCOL.md)에 있습니다.
- 이 방식을 고른 이유:
  - 확장에 엔진이나 Node 런타임을 넣지 않습니다. PC에 설치된 흑곰과 관리자 정책을 그대로 씁니다. 확장을 따로 업데이트해도 정책·격리 코드는 흑곰 쪽에 있습니다.
  - 언어 서버(LSP)와 같은 방식이라 VS Code 확장에서 다루기 쉽습니다.
- 표준 출력에는 프로토콜 메시지만 나갑니다. 로그는 지금처럼 로그 파일로 갑니다.
- 표준 입력이 끝나면(편집기가 닫힘) 진행 중인 응답을 취소하고, 열린 승인 질문은 거부한 뒤 끝냅니다.

### 3. 보안 성질

- 정책, 모드 제한, 격리, 승인 규칙은 터미널과 같습니다. 엔진은 같은 `createSession`을 쓰고, 편집기는 승인 질문에 답하는 `ApprovalPort` 구현만 바꿉니다.
- 승인: 승인이 필요한 호출은 편집기에 `approval` 요청을 보냅니다. **`approved: true`라는 분명한 답만 승인**으로 보고, 오류 응답이나 다른 값, 응답 전 취소는 모두 거부입니다.
- 모드: `setMode`는 TUI의 `/mode`와 같은 `Agent.setMode`를 써서 관리자 정책·모델 프로필이 허용하는 범위로 낮춰집니다. 편집기가 정책보다 넓은 모드를 고를 수 없습니다.
- 격리 없음(L0) 표시: `initialize`·`status` 결과의 `exec.label`·`exec.level`과, 명령 승인 질문의 제목("(격리 없음)")으로 편집기에 전달합니다. 편집기 확장은 이 표시를 항상 보여 줘야 합니다(ADR 0006).
- 로그: 새 로그는 `serve.initialized`(프로토콜 버전), `serve.request_failed`(오류 코드)뿐입니다. 프롬프트·응답·파일 내용은 로그에 남기지 않습니다(테스트로 확인).
- 이벤트(`event` 알림)에는 화면 표시용 내용(응답 글자, 도구 결과 미리보기, 바뀐 파일 미리보기)이 들어갑니다. 터미널 화면에 보이던 것과 같은 내용이고, 같은 사용자의 편집기 프로세스로만 갑니다.

## 결과

- 테스트: 엔진 프로토콜(초기화, 응답 스트리밍, 승인 허용·거부·오류 응답, 취소, 모드 제한, 프로토콜 오류, 정책 거부의 BB\_ 코드, 로그에 프롬프트 없음), CLI(`serve --stdio`가 표준 출력에 메시지만 씀, 인자 검사).
- 실제 확인: 빌드한 흑곰과 배포용 묶음(`blackbear.mjs`)을 하위 프로세스로 띄워 mock과 로컬 Ollama(gemma4:12b)로 대화, `create_file` 승인 후 파일 생성까지.
- VS Code 확장 자체는 아직 없습니다. 다음 단계에서 이 프로토콜로 만듭니다.
