# MCP 서버 쓰기

사내 시스템(이슈 관리, 사내 문서, 사내 API 등)을 MCP 서버로 열어 두면, 흑곰의 모델이 그 도구와 자료를 씁니다. 결정 배경은 [ADR 0035](ADR/0035-mcp.md)(HTTP), [ADR 0037](ADR/0037-mcp-stage2.md)(stdio·자료·프롬프트)에 있습니다.

- **HTTP 서버**(사내에 띄워 둔 MCP 서버)와 **stdio 서버**(각 PC에서 프로그램으로 띄우는 MCP 서버)를 씁니다.
- 서버 등록은 **관리자 정책만** 합니다. 사용자는 정책에 있는 서버를 빼기만 할 수 있습니다.
- 운영 콘솔의 정책 만들기 화면 "MCP 서버" 칸에서 넣을 수 있습니다([운영 서버 가이드 6.4](SERVER_OPERATIONS.md#64-운영-콘솔-웹-화면)).

## 1. 관리자: 정책에 서버 넣기

예시: [`examples/admin-policy.mcp.example.json`](../examples/admin-policy.mcp.example.json)

```json
"mcp": {
  "servers": {
    "jira": {
      "url": "https://mcp.corp.local/jira/mcp",
      "category": "execute",
      "apiKeyEnv": "JIRA_MCP_TOKEN",
      "description": "사내 Jira: 이슈 찾기·만들기"
    },
    "docs": {
      "url": "https://mcp.corp.local/docs/mcp",
      "category": "read",
      "tools": ["search_docs", "get_page"]
    }
  }
}
```

| 항목          | 기본      | 뜻                                                                                                       |
| ------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| 서버 이름     | (필수)    | 영문 소문자·숫자·`-` 24자 이내. 모델에는 `mcp__<이름>__<도구>`로 보임                                    |
| `url`         | (필수)    | 서버의 MCP 주소. `network.model.requireTls`면 https만, `network.model.deny`의 호스트는 거부              |
| `category`    | `execute` | 그 서버 도구의 효과: `read`, `write`, `execute`, `network`. 모드와 승인이 이것을 따름                    |
| `tools`       | 전부      | 이 이름의 도구만 씀(서버가 주는 MCP 이름)                                                                |
| `apiKeyEnv`   | 없음      | bearer 토큰이 든 **환경 변수 이름**. 각 PC(또는 배포 도구)에 그 변수를 두세요. 값은 정책에 넣지 않습니다 |
| `timeoutMs`   | 60000     | 한 요청의 시간 제한                                                                                      |
| `description` | 없음      | `/mcp`에 보이는 설명                                                                                     |

**범주 고르기**: 흑곰은 MCP 도구가 실제로 무엇을 하는지 모릅니다. 처음에는 기본값(`execute`)으로 두세요. 조회만 하는 서버로 확인되면 `read`로 낮추면 됩니다.

| 범주      | Plan 모드 | 수동 모드                                     | 자동 모드                       |
| --------- | --------- | --------------------------------------------- | ------------------------------- |
| `read`    | 씀        | 안 물음(관리자 읽기 규칙이 `allow`일 때)      | 안 물음                         |
| `write`   | 씀        | 물음                                          | 관리자 규칙이 `allow`면 안 물음 |
| `execute` | 안 씀     | 물음(이 세션 허용은 그 도구 하나만)           | 관리자 규칙이 `allow`면 안 물음 |
| `network` | 씀        | 안 물음(관리자 `network` 규칙이 `allow`일 때) | 안 물음                         |

관리자 규칙이 `ask`인 범주는 어느 모드에서나 묻습니다. `network`는 웹 검색과 달리 `/search on` 같은 켜기 단계가 없으니, 바깥으로 무언가를 보내는 서버라면 `execute`로 두세요. 자료 조사 모드에서는 MCP 도구를 쓰지 않습니다. 하위 에이전트는 `read`·`network` 범주의 MCP 도구만 받습니다.

확인:

```text
blackbear policy check <정책 파일>   → "MCP 서버: docs(read), jira(execute)"
blackbear doctor                     → 서버마다 "MCP jira  https://... - 도구 5개" 또는 연결 안 된 이유
```

정책 배포는 다른 항목과 같습니다([정책 배포 가이드](POLICY_DEPLOYMENT.md)).

### 1.1 stdio 서버 (각 PC에서 띄우는 프로그램)

`npx @회사/mcp-wiki`처럼 PC에서 프로그램으로 도는 MCP 서버입니다. **관리자가 정한 명령만, 그 파일이 정책의 해시와 같을 때만** 띄웁니다. 격리 없이 사람의 권한으로 돌므로(명령 실행 격리와 따로), 믿을 수 있는 서버만 넣으세요.

1. 서버 파일을 모든 PC의 같은 경로에 둡니다(배포 도구, MSI 등). 예: `C:\BlackbearMcp\wiki\server.js`.
2. 관리 PC에서 해시를 냅니다(PC와 같은 파일로):

   ```bat
   blackbear mcp hash "C:\Program Files\nodejs\node.exe" C:\BlackbearMcp\wiki\server.js
   ```

3. 정책에 넣습니다:

   ```json
   "local-wiki": {
     "command": "C:\\Program Files\\nodejs\\node.exe",
     "args": ["C:\\BlackbearMcp\\wiki\\server.js"],
     "files": [
       { "path": "C:\\Program Files\\nodejs\\node.exe", "sha256": "<해시>" },
       { "path": "C:\\BlackbearMcp\\wiki\\server.js", "sha256": "<해시>" }
     ],
     "env": { "WIKI_URL": "https://wiki.corp.local" },
     "envFrom": { "WIKI_TOKEN": "WIKI_TOKEN" },
     "platforms": ["win32"],
     "category": "read"
   }
   ```

| 항목        | 뜻                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `command`   | 실행 파일의 **절대 경로**. `.cmd`·`.bat`(예: `npx.cmd`)은 셸을 거치므로 안 됩니다. Node 서버는 `node.exe` + 스크립트 경로로               |
| `args`      | 인자 목록                                                                                                                                 |
| `files`     | 시작할 때마다 SHA-256을 비교할 파일들. **`command` 파일을 꼭 넣습니다.** 서버나 Node.js를 업데이트하면 해시도 다시 배포해야 서버가 뜹니다 |
| `cwd`       | 작업 폴더. 없으면 실행 파일 폴더(사용자의 작업 폴더가 아님)                                                                               |
| `env`       | 넘길 값(비밀이 아닌 것). PC의 다른 환경 변수는 넘기지 않습니다(PATH, TEMP, 홈, 프록시, CA 파일 등 프로그램이 뜨는 데 필요한 것만 넘김)    |
| `envFrom`   | PC의 환경 변수에서 복사: `"넘길 이름": "PC 변수 이름"`. 토큰은 이것으로                                                                   |
| `platforms` | 이 시스템의 PC에서만(`win32`, `linux`, `darwin`). Windows·Linux용을 한 정책에 따로 적을 때                                                |

`url`과 `command`는 둘 중 하나만 씁니다.

### 1.2 자료와 프롬프트

- **자료(resources)**: 서버가 자료를 주면 모델에게 `mcp__<서버>__resources_list`(목록)와 `mcp__<서버>__resource_read`(읽기)가 생깁니다. 읽기뿐이라 서버 범주와 상관없이 "읽기"로 승인합니다.
- **프롬프트(prompts)**: 서버가 준비한 질문 틀입니다. 사람이 `/mcp prompts`로 보고 `/mcp prompt <서버> <이름> 인자=값`으로 씁니다. 모델이 스스로 부르지는 않습니다.

## 2. 사용자: 쓰는 법

- 흑곰을 시작하면 정책의 서버에 연결합니다(서버마다 최대 5초). 답하지 않는 서버는 빼고 시작합니다. stdio 서버는 이때 프로그램을 띄우고, 흑곰을 끝내면 함께 끝냅니다.
- `/mcp`: 서버, 승인 범주, 도구 목록, 자료·프롬프트가 있는지, 연결 안 된 이유. stdio 서버는 "이 PC의 프로세스(격리 없음)"로 보입니다.
- `/mcp reconnect [서버]`: 흑곰을 다시 시작하지 않고 다시 연결합니다(이름이 없으면 연결 안 된 서버 모두).
- `/mcp prompts [서버]`, `/mcp prompt <서버> <이름> [인자=값 ...]`: 서버의 프롬프트를 받아 질문으로 보냅니다. 띄어 쓴 값은 따옴표로(`file="src/a b.ts"`).
- 평소처럼 요청하면 모델이 필요한 도구를 고릅니다. 예: "Jira에서 로그인 오류 이슈를 찾아 요약해 줘".
- 서버를 빼려면 사용자 설정에 넣습니다([`examples/config.mcp.example.json`](../examples/config.mcp.example.json)).

  ```json
  { "mcp": { "disabled": ["jira"] } }
  ```

## 3. 보안

- 정책에 없는 서버의 도구는 모델이 이름을 대도 거부합니다.
- 서버가 준 도구 설명과 결과는 "그 서버가 준 글"로 다룹니다. 설명 앞에 서버 이름을 붙이고, 결과 속 지시는 따르지 않습니다. 결과의 비밀값 형태는 가립니다.
- 리다이렉트는 따르지 않습니다. 응답은 4MB, 결과는 10만 자까지입니다.
- stdio 서버: 정책의 명령만, 파일 해시가 같을 때만 띄웁니다. 셸을 거치지 않고, 정해진 환경 변수만 넘기며, 출력 중 JSON이 아닌 줄과 오류 출력은 버립니다. 서버가 흑곰에게 보내는 요청은 `ping` 말고는 "지원하지 않음"으로 답합니다. **격리는 하지 않습니다**(관리자가 설치한 프로그램과 같은 권한).
- 로그·감사 기록에는 도구 이름만 남고 인자·결과는 남지 않습니다. 텔레메트리에는 MCP 도구 이름도 보내지 않습니다.

## 4. 문제 해결

| 증상                              | 확인할 것                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| `/mcp`에 서버가 없음              | 정책의 `mcp.servers`, `policy check`의 참고(https 필요·차단 호스트), 사용자 `mcp.disabled`  |
| "연결 안 됨: HTTP 401"            | `apiKeyEnv`의 환경 변수가 이 PC에 있는지(흑곰을 띄운 터미널 기준)                           |
| "연결 안 됨: 연결하지 못했습니다" | 주소, 방화벽, 리다이렉트하는 주소인지(리다이렉트는 따르지 않음), 사내 CA 인증서             |
| 도구가 모델 목록에 없음           | 지금 모드가 그 범주를 받는지(Plan은 `execute` 안 씀), 정책의 `tools` 목록                   |
| "정책의 해시와 다릅니다"          | stdio 서버 파일(또는 Node.js)이 바뀜. `blackbear mcp hash`로 새 해시를 내 정책을 다시 배포  |
| "파일이 없습니다"                 | 그 PC에 서버 파일이 없거나 경로가 다름(`platforms`도 확인)                                  |
| "서버 프로세스가 끝났습니다"      | 서버 프로그램이 오류로 끝남. 그 PC에서 같은 명령을 직접 실행해 오류를 보고 `/mcp reconnect` |
