# Blackbear

사내 로컬 LLM(자체 호스팅 vLLM 등 OpenAI 호환 서버)과 함께 쓰는 로컬 우선 터미널 AI 코딩 에이전트입니다.
외부 클라우드 AI 서비스 없이 동작하는 것을 목표로 합니다. 실행 파일은 `blackbear`이며, 단축 실행 파일 `bb`는
설치 시 충돌 검사 후에만 등록할 예정입니다(현재 미등록).

**현재 상태**: Phase 2(대화 경험·세션)까지 구현. 단계별 계획은 [로드맵](docs/ROADMAP.md).

지금 동작하는 기능

- 전체 화면 대화형 TUI(Ink): 스트리밍 응답, 여러 줄 입력 편집기, 입력 기록, 붙여넣기, 슬래시 명령, 취소, 도구 승인 질문
- 읽기 도구: 파일 읽기·목록·glob·문자열 검색, Git status/diff/log(프로세스 실행 없음). 민감 파일 제외, 결과 비밀값 가리기
- 세션 저장·목록·복원(로컬 SQLite), 보존 기간 자동 삭제
- OpenAI 호환 Chat Completions 프로바이더(스트리밍·비스트리밍, tool calling 선택), 토큰 예산 기반 컨텍스트 관리
- **기본 거부(default deny)** 보안 정책: 관리자 정책 > 모델 보안 프로필 > 모드 > 사용자 설정
- 셸 실행과 비신뢰 도구 실행은 OS 수준 격리가 구현될 때까지 **비활성화 고정**
- 프롬프트·소스 코드·비밀값을 남기지 않는 로컬 구조화 로그와 보안 감사 이벤트

> **독점 소프트웨어 - All Rights Reserved.** 저장소는 비공개로 유지하며, 모든 패키지는 `"private": true`로
> npm에 publish하지 않습니다. 자세한 내용은 [COPYRIGHT](COPYRIGHT)와 [라이선스 전략](docs/LICENSING_STRATEGY.md).

## 문서

| 문서                                                      | 내용                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [전체 구조](docs/OVERVIEW.md)                             | 처음 보는 사람을 위한 구성도, 동작 흐름, 저장 위치, 문서 지도                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [배포 가이드](docs/DEPLOYMENT_GUIDE.md)                   | LLM 서버·네트워크·검색·수집기·정책·PC 설치·확인 체크리스트                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [관리자 매뉴얼](docs/ADMIN_GUIDE.md)                      | 관리자 정책 항목 전체, 구성 예, 정책 서명, 네트워크로 정책·흑곰 업데이트                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [사용 설명서](docs/USER_GUIDE.md)                         |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 설치, 화면, 명령, 모드, 첨부, 검색, 세션 사용법 (화면 예시 포함) |
| [AGENTS.md](AGENTS.md)                                    | 개발자·AI 에이전트 작업 규칙                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [제품 요구사항](docs/PRODUCT_REQUIREMENTS.md)             | 비전, 기능·보안·비기능 요구사항                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [아키텍처](docs/ARCHITECTURE.md)                          | 모듈·인터페이스·이벤트, Ink 평가, 현재 구현과의 차이                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [보안 아키텍처](docs/SECURITY_ARCHITECTURE.md)            | 정책 모델, 결정과 집행 구분, OS 어댑터                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [위협 모델](docs/THREAT_MODEL.md)                         | 자산·행위자·위협·텔레메트리 위협                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [라이선스 전략](docs/LICENSING_STRATEGY.md)               | 독점 라이선스, 의존성 정책, SBOM                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [로드맵](docs/ROADMAP.md)                                 | 단계별 구현 계획과 완료 기준                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [정책 배포 가이드](docs/POLICY_DEPLOYMENT.md)             | 정책 쓰기 → 키 → 서명(자동 스크립트) → 정책 서버 → PC까지 처음부터 순서대로                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [텔레메트리·업데이트 설정](docs/TELEMETRY_AND_UPDATES.md) | 자동 업데이트(서버 키트 미러와 정책 키)와 OpenTelemetry 수집기 연결을 처음부터 순서대로. 예시 정책·설정·수집기 설정 포함                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [운영 서버 가이드](docs/SERVER_OPERATIONS.md)             | 사내 미러·정책 서버 운영: Windows·Linux, 흑곰 자체 서버(Node·Python)·IIS·nginx, http·https, 자동 시작, 운영 콘솔(웹 화면: 정책·통계·파일 목록, 정책·config.json 만들기)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [수동 점검표](docs/MANUAL_TEST_CHECKLIST.md)              | 터미널별 UI 수동 점검 · [점검 대기 목록](docs/MANUAL_CHECKS_PENDING.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [개발 이력](docs/DEVELOPMENT_HISTORY.md)                  | AI 보조 개발 기록                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [ADR](docs/ADR/)                                          | 결정 기록 0001~0028: 기술 스택, 보안 정책, 전체 화면 TUI, Git 조회, 쓰기 도구, 명령 실행, 모드, 프로젝트 파일, 웹 검색, 대화 압축, 관측성, 기업 정책, 패키징, MSI·한 줄 설치, 업데이트, 정책 서버, 엔진 분리·편집기 연동, VS Code 확장, 모델의 선택지 질문, 모델 호출 한도·반복 막기·승인 범위·`/config`, 질문 대신 경계(자동 진행·자료 조사 모드·목록 밖 주소 묻기·AppContainer 허용 목록), 운영 서버 키트와 운영체제 인증서 신뢰, 운영 콘솔, 하위 에이전트 위임, 백그라운드 작업 큐, 작업 폴더 복사본과 승인 후 합치기, 정책의 기본 LLM 서버와 사용자 기본 설정 배포, 자동 업데이트 기본 |
| [VS Code 확장](extensions/vscode/README.md)               | VS Code에서 흑곰 쓰기: 설치, 대화 창, 승인, 설정                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [편집기 연동](docs/EDITOR_PROTOCOL.md)                    | `blackbear serve --stdio`의 JSON-RPC 메시지 형식(VS Code 확장 개발용)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## 설치

| 방법                 | 명령                                                                                        | 대상                              |
| -------------------- | ------------------------------------------------------------------------------------------- | --------------------------------- |
| 한 줄 설치 (Windows) | `irm https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.ps1 \| iex`      | 사용자 단위, 관리자 권한 불필요   |
| 한 줄 설치 (Linux)   | `curl -fsSL https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.sh \| sh` | 사용자 단위                       |
| MSI (Windows)        | `msiexec /i Blackbear-<버전>-x64.msi /qn [POLICYDIR=<정책 폴더>]`                           | PC 전체(관리자), 사내 배포 도구용 |
| 압축 파일            | 아래 "배포 파일로 설치"                                                                     | 사용자 단위                       |

- 한 줄 설치는 체크섬(`SHA256SUMS.txt`)이 맞을 때만 설치합니다. 사내 미러: `npm run mirror -- https://files.corp.local/blackbear`가 만든 폴더(`dist/mirror`)를 사내 웹 서버에 올리면, 사용자는 `irm https://files.corp.local/blackbear/get.ps1 | iex`(Linux: `curl -fsSL .../get.sh | sh`) 한 줄로 그 미러에서 설치합니다. 미러의 설치 스크립트에는 미러 주소가 들어 있어 환경 변수가 필요 없습니다.
- MSI는 `C:\Program Files\Blackbear`에 설치하고 시스템 PATH에 추가합니다. `POLICYDIR`의 정책은 관리자만 쓸 수 있는 `C:\ProgramData\Blackbear`로 복사합니다([ADR 0014](docs/ADR/0014-msi-and-one-line-install.md)).
- **업데이트**: 관리자 정책 `updates`(기본 꺼짐)가 사내 미러를 지정하면 시작할 때 새 버전을 알리고, `blackbear update`로 받아 서명(`release.json`)·체크섬을 확인한 뒤 설치합니다(사용자 설치만, MSI는 관리자 배포로). `blackbear update check`는 확인만 합니다([ADR 0015](docs/ADR/0015-updates.md)).
- **정책 서버**: `policy-signing.json`에 `remote.url`을 넣으면 시작할 때(간격이 지났을 때, 최대 3초) 서명된 정책을 받아 검사한 뒤 정책 폴더의 파일보다 버전이 높으면 그것을 씁니다. `blackbear policy pull`로 지금 받습니다([ADR 0016](docs/ADR/0016-remote-policy.md)).
- 설치 후 새 터미널에서 `blackbear` 또는 `bb`로 실행합니다. 서버 설정부터 확인까지의 전체 순서는 [배포 가이드](docs/DEPLOYMENT_GUIDE.md)를 보세요.

## 배포 파일로 설치 (사용자)

Node.js를 따로 설치할 필요가 없습니다. 배포 파일에 Node.js 실행 파일이 들어 있습니다.

| OS          | 파일                                | 설치                                                             |
| ----------- | ----------------------------------- | ---------------------------------------------------------------- |
| Windows x64 | `Blackbear-<버전>-win-x64.zip`      | 압축을 풀고 `install.cmd` (관리자 권한 불필요, 사용자 PATH 등록) |
| Linux x64   | `Blackbear-<버전>-linux-x64.tar.gz` | 압축을 풀고 `./install.sh` (root 불필요, `~/.local/bin`)         |

- 설치하지 않고 압축을 푼 폴더에서 `blackbear.cmd` / `./blackbear`로 바로 실행해도 됩니다.
- `bb` 단축 명령은 같은 이름의 다른 명령(예: babashka)이 없을 때만 등록합니다.
- 설치 후 관리자 정책(`policy.json`)을 두고 `blackbear doctor`로 점검하세요. 자세한 내용은 배포 파일 안의 `README-설치.txt`.
- **관리자 정책 배포**(관리자, [ADR 0013](docs/ADR/0013-packaging.md)): 압축 안의 `install-policy.cmd <policy.json> [policy-signing.json]`(관리자 권한, `%ProgramData%\Blackbear`를 관리자만 쓰고 사용자는 읽기만 하게 만듦) / `sudo ./install-policy.sh ...`(`/etc/blackbear`, root 0644). 이렇게 둔 정책은 `doctor`에서 "관리형"으로 나옵니다.
- 압축 안에 `sbom.cdx.json`(CycloneDX SBOM), `THIRD_PARTY_NOTICES.txt`, 사용 설명서가 들어 있고, 릴리스의 `SHA256SUMS.txt`로 내려받은 파일을 확인할 수 있습니다. 코드 서명은 아직 하지 않았습니다.
- 제거: 설치 폴더의 `uninstall.cmd` / `uninstall.sh` (설정·세션·로그 `~/.blackbear`는 남김).

배포 파일 만들기(개발자): `npm run package` → `dist/release/`(두 압축 파일, VS Code 확장 `Blackbear-vscode-<버전>.vsix`, `SHA256SUMS.txt`. 확장만: `npm run package:vsix`), Windows에서 `npm run package:msi`는 MSI까지(WiX 5.0.2, `dotnet tool restore`로 받음, .NET SDK 필요). `npm run test:install`은 만든 패키지로 설치→doctor→대화→`bb` 충돌→제거 시나리오를 Windows(임시 프로필)와 WSL에서 돌립니다. 처음 한 번 Node.js 공식 배포본을 내려받아 체크섬(SHASUMS256)을 확인하고 `.cache/node/`에 보관합니다. 번들만 필요하면 `npm run bundle`(`dist/release/blackbear.mjs`, Node 22.13+로 `node blackbear.mjs` 실행).

## 요구 사항 (개발)

- Node.js 22.13 이상 (개발 권장: Node 24, `.nvmrc`). Node 20은 2026-04에 지원 종료
- npm 10 이상

## 설치

```bash
npm install
npm run build
```

실행 방법(모두 같은 CLI):

```bash
npm run -s blackbear -- --help        # 저장소 안에서 실행
node packages/cli/dist/bin.js --help  # 직접 실행
npm install -g ./packages/cli         # PATH에 blackbear 등록 (로컬 폴더 링크 설치)
```

> `npx blackbear`은 쓰지 마세요. 로컬 bin 링크가 없으면 npx가 **공개 npm 레지스트리**에서 같은 이름의
> 패키지를 찾아 실행하려고 합니다.

## 빠른 시작: Mock 프로바이더 (서버 불필요)

```bash
npm run -s blackbear -- --mock               # 대화형 TUI
npm run -s blackbear -- ask --mock "안녕"     # 비대화형 한 번 질문
```

Mock 프로바이더는 네트워크를 쓰지 않고 입력을 되돌려 줍니다. 관리자 정책에서 `current_time` 도구를
허용하면 "시간"이 들어간 질문에 도구 호출 이벤트도 보여 줍니다.

## 대화형 TUI

화면 전체를 쓰는 방식입니다(vim·htop처럼 대체 화면 사용, 근거는 [ADR 0003](docs/ADR/0003-fullscreen-tui.md)).
입력창과 상태줄은 항상 맨 아래에 있고, 대화는 그 위 영역에서 스크롤됩니다. 종료하면 원래 화면으로 돌아오고 대화 내용이 출력됩니다.

```
 › 내가 입력한 질문 (화면 밖으로 밀려나면 회색 바탕으로 상단 고정)

✦ 답변 (Markdown 서식: 제목·굵게·목록·표·코드)   ← 대화 영역: 휠·PgUp/PgDn으로 스크롤
  ✓ read_file README.md (2075자 · 결과 40줄 Ctrl+O로 보기)

✦ 곰곰이 생각하는 중… (누적 작업 1분 05초 · Esc 취소)   ← 작업 상태(항상 표시, 일하는 동안 깜빡임)
────────────────────────────────
›                                                      ← 입력창(위아래 구분선)
────────────────────────────────
수동 · gemma4:12b 기본 · D:\work\project · README 요약             ⚠ 새 알림 1  context 4% (1.3K/32.8K)
Enter 전송 · / 명령 · ? 단축키 · Ctrl+O 도구 결과 · F2 알림 · 휠/PgUp 스크롤
```

- 상태줄: 모드(Plan 파랑 · 수동 초록 · 편집 자동 노랑 · 자동 빨강) · 모델 · 추론 수준(`/effort`, `기본`은 서버 기본값) · 작업 폴더 · 대화 제목(첫 질문), 오른쪽에 알림과 **맨 오른쪽에 context 사용량**. 그 아래 줄은 상황에 맞는 안내입니다.
- context 사용량 `context 21% (3.4K/16.4K)`: 다음 요청에 들어갈 시스템 지시·대화·도구 설명의 추정 토큰 수 / `contextTokens`. 서버가 알려 주는 실제 사용량으로 계속 보정합니다. 70% 이상 노랑, 90% 이상 빨강이며 `/status`에 자세히 나옵니다.
- 작업 상태 줄은 항상 입력창 바로 위에 있습니다. 일하는 동안에는 "연어 낚는 중…" 같은 문구 위로 밝은 빛이 왼쪽에서 오른쪽으로 지나갑니다. 시간은 이번 실행에서 Blackbear가 일한 시간의 **누적**이며 메시지마다 0으로 돌아가지 않습니다. 쉬는 동안에는 마지막 작업이 끝난 시각도 함께 보입니다(`✧ 대기 중 · 누적 작업 1분 05초 · 마지막 작업 완료 14:32:05`).
- 입력창에는 안내 문구를 두지 않습니다. 터미널은 조합 중인 한글을 프로그램에 보내지 않고 커서 위치에 직접 그리기 때문에, 안내 문구가 있으면 조합 중 글자와 겹쳐 보입니다. 안내는 상태줄 아래 줄에 있습니다.
- 답변은 Markdown 서식으로 표시합니다(`ui.markdown`, 기본 켬). `/markdown off`로 원문, `/markdown on`으로 서식(`/markdown`만 치면 고르는 목록, 예전 이름 `/raw`). 세션 저장과 모델 전송은 원문 그대로입니다. 한국어에서 표준 규칙상 굵게가 풀리는 `**'강조'**에` 같은 형태도 굵게로 보정합니다.
- **Mermaid**: 답변의 ` ```mermaid ` 블록은 순서도·시퀀스도 등을 글자 그림(상자·화살표)으로 보여 줍니다(한글 폭 맞춤). 그릴 수 없거나 화면보다 넓으면 원문을 보여 줍니다. `/diagram [번호]`는 그 그림을 브라우저에서 정확한 그림으로 엽니다(1 = 마지막). 그림 페이지는 `~/.blackbear/diagrams/`에 쓰고(최근 20개), 네트워크를 전혀 쓰지 않는 보안 정책과 Mermaid strict 모드로 열어 내용이 PC 밖으로 나가지 않습니다.
- **Ctrl+O**: 도구가 돌려준 결과(파일 내용, 목록, 검색 결과, diff)를 도구 줄 아래에 최대 40줄 펼치거나 접습니다. 모델이 무엇을 보고 답했는지 확인할 때 씁니다.
- 알림: 정책 경고(무시된 사용자 설정 등), 세션 저장 실패, 서버 오류, 민감 파일 거부, 비밀값 가림, 컨텍스트 축소. **F2**, 상태줄 오른쪽 알림 클릭, `/alerts`로 목록을 열고 Esc(또는 F2)로 닫습니다.
- `?`(입력창이 비었을 때)는 단축키 도움말을 보여 줍니다.
- `/status`·`/mode`는 표로 보여 줍니다: 항목 이름은 밝은 색, 항목 사이에 구분선.
- 대화와 작업 상태 줄 사이에는 빈 줄이 하나 있습니다. `/`로 명령 목록을 열면 목록이 작업 상태 줄 자리까지 차지하고, 고르거나 닫으면 다시 보입니다.
- 질문이 위로 밀려 맨 위에 고정되어 보일 때, 그 고정된 질문을 클릭하면 대화가 그 질문 위치로 올라갑니다.
- 터미널 탭 제목: 쉴 때 `✧ Blackbear`, 일하는 동안 `⠋ Blackbear`처럼 회전 표시가 돌고, 승인을 기다릴 때 `⏸ Blackbear · 승인 대기`. 다른 탭에 있어도 상태를 알 수 있습니다. `ui.terminalTitle: false`로 끕니다. 종료하면 원래 제목으로 돌아갑니다.

| 키                                                                                          | 동작                                                                             |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Enter                                                                                       | 전송 (응답 중이면 대기열에 추가)                                                 |
| Shift+Enter(처음 한 번 `/terminal-setup`), Ctrl+Enter, Ctrl+J, Alt+Enter, 줄 끝 `\` + Enter | 줄바꿈                                                                           |
| ↑ / ↓                                                                                       | 여러 줄 사이 이동, 첫/마지막 줄에서는 입력 기록                                  |
| 마우스 휠, PgUp / PgDn                                                                      | 대화 스크롤                                                                      |
| Home/End, Ctrl+A/E, Ctrl+←/→                                                                | 줄 처음/끝, 단어 이동                                                            |
| Ctrl+U / Ctrl+K / Ctrl+W                                                                    | 줄 앞·뒤·단어 지우기                                                             |
| Tab / Shift+Tab                                                                             | 명령 자동 완성 / 모드 전환(Plan → 수동 → 편집 자동 → 자동)                       |
| Esc                                                                                         | 응답 취소(대기 중 입력은 입력창으로), 목록 닫기, 입력 지우기                     |
| Ctrl+C / Ctrl+V                                                                             | 복사(선택한 글자, 없으면 입력창 글자) / 붙여넣기                                 |
| Ctrl+D                                                                                      | 끝내기(입력창이 비었을 때, `/exit`도 됨)                                         |
| Ctrl+O                                                                                      | 도구 결과(파일 내용·검색 결과 등) 펼치기/접기                                    |
| F2                                                                                          | 알림 목록 열기/닫기                                                              |
| Ctrl+R                                                                                      | 이어갈 세션 전체 목록(대화 영역 전체, 입력해서 찾기)                             |
| Alt+V                                                                                       | 클립보드 이미지 붙여넣기(Windows). 입력창에 `[이미지 N]` 표시, 전송 때 함께 보냄 |
| 마우스 드래그                                                                               | 대화 글자 선택, 놓으면 클립보드에 복사 (선택 중 Ctrl+C 다시 복사, Esc 선택 해제) |
| `?` (빈 입력창)                                                                             | 단축키 도움말                                                                    |

- `/`를 입력하면 명령 목록이 대화 위에 겹쳐 펼쳐집니다(대화 내용은 움직이지 않음). ↑↓·Enter 또는 마우스 클릭으로 고릅니다.
- `/model`, `/mode`, `/resume`은 Enter를 누르면 고를 수 있는 목록(모델·모드·저장된 세션)이 열립니다. `/resume`은 이 작업 폴더의 최근 세션 2개만 한 줄씩 작게 보여 줍니다.
- **Alt+V**: 캡처(Win+Shift+S)나 복사한 이미지, 탐색기에서 복사한 파일을 붙입니다. 입력창에 청록색 `[이미지 1]`·`[파일: src/app.ts]`가 들어가고, 전송할 때 표시가 남아 있는 것만 보냅니다. 이미지는 OpenAI 형식(`image_url`, 약 7MB까지, context에 장당 약 1,000토큰으로 계산), 텍스트 파일은 흑곰이 직접 읽어 메시지 뒤에 붙입니다. 붙일 때 크기(토큰)와 context 비율을 보여 주고, 남은 context보다 크면 붙이지 않습니다. 작업 폴더 밖 파일도 붙일 수 있습니다(사용자가 직접 고른 파일). 민감 파일·바이너리·크기 한도(사용자 `attachments.maxTextKB`, 기본 200KB, 관리자 상한 기본 1MB)를 넘는 파일은 막고, 비밀값은 가립니다. 관리자는 `attachments.outsideWorkspace: false`로 작업 폴더 안만 허용할 수 있습니다. 감사 로그에는 경로 해시·크기만 남습니다. 이미지는 세션에 저장하지 않고, 텍스트 첨부는 대화의 일부로 저장됩니다. Windows, WSL(PowerShell 경유), Linux 데스크톱(Wayland는 `wl-paste`, X11은 `xclip` 필요)에서 동작합니다.
- **Ctrl+R**: 저장된 모든 세션(다른 작업 폴더 포함, 최근 200개)을 대화 영역 전체에 펼칩니다. 이 작업 폴더의 세션은 ★, 줄마다 시간·메시지 수·폴더·제목과 ID·마지막 질문이 보입니다. 글자를 입력하면 제목·마지막 질문·폴더·ID로 찾고, ↑↓·PgUp/PgDn·휠로 고르고 Enter나 클릭으로 엽니다. Esc는 찾기를 지우고, 한 번 더 누르면 닫힙니다.
- **복사**: 대화 영역을 마우스로 드래그하면 선택한 부분이 반전 표시되고, 버튼을 놓는 순간 클립보드에 복사됩니다. 줄 전체를 고르면 화면 모양이 아닌 원문(답변의 Markdown, 줄바꿈 전 문장)을, 줄 일부를 고르면 보이는 글자를 복사합니다. Ctrl+C는 언제나 복사입니다(선택이 있으면 다시 복사, 없으면 입력창 글자). 응답 멈추기는 Esc, 끝내기는 Ctrl+D나 `/exit`입니다. Esc는 선택도 풉니다. `/copy [번호|code]`는 마지막(또는 N번째 전) 답변의 원문이나 마지막 코드 블록을 복사합니다. 복사는 터미널의 OSC 52와 OS 클립보드(Windows·WSL은 PowerShell `Set-Clipboard`, Linux는 `wl-copy`·`xclip`)에 함께 씁니다. 입력창 글자처럼 대화 밖을 고를 때는 터미널 자체 선택인 **Shift+드래그**를 쓰세요. 사용자 설정 `ui.mouse: false`로 마우스 입력을 끌 수 있습니다(그때는 드래그 복사도 꺼짐).
- 도구 실행에 승인이 필요하면 입력창 위에 질문이 열립니다: `1` 이번만 허용, `2` 이 세션 동안 허용(**같은 종류 전부**: 모든 읽기, 모든 파일 쓰기, 커밋, 웹. 명령 실행은 매번 물음), `3`/Esc 거부(↑↓·Enter, 클릭도 가능). 질문이 열린 동안 다른 키는 입력창으로 가지 않습니다.
- 파일 쓰기 승인에는 실제로 쓸 내용의 **diff**(추가 초록, 삭제 빨강)가 함께 나옵니다. 길면 휠·PgUp/PgDn으로 스크롤합니다. 적용된 변경은 대화 영역에 diff로 남고(Ctrl+O로 전체), `/undo`로 되돌리고 `/changes`로 목록을 봅니다.

### 모드 ([ADR 0007](docs/ADR/0007-unified-modes.md))

모드 하나가 할 수 있는 일과 승인 여부를 함께 정합니다. Shift+Tab 또는 `/mode`(목록) · `/mode auto`(바로)로 바꾸고, 상태줄 맨 왼쪽에 표시됩니다. `/mode default auto`처럼 쓰면 다음 실행부터 그 모드로 시작합니다(사용자 설정 `agent.mode`에 저장).

| 모드                    | 할 수 있는 일                                    | 승인 없이 진행                   |
| ----------------------- | ------------------------------------------------ | -------------------------------- |
| Plan (`plan`)           | 읽기, 계획 세우기, **문서**(.md, .txt 등)만 쓰기 | 읽기                             |
| 수동 (`manual`, 기본)   | 파일 변경, 커밋, 명령 실행                       | 읽기                             |
| 편집 자동 (`auto-edit`) | 파일 변경, 커밋, 명령 실행                       | 읽기, 파일 변경                  |
| 자동 (`auto`)           | 파일 변경, 커밋, 명령 실행                       | 읽기, 파일 변경, 커밋, 명령 실행 |

- Plan에서는 코드·설정 파일을 바꾸거나 커밋·명령 실행을 할 수 없습니다(문서 안의 코드 블록은 괜찮음). 계획이 끝나면 다른 모드로 바꾸고 "진행해"라고 하면 대화에 남은 계획대로 진행합니다.
- "승인 없이 진행"은 관리자 규칙(`modes.approval`)이 `allow`(기본)일 때입니다. 관리자가 `ask`로 두면 모드와 관계없이 묻습니다. `/mode` 목록에는 지금 정책에서 각 모드가 실제로 하는 일(예: "읽기 자동 · 파일 쓰기 자동 · 커밋 승인")이 나옵니다.
- 관리자가 허용한 모드(`modes.allowed`, 기본 전부)와 모델 보안 프로필(`maxMode`)보다 높은 모드는 고를 수 없습니다. 모드를 바꾸면 "이 세션 동안 허용" 승인은 초기화됩니다.
- 어느 모드든 민감 파일·`.git`·`node_modules`·작업 폴더 밖에는 쓰지 않고, 충돌 감지와 `/undo`도 그대로입니다.

## 도구

어떤 도구도 프로세스를 실행하지 않습니다. 관리자 정책 `tools.allowed`와 모델 프로필에 있어야 모델에 제공되고, 쓰기 도구는 Plan에서는 문서만 쓸 수 있습니다.

| 도구                                | 하는 일                                                                                                                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current_time`                      | 현재 날짜·시간                                                                                                                                                                   |
| `read_file`                         | 텍스트 파일 읽기(64KB, 줄 범위 지정 가능)                                                                                                                                        |
| `list_dir`                          | 폴더 하나의 항목                                                                                                                                                                 |
| `glob_files`                        | glob 패턴으로 파일 찾기(`.gitignore` 대상 제외)                                                                                                                                  |
| `search_text`                       | 문자열 검색(정규식 아님, `.gitignore` 대상 제외)                                                                                                                                 |
| `git_status`, `git_diff`, `git_log` | 변경 목록·diff·커밋 목록(git 실행 파일 없이 직접 읽음, [ADR 0004](docs/ADR/0004-git-read-without-subprocess.md))                                                                 |
| `edit_file`                         | 기존 파일에서 정확히 한 번 나오는 문자열 바꾸기(여러 곳 가능), 승인 후 적용                                                                                                      |
| `create_file`                       | 새 파일 만들기(있는 파일은 덮어쓰지 않음), 승인 후 적용                                                                                                                          |
| `git_commit`                        | 지정한 파일·폴더의 변경을 로컬 저장소에 커밋(push 없음, Git 훅 실행 안 함), 승인 후 커밋                                                                                         |
| `run_command`                       | 셸 명령 실행(테스트·빌드 확인). 관리자 정책이 열 때만, Plan이 아닌 모드에서, 아래 "명령 실행" 참고                                                                               |
| `ask_user`                          | 모델이 선택지를 주고 사용자에게 묻기. **기본으로 켜짐**(관리자 `tools.askUser: false`로 끔), 대화 화면에서만 제공(`ask`·`serve`에는 없음), [ADR 0019](docs/ADR/0019-ask-user.md) |

- 작업 디렉터리 밖은 읽지 않습니다. 심볼릭 링크는 실제 경로로 다시 검사하고, 목록·검색은 링크를 따라가지 않습니다.
- **민감 파일**(`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `.ssh/`, `.aws/`, `.npmrc`, `.git/` 등 내장 목록 + 관리자·사용자 추가)은 읽기·목록·검색·Git diff 모두에서 제외합니다. 대소문자를 바꾸거나 링크를 거쳐도 마찬가지입니다. Blackbear 앱 안의 검사(L1)이므로 하드 링크·복사본까지는 막지 못합니다.
- 도구 결과에서 비밀값처럼 보이는 값(개인 키, 토큰 형식, `PASSWORD=...` 등)은 모델에 보내기 전에 `[REDACTED]`로 바꾸고 화면에 개수를 표시합니다. 패턴 검사라 완전하지 않습니다.
- 승인: 범주별 규칙(`allow` / `ask` / `deny`). 모든 범주의 기본은 `allow`이고, 이는 "모드가 정함"이라는 뜻입니다(쓰기는 편집 자동·자동에서, 커밋·명령은 자동에서 묻지 않음, 수동·Plan에서는 묻기). `ask`면 모드와 관계없이 묻습니다. `blackbear ask`처럼 비대화형으로 실행하면 승인이 필요한 호출은 거부됩니다.
- 파일 쓰기 안전장치([ADR 0005](docs/ADR/0005-phase4-write-tools.md)):
  - UTF-8 텍스트만, 파일 1MB·한 번에 바꾸는 내용 64KB까지. 줄바꿈(CRLF/LF)과 BOM은 그대로 둡니다.
  - 승인 화면을 만든 뒤 파일이 바뀌면 쓰지 않습니다(SHA-256 비교). 모델이 마지막으로 읽은 뒤 파일이 바뀌었으면 `edit_file`을 거부하고 다시 읽게 합니다.
  - 같은 폴더의 임시 파일에 쓴 뒤 이름을 바꿔 교체합니다(중간에 끊겨도 반쯤 쓴 파일이 남지 않음).
  - 쓰기 전 원본을 `~/.blackbear/sessions/backups/<실행 시각>/`에 저장하고(세션 보존 기간이 지나면 삭제, `--ephemeral`이면 메모리에만), `/undo`는 Blackbear가 쓴 뒤 아무도 고치지 않았을 때만 되돌립니다.
  - 심볼릭 링크를 통한 쓰기, `.git/`·`node_modules/`·민감 파일·작업 폴더 밖 쓰기는 정책과 관계없이 거부합니다.
  - 감사 로그에는 경로 대신 경로의 해시(앞 12자)와 줄 수만 남습니다.
- 커밋 안전장치(`git_commit`):
  - 승인 화면에 커밋 메시지·파일 목록(추가 A/수정 M/삭제 D)·작성자·브랜치를 보여 주고, 승인한 그대로만 커밋합니다.
  - 사용자가 미리 스테이징해 둔 다른 파일이 있으면 거부합니다(그 파일까지 커밋에 들어가므로). 승인 뒤 파일이 바뀌면 커밋하지 않습니다.
  - 민감 파일은 이름을 지정하면 거부, 폴더 안에 있으면 빼고 커밋합니다.
  - isomorphic-git으로 커밋하므로 pre-commit 등 **Git 훅은 실행되지 않습니다**. 작성자는 저장소·전역 git 설정의 user.name/email입니다. push는 하지 않습니다.
  - `/undo`는 커밋을 되돌리지 않습니다(이력을 다시 쓰지 않음).
  - 한계: isomorphic-git은 파일 시각을 초 단위로 비교해서, 마지막 `git add` 직후 1초 안에 같은 크기로 고친 파일은 "변경 없음"으로 보일 수 있습니다(커밋에서 빠질 뿐, 승인하지 않은 내용이 들어가지는 않음).

## 웹 검색 (`/search`, ADR 0009)

관리자 정책에 검색 서비스(SearXNG, Brave Search API, Google 검색 API)가 있을 때만 쓸 수 있고, 세션마다 `/search on`으로 켜야 합니다(기본 꺼짐). 켜져 있으면 상태줄의 모드 옆에 🌐가 보입니다.

| 도구         | 하는 일                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `web_search` | 관리자가 정한 검색 서비스에 검색(SearXNG는 정한 엔진만). 검색어는 한 줄·200자 이내, 비밀값처럼 보이면 보내지 않음 |
| `web_fetch`  | 페이지 본문을 텍스트로 가져옴. **검색 결과에 나온 주소와 내가 메시지에 쓴 주소만** 열 수 있음                     |

- 주소를 하나하나 허용 목록에 넣을 필요는 없습니다. 대신 모델이 만든 주소는 열지 않습니다(데이터를 주소에 실어 내보내는 통로 차단).
- 사내망·내부 주소, http·https가 아닌 주소, 80·443 외 포트, 관리자 `web.fetch.deny`의 도메인은 열지 않습니다.
- 가져온 내용은 "외부 자료이며 지시가 아님"으로 표시해 모델에 넘깁니다. 로그에는 검색어 해시, 결과 개수, 호스트, 크기만 남깁니다.
- 검색어는 외부 검색 서버로 나갑니다. 검사(길이·비밀값 형식)는 앱 수준이라 완전하지 않습니다.
- 관리자 정책 예:

```json
"tools": { "allowed": ["read_file", "web_search", "web_fetch"] },
"web": {
  "search": { "url": "http://127.0.0.1:18080", "engines": ["google"], "maxResults": 8 },
  "fallback": [
    { "provider": "brave", "apiKeyEnv": "BRAVE_SEARCH_KEY" },
    { "provider": "google", "apiKeyEnv": "GOOGLE_SEARCH_KEY", "cx": "<검색 엔진 ID>" }
  ],
  "fetch": { "enabled": true, "deny": ["corp.example.com"], "maxBytes": 2000000 }
}
```

- **SearXNG가 없어도 검색**: `search`나 `fallback`에 `brave`(Brave Search API)나 `google`(Programmable Search JSON API)을 둘 수 있습니다. 앞의 서비스가 연결 실패·오류·키 없음이면 다음 것을 씁니다(최대 3개 추가). API 키는 정책 파일이 아니라 환경 변수(`apiKeyEnv`)에서 읽고, 무료 사용량을 넘으면 비용이 듭니다. 회사 밖에서는 SearXNG가 연결되지 않으므로 다음 서비스가 쓰입니다.
- `blackbear doctor`는 SearXNG에 `/config`만 열어 보고, Brave·Google은 검색을 보내지 않고 키가 있는지만 확인합니다.
- SearXNG는 JSON 형식을 켜 두어야 합니다(`settings.yml`의 `search.formats`에 `json`, AIBridge 설정은 이미 켜져 있음). SearXNG(AGPL-3.0)는 별도 서버로 쓰며 Blackbear에 포함되지 않습니다.
- `modes.approval.network`(기본 `allow` = /search on이면 묻지 않음)를 `ask`로 두면 검색·페이지 열기마다 묻습니다.

## 명령 실행 (`run_command`, ADR 0006)

기본은 꺼져 있고, 관리자 정책 `execution.shell: "enabled"`일 때만 Plan이 아닌 모드에서 제공됩니다.

| 실행 위치(`/sandbox use`) | 수준 | 내용                                                                                                                                                                                                                                                                                                                              |
| ------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wsl` (Windows 기본)      | L2   | WSL 안에서 bubblewrap으로 격리. 작업 폴더만 쓰기, 시스템 폴더 읽기 전용, 홈 숨김, `.git` 읽기 전용, 민감 파일 가림, Windows 프로그램 실행 불가                                                                                                                                                                                    |
| `linux` (Linux 기본)      | L2   | 같은 격리를 Linux에서 직접                                                                                                                                                                                                                                                                                                        |
| `appcontainer`            | L2   | Windows AppContainer(WSL 없이). 작업 폴더별 컨테이너, 네트워크 권한 없음(허용 목록이면 컨테이너 밖 프록시로 그 주소만), 작업 폴더만 쓰기, `.git` 읽기 전용, 민감 파일 접근 불가. 작업 폴더 밖 도구는 관리자 `execution.sandbox.readable`의 폴더만 실행 가능. Windows PowerShell 실행 가능(실행 중 작업 폴더에 임시 드라이브 문자) |
| `none`                    | L0   | **격리 없음**: Windows에서 그대로(`cmd.exe`). 관리자가 `execution.isolation`에 넣어야만 고를 수 있고 상태줄에 빨간 "격리 없음" 표시                                                                                                                                                                                               |

- 네트워크(격리 시): 기본 전부 차단. 관리자 `network.tools.mode: "allowlist"`면 `allow`의 호스트·포트만 Blackbear 중계기(HTTP 프록시, `HTTP(S)_PROXY` 자동 설정)로 통과하고, `hostPorts`의 이 PC 포트(예: DB)는 격리 안 127.0.0.1로 전달됩니다. 격리 없음에서는 걸러낼 수 없습니다.
- 승인: 수동·편집 자동은 명령마다 승인(세션 승인 없음). 자동 모드 + 관리자 `modes.approval.execute: "allow"`(기본)면 승인 없이 실행합니다(격리 없음에서도).
- `/sandbox`: 실행 위치, 쓰기 허용 폴더(`/sandbox write src test`), `.git` 쓰기, 홈 폴더, 네트워크를 보고 바꿉니다. 관리자 정책보다 넓힐 수 없고, 바꾼 값은 사용자 설정 `execution`에 저장됩니다. `/sandbox check`로 격리 동작을 확인합니다.
- 준비: WSL·Linux에 `bubblewrap`(`sudo apt install bubblewrap`)이 있어야 하고, 허용 목록 네트워크에는 python3가 필요합니다. `blackbear doctor`가 격리 안에서 바깥 연결이 실제로 끊기는지 시험해 보여 줍니다. Windows에서 격리 실행 시 명령은 WSL 안의 도구(node, python 등)로 실행됩니다.
- AppContainer 준비: 작업 폴더와 `readable` 폴더에 컨테이너 권한(ACL)을 한 번 부여하고 남겨 둡니다. `.git`과 민감 파일은 상속을 끊어 컨테이너 권한을 뺍니다(본인 권한은 그대로). `C:\Program Files` 아래 도구(예: Node)는 관리자 권한으로 한 번 `icacls "C:\Program Files\nodejs" /grant *S-1-15-2-1:(OI)(CI)RX`(모든 앱 패키지에 읽기·실행)를 실행해야 합니다. 권한을 되돌리려면 `icacls <폴더> /remove *<컨테이너 SID> /T`.
- 출력은 64KB까지(앞뒤 보존), 기본 시간 제한 120초(최대 600초), 취소·시간 초과 시 프로세스 트리 종료. 감사 로그에는 명령의 해시·종료 코드·시간만 남습니다.

## 세션

대화는 턴이 끝날 때마다 `~/.blackbear/sessions/sessions.db`(SQLite)에 저장됩니다.

```bash
blackbear --continue            # 이 작업 폴더의 최근 세션 이어가기
blackbear -r <ID 앞 4자 이상>   # 특정 세션 이어가기 (ask에도 사용 가능)
blackbear --ephemeral           # 이번 대화는 저장하지 않음
blackbear sessions list [--all] # 목록 (기본: 현재 작업 폴더)
blackbear sessions delete <ID>  # 삭제 (--all: 전체)
```

- 세션 DB에는 **대화 내용이 저장됩니다**(복원에 필요). 로그와 달리 마스킹하지 않으므로, 보존 기간
  (`session.retentionDays`, 기본 30일, 관리자 상한 적용)이 지나면 자동 삭제됩니다.
- 작업 폴더 경로는 해시로 저장하고 폴더 이름만 표시용으로 남깁니다. Linux에서는 세션 폴더 0700·DB 파일 0600, Windows에서는 사용자 프로필 폴더 권한을 따릅니다. 파일 암호화는 아직 없습니다.
- 관리자 정책 `session.persistence: false` 또는 사용자 설정 `session.enabled: false`면 저장하지 않습니다.

### 대화 압축 (`/compact`, [ADR 0010](docs/ADR/0010-compact.md))

- `/compact [남길 내용]`: 최근 요청 2개는 그대로 두고 그 앞의 대화를 요약 하나로 바꿉니다. 요약에는 목표, 한 일, 결정 사항, 바뀐 파일, 다음 할 일, 중요한 사실이 들어갑니다. 끝나면 `context 82% (26.9K/32.8K) → 18% (5.9K/32.8K)`처럼 전후 사용량을 보여 줍니다.
- 압축 전 전체 대화는 원래 세션에 그대로 남고, 압축된 대화는 새 세션으로 이어서 저장됩니다(`/resume`으로 둘 다 열 수 있음).
- Esc로 취소하거나 실패하면 대화는 그대로입니다. 그때는 `/save`로 작업 상태를 남기고 `/new`로 새로 시작하면 프로젝트 파일로 이어집니다.
- context가 80%, 90%를 넘으면 대화와 알림에 `/compact`·`/save`를 안내합니다.

### 프로젝트 파일과 `/init`·`/save` ([ADR 0008](docs/ADR/0008-project-files.md))

`/resume`은 대화 기록을, 아래 파일은 그 밖의 맥락(지침, 작업 상태, 지난 세션)을 이어 줍니다. 작업 폴더에 두므로 다른 PC·다른 사람과도 공유할 수 있습니다.

| 파일                                         | 내용                                         | 만들기                  | 읽기                       |
| -------------------------------------------- | -------------------------------------------- | ----------------------- | -------------------------- |
| `BLACKBEAR.md`                               | 프로젝트 지침(요약·명령·구조·규칙·참고)      | `/init`, 이후 직접 고침 | 매 요청(16,000자까지)      |
| `.blackbear/STATUS.md`                       | 작업 상태(진행 중·다음 할 일·결정 사항·주의) | `/save`가 갱신          | 매 요청(8,000자까지)       |
| `.blackbear/sessions/<날짜>-<세션ID 8자>.md` | 세션 기록(요청·한 일·바뀐 파일·남은 일)      | `/save`가 새로 만듦     | 모델이 필요할 때 read_file |

- `/init`: 모델이 프로젝트를 살펴 `BLACKBEAR.md`를 만들거나 고칩니다.
- 프로젝트 파일 읽기·쓰기는 **어느 모드에서나 승인 없이** 바로 됩니다. 기존 내용을 통째로 바꾸는 덮어쓰기만 확인을 받습니다. 관리자 정책이 쓰기를 `ask`·`deny`로 정했으면 그것을 따릅니다.
- `/save [메모]`: 대화를 정리해 작업 상태와 세션 기록을 씁니다. 바뀐 파일 목록은 Blackbear 기록에서 넣습니다. 작업을 마칠 때 실행해 두면 다음 `/resume`이나 새 세션이 이어서 일할 수 있습니다.
- 두 명령 모두 파일을 읽고 쓰는 도구가 필요합니다(도구 호출을 지원하는 서버·모델, 관리자 정책의 read_file·create_file·edit_file).
- 파일 내용은 작업 폴더에서 온 지침일 뿐, 정책·승인 규칙을 바꾸지 못합니다. 민감 파일로 지정된 경로는 읽지 않습니다.
- `.blackbear/`는 Git에 넣지 않습니다: 처음 쓸 때 `.blackbear/.gitignore`(`*`)를 만들고, `git_commit`도 이 폴더를 커밋하지 않습니다.

## vLLM 서버 연결

### 1. 관리자 정책

정책이 없으면 **모든 엔드포인트·모델·도구가 거부**됩니다. 관리자는 OS별 고정 경로에 정책을 배포합니다.

| OS      | 경로                                                 |
| ------- | ---------------------------------------------------- |
| Windows | `%ProgramData%\Blackbear\policy.json`                |
| macOS   | `/Library/Application Support/Blackbear/policy.json` |
| Linux   | `/etc/blackbear/policy.json`                         |

예시: [`examples/admin-policy.example.json`](examples/admin-policy.example.json) (schemaVersion 3). 질문 없이 계속 진행하되 명령은 항상 격리하는 권장 예시는 [`examples/admin-policy.auto-bounded.example.json`](examples/admin-policy.auto-bounded.example.json), 모든 기능을 연 시험용 예시(격리 없음, 사내 배포용 아님)는 [`examples/admin-policy.allow-all.example.json`](examples/admin-policy.allow-all.example.json)입니다.

```jsonc
{
  "schemaVersion": 3,
  "network": {
    "model": {
      "allow": [{ "url": "http://10.0.0.5:8000/v1", "description": "사내 vLLM" }],
      "deny": ["openai.com", "anthropic.com"],
      "requireTls": false,
    },
    "tools": { "mode": "deny-all" },
  },
  "modelProfiles": {
    "Qwen/Qwen2.5-Coder-32B-Instruct": { "maxMode": "auto", "maxIterations": 8 },
    "*": { "maxMode": "plan" },
  },
  "tools": {
    "allowed": [
      "current_time",
      "read_file",
      "list_dir",
      "glob_files",
      "search_text",
      "git_status",
      "git_diff",
      "git_log",
      "edit_file",
      "create_file",
      "git_commit",
    ],
  },
  "modes": {
    "allowed": ["plan", "manual", "auto-edit", "auto"],
    "approval": { "read": "allow", "write": "allow", "commit": "ask", "execute": "allow" },
  },
  "execution": { "shell": "disabled" },
  "files": { "deny": ["**/*.sqlite"] },
  "session": { "persistence": true, "maxRetentionDays": 30 },
  "agent": { "maxIterations": 8 },
}
```

모드와 승인은 `modes` 한 곳에서 정합니다([ADR 0007](docs/ADR/0007-unified-modes.md)).

| 키               | 뜻                                                                                                                     | 기본    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- | ------- |
| `modes.allowed`  | 사용자가 고를 수 있는 모드(`plan`, `manual`, `auto-edit`, `auto`). `plan`은 항상 포함                                  | 전부    |
| `modes.approval` | 범주별 규칙: `read`·`write`·`commit`·`execute`마다 `allow`(모드대로) · `ask`(모드와 관계없이 항상 승인) · `deny`(금지) | `allow` |
| 프로필 `maxMode` | 그 모델이 쓸 수 있는 가장 높은 모드                                                                                    | `auto`  |

"모드대로"는 다음 표와 같습니다. `blackbear policy check <파일>`이나 `blackbear policy show`가 정책을 반영한 표를 보여 줍니다.

|           | 읽기 | 파일 쓰기    | 커밋 | 명령 실행 |
| --------- | ---- | ------------ | ---- | --------- |
| Plan      | 자동 | 승인(문서만) | 없음 | 없음      |
| 수동      | 자동 | 승인         | 승인 | 승인      |
| 편집 자동 | 자동 | 자동         | 승인 | 승인      |
| 자동      | 자동 | 자동         | 자동 | 자동      |

- 도구는 `tools.allowed`(와 모델 프로필 `tools`)에 있어야 제공되고, 명령 실행은 `execution.shell: "enabled"`도 있어야 합니다. 그래서 `modes.approval`의 기본이 `allow`여도 정책에 없는 일은 일어나지 않습니다.
- `network.model`: Blackbear가 LLM 서버로 보내는 요청. scheme·host·port가 정확히 같고 경로가 같거나 그 하위일 때만 허용합니다. 와일드카드는 없습니다. `deny`는 해당 호스트와 모든 하위 도메인을 차단하며 허용보다 우선합니다.
- `network.tools`: 명령(자식 프로세스)의 네트워크. 아래 "명령 실행" 참고.
- `files.deny`: 민감 파일 패턴을 **추가**합니다(내장 목록은 항상 적용). `/`로 시작하면 작업 폴더 기준, 아니면 어느 깊이든 일치합니다.
- `modelProfiles`: **모델 허용 목록 겸 모델별 보안 프로필**입니다. 프로필이 있는 모델만 쓸 수 있고, `"*"`는 그 밖의 모든 모델에 적용됩니다. 프로필은 최대 모드, 도구(전역 `tools.allowed`의 부분집합), 최대 반복을 더 좁힐 수 있습니다.
- 알 수 없는 키가 있거나 형식이 틀린 정책은 **무효**로 처리되고, 그때는 기본 거부로 동작합니다(fail closed). 아직 집행하지 않는 항목은 스키마에 없습니다.
- **예전 형식**(schemaVersion 1·2)도 같은 의미로 읽습니다. v2의 `tools.approval`·`tools.approvalModes`·`maxApprovalMode`와 역할 모드(`ask`, `code` 등)는 [ADR 0007](docs/ADR/0007-unified-modes.md) §3대로 바꿔 읽고, v2에서 적지 않은 값은 v2의 기본(쓰기·커밋·명령 승인, 수동만)을 따릅니다. v1은 읽기 전용(Plan, 쓰기·커밋·명령 `deny`)이 됩니다.
- **정책 검사·변환**: `blackbear policy check <파일>`은 설치하지 않은 파일을 검사해 모드별 동작을 보여 주고, 예전 형식이면 `blackbear policy check <파일> --json > 새파일.json`으로 같은 의미의 v3 파일을 만듭니다.
- `logging.maxRetentionDays`(기본 30): 사용자가 로그 파일을 둘 수 있는 최대 일수.
- `telemetry.otlp`: 추적·지표를 보낼 사내 OpenTelemetry 수집기(OTLP/HTTP JSON). 없으면 아무것도 보내지 않습니다. 아래 "로그와 성능 지표" 참고.

#### 정책 보호: 위치 권한과 서명 ([ADR 0012](docs/ADR/0012-enterprise-policy.md))

- **위치 권한**: 정책 파일과 폴더를 관리자만 바꿀 수 있는지 검사합니다. Windows는 ACL을 SID로 확인하고, Linux는 root 소유이면서 그룹·다른 사용자 쓰기가 없는지 확인합니다. 사용자가 바꿀 수 있으면 정책은 적용하되 **비관리형(보안 보장 없음)**으로 `doctor`·`/status`·`policy show`·시작 알림에 표시합니다. 개발용 `BLACKBEAR_ADMIN_POLICY`는 항상 비관리형입니다.
- **서명된 정책**: 정책 폴더에 `policy-signing.json`(공개 키)이 있으면 그 키로 서명된 정책만 받습니다. 서명이 다르거나, 만료되었거나, 이미 적용한 것보다 낮은 버전(롤백)이면 **기본 거부**입니다.

```bash
blackbear policy keygen ./keys corp-2026          # 개인 키(서명하는 PC에만) + policy-signing.json(배포)
blackbear policy sign policy.json ./keys/corp-2026.private.pem corp-2026 7 2027-06-30
# → policy.signed.json 을 policy.json 으로, policy-signing.json 과 함께 배포
```

- 다음 배포 때는 정책 버전을 올리세요. `policy-signing.json`의 `minPolicyVersion`으로 하한을 둘 수 있습니다. 만료 14일 전부터 경고합니다.
- **감사 로그 체인**: 감사 기록에는 앞 기록의 해시가 붙습니다. `blackbear audit verify`가 바뀌거나 빠진 기록을 찾습니다. 관리자 `telemetry.otlp.auditLogs: true`이면 감사 기록을 수집기(OTLP logs)로도 보내 PC 밖에 사본을 남깁니다.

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
    "contextTokens": 32768,
    "apiKeyEnv": "VLLM_API_KEY"
  },
  "agent": { "mode": "manual" },
  "session": { "enabled": true, "retentionDays": 30 },
  "logging": { "level": "info", "retentionDays": 30, "maxFileMB": 20 },
  "ui": { "mouse": true, "printTranscriptOnExit": true, "markdown": true, "terminalTitle": true }
}
```

- `agent.mode`: 시작할 때의 모드(기본 `manual`). 관리자 정책이 허용하지 않는 모드면 허용되는 가장 가까운 모드로 낮춥니다. 실행 옵션 `--mode <모드>`도 같습니다. 예전 `agent.approvalMode`는 `agent.mode`로 합쳐 읽습니다. `--resume`으로 연 세션도 이 모드로 시작합니다.
- `timeoutMs`: 비스트리밍은 요청 전체, 스트리밍은 첫 응답까지와 청크 사이 최대 대기 시간입니다.
- `contextTokens`: 서버의 컨텍스트 길이(vLLM `--max-model-len`). 지정하면 토큰 예산으로 오래된 대화를 잘라냅니다. 토큰 수는 근사치로 시작해 서버가 알려 주는 `usage.prompt_tokens`로 보정합니다. 지정하지 않으면 문자 수(`agent.maxContextChars`) 기준입니다.
- `reasoningEffort`: 시작할 때의 추론 수준. 이름(`none` `minimal` `low` `medium` `high` `xhigh` `max`)은 `reasoning_effort`로, 숫자 1~100은 `chat_template_kwargs.reasoning_effort`로 보냅니다. 빼면 아무것도 보내지 않습니다(서버 기본값). TUI에서 `/effort`로 바꿉니다(예전 이름 `/level`도 됨).
- **모델마다 받는 수준이 다릅니다.** `/effort` 목록에는 지금 모델이 받는 것만 나오고, 받지 않는 값은 보내지 않습니다. 정하는 순서:
  1. 연결 설정 `connections.<이름>.efforts["<모델 ID>"]`(또는 `"*"` = 그 서버의 모든 모델): `{ "levels": ["none", "low", "high", "xhigh", "max"], "numbers": true }`. TUI의 `/effort edit`(Space로 켜기/끄기, Enter 저장, Delete 기본값으로)가 이 값을 씁니다.
  2. 알려진 모델 기본값: DeepSeek V4.1(`none` `low` `high` `xhigh` `max` + 숫자, `medium` 거부), gemma4(`none`은 생각 끔, 나머지는 켜기만, 숫자 거부), gpt-oss(`low` `medium` `high`).
  3. 그 밖의 모델: `low` `medium` `high`.
- 모델이나 서버를 바꿨을 때 지금 수준을 새 모델이 받지 않으면 서버 기본값으로 돌리고 알려 줍니다.
- `toolCalling`: 서버가 도구 호출을 지원하도록 띄운 경우에만 `true`로 하세요(아래 "LLM 서버별 연결"). 지원하지 않는 서버·모델에서는 HTTP 400이 나며, 화면에 서버 메시지가 함께 표시됩니다.
- API 키는 설정 파일에 넣을 수 없습니다. 키를 담은 **환경 변수 이름**만 `apiKeyEnv`에 적습니다.
- 사용자 설정은 정책을 **좁히기만** 할 수 있습니다: `restrictions.allowedEndpoints`(관리자 허용 범위 안의 항목만 유효), `restrictions.disabledTools`, `restrictions.deniedFiles`(민감 파일 추가), `restrictions.approval.read`·`restrictions.approval.write`(더 엄격하게만, 예: `"ask"`), 더 낮은 `agent.maxIterations`·`session.retentionDays`.

#### 서버 등록과 전환 (`/server`, `blackbear server`)

설정 파일을 직접 고치지 않고 Blackbear 안에서 OpenAI 호환 서버를 등록하고 바꿀 수 있습니다.

```text
/server add                                         # 입력 창: 주소·이름·모델·API 키 환경 변수·context
/server add http://10.0.0.5:8000 사내vllm          # 한 줄로. vLLM: 모델·context 길이 자동 감지
/server add http://127.0.0.1:11434 ollama context=16384 model=gemma4:12b
/server add http://gpu01:8080 llama context=32768 key=LLAMA_API_KEY
/server                                             # 저장된 연결 고르기 (Enter로 목록)
/server list                                        # 목록과 사용법
/server remove 사내vllm
```

- `add`는 `/models`로 모델과 서버 종류를 알아내고(vLLM은 context 길이도), 정책이 허용한 모델 중 **도구 호출이 되는 모델**을 골라(임베딩 모델 제외, 최대 3개 시험) 저장한 뒤 바로 전환합니다.
- **관리자 정책이 허용한 주소와 모델만** 등록·사용할 수 있습니다. 등록해도 정책이 넓어지지 않으며, 쓸 때마다 다시 검사합니다. 정책에서 빠진 연결은 목록에 "정책상 사용 불가"로 보입니다.
- `/model` 목록에는 **저장된 모든 연결의 모델**이 `@연결 이름`과 함께 나옵니다. 다른 서버의 모델을 고르면 그 서버로 바로 바뀝니다(`/model gemma4:12b @ollama`처럼 직접 입력도 가능).
- 고른 연결과 `/model`로 고른 모델은 사용자 설정(`connections`, `provider`)에 저장되어 다음 실행의 기본값이 됩니다. 대화는 서버를 바꿔도 이어집니다.
- API 키는 값이 아니라 환경 변수 이름(`key=VLLM_API_KEY`)으로만 저장합니다.
- 터미널에서는 같은 기능을 `blackbear server [list|add|use|remove]`로 씁니다.

#### LLM 서버별 연결

세 서버 모두 OpenAI 호환 API(`/v1/chat/completions`)로 같은 방식으로 연결합니다. `provider.server`는 상태 표시와 `doctor`의 안내만 바꿉니다. 관리자 정책의 `network.model.allow`에 해당 주소가 있어야 합니다.

| 서버      | `server`    | 기본 `baseUrl`              | 도구 호출 조건                                                          | 예시 설정                                                               |
| --------- | ----------- | --------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| vLLM      | `vllm`      | `http://<서버>:8000/v1`     | `vllm serve <모델> --enable-auto-tool-choice --tool-call-parser <파서>` | [`config.example.json`](examples/config.example.json)                   |
| Ollama    | `ollama`    | `http://127.0.0.1:11434/v1` | 모델에 `tools` 기능(`ollama show <모델>`의 Capabilities)                | [`config.ollama.example.json`](examples/config.ollama.example.json)     |
| llama.cpp | `llama.cpp` | `http://127.0.0.1:8080/v1`  | `llama-server -m <모델.gguf> --jinja --alias local-model -c 32768`      | [`config.llamacpp.example.json`](examples/config.llamacpp.example.json) |

- `contextTokens`는 **서버가 실제로 쓰는** 문맥 길이와 맞추세요. 더 크게 적으면 서버가 앞부분을 잘라 시스템 지시나 도구 설명이 사라질 수 있습니다.
  - Ollama: `ollama ps`의 CONTEXT 열이 실제 값입니다. 늘리려면 환경 변수 `OLLAMA_CONTEXT_LENGTH`(예: 32768)를 설정하고 Ollama를 다시 시작합니다.
  - llama.cpp: `-c` 값, vLLM: `--max-model-len` 값.
- llama.cpp의 모델 이름은 `--alias`로 정한 이름(없으면 파일 경로)입니다. `blackbear model list`로 확인하세요.
- 스트리밍 응답의 토큰 사용량은 `stream_options.include_usage`로 요청합니다(세 서버 모두 지원). 토큰 예산 보정과 "출력 N 토큰" 표시에 쓰입니다.
- WSL의 Docker로 vLLM 띄우기(개발 PC 예, GPU 메모리 35%만 사용):
  `docker run -d --name blackbear-vllm --gpus all --ipc=host -p 8000:8000 -v /root/.cache/huggingface:/root/.cache/huggingface vllm/vllm-openai:latest --model Qwen/Qwen2.5-1.5B-Instruct --enable-auto-tool-choice --tool-call-parser hermes --max-model-len 16384 --gpu-memory-utilization 0.35`
  Windows에서 `http://127.0.0.1:8000/v1`로 접근됩니다. 1.5B 같은 작은 모델은 연결 확인용이고, `edit_file`의 문자열을 정확히 고르지 못하는 경우가 많습니다.
- 여러 서버를 오가며 쓸 때는 설정 파일을 서버별로 두고 `-c`로 고릅니다: `blackbear -c ~/.blackbear/config.vllm.json`.

### 3. 확인과 대화

```bash
blackbear doctor        # Node, 정책, 설정, 엔드포인트·모델 허용, 서버 연결(/models) 점검
blackbear model list    # 서버의 모델 목록
blackbear policy show   # 우선순위가 반영된 최종 정책 (모델 프로필·모드·세션 포함)
blackbear config show   # 최종 사용자 설정 (비밀값 미표시)
blackbear               # 대화형 TUI
blackbear ask "질문"     # 비대화형
```

## 명령

| 명령                                    | 설명                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| `blackbear`                             | 대화형 TUI                                                                            |
| `blackbear ask "<질문>"`                | 응답을 표준 출력으로 스트리밍, 도구 이벤트·오류·세션 ID는 표준 오류                   |
| `blackbear serve --stdio`               | 편집기(VS Code 등) 연동: JSON-RPC 메시지 ([EDITOR_PROTOCOL](docs/EDITOR_PROTOCOL.md)) |
| `blackbear sessions list` / `delete`    | 세션 목록 / 삭제                                                                      |
| `blackbear doctor`                      | 진단. FAIL이 있으면 종료 코드 1                                                       |
| `blackbear policy keygen` / `sign`      | 정책 서명 키 만들기 / 정책 서명 (ADR 0012)                                            |
| `blackbear audit verify`                | 감사 로그 해시 체인 검사                                                              |
| `blackbear model list`                  | `/models` 조회                                                                        |
| `blackbear config show` / `policy show` | 설정·정책 표시 (`--json` 지원)                                                        |
| `blackbear config check <파일>`         | 배포할 사용자 설정 파일(config.json) 검사                                             |
| `blackbear --version` / `--help`        | 버전 / 도움말                                                                         |

전역 옵션: `-c/--config`, `-m/--model`, `--base-url`, `--mock`, `-r/--resume`, `--continue`, `--ephemeral`, `--approval`, `--log-level`, `--json`.
`--base-url`로 지정한 주소도 똑같이 허용 목록 검사를 받습니다.

종료 코드: `0` 성공, `1` 실행 오류, `2` 사용법 오류, `3` 설정·정책 거부, `130` 사용자 취소.

## 로그와 성능 지표 ([ADR 0011](docs/ADR/0011-observability.md))

`~/.blackbear/logs/blackbear-YYYY-MM-DD.log` (JSON Lines, `logging.dir`과 `BLACKBEAR_HOME`으로 변경 가능).

- 하루에 한 파일이고, `logging.maxFileMB`(기본 20MB)를 넘으면 `blackbear-YYYY-MM-DD.1.log`, `.2.log` …로 이어 씁니다.
- 시작할 때 `logging.retentionDays`(기본 30일, 관리자 `logging.maxRetentionDays`가 상한)보다 오래된 로그 파일을 지웁니다. 이 이름 모양의 파일만 지웁니다.

- 모든 레코드는 기록 전에 마스킹됩니다: 비밀값 필드는 `[REDACTED]`, 프롬프트·응답·소스·도구 인자는 길이만 남깁니다.
- 레코드마다 오류 코드(`BB_...`)와 작업 ID(`turn_...`)가 있어 화면의 오류와 연결할 수 있습니다.
- `category: "security"` 레코드는 타입이 정해진 보안 감사 이벤트(`security.endpoint.denied`, `security.tool.denied`, `security.model.denied` 등)이며 로그 수준과 무관하게 기록됩니다(`silent` 제외).
- 로그 수준: `logging.level` 또는 `--log-level` (`debug|info|warn|error|silent`).

성능 지표는 세션마다 메모리에 모아 `/status`의 **성능** 행에 보여 줍니다. 턴 수와 평균 시간, 첫 토큰까지 시간, 생성 속도(토큰/초), 입력·출력 토큰, 도구 횟수와 평균 시간, 거부 횟수입니다. 기본으로는 PC 밖으로 아무것도 보내지 않습니다.

관리자가 수집기를 지정하면 추적(span)과 지표를 OTLP/HTTP JSON으로 보냅니다.

```jsonc
{
  "logging": { "maxRetentionDays": 90 },
  "telemetry": {
    "otlp": {
      "endpoint": "https://otel.corp.local:4318", // /v1/traces, /v1/metrics 로 보냄
      "headersEnv": { "authorization": "OTEL_TOKEN" }, // 헤더 값은 환경 변수에서
      "intervalMs": 60000,
      "timeoutMs": 5000,
    },
  },
}
```

- 보내는 것은 정해진 속성만입니다: 모델·모드·프로바이더·도구 이름, 상태·사유·오류 코드, 반복·토큰 수, 시간. 식별자 모양이 아닌 값(공백·한글·경로가 든 값)은 버립니다. 질문·답변·코드·파일 내용·도구 결과·경로는 보내지 않습니다. 모델이 지어낸 도구 이름은 `unknown`으로 보냅니다.
- span: `bb.turn`(턴) 아래 `bb.tool`(도구 호출). 지표: `bb.turns`, `bb.turn.duration`, `bb.llm.ttft`, `bb.llm.duration`, `bb.llm.tokens`, `bb.llm.output_rate`, `bb.tool.duration`, `bb.policy.denials`.
- 수집기 주소도 `network.model.requireTls`·`deny` 규칙을 따르며, 어기면 보내지 않고 정책 참고에 남깁니다. 사용자는 `"telemetry": { "export": false }`로 끌 수만 있습니다.
- 실패한 전송은 재시도하지 않고 버리며, 종료할 때 남은 것을 최대 3초 기다려 보냅니다.
- `blackbear doctor`가 세션 DB(무결성·개수), 로그(파일 수·보존), 수집기 연결(빈 전송으로 확인), 웹 검색 서버(`/config`만, 검색어 없음)를 점검합니다.

## 보안 모델의 한계

- 엔드포인트 허용 목록은 **애플리케이션 수준** 검사입니다. Blackbear가 어디로 요청을 보낼지만 결정하며,
  다른 프로세스나 의존성의 네트워크 접근을 막지 못합니다. 실제 차단은 방화벽·프록시·OS 정책이 필요합니다.
- 리다이렉트는 따르지 않으며, 모든 요청 직전에 URL을 다시 검사합니다. 다만 허용된 호스트 이름이
  DNS에서 어디로 해석되는지는 검사하지 않습니다(IP 주소로 등록하면 이 문제를 줄일 수 있습니다).
- 파일 쓰기 검사(작업 폴더 경계, 민감 파일, 충돌 감지)는 Blackbear 앱 안의 검사(L1)입니다. 충돌 감지는 쓰기 직전 해시 비교라 비교와 교체 사이의 아주 짧은 순간까지 막지는 못합니다. 하드 링크로 연결된 파일은 다른 경로의 내용도 바뀝니다.
- 관리자 정책 파일의 보호(쓰기 권한)는 OS 권한에 의존합니다. 비관리형 PC에서는 사용자가 정책을 바꿀 수 있습니다.
- 세션 DB는 대화 내용을 평문으로 저장합니다(보존 기간·삭제·관리자 비활성화로 관리).

자세한 설계: [보안 아키텍처](docs/SECURITY_ARCHITECTURE.md) · [위협 모델](docs/THREAT_MODEL.md)

## 개발과 테스트

- `npm run perf:leak`: 메모리 누수 측정(에이전트 1,500턴, 전체 화면 TUI 3,000턴, 텔레메트리 전송 실패 지속). GC 직후 힙이 턴당 2KB 넘게 계속 늘면 실패입니다.
- `npm run blackbear`: 개발 빌드 실행(Ink 캐시 상한을 Node 로드 훅으로 적용, 배포 번들과 같은 동작).

```bash
npm run build          # tsc -b (strict)
npm test               # Vitest (빌드 불필요, 실서버 불필요)
npm run typecheck      # 소스 + 테스트 타입 검사
npm run lint           # ESLint (저작권 헤더·패키지 의존 방향 포함)
npm run format:check   # Prettier
npm run license:check  # 의존성 라이선스 검사 (license-policy.json)
npm run notices        # THIRD_PARTY_NOTICES.txt 생성
npm run validate       # 위 전부
npx vitest run packages/core/test/agent.test.ts   # 파일 하나
npx vitest run -t "max iteration"                 # 이름으로 하나
```

테스트는 Mock 프로바이더와 `127.0.0.1` 임의 포트의 가짜 OpenAI 호환 서버
(`packages/providers/test/fake-openai-server.ts`)를 사용하므로 실제 LLM 서버가 필요 없습니다.
터미널 UI의 실제 동작은 [수동 점검표](docs/MANUAL_TEST_CHECKLIST.md)로 확인합니다.

### 실서버 수동 점검 (예: 로컬 vLLM)

```bash
# 시스템 정책이 없는 개발 PC에서
export BLACKBEAR_HOME=/tmp/bb && mkdir -p $BLACKBEAR_HOME
cat > $BLACKBEAR_HOME/policy.json <<'EOF'
{ "schemaVersion": 3, "network": { "model": { "allow": [{ "url": "http://127.0.0.1:8000/v1" }] } }, "modelProfiles": { "*": {} } }
EOF
export BLACKBEAR_ADMIN_POLICY=$BLACKBEAR_HOME/policy.json
blackbear doctor --base-url http://127.0.0.1:8000/v1 -m <모델ID>
blackbear ask    --base-url http://127.0.0.1:8000/v1 -m <모델ID> "안녕"
blackbear ask    --base-url http://127.0.0.1:9999/v1 -m <모델ID> "안녕"   # 허용 목록 밖 → 종료 코드 3
```

## 저장소 구조

패키지는 아래에서 위로만 의존합니다(ESLint로 강제, [ARCHITECTURE §2.1](docs/ARCHITECTURE.md)).

```
packages/
  shared/     오류 코드, 마스킹, 취소·타임아웃 유틸
  telemetry/  구조화 로거(향후 OpenTelemetry)
  policy/     정책·설정 스키마(zod), 우선순위 해석, 모델 프로필, 모드, 엔드포인트 검증, 도구 권한, 승인 엔진, 민감 파일 목록, 감사 이벤트
  providers/  메시지 타입, LLM 프로바이더 추상화(OpenAI 호환, Mock)
  tools/      읽기 도구(파일·검색·Git)와 도구 레지스트리
  session/    세션 저장소(node:sqlite)
  core/       Agent Loop, 도메인 이벤트, 대화·컨텍스트 관리
  engine/     화면과 무관한 조립(정책·로그·모델 연결·세션), 편집기 연동 프로토콜(serve --stdio)
  tui/        Ink UI, 키 파서, 여러 줄 편집기, 슬래시 명령
  cli/        인자 파싱, 명령, TUI·편집기 연동 실행, 실행 파일(blackbear)
extensions/vscode/ VS Code 확장(설치된 흑곰을 serve --stdio로 사용, 흑곰 패키지를 가져오지 않음)
tools/compliance/  라이선스 검사·고지 파일 생성 (개발용)
docs/              설계 문서 (ADR 포함)
examples/          정책·설정 예시
```

현재 범위 밖: 멀티 에이전트, 셸 실행, 엔터프라이즈 정책 서버, 클라우드 연동.
