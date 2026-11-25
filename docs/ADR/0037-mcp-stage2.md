# ADR 0037: MCP 2단계 (stdio 서버, 자료·프롬프트, 다시 연결, 콘솔)

- 상태: 채택 (2026-11-25)
- 관련: ADR 0006(명령 실행), ADR 0023(운영 콘솔), ADR 0035(MCP 1단계)

## 맥락

- 1단계(ADR 0035)는 HTTP MCP 서버의 도구만 썼습니다. 많은 MCP 서버는 PC에서 프로그램으로 띄우는 stdio 방식이고, 도구 말고도 자료(resources)·프롬프트(prompts)를 줍니다.
- 서버가 잠깐 꺼져 있으면 흑곰을 다시 시작해야 했고, 정책은 JSON을 직접 고쳐야 했습니다.
- 사람의 결정(2026-11-25)
  - stdio 서버는 **관리자가 정한 명령만**, 그 파일들의 **SHA-256이 정책과 같을 때만** 띄웁니다. 격리 없이 일반 프로세스로 돌리되 "격리 없음"으로 표시합니다.
  - 운영 콘솔 입력 칸, 자료·프롬프트, 다시 연결(`/mcp reconnect`)도 넣습니다.

## 결정

1. **stdio 서버(정책)**: `mcp.servers.<이름>`에 `url` 대신 `command`를 씁니다.

   ```json
   "local-wiki": {
     "command": "C:\\Program Files\\nodejs\\node.exe",
     "args": ["C:\\BlackbearMcp\\wiki\\server.js"],
     "files": [
       { "path": "C:\\Program Files\\nodejs\\node.exe", "sha256": "…" },
       { "path": "C:\\BlackbearMcp\\wiki\\server.js", "sha256": "…" }
     ],
     "env": { "WIKI_URL": "https://wiki.corp.local" },
     "envFrom": { "WIKI_TOKEN": "WIKI_TOKEN" },
     "platforms": ["win32"],
     "category": "read"
   }
   ```

   - `command`는 절대 경로의 실행 파일입니다. `.cmd`·`.bat`은 셸을 거치므로 받지 않습니다(`npx` 대신 `node.exe` + 스크립트).
   - `files`에는 `command` 파일이 꼭 있어야 합니다. 시작할 때마다 모든 파일의 SHA-256을 비교하고, 다르면 띄우지 않습니다(`/mcp`·`doctor`에 이유). 해시는 `blackbear mcp hash <파일>...`로 냅니다.
   - 환경 변수: 프로그램이 뜨는 데 필요한 것만 PC에서 넘깁니다(PATH, SystemRoot, TEMP, 홈, 프록시, CA 파일 등). 그다음 정책의 `env`(비밀 아닌 값)와 `envFrom`(PC의 변수에서 복사, 토큰용)을 더합니다. PC의 다른 변수는 넘기지 않습니다.
   - 작업 폴더는 `cwd`이고, 없으면 실행 파일의 폴더입니다(작업 폴더가 아님).
   - `platforms`로 Windows·Linux PC용을 한 정책에 나눠 적습니다.
   - `apiKeyEnv`(HTTP용)는 stdio에 쓰지 않습니다.

2. **실행**(`packages/tools/src/exec/mcp-stdio.ts`, ADR 0006의 "프로세스는 exec에서만"을 지킴)
   - 셸 없이 띄웁니다. 한 줄에 JSON 하나씩 주고받고, stderr는 읽어서 버립니다(서버가 아무거나 찍을 수 있음).
   - 줄 하나는 4MB까지입니다.
   - 서버가 먼저 보내는 요청은 `ping`만 답하고, 나머지(sampling 등)는 "지원하지 않음"으로 답합니다. 서버가 흑곰에게 무엇을 시킬 수는 없습니다.
   - 세션이 끝나면 프로세스를 끝냅니다(흑곰이 어떻게 끝나든 `exit` 때).
   - 프로세스가 죽으면 다음 요청 때 다시 띄우고(해시 다시 확인), `/mcp reconnect`로도 다시 띄웁니다.
   - **격리하지 않습니다.** 관리자가 설치·지정한 프로그램을 사람의 권한으로 돌립니다. 명령 실행(`run_command`)의 격리·정책과는 따로이고, `/mcp`·`doctor`에 "이 PC의 프로그램(격리 없음)"으로 나옵니다.
3. **자료(resources)**: 서버가 `initialize`에서 자료를 준다고 하면 도구 둘을 더합니다.
   - `mcp__<서버>__resources_list`와 `mcp__<서버>__resource_read`
   - 읽기뿐이라 서버 범주와 상관없이 `read`입니다. 결과는 텍스트만 넘기고(10만 자까지), 이진 내용은 이름만 넘깁니다.
4. **프롬프트(prompts)**: 사람이 고릅니다. 모델이 직접 부르지 않습니다.
   - `/mcp prompts [서버]`: 목록
   - `/mcp prompt <서버> <이름> [인자=값 ...]`: 프롬프트를 받아 사람의 질문으로 보냅니다.
5. **다시 연결**: `/mcp reconnect [서버]`. 이름이 없으면 연결 안 된 서버 모두를 다시 연결하고, 그 서버의 도구를 새것으로 바꿉니다(`ToolRegistry.unregister`).
6. **운영 콘솔**: 정책 만들기 양식에 "MCP 서버" 칸을 둡니다.
   - 방식(HTTP·stdio), 주소·토큰 변수, 실행 파일·인자·작업 폴더
   - 파일 해시("경로 | SHA-256"), 환경 변수 값·PC 변수, 시스템, 범주, 쓸 도구, 설명, 시간 제한
   - 검사는 지금처럼 흑곰의 `policy check`로 합니다.

## 결과

- 실제 모델(로컬 Ollama gemma4:12b)과 시험 stdio 서버로 도구 → 자료 읽기를 이어서 부르는 것을 확인했습니다. 흑곰이 끝난 뒤 서버 프로세스가 남지 않는 것도 확인했습니다.
- 서버 파일을 업데이트하면 정책의 해시도 다시 배포해야 합니다. 이것이 PC에서 파일이 몰래 바뀌는 것을 막는 대가입니다.
- 다음에 할 수 있는 것: OAuth 같은 대화형 인증, 서버의 sampling·elicitation 요청, 자료 구독(변경 알림).
