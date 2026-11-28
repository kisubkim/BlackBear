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

| 메서드       | 종류 | 파라미터            | 결과                                                                                       |
| ------------ | ---- | ------------------- | ------------------------------------------------------------------------------------------ |
| `initialize` | 요청 | `{ capabilities? }` | `protocolVersion`, `version`, `workspace`, `resumedMessages`, `messages`, `features`, 상태 |
| `prompt`     | 요청 | `{ text }`          | 응답이 끝나면 `status`, `text`, `iterations`, `sessionId`, `error?`                        |
| `cancel`     | 알림 | 없음                | (응답 없음) 진행 중인 응답 취소                                                            |
| `setMode`    | 요청 | `{ mode }`          | 상태와 `conversationReset` (모드는 관리자 정책이 허용하는 범위로 낮춰짐, §2.2)             |
| `status`     | 요청 | 없음                | 상태                                                                                       |
| `newSession` | 요청 | 없음                | 상태 (새 대화 시작, 이전 대화는 저장된 채로)                                               |
| `shutdown`   | 요청 | 없음                | `{}` 후 종료                                                                               |
| `sessions`   | 요청 | `{ all? }`          | 저장된 대화 목록 (0.7.0부터, §2.1)                                                         |
| `resume`     | 요청 | `{ id }`            | 상태와 `messages` (저장된 대화 열기, 0.7.0부터)                                            |

- **상태**: `{ model, mode, modes, exec, sessionId, pending? }`
  - `pending`(0.10.7부터): 응답이 끝나면 적용될 변경 `{ model?, mode?, server? }`. 없으면 `{}`입니다. `model`·`mode`는 지금 응답이 쓰는 값입니다.
  - `modes`: 지금 고를 수 있는 모드(`research`, `plan`, `manual`, `auto-edit`, `auto` 중 정책이 허용한 것. `research`는 0.8.0부터, 웹 검색 서버가 있을 때만)
  - `exec`: 명령 실행이 꺼져 있으면 `null`, 켜져 있으면 `{ label, level }`. `level`이 `L0`이면 격리 없음이므로 **화면에 항상 "격리 없음"을 표시**해야 합니다.
- `initialize`를 먼저 보내야 합니다. 이때 정책을 검사하고 모델 서버 연결을 준비합니다. 0.10.3부터는 설정의 서버나 모델이 정책에 막혀도 오류 대신 "서버 없음"(`model: "(서버 없음)"`)으로 시작하고, 첫 `prompt`의 답에 막힌 이유와 할 일이 옵니다. 그 밖의 문제는 오류 응답(`-32000`, `data.code`에 `BB_` 코드)입니다.
- `prompt`는 한 번에 하나만 처리합니다. 응답 중에 또 보내면 `-32002` 오류입니다. 응답 중에도 `cancel`, 승인 답, 질문 답, `status`, 그리고 0.10.7부터 `setMode`·`setModel`·`useServer`·`addServer`·`setConfig`와 보기 요청을 보낼 수 있습니다. 응답 중에 바꾼 모드·모델·서버는 그 응답이 끝난 뒤 적용됩니다([ADR 0043](ADR/0043-commands-during-answer.md)): 결과의 상태 `pending`에 기다리는 변경이 있고, 응답이 끝나면 `changes_applied` 이벤트가 옵니다. `prompt`의 결과가 오면 그 응답은 끝난 것이라 바로 다음 요청을 보낼 수 있습니다.
- `initialize`의 `capabilities.questions: true`는 편집기가 모델의 선택지 질문(§3.3)을 보여 줄 수 있다는 뜻입니다. 보내지 않으면 흑곰은 모델에 `ask_user` 도구를 주지 않습니다.
- `features`: 이 흑곰이 지원하는 추가 기능(0.7.0부터 `["questions", "sessions"]`, 0.8.0부터 `"research"`, 0.8.7부터 `"subagents"`, 0.10.5부터 `"settings"`, 0.10.6부터 `"panels"` 추가). 0.6.0은 이 값을 보내지 않으니, 없으면 지원하지 않는 것으로 봅니다.
- `messages`: 흑곰이 이어서 연 대화(`--resume`, `--continue`)가 있으면 그 사용자·답변 글(`{ role: "user" | "assistant", text }` 배열). 도구 호출과 결과는 들어가지 않습니다.

### 2.1 저장된 대화

- `sessions`: `{ persistence, sessions: [{ id, title, preview, updatedAt, messageCount, model, sameWorkspace, current }] }`. 이 작업 폴더의 최근 대화가 최대 50개 옵니다(`all: true`면 모든 폴더). 대화 저장이 꺼져 있으면 `persistence: false`와 빈 목록입니다.
- `resume`: 그 대화를 열고 상태와 `messages`를 돌려줍니다. 이후 요청은 그 대화에 이어집니다. 모드는 그대로이고, "이 세션 동안 허용"은 초기화됩니다(터미널의 `/resume`과 같음). 단, 자료 조사 대화는 `research` 모드로, 자료 조사 모드에서 연 작업 대화는 `plan`으로 열립니다(§2.2). 자료 조사 모드를 쓸 수 없으면 자료 조사 대화는 열리지 않습니다(`BB_SESSION_MODE_UNAVAILABLE`). 없는 ID는 `-32000`(`BB_` 코드), 응답 중에는 `-32002`입니다.
- `newSession`도 "이 세션 동안 허용"을 초기화합니다(터미널의 `/new`와 같음).

### 2.2 자료 조사 모드 (0.8.0부터, `features`에 `"research"`)

- `research` 모드에서 흑곰은 웹 검색과 조사 폴더(작업 폴더 안 하위 폴더)만 씁니다. 작업 폴더의 다른 파일, Git, 명령 실행은 쓰지 않습니다([ADR 0021](ADR/0021-boundaries-instead-of-questions.md) §8).
- `research`와 다른 모드 사이를 오가면 흑곰은 대화를 비우고 새 대화로 시작합니다. 이때 `setMode` 결과의 `conversationReset`이 `true`이고 `sessionId`는 `null`입니다. 편집기는 대화 화면을 비워야 합니다. 그 밖의 모드 변경에서는 `false`입니다.

예:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"capabilities":{"questions":true}}}
{"jsonrpc":"2.0","id":2,"method":"prompt","params":{"text":"README 요약해줘"}}
{"jsonrpc":"2.0","method":"cancel"}
```

### 2.3 서버와 모델 (0.10.5부터, `features`에 `"settings"`)

터미널의 `/server`, `/model`과 같은 코드로 동작합니다([ADR 0042](ADR/0042-vscode-server-model.md)). 서버를 추가해도 정책은 넓어지지 않습니다(개인 모드에서는 개인 정책의 허용 목록에 더함). 바꾼 서버와 모델은 사용자 설정에 저장되어 다음 시작에도 씁니다.

| 메서드         | 파라미터                                             | 결과                                                        |
| -------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| `servers`      | 없음                                                 | `servers`와 상태                                            |
| `models`       | 없음                                                 | `models`와 상태 (저장된 서버마다 모델 목록을 새로 물음)     |
| `addServer`    | `{ url, name?, model?, apiKeyEnv?, contextTokens? }` | `name`, `notes`, `servers`, 상태 (추가하고 그 서버로 바꿈)  |
| `useServer`    | `{ name }`                                           | `servers`와 상태                                            |
| `removeServer` | `{ name }`                                           | `servers`와 상태 (지금 쓰는 서버는 지울 수 없음)            |
| `setModel`     | `{ model, connection? }`                             | `servers`와 상태 (다른 서버의 모델이면 서버도 바뀜)         |
| `config`       | 없음                                                 | `settings`, `adminRows`, `paths`, 상태 (터미널의 `/config`) |
| `setConfig`    | `{ key, value }`                                     | `message`, `settings`, `adminRows`, `paths`, 상태           |
| `policy`       | 없음                                                 | `text`, `adminRows`, `paths` (적용 중인 정책, 읽기 전용)    |

- `servers`: `[{ name, server, baseUrl, model?, toolCalling?, current, denied? }]`. `denied`는 정책이 지금 그 주소를 막는 이유입니다.
- `models`: `[{ id, allowed, connection?, current? }]`. `allowed: false`는 관리자 정책에 그 모델의 프로필이 없다는 뜻이고, 고르면 `BB_POLICY_MODEL_DENIED`입니다. 응답하지 않는 서버의 모델은 빠집니다.
- `apiKeyEnv`는 API 키를 담은 **환경 변수 이름**입니다. 키 값은 프로토콜로 보내지 않습니다.
- 서버가 없는 상태로 시작하면 상태의 `model`은 `"(서버 없음)"`입니다. `addServer`가 성공하면 바로 그 서버로 대화할 수 있습니다.
- 회사 정책이 없는 PC에서 주소가 막히면 오류의 `data.hint`에 `blackbear personal on` 안내가 들어 있습니다. 편집기는 개인 모드를 켤지 물을 수 있습니다(켜면 흑곰을 다시 시작해야 적용).
- `config`의 `settings`: `[{ key, label, mine, admin, effective, applies, values, input? }]` (내 값, 관리자 정책이 허용하는 범위, 지금 값, 언제 적용되는지, 받는 값). `input.choices`가 있으면 그중에서 고릅니다. `setConfig`의 `value`가 `default`면 내 설정을 지웁니다. 관리자 정책보다 넓은 값은 `-32000`으로 거부됩니다. `adminRows`는 관리자만 바꿀 수 있는 항목(보기 전용)이고, `policy.text`는 `blackbear policy show`와 같은 전체 정책입니다.
- 응답 중에도 보낼 수 있습니다(0.10.7부터). 서버·모델 변경은 응답이 끝난 뒤 적용되고(`pending`, `changes_applied`), 설정 변경은 다음 응답부터 씁니다. 0.10.6까지는 `-32002`였습니다. 이 기능이 없는 흑곰(CLI가 아닌 테스트용 서버 등)은 `-32601`을 돌려줍니다.

### 2.4 스킬과 MCP 서버 (0.10.6부터, `features`에 `"panels"`), 사용 현황 (`"settings"`)

터미널의 `/skill`, `/mcp`, `/status`와 같은 코드입니다([ADR 0042](ADR/0042-vscode-server-model.md) 3단계).

| 메서드         | 파라미터                   | 결과                                                                                      |
| -------------- | -------------------------- | ----------------------------------------------------------------------------------------- |
| `skills`       | 없음                       | `skills: [{ name, source, description, url? }]` (`source`: `admin`·`user`·`project`)      |
| `skillPreview` | `{ url }`                  | `skills: [{ name, description, files }]`, `conflicts` (아무것도 넣지 않음)                |
| `skillAdd`     | `{ url }`                  | `added`, `skills` (내 스킬 폴더에 넣음)                                                   |
| `skillUpdate`  | `{ name? }`                | `lines`, `skills` (주소에서 받은 스킬을 다시 받음)                                        |
| `skillRemove`  | `{ name }`                 | `skills` (내 스킬 폴더에서 지움, 회사 스킬은 못 지움)                                     |
| `mcp`          | 없음                       | `servers: [{ name, url, kind, category, description, tools, resources, prompts, error }]` |
| `mcpReconnect` | `{ name? }`                | `servers` (그 서버, 없으면 연결 안 된 서버 모두)                                          |
| `mcpPrompts`   | `{ server? }`              | `servers: [{ server, prompts: [{ name, description, arguments }], error }]`               |
| `mcpPrompt`    | `{ server, prompt, args }` | `text` (서버가 만든 프롬프트 글)                                                          |
| `usage`        | 없음                       | `rows: [{ label, value }]`와 상태 (터미널의 `/status`)                                    |

- 스킬은 모델이 따르는 지시문이므로, 편집기는 `skillPreview`로 내용을 보여 주고 사람이 승인한 뒤에만 `skillAdd`를 보내야 합니다. 주소는 관리자 정책을 따릅니다(`skills.sources`에 `user`, `requireTls`, 막힌 호스트).
- `mcpPrompt`의 글은 외부 서버가 만든 것이므로, 편집기는 바로 보내지 말고 사람이 확인하게 해야 합니다(VS Code 확장은 입력 칸에 넣음).
- 응답 중에는 `skillAdd`, `skillUpdate`, `skillRemove`, `mcpReconnect`가 `-32002`입니다. 실패는 `-32000`(`BB_TOOL_FAILED`)과 사람이 읽을 이유입니다.

## 3. 흑곰 → 편집기

### 3.1 `event` 알림

응답이 진행되는 동안 에이전트 이벤트를 그대로 보냅니다. `params`가 이벤트이고 `type`으로 구분합니다.

| `type`              | 내용                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turn_start`        | 응답 시작 (`opId`)                                                                                                                                                  |
| `iteration_start`   | 모델 호출 시작 (`iteration`, `maxIterations`: 한도가 없으면 `null`)                                                                                                 |
| `assistant_delta`   | 응답 글자 조각 (`delta`)                                                                                                                                            |
| `assistant_message` | 모델 응답 하나가 끝남 (`text`, `toolCallCount`)                                                                                                                     |
| `tool_call`         | 도구 실행 (`callId`, `toolName`, `summary`)                                                                                                                         |
| `tool_result`       | 도구 결과 (`ok`, `summary`, `detail`, `masked`)                                                                                                                     |
| `tool_denied`       | 도구 거부 (`reason`)                                                                                                                                                |
| `file_changed`      | 파일 변경 (`preview`: 경로, 추가·삭제 줄 수, diff, `by`)                                                                                                            |
| `context_trimmed`   | 오래된 메시지 제외 (`droppedMessages`)                                                                                                                              |
| `error`             | 오류 (`code`, `message`)                                                                                                                                            |
| `turn_end`          | 응답 끝 (`status`, `iterations`, `usage?`)                                                                                                                          |
| `changes_applied`   | 응답 중에 바꾼 모드·모델·서버를 응답이 끝나 적용함 (`model?`, `mode?`, `server?`, `conversationReset`; 0.10.7부터). `conversationReset`이 `true`면 대화 화면을 비움 |
| `subagent_start`    | 하위 에이전트 시작 (`callId`, `index`(0부터), `total`, `title`)                                                                                                     |
| `subagent_step`     | 하위 에이전트 진행 (`callId`, `index`, `iteration`, `toolName?`, `summary?`)                                                                                        |
| `subagent_end`      | 하위 에이전트 끝 (`callId`, `index`, `status`, `iterations`, `usage?`)                                                                                              |

`subagent_*`는 0.8.7부터이고 `features`에 `"subagents"`가 있습니다(ADR 0024). `callId`는 그 하위 에이전트들을 띄운 `delegate_tasks`의 `tool_call`과 같습니다. 모르는 `type`은 무시하면 됩니다.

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

### 3.3 `question` 요청 (모델의 선택지 질문, 0.7.0부터)

편집기가 `initialize`에서 `capabilities.questions: true`를 보냈을 때만 옵니다([ADR 0019](ADR/0019-ask-user.md)).

```json
{
  "jsonrpc": "2.0",
  "id": "bbq-1",
  "method": "question",
  "params": { "question": "어느 언어로 쓸까요?", "options": ["English", "Korean"] }
}
```

- 편집기는 같은 `id`로 답합니다.
  - 선택: `{"kind":"choice","index":1}` (`options`의 0부터 센 번호)
  - 직접 입력: `{"kind":"text","text":"둘 다"}` (2000자까지)
  - 답하지 않음: `{"kind":"dismissed"}`
- 범위를 벗어난 번호, 빈 글, 그 밖의 값, 오류 응답은 모두 "답하지 않음"으로 처리합니다. 모델은 답을 추측하지 않고 응답을 마칩니다.
- 답하기 전에 응답이 취소되면 `questionCancelled` 알림(`{ id }`)이 옵니다. 편집기는 질문을 닫으면 됩니다.
- 질문 ID는 `bbq-`로 시작해 승인 요청 ID(`bb-`)와 겹치지 않습니다.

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
- 호환되는 추가(새 메서드, 새 요청)는 버전을 올리지 않고 `features`로 알립니다.
