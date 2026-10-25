# ADR 0006: Phase 5 명령 실행 도구와 OS 집행 어댑터

- 상태: 제안(Proposed) - 결정 대기
- 날짜: 2026-10-25
- 결정자: 권리자(Kisub Kim)
- 관련: [ROADMAP](../ROADMAP.md) Phase 5, [SECURITY_ARCHITECTURE](../SECURITY_ARCHITECTURE.md) §3(집행 수준)·§6(네트워크), AGENTS.md(셸 도구 조건), [ADR 0005](0005-phase4-write-tools.md) §8(진행 방식)

## 맥락

지금까지 Blackbear는 프로세스를 하나도 띄우지 않습니다. 셸 명령(테스트 실행, 빌드, 린트)을 모델이 실행하게 하면 처음으로 **자식 프로세스**가 생기고, 자식 프로세스는 Blackbear의 앱 내부 검사(L1)를 상속하지 않습니다. 그래서 AGENTS.md는 "L2 어댑터 + 승인"이 갖춰지기 전에는 셸 도구를 넣지 않도록 정해 두었습니다.

완료 기준(ROADMAP): 샌드박스 안에서 허용 목록 밖 TCP 연결 실패, 허용 대상 성공, 어댑터를 쓸 수 없으면 셸 도구 비활성 - 각각 자동 테스트.

현재 조사 결과(2026-10-25, 개발 PC)

- WSL Ubuntu 24.04: bubblewrap 미설치(apt 후보 0.9.0). WSL 커널에는 Ubuntu 데스크톱의 비특권 user namespace 제한(`kernel.apparmor_restrict_unprivileged_userns`)이 없음 → 설치만 하면 비특권 실행 가능성이 높음(PoC 필요).
- Windows 네이티브: AppContainer는 네이티브 도우미 실행 파일이 필요하고 개발 도구(npm, dotnet 등)가 정상 동작하지 않는 경우가 많다고 알려져 있음(SECURITY_ARCHITECTURE §6).

## 결정할 항목

| 항목 | 질문                               | 제안                                                                                                                         |
| ---- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A    | Windows에서 명령을 어디서 실행하나 | **WSL 경유**(작업 폴더를 WSL 경로로 열고 bwrap 안에서 실행). AppContainer는 5b에서 PoC 후 결정                               |
| B    | 자식 프로세스 네트워크             | **5a는 전부 차단**(`--unshare-net`, 루프백만). 허용 목록 프록시(예: 사내 npm 레지스트리)는 5b                                |
| C    | 승인 단위                          | **명령마다 승인**, 세션 승인 없음, 어떤 진행 방식에서도 자동 실행 없음(ADR 0005 §8 규칙 1 유지)                              |
| D    | 어느 모드에서 쓰나                 | **Debug 모드만**(현 설계 `MODE_TOOL_CATEGORIES`). Code 모드에도 열지는 운영 후 재검토                                        |
| E    | 파일 시스템 범위                   | 작업 폴더만 쓰기, 시스템 폴더 읽기 전용, 홈 폴더 숨김(빈 tmpfs), `.git`은 읽기 전용, 작업 폴더 안 민감 파일은 빈 파일로 가림 |
| F    | bubblewrap 설치                    | 시스템 패키지(`apt install bubblewrap`)를 **호출만** 함, 번들 배포 안 함(LGPL-2.0+). 없으면 셸 도구 비활성 + doctor 안내     |

## 1. EnforcementAdapter

```ts
interface EnforcementAdapter {
  readonly id: 'linux-bwrap' | 'wsl-bwrap' | 'none';
  readonly level: 'L0' | 'L2';
  /** 실제로 격리가 동작하는지 시험 실행으로 확인(시작 시 1회, 결과 캐시). */
  probe(): Promise<{ ok: true; detail: string } | { ok: false; reason: string }>;
  run(command: ExecRequest, signal: AbortSignal): Promise<ExecResult>;
}
```

- `probe`는 설치 여부만 보지 않고 **격리 안에서 바깥 TCP 연결이 실패하는지**를 실제로 시험합니다. 실패하면 L0으로 보고 셸 도구를 제공하지 않습니다.
- `doctor`·`policy show`·`/status`에 어댑터 이름과 수준(L2/L0)을 표시합니다.

## 2. `run_command` 도구

| 항목      | 내용                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------- |
| 인자      | `command`(문자열, 셸 한 줄), `timeoutSeconds`(기본 120, 최대 600)                                        |
| 범주·능력 | `execute`, `shell.exec` - 지금의 내장 잠금(`shell.exec` 항상 거부)을 "L2 어댑터 동작 시만 허용"으로 바꿈 |
| 실행      | `bash -lc <command>`를 bwrap 안에서, 작업 폴더를 현재 폴더로                                             |
| 출력      | 표준 출력·오류 합쳐 64KB까지(앞뒤 보존), 종료 코드, 걸린 시간. 비밀값 가리기 적용                        |
| 종료      | 시간 초과·Esc 취소 시 프로세스 그룹 전체 종료                                                            |

## 3. 승인 화면

- 명령 원문(제어 문자 표시), 작업 폴더, 격리 수준(`L2 · WSL bwrap · 네트워크 차단`), 시간 제한.
- 선택지는 `1` 실행 · `3` 거부만(세션 승인 없음).
- 감사: `exec.requested`/`exec.finished`(종료 코드, 걸린 시간, 출력 크기, 어댑터 ID). 명령 원문·출력은 기록하지 않음(명령의 SHA-256 앞 12자만).

## 4. 정책

```jsonc
{
  "tools": {
    "allowed": ["run_command"],
    "approval": { "execute": "ask" }, // allow로 열어도 자동 실행은 없음(§8 규칙 1)
  },
  "network": { "tools": { "mode": "deny-all" } }, // 5b에서 "allowlist" 추가
  "execution": { "shell": "sandboxed" }, // 현재 "disabled" 고정 → 관리자가 열 때만, 어댑터 L2 필수
}
```

- 기본값은 지금과 같이 **셸 비활성**입니다. 관리자가 `execution.shell: "sandboxed"`로 열고, 그 PC에서 어댑터가 L2로 확인될 때만 도구가 제공됩니다.

## 5. Windows(WSL 경유) 세부

- 작업 폴더 `D:\work\x` → `/mnt/d/work/x`로 바꿔 `wsl.exe -d <배포판> -- bwrap ...` 실행. 배포판은 정책·설정으로 지정(기본: WSL 기본 배포판).
- `/mnt/c` 등 다른 드라이브는 bwrap 안에서 보이지 않게 함(작업 폴더만 바인드).
- WSL interop(리눅스 안에서 `cmd.exe`·`powershell.exe` 실행)으로 격리를 벗어날 수 있으므로, bwrap 안에서는 `/init`·interop 소켓을 바인드하지 않고 `WSL_INTEROP` 등 환경 변수를 지움. **이 경로가 실제로 막히는지 테스트로 확인**(완료 기준에 추가).
- 한계: Windows 전용 도구(`npm.cmd`, `dotnet.exe`, PowerShell 스크립트)는 실행할 수 없음. WSL 안에 Node·Python 등이 있어야 함.

## 6. 테스트 계획 (완료 기준)

| 기준                        | 테스트                                                                      |
| --------------------------- | --------------------------------------------------------------------------- |
| 바깥 연결 차단              | 샌드박스 안에서 `curl`/`node -e net.connect`로 외부·호스트 IP 연결 → 실패   |
| 어댑터 없으면 비활성        | bwrap 없음·probe 실패 시 `run_command` 미제공, 호출해도 거부, doctor에 이유 |
| 작업 폴더 밖 쓰기·민감 파일 | 홈·`/mnt/c` 쓰기 실패, 작업 폴더 `.env` 읽으면 빈 내용, `.git` 쓰기 실패    |
| WSL interop 차단            | 샌드박스 안에서 `cmd.exe /c echo` 실패                                      |
| 승인                        | 모든 진행 방식에서 매번 승인, 비대화형 거부, 취소 시 프로세스 종료          |
| 감사·로그                   | 명령·출력 원문이 로그에 없음                                                |

## 구현 순서(제안)

1. (결정 후) WSL에 bubblewrap 설치, PoC: 네트워크 차단·interop 차단·파일 범위 확인 → 결과를 이 ADR에 기록
2. 어댑터(`wsl-bwrap`, `linux-bwrap`, `none`)와 probe, doctor 표시
3. 정책 `execution.shell: "sandboxed"`, 내장 잠금 조건 변경, `run_command`
4. 승인 화면·감사, TUI 출력 표시
5. 테스트(위 표) → 문서
6. (5b) 허용 목록 프록시, AppContainer PoC
