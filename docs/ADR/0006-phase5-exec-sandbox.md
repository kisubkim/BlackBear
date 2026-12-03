# ADR 0006: Phase 5 명령 실행 도구와 OS 집행 어댑터

- 상태: 채택(Accepted)
- 일부 대체: 역할 모드·진행 방식은 [ADR 0007](0007-unified-modes.md)의 모드 하나로 통합(2026-10-25)
- 날짜: 2026-10-25
- 결정자: 권리자(Kisub Kim)
- 관련: [ROADMAP](../ROADMAP.md) Phase 5, [SECURITY_ARCHITECTURE](../SECURITY_ARCHITECTURE.md) §3(집행 수준)·§6(네트워크), AGENTS.md(셸 도구 조건), [ADR 0005](0005-phase4-write-tools.md) §8(진행 방식)

## 맥락

지금까지 Blackbear는 프로세스를 하나도 띄우지 않습니다. 셸 명령(테스트 실행, 빌드, 린트)을 모델이 실행하게 하면 처음으로 **자식 프로세스**가 생기고, 자식 프로세스는 Blackbear의 앱 내부 검사(L1)를 상속하지 않습니다. 그래서 AGENTS.md는 "L2 어댑터 + 승인"이 갖춰지기 전에는 셸 도구를 넣지 않도록 정해 두었습니다.

완료 기준(ROADMAP): 샌드박스 안에서 허용 목록 밖 TCP 연결 실패, 허용 대상 성공, 어댑터를 쓸 수 없으면 셸 도구 비활성 - 각각 자동 테스트.

현재 조사 결과(2026-10-25, 개발 PC)

- WSL Ubuntu 24.04: bubblewrap 미설치(apt 후보 0.9.0). WSL 커널에는 Ubuntu 데스크톱의 비특권 user namespace 제한(`kernel.apparmor_restrict_unprivileged_userns`)이 없음 → 설치만 하면 비특권 실행 가능성이 높음(PoC 필요).
- Windows 네이티브: AppContainer는 네이티브 도우미 실행 파일이 필요하고 개발 도구(npm, dotnet 등)가 정상 동작하지 않는 경우가 많다고 알려져 있음(SECURITY_ARCHITECTURE §6).

## 결정 (2026-10-25, 권리자 채택)

| 항목 | 결정                                                                                                                                                                                                                                                                                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A    | 실행 위치는 **옵션**: `wsl`(WSL 안 bubblewrap 격리, L2) / `appcontainer`(Windows AppContainer, L2, 5b에서 PoC 후 제공) / `none`(Windows에서 그대로, **L0 격리 없음**). `none`은 관리자 정책이 명시적으로 허용할 때만 고를 수 있고, 상태줄·승인 화면·`/status`에 항상 "격리 없음"을 표시. Linux에서는 `linux`(bubblewrap) / `none` |
| B    | 자식 프로세스 네트워크: 격리 안의 자기 자신(127.0.0.1)과 **지정한 네트워크만 허용**, 나머지 차단. 지정 네트워크는 Blackbear가 띄우는 허용 목록 프록시(HTTP CONNECT)로 통과시키고, 일반 TCP와 호스트의 127.0.0.1 포트는 지정 포트 전달로 엶. `none`에서는 걸러낼 수 없음(관리자 방화벽 필요, 화면에 표시)                          |
| C    | 승인은 진행 방식을 따름: 수동·편집 자동은 명령마다 승인(세션 승인 없음), **자동은 승인 없이 실행** - 관리자 `tools.approval.execute: allow`일 때. 실행 위치가 `none`이어도 같음(권리자 결정: 격리 없음에서도 자동 실행 허용)                                                                                                      |
| D    | **Debug 모드를 없애고 Code 모드에 명령 실행을 추가**. Code·Architect의 차이는 계속 역할 지시뿐이므로, 명령 실행은 Code에만 주고 Architect는 읽기·쓰기·커밋                                                                                                                                                                        |
| E    | 파일 범위(쓰기 허용 폴더, `.git` 쓰기, 홈 폴더 보이기, 민감 파일 가림)와 실행 위치·허용 네트워크를 **설정**으로, `/sandbox` 명령으로 보고 바꿈. 관리자 정책이 상한이고 사용자는 그 안에서만 조정(사용자 설정이 정책을 넓히지 못한다는 원칙 유지)                                                                                  |
| F    | 시스템 bubblewrap(`apt install bubblewrap`)을 호출만 함, 배포 파일에 넣지 않음(LGPL-2.0+). 없거나 시험 실행이 실패하면 해당 실행 위치를 쓸 수 없음 + doctor 안내                                                                                                                                                                  |

검토 의견 기록: 격리 없음(`none`) + 자동 조합은 모델의 실수나 프롬프트 인젝션으로 임의 명령이 사용자 권한으로 실행될 수 있어 위험하다는 의견을 냈고, 권리자가 위험을 알고 허용하기로 결정함. 대신 관리자 정책 두 곳(`execution.isolation`에 `none` 포함, `tools.approval.execute: allow`)을 모두 열어야만 가능.

## 1. EnforcementAdapter

```ts
interface EnforcementAdapter {
  readonly id: 'wsl' | 'linux' | 'appcontainer' | 'none';
  readonly level: 'L0' | 'L2';
  /** 실제로 격리가 동작하는지 시험 실행으로 확인(시작 시 1회, 결과 캐시). */
  probe(): Promise<{ ok: true; detail: string } | { ok: false; reason: string }>;
  run(command: ExecRequest, signal: AbortSignal): Promise<ExecResult>;
}
```

- `probe`는 설치 여부만 보지 않고 **격리 안에서 바깥 TCP 연결이 실패하는지**를 실제로 시험합니다. 실패하면 그 실행 위치는 쓸 수 없습니다(조용히 `none`으로 바꾸지 않음).
- `none`은 `probe`가 항상 성공하고 수준은 L0입니다. 관리자 `execution.isolation`에 `none`이 있을 때만 고를 수 있습니다.
- `doctor`·`policy show`·`/status`에 어댑터 이름과 수준(L2/L0)을 표시합니다.

## 2. `run_command` 도구

| 항목      | 내용                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 인자      | `command`(문자열, 셸 한 줄), `timeoutSeconds`(기본 120, 최대 600)                                                                                            |
| 범주·능력 | `execute`, `shell.exec` - 내장 잠금(`shell.exec` 항상 거부)을 "관리자가 `execution.shell: "enabled"`로 열고, 고른 실행 위치가 쓸 수 있을 때만 허용"으로 바꿈 |
| 모드      | Code만(Debug 모드는 없앰)                                                                                                                                    |
| 실행      | 격리: `bash -lc <command>`를 bwrap 안에서 / `none`: Windows `cmd.exe /d /s /c`(Linux는 `bash -lc`), 작업 폴더를 현재 폴더로                                  |
| 출력      | 표준 출력·오류 합쳐 64KB까지(앞뒤 보존), 종료 코드, 걸린 시간. 비밀값 가리기 적용                                                                            |
| 종료      | 시간 초과·Esc 취소 시 프로세스 그룹 전체 종료                                                                                                                |

## 3. 승인 화면

- 명령 원문(제어 문자 표시), 작업 폴더, 실행 위치와 수준(`L2 · WSL 격리 · 네트워크: 허용 목록` / `L0 · 격리 없음 · 네트워크 제한 없음`), 시간 제한.
- 선택지는 `1` 실행 · `3` 거부만(세션 승인 없음). 진행 방식이 자동이고 관리자 `execute: allow`면 묻지 않고 실행하며 대화 영역에 명령과 결과를 남김.
- 감사: `exec.requested`/`exec.finished`(종료 코드, 걸린 시간, 출력 크기, 어댑터 ID). 명령 원문·출력은 기록하지 않음(명령의 SHA-256 앞 12자만).

## 4. 정책

```jsonc
{
  "tools": {
    "allowed": ["run_command"],
    "approval": { "execute": "ask" }, // allow면 진행 방식 "자동"에서 승인 없이 실행
  },
  "network": {
    "tools": {
      "mode": "allowlist", // "deny-all"(기본) | "allowlist"
      "allow": [{ "host": "registry.corp.local", "ports": [443] }],
      "hostPorts": [5432], // 호스트 127.0.0.1의 이 포트만 격리 안으로 전달
    },
  },
  "execution": {
    "shell": "enabled", // "disabled"(기본) | "enabled"
    "isolation": ["wsl", "linux"], // 고를 수 있는 실행 위치. "none"을 넣어야만 격리 없는 실행 가능
    "sandbox": { "writable": ["."], "gitWritable": false, "showHome": false }, // 상한(사용자는 더 좁게만)
  },
}
```

- 기본값은 지금과 같이 **셸 비활성**입니다.
- 사용자 설정(`/sandbox`로 저장)의 `execution.isolation`(고른 실행 위치), `sandbox`(쓰기 폴더 등), `network.tools.allow`는 관리자 값의 부분집합만 유효합니다.

## 5. Windows(WSL 경유) 세부

- 작업 폴더 `D:\work\x` → `/mnt/d/work/x`로 바꿔 `wsl.exe -d <배포판> -- bwrap ...` 실행. 배포판은 정책·설정으로 지정(기본: WSL 기본 배포판).
- `/mnt/c` 등 다른 드라이브는 bwrap 안에서 보이지 않게 함(작업 폴더만 바인드).
- WSL interop(리눅스 안에서 `cmd.exe`·`powershell.exe` 실행)으로 격리를 벗어날 수 있으므로, bwrap 안에서는 `/init`·interop 소켓을 바인드하지 않고 `WSL_INTEROP` 등 환경 변수를 지움. **이 경로가 실제로 막히는지 테스트로 확인**(완료 기준에 추가).
- 한계: Windows 전용 도구(`npm.cmd`, `dotnet.exe`, PowerShell 스크립트)는 실행할 수 없음. WSL 안에 Node·Python 등이 있어야 함.

## 6. 테스트 계획 (완료 기준)

| 기준                            | 테스트                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 바깥 연결 차단·허용             | 격리 안에서 허용 목록 밖 호스트·호스트 IP 연결 실패, 허용 호스트(프록시 경유)·지정 호스트 포트 성공, 격리 안 127.0.0.1끼리 성공 |
| 실행 위치를 쓸 수 없으면 비활성 | bwrap 없음·probe 실패 시 그 위치 사용 불가(`none`으로 바뀌지 않음), doctor에 이유. 관리자가 `none`을 허용하지 않으면 선택 불가  |
| 작업 폴더 밖 쓰기·민감 파일     | 홈·`/mnt/c` 쓰기 실패, 작업 폴더 `.env` 읽으면 빈 내용, `.git` 쓰기 실패                                                        |
| WSL interop 차단                | 샌드박스 안에서 `cmd.exe /c echo` 실패                                                                                          |
| 승인                            | 수동·편집 자동은 매번 승인, 자동 + `execute: allow`는 승인 없음(`none` 포함), 비대화형 수동은 거부, 취소 시 프로세스 종료       |
| 모드                            | Code에서만 제공, Ask·Plan·Architect에서는 미제공·거부                                                                           |
| 감사·로그                       | 명령·출력 원문이 로그에 없음                                                                                                    |

## 구현 순서

1. WSL에 bubblewrap 설치, PoC: 네트워크 차단·interop 차단·파일 범위 확인 → 결과를 이 ADR에 기록
2. 모드 정리(Debug 제거, Code에 execute), 정책 스키마(`execution.shell/isolation/sandbox`, `network.tools`, `approval.execute`)
3. 어댑터(`wsl`, `linux`, `none`)와 probe, doctor 표시, `run_command`
4. 허용 목록 프록시·호스트 포트 전달
5. 승인 화면·감사·TUI(`/sandbox`, 상태줄 "격리 없음" 표시)
6. 테스트(위 표) → 문서
7. (5b) AppContainer PoC

## PoC 결과 (2026-10-25, 개발 PC WSL Ubuntu 24.04, bubblewrap 0.9.0)

비특권 사용자(`nobody`)로 `bwrap --unshare-user --unshare-pid --unshare-ipc --unshare-uts --unshare-net --clearenv`, `/usr`·`/etc` 읽기 전용, `/home`·`/tmp`는 빈 tmpfs, 작업 폴더(Windows 폴더, `/mnt/c/...`)만 쓰기, `.git` 읽기 전용, `.env`는 `/dev/null`로 가림. 14개 항목 모두 기대대로.

| 항목                                                   | 결과                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------ |
| 바깥 인터넷(1.1.1.1:443), DNS                          | 실패(Network is unreachable, 이름 해석 실패)                             |
| Windows 호스트(WSL 게이트웨이 IP:8000)                 | 실패                                                                     |
| 격리 안 127.0.0.1끼리                                  | 성공                                                                     |
| 작업 폴더 쓰기 / `/mnt` 다른 위치·`/usr`               | 성공 / 실패(보이지 않음·읽기 전용)                                       |
| 실제 홈 폴더                                           | 보이지 않음                                                              |
| `.git` 쓰기                                            | 실패(읽기 전용)                                                          |
| `.env` 내용                                            | 읽을 수 없음(가림)                                                       |
| interop: `/mnt/c/.../cmd.exe`, PATH의 `powershell.exe` | 실패(보이지 않음)                                                        |
| interop: 작업 폴더에 복사한 `cmd.exe` 실행             | 실패("required file not found": interop 해석기 `/init`이 격리 안에 없음) |

남은 확인: 허용 목록 프록시·호스트 포트 전달(구현 4단계), WSL 기본 사용자가 일반 사용자인 PC(이 PC는 root가 기본이라 `nobody`로 시험).

## 구현 기록 (2026-10-25, 5a 완료)

- 정책: `execution.shell/isolation/wslDistro/sandbox`, `network.tools`(`deny-all`|`allowlist`, `allow`, `hostPorts`), `tools.approval.execute`, 사용자 `execution`(좁히기만). Debug 모드 제거(옛 파일의 `debug`는 `code`로 읽음). 진행 방식 `auto`의 자동 범주에 `execute`.
- 실행: `packages/tools/src/exec/`(`runner.ts`, `bridge.ts`, `run-command.ts`). 프로세스 실행은 이 폴더에서만(린트 규칙). 명령은 임시 파일로 전달(따옴표가 Windows↔WSL 경계를 넘지 않음). 중계기는 python3 표준 라이브러리.
- 실기 확인(개발 PC): 차단 모드 네트워크·.git·.env·Windows 프로그램 차단, 허용 목록 `example.com` 200·`github.com` 거부·이 PC 포트 8000(vLLM) 통과, 격리 없음 한글 출력(CP949 해석). gemma4가 자동 모드에서 `python3 calc.py`·`uname -a`를 실행해 답함.
- 테스트로 잡은 결함: 큰 출력에서 중간을 버리면서 "생략" 표시가 빠짐 → 수정.
- 남은 것(5b): AppContainer PoC, WSL 기본 사용자가 일반 계정인 PC 확인.

## 구현 기록 5b (2026-10-25, Phase 5 완료)

- AppContainer(`appcontainer`, L2): 도우미는 C# 소스를 Windows PowerShell `Add-Type`(Windows 기본 .NET Framework 컴파일러)로 처음 한 번 컴파일해 임시 폴더에 캐시 - 배포물에 네이티브 실행 파일 없음. 프로필은 작업 폴더별(`Blackbear.<경로 해시>`)이라 다른 프로젝트 폴더에 닿지 않음. capability 없이 실행해 네트워크 없음(루프백 포함 → 허용 목록 중계 불가, 화면에 표시). 자식은 작업 개체(job)에 넣어 도우미가 끝나면 함께 종료.
- PoC에서 확인한 Windows 동작: **컨테이너 SID에 대한 거부(DENY) 항목은 적용되지 않음**(`.env` 읽힘, `.git` 써짐). 그래서 `.git`·민감 파일은 상속을 끊고 컨테이너 권한을 빼는 방식으로 바꿈(다른 항목은 복사되어 사용자 권한은 그대로). 고친 뒤 `.env`·`.git`·작업 폴더 밖 쓰기 모두 거부 확인(실기 자동 테스트).
- 도구: 작업 폴더 밖 도구는 ACL이 필요. 관리자 `execution.sandbox.readable`의 폴더에 읽기·실행을 부여(사용자 폴더의 Python 확인). `C:\Program Files` 아래(예: Node)는 관리자 권한으로 한 번 `ALL APPLICATION PACKAGES`(S-1-15-2-1) 읽기·실행 부여가 필요.
- 비특권 사용자 확인: WSL 기본 사용자가 root인 PC라 `runuser -u nobody`로 비특권 bubblewrap을 확인(PoC 14항목).

## 구현 기록: AppContainer 안 PowerShell (2026-10-31)

- 문제: AppContainer에서 `powershell.exe`는 시작되지만 현재 위치가 `C:\`로 바뀌어 `Get-ChildItem`·`Out-File`·`Set-Location`이 "액세스가 거부되었습니다"로 실패. Windows PowerShell은 경로를 확인할 때 위쪽 폴더를 차례로 읽는데, 컨테이너는 드라이브 루트와 사용자 폴더를 읽을 수 없음(.NET 직접 호출은 동작).
- 검토한 안:
  - 위쪽 폴더에 컨테이너 "목록 보기" 권한 부여: 드라이브 루트(`D:\`)는 관리자 권한이 필요하고, 위쪽 폴더의 다른 이름이 컨테이너에 보이며, 권한 변경이 하위 폴더 전체의 상속 재계산을 일으켜 매우 느림(node_modules가 있는 폴더에서 수십 분). 탈락.
  - **작업 폴더에 실행 동안만 드라이브 문자 부여(채택)**: 도우미가 `DefineDosDevice`로 비어 있는 문자(Z부터)를 작업 폴더에 붙이고, 그 루트를 현재 폴더로 명령을 실행한 뒤 지움. 루트 위에 폴더가 없어 PowerShell이 위치를 확인할 수 있음. 같은 폴더를 가리키므로 ACL·컨테이너 권한은 그대로(범위 확대 없음). 실행이 강제 종료되어 남은 같은 폴더의 문자는 다음 실행 때 지움.
- 영향: 실행 중 사용자 세션에 드라이브 문자가 보임. 출력 경로가 `Z:\...`로 보일 수 있음. `..`로 작업 폴더 위로 올라가지 않음.
- 테스트: `packages/tools/test/exec.test.ts` 실기 테스트에 PowerShell 쓰기·목록·`..`·`.env` 거부·실행 후 드라이브 문자 제거 확인 추가.
- 문자 고르기 변경(2026-11-20, 업무용 앱이 Z:를 쓰는 PC에서 실패): R:부터 D:쪽, 그다음 S:~Z: 순서로 고르고, 쓰고 있는 문자와 기억된 네트워크 드라이브(`HKCU/Network/<문자>`, `WNetGetConnection`, 연결이 끊긴 것 포함)는 건너뜀. `BLACKBEAR_APPCONTAINER_DRIVES`(예: `PQ`)로 쓸 문자를 정할 수 있음.
- PowerShell 7 확인(2026-10-31): zip판 pwsh 7.6.9를 `sandbox.readable`에 넣으면 위 드라이브 문자 방식으로 정상 동작(위치·쓰기·목록, `.env` 거부, 네트워크 차단). winget 기본 설치인 MSIX판은 패키지 폴더 접근 거부·별칭 미노출로 사용 불가.
