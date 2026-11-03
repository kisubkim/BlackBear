# 편집기 연동 프로토콜 (`blackbear serve --stdio`)

VS Code 같은 편집기 확장이 흑곰을 쓰는 방법입니다. 설계 이유는 [ADR 0017](ADR/0017-engine-and-editor-protocol.md)에 있습니다.

## 1. 연결

- 확장은 설치된 흑곰을 하위 프로세스로 띄웁니다: `blackbear serve --stdio [옵션]`
  - 작업 폴더(cwd)는 편집기의 작업 영역 폴더로 지정합니다. 흑곰은 그 폴더 안에서만 파일을 읽고 씁니다.
  - 옵션은 터미널과 같습니다: `-c <설정 파일>`, `-m <모델>`, `--mode <모드>`, `--resume <ID>`, `--continue`, `--ephemeral`, `--mock`.
- 메시지는 **JSON-RPC 2.0**이고, UTF-8 JSON **한 줄에 메시지 하나**입니다(줄바꿈 `\n`으로 구분).
- 표준 출력에는 메시지만 나갑니다. 표준 오류는 진단용이고, 로그는 로그 파일(`~/.blackbear/logs`)에 남습니다.
- 표준 입력을 닫으면 진행 중인 응답을 취소하고 끝냅니다. 종료 코드는 0입니다(설정 오류 등은 `blackbear --help`의 종료 코드).

## 2. 편집기 → 흑곰

| 메서드       | 종류 | 파라미터   | 결과                                                                |
| ------------ | ---- | ---------- | ------------------------------------------------------------------- |
| `initialize` | 요청 | 없음       | `protocolVersion`, `version`, `workspace`, `resumedMessages`, 상태  |
| `prompt`     | 요청 | `{ text }` | 응답이 끝나면 `status`, `text`, `iterations`, `sessionId`, `error?` |
| `cancel`     | 알림 | 없음       | (응답 없음) 진행 중인 응답 취소                                     |
| `setMode`    | 요청 | `{ mode }` | 상태 (모드는 관리자 정책이 허용하는 범위로 낮춰짐)                  |
| `status`     | 요청 | 없음       | 상태                                                                |
| `newSession` | 요청 | 없음       | 상태 (새 대화 시작, 이전 대화는 저장된 채로)                        |
| `shutdown`   | 요청 | 없음       | `{}` 후 종료                                                        |

- **상태**: `{ model, mode, modes, exec, sessionId }`
  - `modes`: 지금 고를 수 있는 모드(`plan`, `manual`, `auto-edit`, `auto` 중 정책이 허용한 것)
  - `exec`: 명령 실행이 꺼져 있으면 `null`, 켜져 있으면 `{ label, level }`. `level`이 `L0`이면 격리 없음이므로 **화면에 항상 "격리 없음"을 표시**해야 합니다.
- `initialize`를 먼저 보내야 합니다. 이때 정책을 검사하고 모델 서버 연결을 준비합니다. 정책이 서버를 허용하지 않는 등 문제가 있으면 오류 응답(`-32000`, `data.code`에 `BB_` 코드)이 옵니다.
- `prompt`는 한 번에 하나만 처리합니다. 응답 중에 또 보내면 `-32002` 오류입니다. 응답 중에도 `cancel`, 승인 답, `status`는 보낼 수 있습니다.

예:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize"}
{"jsonrpc":"2.0","id":2,"method":"prompt","params":{"text":"README 요약해줘"}}
{"jsonrpc":"2.0","method":"cancel"}
```

## 3. 흑곰 → 편집기

### 3.1 `event` 알림

응답이 진행되는 동안 에이전트 이벤트를 그대로 보냅니다. `params`가 이벤트이고 `type`으로 구분합니다.

| `type`              | 내용                                                     |
| ------------------- | -------------------------------------------------------- |
| `turn_start`        | 응답 시작 (`opId`)                                       |
| `iteration_start`   | 모델 호출 시작 (`iteration`, `maxIterations`)            |
| `assistant_delta`   | 응답 글자 조각 (`delta`)                                 |
| `assistant_message` | 모델 응답 하나가 끝남 (`text`, `toolCallCount`)          |
| `tool_call`         | 도구 실행 (`callId`, `toolName`, `summary`)              |
| `tool_result`       | 도구 결과 (`ok`, `summary`, `detail`, `masked`)          |
| `tool_denied`       | 도구 거부 (`reason`)                                     |
| `file_changed`      | 파일 변경 (`preview`: 경로, 추가·삭제 줄 수, diff, `by`) |
| `context_trimmed`   | 오래된 메시지 제외 (`droppedMessages`)                   |
| `error`             | 오류 (`code`, `message`)                                 |
| `turn_end`          | 응답 끝 (`status`, `iterations`, `usage?`)               |

### 3.2 `approval` 요청

승인이 필요한 호출(파일 쓰기, 명령 실행, 커밋 등)이면 흑곰이 편집기에 요청을 보냅니다.

```json
{"jsonrpc":"2.0","id":"bb-1","method":"approval","params":{"request":{"tool":"create_file","category":"write","summary":"hello.txt","preview":{...}}}}
```

- `request`: `tool`, `category`(`read`·`write`·`commit`·`execute`·`network`), `summary`, 있으면 `preview`(파일 diff), `details`(명령·커밋 내용, `title`과 `lines`), `grantLabel`(세션 동안 허용의 범위 설명)
- 편집기는 같은 `id`로 답합니다.
  - 승인: `{"jsonrpc":"2.0","id":"bb-1","result":{"approved":true,"scope":"once"}}` (`scope`: `once` 이번만, `session` 이 세션 동안)
  - 거부: `{"jsonrpc":"2.0","id":"bb-1","result":{"approved":false}}`
- `approved: true`가 아닌 답, 오류 응답은 모두 **거부**로 처리합니다.
- 답하기 전에 응답이 취소되면 흑곰이 `approvalCancelled` 알림(`{ id }`)을 보내고 거부로 처리합니다. 편집기는 열린 승인 창을 닫으면 됩니다.

### 3.3 아직 없는 것

- 모델의 선택지 질문(`ask_user`, [ADR 0019](ADR/0019-ask-user.md))은 편집기 연동에서는 아직 제공하지 않습니다. 모델에 도구가 제공되지 않으므로 질문은 응답 본문에 나옵니다.

## 4. 오류 코드

| 코드     | 뜻                                              |
| -------- | ----------------------------------------------- |
| `-32700` | JSON으로 읽을 수 없는 줄                        |
| `-32600` | JSON-RPC 2.0 메시지가 아님                      |
| `-32601` | 알 수 없는 메서드                               |
| `-32602` | 잘못된 파라미터 (빈 `text`, 알 수 없는 모드)    |
| `-32000` | 흑곰 오류 (`data.code`: `BB_...`, `data.hint?`) |
| `-32001` | `initialize`를 먼저 보내야 함                   |
| `-32002` | 이전 요청이 아직 끝나지 않음                    |

## 5. 버전

- `protocolVersion`은 지금 `1`입니다. 호환되지 않게 바뀌면 올립니다. 확장은 `initialize` 결과의 값을 확인하세요.
