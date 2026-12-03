# 변경 이력

Blackbear의 버전별 변경 사항입니다. 새 버전이 위에 옵니다. 내려받기와 설치 방법은 각 버전의 [GitHub 릴리스](https://github.com/kisubkim/BlackBear/releases)에 있습니다.

- 설계 결정과 그 이유: [docs/ADR](docs/ADR)
- 날짜별 개발 기록(사람의 결정과 AI 도구가 한 일): [docs/DEVELOPMENT_HISTORY.md](docs/DEVELOPMENT_HISTORY.md)
- 실제 환경에서 아직 확인하지 않은 항목: [docs/MANUAL_CHECKS_PENDING.md](docs/MANUAL_CHECKS_PENDING.md)

## [0.10.9](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.9) - 2026-12-04

### 저장소 공개에 맞춘 표기 정리

- 화면 문구, 도움말, 예시, 문서의 표현을 일반적인 말로 바꿨습니다: 로컬 LLM·로컬 vLLM, 내부 미러·내부망, 사설 CA, 자체 SearXNG 등. 예시 연결 이름은 `local-vllm`입니다.
- 모델에 주는 기본 지시문의 소개 문장도 같은 방식으로 바꿨습니다("개발자를 돕는 터미널 코딩 어시스턴트").
- 기능 변경은 없습니다. 0.10.8부터 MIT License입니다(LICENSE).

## [0.10.8](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.8) - 2026-12-04

### MIT License (ADR 0044)

- Blackbear가 MIT License가 되었습니다. 누구나 쓰고, 고치고, 배포할 수 있습니다(저작권·허락 고지 유지, 보증 없음).
- 저장소의 LICENSE와 모든 배포물(zip, tar.gz, MSI, VS Code 확장)에 MIT 전문이 들어 있습니다. 함께 배포하는 타사 구성 요소의 고지는 THIRD_PARTY_NOTICES.txt에 있습니다.
- 기능 변경은 없습니다.

## [0.10.7](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.7) - 2026-11-29

### 응답 중에도 명령은 바로, 모델·모드 변경은 응답이 끝난 뒤 (ADR 0043)

- 답을 쓰는 중에도 보기·설정 명령은 기다리지 않고 바로 동작합니다: /status, /config, /model, /mode, /server, /help, /sessions, /changes, /effort, /copy, 목록만 보는 /skill·/mcp·/task·/sandbox 등.
- 대화를 바꾸는 명령(/new, /resume, /compact, /undo, /init, /save, 스킬로 요청 등)과 일반 질문은 지금처럼 대기열에서 차례를 기다립니다.
- 답을 쓰는 중에 모델·모드·서버를 바꾸면 지금 답은 시작한 모델·모드로 마치고, 끝난 뒤 바뀝니다. 그동안 상태줄에 "수동 → 자동", "gemma4:12b → qwen"처럼 다음 값이 보이고, 끝나면 "응답이 끝나 바꿨습니다"가 나옵니다. Shift+Tab도 같습니다.
- VS Code 확장도 답을 쓰는 중에 모드·모델을 바꿀 수 있습니다(끝난 뒤 적용, 상태 표시줄에 "→" 표시).

## [0.10.6](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.6) - 2026-11-29

### VS Code 설정 화면 3단계: 스킬, MCP 서버, 사용 현황 (ADR 0042)

- "흑곰: 스킬": 회사·내·프로젝트 스킬을 보고, 골라서 "이 스킬로 요청하기"로 바로 요청합니다. "주소에서 스킬 받기"는 들어 있는 스킬을 먼저 보여 주고 승인해야 넣습니다(이름이 겹치면 넣지 않음). 주소에서 받은 스킬은 다시 받기·지우기가 됩니다.
- "흑곰: MCP 서버": 관리자 정책의 서버마다 연결 상태, 도구, 실패 이유를 보고 다시 연결합니다. 서버의 프롬프트는 입력 칸에 넣어 주니 확인하고 보내세요.
- "흑곰: 사용 현황": 터미널의 /status와 같은 내용(모델, 서버, context 사용량, 도구, 정책, 세션, 업데이트)을 읽기 전용 문서로 엽니다.
- 셋 다 "흑곰: 내 설정"(대화 창 제목줄의 톱니 아이콘) 아래쪽에서도 엽니다.

VS Code 쪽 기능은 흑곰 CLI 0.10.6 이상이 필요합니다(확장에 들어 있는 CLI로 업데이트하라고 안내).

## [0.10.5](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.5) - 2026-11-28

### VS Code에서 서버·모델 고르기 (ADR 0042, 설정 화면 1단계)

- 상태 표시줄의 모델 이름, 입력 칸 아래 모델 이름, 대화 창 제목줄의 서버 아이콘(또는 "흑곰: 서버·모델 바꾸기")을 누르면 서버별 모델 목록이 나옵니다. 고르면 바로 바뀌고 다음 시작에도 그 모델을 씁니다.
- 같은 목록의 "서버 추가…"로 주소(예: http://127.0.0.1:11434/v1)와, 필요하면 API 키를 담은 환경 변수 이름을 넣으면 흑곰이 서버를 확인해 등록합니다. 관리자 정책이 허용한 주소만 되고, "서버 지우기…"도 있습니다.
- 서버 없이 시작하면 서버를 추가할지 묻습니다. 회사 정책이 없는 PC에서 주소가 막히면 개인 모드를 켤지 묻고, 켜면 흑곰을 다시 시작해 같은 서버를 다시 추가합니다.

### VS Code에서 내 설정과 적용 중인 정책 보기 (설정 화면 2단계)

- 제목줄의 톱니 아이콘(또는 "흑곰: 내 설정")은 터미널의 /config와 같습니다. 모델 호출 한도, 시간 제한, 시작 모드, 업데이트, 대화 보관 기간을 지금 값·관리자 범위와 함께 보고 바꿉니다(관리자 정책보다 넓어지지 않음).
- "흑곰: 적용 중인 정책 보기"는 관리자 정책과 내 설정을 합친 결과를 읽기 전용 문서로 엽니다.

### 한 줄 설치

- PowerShell 7 창에서 Windows PowerShell을 띄워 한 줄 설치를 하면 체크섬 확인 단계에서 실패하던 문제를 고쳤습니다.

터미널의 /server, /model, /config와 같은 코드로 동작하고 설정 파일도 같이 씁니다. VS Code 쪽 기능은 흑곰 CLI 0.10.5 이상이 필요합니다(확장에 들어 있는 CLI로 업데이트하라고 안내).

## [0.10.4](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.4) - 2026-11-28

### VS Code 확장에 흑곰 CLI 포함 (ADR 0041)

- 이제 VS Code 확장만 설치하면 됩니다. 확장 안에 같은 버전의 흑곰 CLI가 들어 있어, 처음 열 때 흑곰이 없으면 설치할지 묻습니다.
- 설치하면 한 줄 설치와 같은 사용자 폴더에 들어가고(관리자 권한 불필요) 터미널의 `blackbear`, Windows 앱 목록, 자동 업데이트까지 그대로 됩니다. 설치 직후 그 VS Code 창의 새 터미널에서도 바로 쓸 수 있습니다.
- 설치된 흑곰이 확장보다 낮은 zip 설치면 업데이트할지 묻습니다. MSI·관리자 배포·`blackbear.path`의 흑곰은 바꾸지 않고 안내만 합니다.
- 명령 팔레트의 "흑곰: 흑곰 CLI 설치/업데이트"로 언제든 설치·업데이트할 수 있습니다. 터미널에서 흑곰이 실행 중이면 창을 닫으라고 알립니다.
- 확장 파일이 PC별 두 개가 되었습니다: Windows는 **Blackbear-vscode-0.10.4-win32-x64.vsix**, Linux(원격 WSL·SSH 포함)는 **-linux-x64.vsix**.

## [0.10.3](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.3) - 2026-11-28

### 회사 정책 없는 PC의 첫 실행 (ADR 0033 보완)

- 회사 정책 없이 설치한 PC(집 PC 등)에서 설정에 서버가 있으면 `[BB_POLICY_ENDPOINT_DENIED]`로 화면이 뜨기 전에 끝나던 문제를 고쳤습니다.
- 이제 서버·모델이 정책에 막혀도 대화 화면과 VS Code 창은 "서버 없음"으로 열리고, 막힌 이유와 할 일을 보여 줍니다: 정책 없음 → `/personal on` 후 다시 시작, 개인 모드 → `/server add`, 회사 정책 → 허용된 서버와 관리자 문의.
- `personal on`은 설정에 있던 서버도 개인 정책의 허용 목록에 넣습니다.

### 어떤 설치든 Windows 앱 목록에 등록 (ADR 0040)

- zip·한 줄 설치도 "설정 → 앱 → 설치된 앱"(Windows 10·11, 제어판 포함)에 Blackbear로 나오고, 거기서 제거됩니다(사용자 단위, 관리자 권한 불필요). MSI는 원래 목록에 나옵니다.
- 0.10.2 이하 zip 설치는 0.10.3을 한 번 직접 설치하면 목록에 생깁니다(그 전에는 설치 폴더의 uninstall.cmd).

### 문서

- 사용 설명서에 VS Code 확장 설치 단계(vsix는 두 번 눌러 설치되지 않음 → VS Code의 "VSIX에서 설치..."), 집 PC 첫 실행 순서, 제거 절을 넣었습니다.

## [0.10.2](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.2) - 2026-11-28

### 시작할 때 업데이트 설치 (ADR 0039)

- 자동 업데이트(사용자 설치, 서명된 목록)는 이제 흑곰을 시작할 때 미러를 확인하고, 새 버전이 있으면 화면이 뜨기 전에 설치해 새 버전으로 다시 시작합니다. 알림에 "흑곰을 x.y.z로 업데이트했습니다"가 보입니다.
- 설치하지 못하면(다른 흑곰 창이 열려 있음 등) 지금 버전으로 시작합니다. 미러 확인이 10분 안에 실패했으면 시작할 때 기다리지 않습니다. 쓰는 중에 나온 새 버전은 지금처럼 끝낼 때 설치합니다.

### 한 줄 설치 뒤 창 폴더

- `irm … | iex`로 설치한 뒤 PowerShell 창이 %TEMP% 폴더로 옮겨져 있던 문제를 고쳤습니다. 이제 설치를 시작한 폴더로 돌아갑니다.

## [0.10.1](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.1) - 2026-11-26

### 회사 스킬 자동 갱신 (ADR 0038, docs/SKILLS.md 4.4)

- 정책을 서명할 때(prepare-policy, 운영 콘솔) skills.zip의 해시가 정책에 들어가고, 이미 설치된 PC는 다시 설치하지 않아도 정책 서버에서 새 skills.zip을 받아 씁니다(해시가 맞을 때만, 관리자 권한 없이).
- 운영 콘솔에서 스킬을 고친 뒤에는 정책을 한 번 다시 서명해 올리세요(회사 스킬 탭이 안내).

### 주소에서 스킬 받기 (docs/SKILLS.md 5.1)

- `/skill add <http(s) 주소> [yes]`, `/skill update [이름]`, `/skill remove <이름>`, `/skill sources` (터미널: `blackbear skill add <주소> -y` 등). SKILL.md 하나나 스킬 zip을 내 스킬 폴더로 받습니다. 넣기 전에 이름·설명을 보여 주고, 직접 만든 스킬은 덮어쓰지 않으며, 회사 정책의 제한(개인 스킬 허용, https만, 차단 호스트)을 따릅니다.

**개인 모드**: 회사 스킬을 읽지 않고 내 스킬 폴더만 씁니다.

## [0.10.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.10.0) - 2026-11-26

### MCP 서버 (ADR 0035, 0037, docs/MCP.md)

- 관리자 정책 `mcp.servers`에 넣은 MCP 서버의 도구를 모델이 씁니다. 등록은 관리자 정책만, 사용자는 빼기만 합니다.
- HTTP 서버(내부 MCP 서버)와 stdio 서버(각 PC에서 띄우는 프로그램)를 씁니다. stdio 서버는 정책의 명령만, 파일 SHA-256이 정책과 같을 때만 띄우고, 정해진 환경 변수만 넘기며, 격리 없이 돈다고 표시합니다. 해시는 `blackbear mcp hash <파일>`.
- 승인은 서버마다 정한 범주(기본 execute)로 모드대로 합니다.
- 자료(resources)는 모델이 목록을 보고 읽고, 프롬프트는 `/mcp prompt <서버> <이름>`으로 씁니다. `/mcp reconnect`로 다시 연결합니다.
- 운영 콘솔 정책 양식에 MCP 서버 칸이 생겼습니다.

### 운영 콘솔의 텔레메트리 수집 (ADR 0036)

- 정책 `telemetry.otlp.endpoint`에 콘솔 주소를 넣으면, 콘솔이 PC의 텔레메트리를 받아 관리 화면 "사용 현황"(요청·토큰·시간·모델·도구·버전, 날짜별)에 모읍니다. 토큰·보관 일수 설정(`BB_CONSOLE_OTLP*`).

**문서**: 서버 https 설정 단계별 가이드(docs/HTTPS_SETUP.md: 사설 CA 인증서 요청, IIS·nginx·콘솔, PC 신뢰, 갱신).

**실제 PC에서 아직 확인하지 않은 것**: 내부 MCP 서버, 콘솔 텔레메트리 수집, https 가이드 따라 하기 (docs/MANUAL_CHECKS_PENDING.md)

## [0.9.6](https://github.com/kisubkim/BlackBear/releases/tag/v0.9.6) - 2026-11-25

### 코드 블록을 그대로 복사

- 답변의 코드 블록이 왼쪽의 │ 막대 없이 회색 띠로 보입니다. 언어 이름은 위 줄에 흐리게 나옵니다.
- 명령 한 줄을 드래그(흑곰 화면 복사든 터미널의 Shift+드래그든)하면 명령만 복사됩니다.
- 글자색도 지정해 밝은 터미널 테마에서도 읽힙니다. 인용문(>)의 막대는 그대로입니다.

## [0.9.5](https://github.com/kisubkim/BlackBear/releases/tag/v0.9.5) - 2026-11-24

### MSI가 예전 PC 전체 설치를 옮깁니다 (ADR 0032 보완)

- MSI를 두 번 눌러 설치할 때, 0.9.3 이하로 Program Files에 PC 전체 설치된 흑곰이 있으면: 안내 창 → Windows 승인 창 → 예전 설치 제거(회사 정책·설정은 남음) → 사용자 설치.
- 예전 설치가 없는 PC(새 PC, 이미 사용자 설치)는 창 없이 바로 설치됩니다.
- 승인을 거절하거나 제거에 실패하면, 또는 화면 없는 설치(`/qn`)에서 예전 설치가 남아 있으면 설치하지 않고 안내합니다. 두 개가 나란히 생기지 않습니다.
- MSI에 사용자 지정 동작이 하나 생겼습니다: 예전 설치를 지울 때만 Windows PowerShell을 실행합니다(WiX 바이너리 없음).

**실제 PC에서 아직 확인하지 않은 것**: 예전 PC 전체 설치가 있는 PC에서 두 번 눌러 설치하는 흐름, 사용자 MSI의 자동 업데이트 (docs/MANUAL_CHECKS_PENDING.md)

## [0.9.4](https://github.com/kisubkim/BlackBear/releases/tag/v0.9.4) - 2026-11-24

### 설치 위치 하나로 (ADR 0032)

- MSI는 기본이 사용자 단위입니다: 두 번 눌러 설치하면 한 줄 설치와 같은 %LOCALAPPDATA%/Programs/Blackbear에 관리자 권한 없이 설치되고, 흑곰이 새 MSI로 스스로 업데이트합니다.
- `ALLUSERS=1`이나 `POLICYDIR`을 주면 예전처럼 Program Files에 PC 전체로 설치합니다(배포 도구·SYSTEM 계정용). 기존 POLICYDIR 명령은 그대로 동작합니다.
- 한 줄 설치도 사용자 MSI를 씁니다. 예전 PC 전체 설치가 있으면 관리자 승인을 한 번 받아 지우고 옮깁니다(정책·설정은 남음).
- `/config update notify`(알림만), `quiet`(알림 숨김, 확인은 계속), `default`: 관리자 설정보다 넓힐 수는 없습니다.

### 개인 모드 (ADR 0033)

- 회사 정책이 아예 없는 PC(회사 밖 개인 PC)에서 `blackbear personal on` 또는 `/personal on`으로 사용자가 정하는 정책(~/.blackbear/personal-policy.json)을 씁니다. 책임은 사용자에게 있고 상태줄에 "개인 모드"가 보입니다.
- 회사 정책, 회사 공개 키(policy-signing.json), 차단 파일(no-personal-mode)이 정책 폴더에 있으면 쓸 수 없습니다.

### 설정·정책 백업과 복원 (ADR 0034)

- `/backup`, `/backup list`, `/restore <번호|파일>` (CLI도 같음): 사용자 설정과 정책 폴더를 파일 하나로 백업하고 되돌립니다. 복원 전 지금 상태를 자동으로 백업합니다.

**실제 PC에서 아직 확인하지 않은 것**: 사용자 MSI의 설치·자동 업데이트, 한 줄 설치로 PC 전체 설치 옮기기 (docs/MANUAL_CHECKS_PENDING.md)

## [0.9.3](https://github.com/kisubkim/BlackBear/releases/tag/v0.9.3) - 2026-11-24

### 원격 설치에서 회사 config.json이 적용되지 않던 문제 (ADR 0031)

- 원인: zip·tar.gz 설치 스크립트(한 줄 설치 포함)가 사용자 설정이 없으면 예시 설정(서버 10.0.0.5)을 먼저 만들어, 처음 실행 때 회사 config.json을 건너뛰었습니다.
- 설치 스크립트는 이제 사용자 설정을 만들지 않습니다. 처음 실행 때 회사 기본 설정으로, 없으면 /server add 안내로 시작합니다.
- **이미 예시 설정이 있는 PC**: 시작할 때 한 번 고칩니다(서버·모델이 둘 다 예시 값일 때만). 그대로 둔 예시는 회사 config.json으로 바꾸고, 고친 예시는 사람이 바꾼 값을 두고 provider는 회사 것으로 합니다. 회사 설정이 없으면 예시 서버만 지워 정책 기본 서버나 안내가 적용됩니다. 이전 파일은 `config.json.example-backup`으로 남습니다.
- 회사 config.json은 정책 폴더(C:\ProgramData\Blackbear\config.json)에 있어야 합니다. 한 줄 설치는 정책 서버에 config.json이 있을 때 함께 설치합니다.

## [0.9.2](https://github.com/kisubkim/BlackBear/releases/tag/v0.9.2) - 2026-11-23

### 회사 시스템 프롬프트 (ADR 0030)

- 관리자 정책 agent.systemPrompt(회사 지침, 2만 자까지)가 흑곰 기본 시스템 프롬프트 다음에 붙어, 모든 요청·하위 에이전트·백그라운드 작업에 들어갑니다.
- **사용자 설정 agent.systemPrompt는 더 쓰지 않습니다.** 예전에는 흑곰 기본(안전 문장 포함)을 통째로 바꿨습니다. 설정 파일은 그대로 열리고, 쓰지 않는다고 알립니다. 필요한 내용은 관리자가 회사 지침으로 옮기세요.
- 확인: blackbear policy prompt [정책 파일], policy check·show의 "회사 시스템 프롬프트" 줄.
- **운영 콘솔** 정책 화면에 "시스템 프롬프트" 칸: 흑곰 기본 프롬프트(읽기 전용)와 회사 지침 입력칸.
- 시스템 프롬프트는 모델에 주는 안내일 뿐 강제력이 없습니다. 꼭 막아야 할 것은 도구·승인·격리 설정으로 막으세요.

**개발**: 테스트가 실행마다 전용 임시 폴더를 쓰고 끝나면 지웁니다(%TEMP%에 폴더가 쌓이던 문제).

## [0.9.1](https://github.com/kisubkim/BlackBear/releases/tag/v0.9.1) - 2026-11-23

### 자동 업데이트가 조용히 실패하던 것 고침

- 원인: 개인 키를 관리 PC에만 두는 기본 순서에서는 서명된 릴리스 목록(release.json)이 만들어지지 않았고, 목록이 없으면 PC가 아무 표시 없이 확인에 실패했습니다. 또 시작할 때 확인이 24시간에 한 번이라 같은 날 시험하면 확인하지 않았습니다.
- **관리 PC의 prepare-policy가 release.json을 만듭니다**: 미러 주소에서 latest.txt·SHA256SUMS.txt를 받아 정책 키로 서명해 배포 폴더에 넣고, 서버의 publish-policy가 미러 폴더에 놓습니다. 순서: ① 서버 make-mirror → ② 관리 PC prepare-policy → ③ 서버 publish-policy (새 버전마다).
- 미러에 release.json이 없으면 PC는 체크섬으로 찾은 새 버전을 **알리기만** 합니다(자동 설치 안 함). make-mirror와 doctor가 경고와 할 일을 보여 줍니다.
- 확인 간격 기본 1시간(전 24시간), 실패하면 10분 뒤 다시. doctor에 업데이트 설정·설치 방식(사용자/MSI)·꺼진 이유, /status에 마지막 실패 이유.
- Windows prepare-policy -MirrorFolder: 공유 폴더로 연 미러를 그 자리에서 서명.
- 문서: 텔레메트리·업데이트 가이드 2.1 "파일 세 개와 순서", 정책 배포 가이드 8.1 "새 버전을 배포할 때마다", 텔레메트리 "집계 보기".

**이미 배포된 PC**: 0.8.9 전에 설치한 policy-signing.json에는 미러 주소가 없어 업데이트가 꺼져 있습니다. 정책을 다시 설치하세요(한 줄 설치를 BLACKBEAR_POLICY_ONLY=1로). MSI 설치는 스스로 설치하지 않고 알리기만 합니다.

## [0.9.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.9.0) - 2026-11-20

**스킬 (ADR 0029)**: 작업 하나의 방법(지시문과 참고 파일)을 폴더로 묶은 "스킬"을 씁니다. 흑곰은 평소에 이름과 설명만 알고 있다가, 요청이 설명에 맞으면 그때 읽고 따릅니다(docs/SKILLS.md).

- 형식: <이름>/SKILL.md(앞부분 name·description + 지시문), 다른 파일 함께 가능. 다른 CLI의 SKILL.md 스킬 폴더를 그대로 쓸 수 있습니다.
- 위치: 회사(정책 폴더) → 내 스킬(~/.blackbear/skills) → 프로젝트(.blackbear/skills, **관리자가 켤 때만**). 정책 skills.sources(기본 회사·내), 사용자는 좁히기만.
- 모델 도구 use_skill(스킬 폴더 안 파일만, 스크립트는 저절로 실행 안 함), 사용자 명령 /skill(목록, /skill <이름> <요청>).
- **회사 스킬 배포**: 정책 원본 옆 skills 폴더 → prepare-policy가 검사해 skills.zip으로 만들어 정책 서버에 올리고, 한 줄 설치·install-policy·MSI(POLICYDIR)가 함께 설치. 흑곰이 사용자 캐시에 안전하게 풀어 읽습니다.
- **운영 콘솔**: 관리자 "회사 스킬" 탭(만들기·고치기·지우기, 활동 기록), 공개 화면에 배포 중인 스킬 목록.
- 예시: examples/skills(commit-message, code-review), admin-policy.skills·config.skills 예시.

**확인**: 로컬 gemma4:12b가 "회사 형식 커밋 메시지" 요청에 스스로 use_skill commit-message를 불러 형식대로 답함.

**미확인**: 실제 PC에서 한 줄 설치·MSI로 skills.zip 설치, 이미 설치된 PC의 스킬 갱신(정책 다시 설치 필요)(docs/MANUAL_CHECKS_PENDING.md).

## [0.8.13](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.13) - 2026-11-20

**멀티 에이전트·멀티 태스크 설정 가이드** (docs/MULTI_AGENT.md)

- 하위 에이전트(delegate_tasks)와 백그라운드 작업(/task)을 정책에서 켜는 법, LLM 서버 동시 처리 설정(Ollama OLLAMA_NUM_PARALLEL, llama.cpp --parallel), 사용법과 문제 해결.
- 예시: examples/admin-policy.multi-agent.example.json, config.multi-agent.example.json.

### 고침

- policy check·/status가 하위 에이전트를 "읽기 전용"으로 표시하던 것을, 쓰기 도구 허용 여부에 따라 "조사만" 또는 "조사·수정(복사본에서 고치고 승인 후 합침)"으로 표시.
- delegate_tasks의 tasks 인자에 모델이 읽는 설명 추가.

## [0.8.12](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.12) - 2026-11-20

### AppContainer 드라이브 문자 충돌 고침

- AppContainer로 명령을 실행하는 동안 작업 폴더에 붙이는 임시 드라이브 문자를 R:부터 D:쪽, 그다음 S:~Z: 순서로 고릅니다(전에는 Z:부터). 업무용 앱이나 네트워크 드라이브가 Z:를 쓰는 PC에서 실패하던 문제입니다.
- 쓰고 있는 문자와 기억된 네트워크 드라이브(연결이 끊긴 것 포함)는 쓰지 않습니다.
- 그래도 겹치면 PC에 환경 변수 BLACKBEAR_APPCONTAINER_DRIVES(예: PQ)를 두면 그 문자만 씁니다.

**텔레메트리·업데이트 설정 가이드** (docs/TELEMETRY_AND_UPDATES.md)

- 자동 업데이트(서버 키트 미러와 정책 키)와 OpenTelemetry 수집기 연결을 처음부터 순서대로.
- 예시: examples/admin-policy.telemetry-updates.example.json, config.telemetry-updates.example.json, otel-collector.example.yaml.

**미확인**: Z:를 쓰는 업무용 앱이 있는 회사 PC에서의 AppContainer 실행(docs/MANUAL_CHECKS_PENDING.md).

## [0.8.11](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.11) - 2026-11-20

- **도구 진행 표시**: 도구 줄 앞에 초록 ✓가 붙습니다. 도구가 도는 동안에는 ✓가 깜빡이고(보였다 사라짐, 줄의 나머지는 그대로), 끝나면 그대로 남습니다. 실패는 빨간 ✗, 승인을 기다리는 동안에는 깜빡이지 않습니다. 0.8.9~0.8.10의 점자 회전 표시를 대신합니다.

## [0.8.10](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.10) - 2026-11-19

### 운영 콘솔

- 정책 만들기 화면에 **기본 LLM 서버**(defaults.provider) 칸: 서버 종류·주소·모델·도구 호출·context. "(기본 서버 없음)"이면 사용자가 `/server add`로 고릅니다.
- 관리자 로그인을 위한 https를 자동으로: 인증서를 정하지 않았으면 처음 시작할 때 자체 서명 인증서를 콘솔 폴더에 만들어 https로 띄웁니다(`BB_CONSOLE_AUTO_CERT`, 기본 켜짐, Windows는 관리자 권한 없이, Linux는 openssl). 브라우저가 처음 한 번 경고하면 "고급 → 계속" 또는 `console.cer`을 신뢰 목록에.
- `BB_CONSOLE_ALLOW_HTTP`로 http에서도 다른 PC의 관리자 로그인 허용(기본 꺼짐, 권하지 않음).

### 단축키

- **Ctrl+C는 복사**입니다(선택한 글자, 없으면 입력창 글자). 응답 멈추기는 **Esc**, 끝내기는 **Ctrl+D** 또는 `/exit`. Ctrl+V는 터미널이 붙여 넣습니다.

**미확인**: Linux 콘솔 자동 인증서, 다른 PC 브라우저에서 https 로그인(docs/MANUAL_CHECKS_PENDING.md).

## [0.8.9](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.9) - 2026-11-19

### 정책 하나로 서버 주소·기본 설정까지 (ADR 0027)

- 정책에 기본 LLM 서버(`defaults.provider`: server, baseUrl, model 등)를 넣으면, 사용자 설정에 서버가 없거나 정책이 허용하지 않는 주소일 때 그 서버로 시작합니다(허용 목록 안이어야 함).
- 정책 폴더의 `config.json`(평문)이 처음 실행하는 사용자의 설정으로 복사됩니다(이미 있으면 덮어쓰지 않음). prepare-policy·publish-policy·한 줄 설치·install-policy·MSI `POLICYDIR`가 함께 배포합니다.
- 서버가 정해지지 않아도 흑곰이 시작하고, 첫 화면에 `/server add` 안내와 정책이 허용한 주소를 보여 줍니다.

### 자동 업데이트가 기본 (ADR 0028)

- prepare-policy가 배포 `policy-signing.json`에 업데이트 미러(기본: 정책 서버 옆 `mirror`)를 넣습니다. 정책에 `updates`를 적지 않아도 PC는 그 미러에서 **정책 키로 서명된** 새 버전을 흑곰을 끝낼 때 설치합니다(사용자 단위 설치만, 미러나 서명된 목록이 없으면 아무것도 하지 않음). 끄려면 정책에 `"updates": { "mode": "off" }`.
- 따로 만들 키가 없습니다. 서버 키트에서 `prepare-policy -Publish`를 한 번 하면, 이후 `make-mirror`가 버전을 넣을 때마다 같은 키로 릴리스 목록을 자동 서명합니다.
- 새 버전은 입력창 위 오른쪽에 "새 버전 x.y.z 준비됨 · 다시 시작하면 적용"(MSI 설치는 "있음")으로 알립니다.
- 이미 배포된 PC는 새 `policy-signing.json`을 한 번 다시 설치해야 켜집니다.

### 화면 다듬기

- 3줄 이상 붙여넣으면 입력창에 `[n줄 입력 #k]`로 줄여 보이고, 보낼 때 원문이 갑니다.
- 도구가 도는 동안 줄 앞에 회전 표시, `run_command`는 출력 3줄을 바로 보여 줍니다.
- 승인·선택 질문이 열리면 대화를 위로 밀어 마지막 출력이 가려지지 않습니다.
- 줄바꿈은 Shift+Enter(처음 한 번 `/terminal-setup apply`로 Windows Terminal·VS Code 키 설정). Ctrl+Enter·Ctrl+J·Alt+Enter도 됩니다.

**미확인**: 새 PC에서 한 줄 설치·MSI `POLICYDIR`로 config.json 배포, 실제 자동 업데이트(끝낼 때 설치 → 다시 시작), 실제 터미널의 화면 변경(docs/MANUAL_CHECKS_PENDING.md).

## [0.8.8](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.8) - 2026-11-18

**백그라운드 작업 (멀티 에이전트 2단계, ADR 0025)**: `/task add <요청>`으로 요청을 따로 돌리고 지금 대화는 계속합니다.

- 작업마다 따로 대화(세션)가 같은 정책·승인 규칙으로 진행됩니다. 끝난 작업은 `/task show n`의 `/resume`으로 엽니다.
- 동시에 도는 수는 관리자 정책 `agent.tasks.maxParallel`(기본 2, 0이면 끔, 사용자는 낮추기만)입니다.
- 화면 대화·하위 에이전트·작업의 승인 질문이 `[작업 #n]` 이름표를 달고 하나씩 옵니다(전에는 새 질문이 오면 앞 질문이 거부됐음).

### 작업 폴더 복사본과 승인 후 합치기 (멀티 에이전트 3단계, ADR 0026)

- 수정 모드로 맡긴 백그라운드 작업은 작업 폴더의 **복사본**에서 고칩니다(`.gitignore`·`node_modules`·비밀값 파일 제외). 끝나면 `/task diff n`으로 보고, `/task apply n`으로 승인 한 번에 합치거나 `/task discard n`으로 버립니다. 바로 쓰려면 `/task add --here`.
- 하위 에이전트에게 고치는 일(`write: true`)도 맡길 수 있습니다. 하위 에이전트는 자기 복사본에서 고치고, 흑곰이 `apply_changes`로 합칠 때 파일마다 diff를 보고 승인합니다.
- 합친 파일은 `/undo`로 되돌립니다. 그사이 작업 폴더에서 바뀐 파일은 충돌로 알리고 덮어쓰지 않으며, 삭제는 합치지 않습니다.
- `apply_changes`는 `delegate_tasks`와 쓰기 도구(`edit_file`/`create_file`)가 모두 허용될 때만 제공됩니다.

**미확인**: 실제 모델로 복사본 작업·고치는 하위 에이전트를 끝까지 돌려 보기, 실제 터미널의 승인 창 diff, 큰 저장소의 복사 시간, 로컬 vLLM 동시 처리(docs/MANUAL_CHECKS_PENDING.md).

## [0.8.7](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.7) - 2026-11-18

**하위 에이전트 위임 (멀티 에이전트 1단계, ADR 0024)**: 큰 요청을 흑곰이 서로 독립적인 하위 작업으로 나눠 **하위 에이전트 여러 개에게 동시에** 맡기고 결과를 합칩니다(`delegate_tasks` 도구).

- 하위 에이전트는 각자 새 대화에서 읽기·검색(켜져 있으면 웹 검색)만 합니다. 파일 쓰기·커밋·명령 실행은 결과를 받은 흑곰이 지금처럼 승인을 거쳐 합니다.
- 자료 조사 모드에서는 하위 에이전트도 조사 모드로 돌아 작업 폴더 내용이 검색으로 나가지 않습니다.
- 화면: 도구 줄 아래에 하위 작업마다 진행 줄, Esc 한 번으로 모두 멈춤. 읽기 승인을 묻는 정책이면 질문이 작업 이름과 함께 하나씩 옵니다.
- **기본 꺼짐**: 관리자 정책 `tools.allowed`에 `delegate_tasks`를 넣어야 켜집니다. 한도는 `agent.subagents`(maxParallel 기본 3, maxTasks 6, maxIterations 20, model). 사용자는 maxParallel을 낮추기만 할 수 있습니다.
- 같은 LLM 서버에 요청이 동시에 갑니다. Ollama는 `OLLAMA_NUM_PARALLEL`을 설정하세요.
- VS Code 확장도 하위 작업을 행으로 보여 줍니다(편집기 연동 기능 `subagents`).

**미확인**: 로컬 vLLM에서의 동시 처리는 내부 환경에서 확인이 필요합니다(docs/MANUAL_CHECKS_PENDING.md).

## [0.8.6](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.6) - 2026-11-17

**운영 콘솔 (웹 화면)**: 운영 서버 키트의 `start-console`로 미러·정책 서버 옆에 띄우는 웹 화면입니다(docs/SERVER_OPERATIONS.md 6.4, 화면 캡처 포함).

- 공개 화면(로그인 없이): 지금 배포 중인 정책 요약, 한 줄 설치 명령, 사용 통계(IIS·nginx·흑곰 자체 서버 접속 기록), 미러 파일 목록
- 관리 화면(관리자 로그인, https): 정책과 config.json을 양식으로 만들고 흑곰으로 검사, 개인 키 파일로 **브라우저 안에서** 서명해 정책 서버에 올리기, 활동 기록
- 서버는 이미 올라간 공개 키로 확인되는 정책만 올리고 공개 키는 바꾸지 않습니다. 개인 키는 서버로 가지 않습니다.
- 계정: `add-console-user`, 자동 실행: `install-autostart.cmd -Console`, `install-service.sh --console`

### 정책 배포

- 처음부터 순서대로 안내하는 docs/POLICY_DEPLOYMENT.md
- `prepare-policy`: 정책 원본과 키 폴더만 주면 검사·버전 자동·서명·정책 서버 주소가 든 공개 키 파일까지 한 번에, `-Publish`로 바로 올림
- `blackbear config check <파일>`: 배포할 config.json 검사
- 고침: `blackbear policy keygen`이 없는 폴더를 주면 오류(BB_INTERNAL)로 끝나던 것

### 설치

- MSI(PC 전체 설치)가 있는 PC에서 한 줄 설치를 하면 사용자 설치 대신 미러의 MSI로 PC 전체 설치를 올립니다(관리자 승인). 예전에는 MSI 쪽이 먼저 실행되어 버전이 그대로였습니다. 쓰이지 않던 사용자 설치는 지웁니다(설정·세션은 남김).

**화면**: `/sandbox`에서 관리자 정책이 실행 위치를 하나만 허용하면 "고를 수 있는 것이 이것뿐"으로 표시합니다.

**미확인**: Windows에서 승인 창을 누른 뒤의 MSI 올리기·정책 설치, 다른 PC에서 https로 콘솔 로그인, IIS 통계는 내부 환경에서 확인이 필요합니다(docs/MANUAL_CHECKS_PENDING.md).

## [0.8.5](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.5) - 2026-11-17

**한 줄 설치로 회사 정책까지 설치**: 운영 서버 키트의 make-mirror로 만든 내부 미러에서 `irm .../mirror/get.ps1 | iex`(Linux `curl .../mirror/get.sh | sh`)를 실행하면, 프로그램과 함께 정책 서버의 서명된 정책(policy.json, policy-signing.json)도 설치합니다.

- 정책은 PC의 모든 사용자에게 적용되어 관리자 승인이 필요합니다(Windows 승인 창, Linux sudo). 승인하지 못하면 프로그램만 설치되고, 관리자가 정책만 설치하는 명령(`BLACKBEAR_POLICY_ONLY=1`)이 안내됩니다.
- 서명된 정책과 공개 키가 아니면 설치하지 않습니다. 정책이 이미 있는 PC는 그대로 두고, 이후 정책은 흑곰이 정책 서버에서 받습니다.
- 정책 없이 프로그램만: `BLACKBEAR_NO_POLICY=1`
- 운영 서버 키트: publish-policy가 공개 키 파일도 올리고, check-server가 한 줄 설치의 정책 설치 가능 여부를 점검합니다. 자세한 내용은 docs/SERVER_OPERATIONS.md 6.3

**알려진 미확인 항목**: Windows에서 승인 창을 누른 뒤의 실제 정책 설치는 아직 내부 PC에서 확인하지 않았습니다(Linux와 승인 전 단계는 확인).

## [0.8.4](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.4) - 2026-11-16

**운영 서버 키트** (Blackbear-0.8.4-server-kit.zip / .tar.gz): 내부 미러 서버(설치 파일, 한 줄 설치)와 정책 서버(서명된 정책)를 운영하는 스크립트와 가이드입니다.

- Windows: `start-server.cmd`(바로 실행), `install-autostart.cmd`(부팅 시 자동 실행), `setup-iis.cmd`(IIS + https)
- Linux: `start-server.sh`(node 또는 python), `install-service.sh`(systemd), `setup-nginx.sh`(nginx + https)
- 공통: `make-mirror`(체크섬 확인 후 미러 채우기), `publish-policy`(서명·만료·버전 확인 후 정책 교체), `check-server`(운영 중인 서버 점검)
- 설정은 `settings.ps1` / `settings.sh` 하나만 고칩니다. 자세한 내용은 키트 안의 SERVER_OPERATIONS.md(저장소 docs/SERVER_OPERATIONS.md)

**사설 CA 인증서**: 흑곰이 이제 운영체제의 인증서 저장소(Windows 인증서 저장소, Linux 시스템 CA)를 믿습니다. 사설 CA로 https를 운영하는 정책 서버, 업데이트 미러, LLM 서버에 별도 설정 없이 연결됩니다. 끄려면 `BLACKBEAR_SYSTEM_CA=0`.

## [0.8.3](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.3) - 2026-11-16

설정 입력 창(`/server add`, `/config`, `/sandbox`)을 실제 터미널에서 확인하고 고쳤습니다.

- 입력 칸에 커서가 보이고, 창이 열려 있는 동안 아래 입력줄의 커서는 숨깁니다. 고르기·켜고 끄기 항목에서는 커서를 숨깁니다.
- 항목 이름이 잘리지 않도록 이름 칸을 가장 긴 이름에 맞췄습니다.
- 긴 설명, 설정 파일 경로, 거부 이유가 "…"로 잘리지 않고 줄바꿈됩니다.
- 창의 좌우 테두리가 줄마다 글자 색을 따라 바뀌던 것을 위·아래 테두리와 같은 색으로 맞췄습니다(글자 색은 그대로).
- `/config`의 시작 모드 설명에 "지금"이 두 번 나오던 것, 서버 등록 결과의 context 안내 문구를 고쳤습니다.

## [0.8.2](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.2) - 2026-11-15

- **설정 입력 창**: 값을 여러 개 받는 명령을 인자 없이 실행하면 화면 가운데에 입력 창이 뜹니다.
  - `/server add`: 서버 주소, 연결 이름, 모델 ID, API 키 환경 변수, context 토큰 수
  - `/config`: 모델 호출 한도, 시간 제한, 시작 모드, 대화 보관 기간 (바꾼 항목만 저장, 비우면 기본값)
  - `/sandbox`: 실행 위치, 쓰기 허용 폴더, .git 쓰기, 홈 폴더, 네트워크
  - ↑↓·Tab으로 이동, ←→로 고르기, Space로 켜고 끄기, Enter·Ctrl+S로 확인, Esc로 닫기. 값이 잘못되거나 정책이 거부하면 창 안에 이유가 나옵니다.
  - 한 줄 명령은 그대로 됩니다. 예전 `/config` 표는 `/config show`, 예전 `/sandbox` 요약은 `/sandbox status`입니다.
- **서버 등록 때 모델 지정**: 입력 창의 "모델 ID"나 `/server add <주소> model=<모델>`. 서버에 있고 정책이 허용한 모델만 받습니다.
- **AppContainer에서도 허용 목록 네트워크**: WSL 없이 Windows에서 명령을 격리해 실행할 때도 `network.tools` 허용 목록의 주소로만 나갈 수 있습니다(관리자 권한 필요 없음). 목록 밖 주소 묻기(`unlisted: "ask"`)도 동작합니다.
  - `HTTP_PROXY`·`HTTPS_PROXY`를 따르는 도구(npm, pip, git, curl 등)만 나갑니다. 따르지 않는 도구는 네트워크가 없는 것처럼 실패합니다.
  - `hostPorts`(이 PC의 포트 전달)는 AppContainer에서 지원하지 않습니다. 필요하면 WSL 격리를 쓰세요.
  - 실기 확인은 curl로만 했습니다. npm·pip·git과 사설 인증서 환경은 조직 안에서 확인이 필요합니다.
- 자세한 내용은 docs/USER_GUIDE.md("입력 창 쓰는 법"), docs/ADMIN_GUIDE.md의 `network.tools`, docs/ADR/0021 §4.3에 있습니다.

## [0.8.1](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.1) - 2026-11-08

- **목록 밖 주소를 묻는 선택 설정** (`network.tools.unlisted`): 명령이 관리자 허용 목록에 없는 주소에 연결하려 할 때, 기본은 지금처럼 묻지 않고 거부합니다. 관리자가 `"unlisted": "ask"`로 두면 WSL·Linux 격리에서 주소마다 "명령의 네트워크 연결: 주소:포트"를 묻습니다.
  - "이번만 허용"은 그 명령 동안, "이 세션 동안 허용"은 그 주소만 대화가 끝날 때까지 엽니다. 다른 주소나 웹 검색은 열리지 않습니다.
  - 답할 사람이 없는 실행(`blackbear ask`)에서는 거부합니다. 사용자는 `execution.unlisted: "deny"`로 묻기를 끌 수 있습니다.
  - 질문과 답은 격리 밖에서 실행마다 바뀌는 무작위 값과 함께 주고받아, 명령이 스스로 허용할 수 없습니다. 감사 기록에는 주소의 해시만 남습니다.
  - 질문에 답하는 동안에도 명령의 시간 제한은 흐릅니다.
- 자세한 내용은 docs/ADMIN_GUIDE.md의 `network.tools` 항목과 docs/ADR/0021 §3에 있습니다.

## [0.8.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.8.0) - 2026-11-08

- **자료 조사 모드** (`/mode research`): 웹에서 자료를 찾아 조사 폴더(기본 작업 폴더의 `research/`)에 출처가 달린 문서로 정리합니다. 질문 없이 진행되고 `/search on`도 필요 없습니다.
  - 이 모드에서는 작업 폴더의 다른 파일, `BLACKBEAR.md`, Git, 명령 실행을 쓸 수 없습니다. 내 코드가 검색어에 실려 밖으로 나가지 않게 하기 위해서입니다.
  - 들어가거나 나올 때 새 대화로 시작합니다(Shift+Tab으로는 들어가지 않음). 조사 결과는 파일로 남으니, 확인한 뒤 다른 모드에서 그 파일을 읽게 하세요.
  - 조사 폴더는 `~/.blackbear/config.json`의 `"research": { "outputDir": "..." }`로 바꿀 수 있습니다(작업 폴더 안 하위 폴더만).
  - 관리자 정책에 웹 검색 서버(`web.search`)가 있어야 하고, `modes.allowed`를 적은 정책은 `"research"`를 넣어야 합니다.
- **VS Code 확장**: 자료 조사 모드를 고를 수 있고, 모드를 바꿔 새 대화가 되면 채팅 화면도 비웁니다. 편집기 프로토콜에 `research` 기능과 `setMode`의 `conversationReset`이 추가되었습니다.
- 자세한 설계는 docs/ADR/0021, 사용법은 docs/USER_GUIDE.md 5장, 정책은 docs/ADMIN_GUIDE.md의 `modes` 항목에 있습니다.

0.7.0 이하에서 업데이트하는 경우, `~/.blackbear/config.json`에 `"maxIterations": 8`, `"turnTimeoutMs": 300000`이 남아 있으면 흑곰에서 `/config iterations default`, `/config timeout default`를 한 번씩 실행하세요.

## [0.7.2](https://github.com/kisubkim/BlackBear/releases/tag/v0.7.2) - 2026-11-08

- **위험한 조합 경고**: 자동 모드에서 격리 없이(none) 명령을 묻지 않고 실행할 수 있는 정책이면 `blackbear policy check`, `blackbear doctor`, `/config policy`가 경고합니다(막지는 않음).
- **막히면 되풀이하지 않기**: 정책으로 차단된 도구, 명령의 연결 오류, 기본 시스템 프롬프트에 "같은 시도를 되풀이하지 말고 다른 방법을 찾거나 사용자에게 알리라"는 안내를 넣었습니다.
- **정책 예시 2개**
  - `examples/admin-policy.auto-bounded.example.json` (권장): 묻지 않고 계속 진행하되 명령은 항상 격리, 네트워크는 내부 미러만. 관리자 매뉴얼 3.8
  - `examples/admin-policy.allow-all.example.json` (시험용): 모든 기능을 연 정책(격리 없음). 기업 배포용 아님. 관리자 매뉴얼 3.7
- 설계 문서: ADR 0021(질문 대신 경계로 지키기, 자료 조사 모드 제안)

0.7.0 이하에서 업데이트하는 경우, `~/.blackbear/config.json`에 `"maxIterations": 8`, `"turnTimeoutMs": 300000`이 남아 있으면 흑곰에서 `/config iterations default`, `/config timeout default`를 한 번씩 실행하세요.

## [0.7.1](https://github.com/kisubkim/BlackBear/releases/tag/v0.7.1) - 2026-11-06

- **큰 작업이 중간에 멈추던 문제 수정**: 모델 호출 횟수 한도는 이제 기본으로 세지 않습니다(관리자·사용자가 정했을 때만). 관리자 정책을 올려도 사용자 설정 기본값 8에 잘리던 버그도 고쳤습니다.
- **진전이 없을 때만 묻기**: 같은 동작이 같은 결과를 4번 내거나, 두 동작을 번갈아 되풀이하거나, 도구 실행이 연속 5번 실패하면 "계속할까요?"를 묻고 기다립니다. 서로 다른 작업은 세지 않습니다.
- **시간 제한 30분**: 한 요청의 기본 시간 제한을 5분에서 30분으로 늘렸고, 승인·질문에 답하는 동안에는 시간이 흐르지 않습니다.
- **승인은 종류마다 한 번**: "이 세션 동안 허용"이 모든 읽기, 모든 파일 쓰기, 커밋, 웹 검색 단위로 적용됩니다(명령 실행은 매번 묻습니다).
- **/config**: 대화 화면에서 내 설정(모델 호출 한도, 시간 제한, 시작 모드, 대화 보관 기간)을 관리자 정책과 나란히 보고 바꿉니다. `/config policy`로 관리자 정책 전체를 봅니다.
- 진행 줄에 `[호출 n]`으로 이번 요청의 모델 호출 수를 보여 줍니다.

## [0.7.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.7.0) - 2026-11-04

- **답변 Markdown 표시**: 제목, 굵게·기울임, 목록, 코드 블록(복사 버튼), 표, 링크. 답변은 HTML로 해석하지 않고 글자로만 그립니다.
- **diff 편집기**: 승인 카드에서 "지금 ↔ 흑곰 제안", 바뀐 파일에서 "변경 전 ↔ 지금"을 VS Code 나란히 비교로 엽니다.
- **선택지 질문 카드**: 흑곰이 진행 방향을 물으면 VS Code에서도 버튼으로 고르거나 직접 입력해 답합니다.
- **이전 대화 열기**: 대화 창 제목줄의 기록 아이콘으로 이 폴더의 저장된 대화를 열어 이어서 요청합니다.
- 흑곰 CLI: `serve --stdio`에 질문·대화 목록·대화 열기 메시지 추가(프로토콜 버전 1 유지), 응답 결과 직후 보낸 요청이 "응답 중"으로 거부될 수 있던 문제 수정.
- 확장과 CLI는 같은 버전(0.7.0)으로 설치하세요. 0.6.0 CLI와 함께 쓰면 새 기능은 꺼진 채로 동작합니다.

## [0.6.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.6.0) - 2026-11-04

- **모델의 선택지 질문(ask_user)**: 작업 중 흑곰이 진행 방향을 물으면 선택지가 뜹니다. ↑↓·Enter, 번호 키, 클릭으로 고르거나 "직접 입력…"으로 답을 씁니다. Esc는 답하지 않기. 기본으로 켜져 있고, 관리자는 정책 `"tools": { "askUser": false }`로 끌 수 있습니다.
- **VS Code 확장(미리보기)**: Blackbear-vscode-0.6.0.vsix. PC에 설치된 흑곰을 그대로 씁니다(정책·격리·승인 동일). 대화 창, 승인 카드, 모드 바꾸기, "격리 없음" 표시. 흑곰 CLI와 같은 버전으로 설치하세요.
- **편집기 연동**: `blackbear serve --stdio` (JSON-RPC, docs/EDITOR_PROTOCOL.md). 내부적으로 엔진을 별도 패키지로 분리했고 기존 기능의 동작은 같습니다.

## [0.5.1](https://github.com/kisubkim/BlackBear/releases/tag/v0.5.1) - 2026-11-02

- 대화 기록에서 사용자가 입력한 줄을 화면 폭 전체 어두운 회색 띠로 표시해 답변과 쉽게 구분
- 사용자 표시를 더 굵은 `❯`로 변경(대화 기록, 위에 고정되는 질문, 입력창). 목록·승인의 선택 표시는 그대로

## [0.5.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.5.0) - 2026-10-31

- **정책 서버에서 서명된 정책 받기 (ADR 0016)**: `policy-signing.json`에 `remote.url`을 넣으면
  - 흑곰 시작 시(확인 간격이 지났을 때) 최대 3초 기다려 정책을 받고, 넘거나 실패하면 가진 사본으로 시작
  - 서명·만료·롤백 검사를 통과한 것만 저장, 정책 폴더의 파일과 비교해 높은 버전 사용("정책 서버 사본" 표시)
  - `blackbear policy pull`로 지금 받기, doctor는 항상 받아 보고 결과 표시
  - 리디렉션 거부, 1MB 제한, 감사 로그에는 버전·결과만(주소 없음)
  - 서버는 정적 파일 하나(`blackbear policy sign` 결과)면 됨. 설정 방법은 docs/ADMIN_GUIDE.md 6.3절
- **PowerShell 7 확인**: zip판 pwsh는 `sandbox.readable`에 넣으면 AppContainer 격리 안에서 동작. Microsoft Store·winget 기본(MSIX)판은 사용 불가(관리자 매뉴얼 3.4절)

## [0.4.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.4.0) - 2026-10-31

- **업데이트 확인·설치 (ADR 0015)**: 관리자 정책 `updates`(기본 꺼짐)가 내부 미러를 지정하면
  - 흑곰 시작 시 새 버전을 백그라운드로 확인해 알림
  - `blackbear update check`(확인만), `blackbear update`(받아서 서명·체크섬 확인 후 설치, 실패하면 이전 버전 유지)
  - `auto` 모드: 흑곰을 끝낼 때 자동 설치(서명 키 필수)
  - 서명된 릴리스 목록: `blackbear release sign <미러 폴더> <개인키> <키 ID> <만료일>` → release.json (미러 서버가 뚫려도 바뀐 파일은 설치하지 않음)
  - 사용자 설치만 스스로 업데이트, MSI 설치는 관리자 배포로 안내
  - doctor·/status·policy show 표시, 감사 로그에는 버전·결과만
- 설정 방법은 docs/ADMIN_GUIDE.md 7.2절

## [0.3.1](https://github.com/kisubkim/BlackBear/releases/tag/v0.3.1) - 2026-10-31

- **표 줄바꿈**: 답변의 넓은 표에서 긴 셀을 …로 자르지 않고 열 안에서 여러 줄로 표시, 셀 안 <br>도 줄바꿈
- **격리된 PowerShell**: AppContainer 실행 위치에서 Windows PowerShell 사용 가능(실행 동안 작업 폴더에 임시 드라이브 문자, 격리 범위는 그대로)
- **내부 미러 한 줄 설치**: `npm run mirror -- <주소>`로 미러 폴더를 만들어 내부 웹 서버에 올리면 `irm <주소>/get.ps1 | iex` 한 줄로 설치(환경 변수 불필요)
- **관리자 매뉴얼**: docs/ADMIN_GUIDE.md (정책 항목 전체, 구성 예, 서명, 네트워크로 정책·흑곰 업데이트)
- 가끔 실패하던 테스트 수정

## [0.3.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.3.0) - 2026-10-29

- **기업 정책 (Phase 7)**: 정책 파일 위치 권한 검사, Ed25519 서명 정책과 되돌리기 방지, 감사 로그 해시 체인(`blackbear audit verify`), OTLP 감사 로그 내보내기
- **배포 (Phase 8)**: MSI 설치 파일, 한 줄 설치 스크립트(install/get.ps1, get.sh), install-policy, SBOM, SHA256SUMS
- **메모리 누수 수정**: React production 모드, Ink 글자 측정 캐시 상한, 보낸 이미지 해제
- **추론 수준 /effort**: 모델별 단계(DeepSeek V4.1·gemma4 등), 연결별 편집 화면
- **/markdown on|off** (예전 /raw), **/server remove** 선택 목록
- **Mermaid 그림**: 답변 안 글자 그림, /diagram 으로 브라우저에서 보기(네트워크 차단)
- **글자 복사**: 대화 영역 마우스 드래그 → 놓으면 복사, 선택 중 Ctrl+C, /copy [번호|code]

## [0.2.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.2.0) - 2026-10-27

- **모드 통합**: Plan · 수동 · 편집 자동 · 자동 (Shift+Tab), 관리자 정책 v3 (예전 형식은 자동 변환)
- **명령 실행** (run_command): 관리자가 허용할 때만, WSL·AppContainer 격리, 격리 없음은 항상 표시
- **프로젝트 파일**: /init(하위 폴더까지 조사해 BLACKBEAR.md 작성), /save(작업 상태·세션 기록)
- **웹 검색**: /search on, SearXNG 외에 Brave·Google API와 실패 시 다음 서비스로 넘김, 검색 결과·사용자 주소만 열기
- **대화 압축**: /compact (최근 요청 2개 유지, 전후 사용량 표시), context 80%·90% 안내
- **세션**: /resume 작은 목록, Ctrl+R 전체 세션 목록(찾기·클릭)
- **Alt+V 첨부**: 캡처 이미지, 탐색기 파일(작업 폴더 밖 포함), 민감·바이너리·크기 검사, 비밀값 가림
- **관측성**: /status 성능 행, 로그 회전·보존, 관리자 정책으로만 켜는 OTLP 내보내기, doctor 확장
- **사용 설명서**: 압축 안 docs/USER_GUIDE.md (화면 예시 포함)

## [0.1.1](https://github.com/kisubkim/BlackBear/releases/tag/v0.1.1) - 2026-10-25

- **Git 커밋** (`git_commit`): 승인 후 로컬 커밋(Git 훅 미실행, push 없음). 관리자 정책 `tools.allowed`에 넣고 `tools.approval.commit`(기본 ask)으로 제어

## [0.1.0](https://github.com/kisubkim/BlackBear/releases/tag/v0.1.0-phase4) - 2026-10-24

- 첫 배포(Windows x64 zip, Linux x64 tar.gz, Node.js 런타임 포함)
- 쓰기 도구와 diff 승인, 역할 모드(Ask·Plan·Architect·Code), 진행 방식(수동·편집 자동), `/server` 서버 등록, context 사용량 표시
