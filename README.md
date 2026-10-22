# Blackbear

사내 로컬 LLM(자체 호스팅 vLLM 등 OpenAI 호환 서버)과 함께 쓰는 로컬 우선 터미널 AI 코딩 에이전트입니다.
외부 클라우드 AI 서비스 없이 동작하는 것을 목표로 합니다. 실행 파일은 `blackbear`이며, 단축 실행 파일 `bb`는
설치 시 충돌 검사 후에만 등록할 예정입니다(현재 미등록).

**현재 상태**: Phase 0(기초 설계 문서) 완료, Phase 1(최소 동작 CLI) 프로토타입 동작.
Phase 1 코드는 설계 문서보다 먼저 작성되어 일부 차이가 있습니다([ARCHITECTURE §10](docs/ARCHITECTURE.md)).

Phase 1에서 동작하는 기능:

- 대화형 TUI(Ink), 스트리밍 응답, 도구 이벤트 표시, 취소(Esc/Ctrl+C)
- OpenAI 호환 Chat Completions 프로바이더(스트리밍·비스트리밍, tool calling 선택)
- **기본 거부(default deny)** 보안 정책: 관리자 정책 > 사용자 설정, 엔드포인트 허용 목록
- 셸 실행과 비신뢰 도구 실행은 Phase 1에서 **비활성화 고정**
- 프롬프트·소스 코드·비밀값을 남기지 않는 로컬 구조화 로그

> **독점 소프트웨어 - All Rights Reserved.** 저장소는 비공개로 유지하며, 모든 패키지는 `"private": true`로
> npm에 publish하지 않습니다. 자세한 내용은 [COPYRIGHT](COPYRIGHT)와 [라이선스 전략](docs/LICENSING_STRATEGY.md).

## 문서

| 문서                                           | 내용                                                 |
| ---------------------------------------------- | ---------------------------------------------------- |
| [AGENTS.md](AGENTS.md)                         | 개발자·AI 에이전트 작업 규칙                         |
| [제품 요구사항](docs/PRODUCT_REQUIREMENTS.md)  | 비전, 기능·보안·비기능 요구사항                      |
| [아키텍처](docs/ARCHITECTURE.md)               | 모듈·인터페이스·이벤트, Ink 평가, 현재 구현과의 차이 |
| [보안 아키텍처](docs/SECURITY_ARCHITECTURE.md) | 정책 모델, 결정과 집행 구분, OS 어댑터               |
| [위협 모델](docs/THREAT_MODEL.md)              | 자산·행위자·위협·텔레메트리 위협                     |
| [라이선스 전략](docs/LICENSING_STRATEGY.md)    | 독점 라이선스, 의존성 정책, SBOM                     |
| [로드맵](docs/ROADMAP.md)                      | 단계별 구현 계획과 완료 기준                         |
| [개발 이력](docs/DEVELOPMENT_HISTORY.md)       | AI 보조 개발 기록                                    |
| [ADR](docs/ADR/)                               | 기술 스택(0001), 보안 정책(0002) 결정                |

## 요구 사항

- Node.js 22.13 이상 (개발 권장: Node 24, `.nvmrc`). Node 20은 2026-04에 지원 종료
- npm 10 이상

## 설치

```bash
npm install
npm run build
```

실행 방법(모두 같은 CLI):

```bash
npm run -s blackbear -- --help          # 저장소 안에서 실행
node packages/cli/dist/bin.js --help  # 직접 실행
npm install -g ./packages/cli         # PATH에 blackbear 등록 (로컬 폴더 링크 설치)
```

> `npx blackbear`은 쓰지 마세요. 로컬 bin 링크가 없으면 npx가 **공개 npm 레지스트리**에서 같은 이름의
> 패키지를 찾아 실행하려고 합니다.

## 빠른 시작: Mock 프로바이더 (서버 불필요)

```bash
npm run -s blackbear -- --mock                 # 대화형 TUI
npm run -s blackbear -- ask --mock "안녕"       # 비대화형 한 번 질문
```

Mock 프로바이더는 네트워크를 쓰지 않고 입력을 되돌려 줍니다. 관리자 정책에서 `current_time` 도구를
허용하면 "시간"이 들어간 질문에 도구 호출 이벤트도 보여 줍니다.

## vLLM 서버 연결

### 1. 관리자 정책 (허용 목록)

정책이 없으면 **모든 엔드포인트가 거부**됩니다. 관리자는 OS별 고정 경로에 정책을 배포합니다.

| OS      | 경로                                                 |
| ------- | ---------------------------------------------------- |
| Windows | `%ProgramData%\Blackbear\policy.json`                |
| macOS   | `/Library/Application Support/Blackbear/policy.json` |
| Linux   | `/etc/blackbear/policy.json`                         |

예시: [`examples/admin-policy.example.json`](examples/admin-policy.example.json)

```json
{
  "schemaVersion": 1,
  "network": {
    "allowedEndpoints": [{ "url": "http://10.0.0.5:8000/v1", "description": "사내 vLLM" }],
    "deniedHosts": ["openai.com", "anthropic.com"],
    "requireTls": false
  },
  "models": { "allowed": ["Qwen/Qwen2.5-Coder-32B-Instruct"] },
  "tools": { "allowed": ["current_time"] },
  "agent": { "maxIterations": 8 }
}
```

- 엔드포인트는 scheme·host·port가 정확히 같고, 경로가 같거나 그 하위(경로 구분자 경계)일 때만 허용됩니다. 와일드카드는 없습니다.
- `deniedHosts`는 해당 호스트와 모든 하위 도메인을 차단하며, 허용 목록보다 우선합니다.
- `models.allowed`를 생략하면 허용된 엔드포인트의 모든 모델을 쓸 수 있습니다.
- 알 수 없는 키가 있거나 형식이 틀린 정책은 **무효**로 처리되고, 그때는 기본 거부로 동작합니다(fail closed).
- `execution.shell` / `execution.untrustedTools`는 `"disabled"`만 허용됩니다.

**개발·테스트용**: 시스템 정책 파일이 _없는_ PC에서만 환경 변수 `BLACKBEAR_ADMIN_POLICY=<경로>`로
정책 파일을 지정할 수 있습니다. 시스템 정책이 있으면 이 변수는 무시되고 보안 감사 로그에 기록됩니다.

### 2. 사용자 설정

기본 위치 `~/.blackbear/config.json` (또는 `BLACKBEAR_CONFIG`, `--config`). 예시: [`examples/config.example.json`](examples/config.example.json)

```json
{
  "provider": {
    "baseUrl": "http://10.0.0.5:8000/v1",
    "model": "Qwen/Qwen2.5-Coder-32B-Instruct",
    "timeoutMs": 60000,
    "stream": true,
    "toolCalling": false,
    "apiKeyEnv": "VLLM_API_KEY"
  }
}
```

- `timeoutMs`: 비스트리밍은 요청 전체, 스트리밍은 첫 응답까지와 청크 사이 최대 대기 시간입니다.
- `toolCalling`: vLLM을 `--enable-auto-tool-choice --tool-call-parser <parser>`로 띄운 경우에만 `true`로 하세요. 지원하지 않는 서버·모델에서는 HTTP 400이 나며, 화면에 서버 메시지가 함께 표시됩니다.
- API 키는 설정 파일에 넣을 수 없습니다. 키를 담은 **환경 변수 이름**만 `apiKeyEnv`에 적습니다.
- 사용자 설정은 정책을 **좁히기만** 할 수 있습니다: `restrictions.allowedEndpoints`(관리자 허용 범위 안의 항목만 유효), `restrictions.disabledTools`, 더 낮은 `agent.maxIterations`.

### 3. 확인과 대화

```bash
blackbear doctor        # Node, 정책, 설정, 엔드포인트·모델 허용, 서버 연결(/models) 점검
blackbear model list    # 서버의 모델 목록
blackbear policy show   # 우선순위가 반영된 최종 정책
blackbear config show   # 최종 사용자 설정 (비밀값 미표시)
blackbear               # 대화형 TUI
blackbear ask "질문"     # 비대화형
```

## 명령

| 명령                                    | 설명                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| `blackbear`                             | 대화형 TUI. Enter 전송, Esc 취소, Ctrl+C 취소/종료, `/help` `/clear` `/exit` |
| `blackbear ask "<질문>"`                | 응답을 표준 출력으로 스트리밍, 도구 이벤트·오류는 표준 오류                  |
| `blackbear doctor`                      | 진단. FAIL이 있으면 종료 코드 1                                              |
| `blackbear model list`                  | `/models` 조회                                                               |
| `blackbear config show` / `policy show` | 설정·정책 표시 (`--json` 지원)                                               |
| `blackbear --version` / `--help`        | 버전 / 도움말                                                                |

전역 옵션: `-c/--config`, `-m/--model`, `--base-url`, `--mock`, `--log-level`, `--json`.
`--base-url`로 지정한 주소도 똑같이 허용 목록 검사를 받습니다.

종료 코드: `0` 성공, `1` 실행 오류, `2` 사용법 오류, `3` 설정·정책 거부, `130` 사용자 취소.

## 로그

`~/.blackbear/logs/blackbear-YYYY-MM-DD.log` (JSON Lines, `logging.dir`과 `BLACKBEAR_HOME`으로 변경 가능).

- 모든 레코드는 기록 전에 마스킹됩니다: 비밀값 필드는 `[REDACTED]`, 프롬프트·응답·소스·도구 인자는 길이만 남깁니다.
- 레코드마다 오류 코드(`BB_...`)와 작업 ID(`turn_...`)가 있어 화면의 오류와 연결할 수 있습니다.
- `category: "security"` 레코드는 타입이 정해진 보안 감사 이벤트(`security.endpoint.denied`, `security.tool.denied` 등)이며 로그 수준과 무관하게 기록됩니다(`silent` 제외).
- 로그 수준: `logging.level` 또는 `--log-level` (`debug|info|warn|error|silent`).

## 보안 모델의 한계

- 엔드포인트 허용 목록은 **애플리케이션 수준** 검사입니다. Blackbear가 어디로 요청을 보낼지만 결정하며,
  다른 프로세스나 의존성의 네트워크 접근을 막지 못합니다. 실제 차단은 방화벽·프록시·OS 정책이 필요합니다.
- 리다이렉트는 따르지 않으며, 모든 요청 직전에 URL을 다시 검사합니다. 다만 허용된 호스트 이름이
  DNS에서 어디로 해석되는지는 검사하지 않습니다(IP 주소로 등록하면 이 문제를 줄일 수 있습니다).
- 관리자 정책 파일의 보호(쓰기 권한)는 OS 권한에 의존합니다.

자세한 설계: [보안 아키텍처](docs/SECURITY_ARCHITECTURE.md) · [위협 모델](docs/THREAT_MODEL.md)

## 개발과 테스트

```bash
npm run build          # tsc -b (strict)
npm test               # Vitest (빌드 불필요, 실서버 불필요)
npm run typecheck      # 소스 + 테스트 타입 검사
npm run lint           # ESLint
npm run format:check   # Prettier
npm run license:check  # 의존성 라이선스 검사 (license-policy.json)
npm run notices        # THIRD_PARTY_NOTICES.txt 생성
npm run validate       # 위 전부
npx vitest run packages/core/test/agent.test.ts   # 파일 하나
npx vitest run -t "max iteration"                 # 이름으로 하나
```

테스트는 Mock 프로바이더와 `127.0.0.1` 임의 포트의 가짜 OpenAI 호환 서버
(`packages/core/test/fake-openai-server.ts`)를 사용하므로 실제 LLM 서버가 필요 없습니다.

### 실서버 수동 점검 (예: 로컬 vLLM)

```bash
# 시스템 정책이 없는 개발 PC에서
export BLACKBEAR_HOME=/tmp/bg && mkdir -p $BLACKBEAR_HOME
cat > $BLACKBEAR_HOME/policy.json <<'EOF'
{ "schemaVersion": 1, "network": { "allowedEndpoints": [{ "url": "http://127.0.0.1:8000/v1" }] } }
EOF
export BLACKBEAR_ADMIN_POLICY=$BLACKBEAR_HOME/policy.json
blackbear doctor --base-url http://127.0.0.1:8000/v1 -m <모델ID>
blackbear ask    --base-url http://127.0.0.1:8000/v1 -m <모델ID> "안녕"
blackbear ask    --base-url http://127.0.0.1:9999/v1 -m <모델ID> "안녕"   # 허용 목록 밖 → 종료 코드 3
```

## 저장소 구조

```
packages/
  shared/    오류 코드, 구조화 로거, 마스킹, 취소·타임아웃 유틸
  security/  정책·설정 스키마(zod), 우선순위 해석, 엔드포인트 검증, 도구 권한, 감사 이벤트, 로더
  core/      메시지·이벤트 타입, Provider 추상화(OpenAI 호환, Mock), Agent Loop, 도구, 대화 상태
  cli/       인자 파싱, 명령, Ink TUI, 실행 파일(blackbear)
docs/        설계 문서 (ADR 포함)
examples/    정책·설정 예시
```

단계별 계획은 [로드맵](docs/ROADMAP.md)을 보세요. 현재 범위 밖: 멀티 에이전트, 셸 실행, 엔터프라이즈 정책 서버, 클라우드 연동.
