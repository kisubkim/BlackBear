# Blackbear 구현 로드맵

- 문서 상태: 초안 v0.1 (2026-10-23)
- 각 단계는 **독립적으로 테스트 가능한 완료 기준**을 가집니다. 기준을 모두 통과해야 다음 단계로 갑니다.
- 보안 통제는 해당 기능과 같은 단계에서 들어갑니다(나중에 붙이지 않음).

| 단계 | 이름                       | 상태                                             |
| ---- | -------------------------- | ------------------------------------------------ |
| 0    | 기초 설계 문서             | 완료(이 문서)                                    |
| 1    | 최소 동작 CLI              | 프로토타입 있음(설계 이전 작성) → 1.5에서 정합화 |
| 1.5  | 정합화·컴플라이언스 기반   | 완료(2026-10-23, `phase-1.5` 브랜치)             |
| 2    | 대화 경험·세션             | 구현 완료(2026-10-23), 수동 점검표 일부 남음     |
| 3    | 읽기 도구·승인 엔진        | 구현 완료(2026-10-24, `phase-3` 브랜치)          |
| 4    | 쓰기 도구·diff 승인·모드   | 구현 완료(4: 2026-10-24, 4b: 2026-10-25)         |
| 5    | 실행 도구·OS 집행 어댑터   | 구현 완료(5a·5b, 2026-10-25)                     |
| 6    | 관측성(OpenTelemetry)·진단 | 예정                                             |
| 7    | 기업 정책                  | 예정                                             |
| 8    | 패키징·배포                | 1차(포터블 zip·tar.gz) 완료, 설치 프로그램 예정  |

## Phase 1 - 최소 동작 CLI (프로토타입 존재)

범위: CLI 명령, Ink TUI(한 줄 입력), 에이전트 루프, OpenAI 호환·Mock 프로바이더, 정책 v1, 로그·감사.
완료 기준(현재 충족): `npm run validate` 통과, 허용 목록 밖 엔드포인트 요청 0건 테스트, Mock 대화, TUI 시작.
미충족: 실제 vLLM 서버 검증.

## Phase 1.5 - 정합화·컴플라이언스 기반

- 소스 파일 저작권 헤더, `COPYRIGHT`, 라이선스 검사 스크립트(`npm sbom` + 허용 목록), `THIRD_PARTY_NOTICES` 생성
- ESLint로 의존 방향 강제(`core` → `ink/react/tui/cli` 금지)
- 패키지 재배치 계획 확정(`security` → `policy`, `telemetry` 분리)
- Git 저장소 초기화(사람이 원격 저장소·권한 결정)
- 최소 Node 버전 확정: 22.13 (Node 20 지원 종료, `node:sqlite` 플래그 없는 최소 버전)

완료 기준: 라이선스 검사가 금지 라이선스 주입 시 실패하는 테스트, 의존 방향 위반 시 린트 실패.

결과(2026-10-23)

- 헤더: ESLint `blackbear/copyright-header` 규칙(자동 수정), 소스·테스트·설정 파일 전체 적용
- 라이선스: `tools/compliance` + `license-policy.json`, `npm run license:check`(validate에 포함), `npm run notices`, `npm run sbom`
- 의존 방향: `eslint.config.js`의 `BOUNDARIES` 표
- 재배치 계획: [ARCHITECTURE §10.1](ARCHITECTURE.md#101-패키지-재배치-계획-phase-15에서-확정-phase-2-시작-시-실행)
- 완료 기준 테스트: `tools/compliance/test/license-check.test.ts`(GPL 주입 시 종료 코드 1), `tools/compliance/test/lint-rules.test.ts`(의존 방향 위반 시 `no-restricted-imports`)
- Git: `main`에 기준 커밋, 작업은 `phase-1.5` 브랜치. 원격 저장소는 미설정

## Phase 2 - 대화 경험·세션

- 자체 여러 줄 입력 편집기(줄바꿈 키, 기록, bracketed paste, 한글 폭 처리)
- 슬래시 명령 프레임워크, `/model`(정책 허용 모델만), `/mode`(Ask만 활성)
- `SessionStore`(SQLite) - 저장·목록·복원·보존 기간·삭제
- `ContextManager` 토큰 예산(vLLM `/tokenize` 또는 근사)
- 정책 스키마 v2 로더(v1 호환 변환), 모델 보안 프로필

완료 기준: 편집기 키 시퀀스 단위 테스트(Windows/xterm 시퀀스 둘 다), 세션 저장→재시작→복원 통합 테스트, v1→v2 변환이 항상 더 좁거나 같음을 속성 테스트, Windows Terminal·Linux 수동 점검표 통과.

결과(2026-10-23, `phase-2` 브랜치)

| 완료 기준                            | 상태       | 근거                                                                                                                      |
| ------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| 키 시퀀스 단위 테스트(Windows/xterm) | 충족       | `packages/tui/test/keys.test.ts`                                                                                          |
| 세션 저장→재시작→복원 통합 테스트    | 충족       | `packages/cli/test/main.test.ts`(가짜 vLLM으로 두 번째 실행의 요청에 첫 대화 포함 확인), ConPTY 실제 프로세스 재시작 확인 |
| v1→v2 변환 속성 테스트               | 충족       | `packages/policy/test/v1-conversion.property.test.ts`(결함 주입 시 실패 확인)                                             |
| Windows Terminal·Linux 수동 점검표   | **미완료** | [MANUAL_TEST_CHECKLIST](MANUAL_TEST_CHECKLIST.md). Windows ConPTY 자동 구동만 수행, 사람의 IME·크기 변경·Linux 점검 필요  |

범위 변경

- `/tokenize` 대신 근사 + `usage.prompt_tokens` 보정을 채택(이유: ARCHITECTURE §5).
- 오래된 교환 요약 압축은 Phase 3 이후로 미룸.
- 정책 v2에는 집행되는 항목만 포함(민감 파일·승인·MCP·텔레메트리 항목은 각 단계에서 추가).

## Phase 3 - 읽기 도구·승인 엔진

- 도구: 파일 읽기·목록·glob·텍스트 검색, Git status/diff/log(읽기)
- 민감 파일 차단 목록, 도구 결과 비밀값 검사
- 승인 엔진(allow/deny/ask), `ApprovalPort`(TUI·비대화형·테스트)
- 도구 실행 상세 접기/펼치기

완료 기준: 차단 목록 경로(심볼릭 링크·대소문자 우회 포함) 접근 거부 테스트, 비대화형에서 `ask` → 거부 테스트, 프롬프트 인젝션 시나리오(저장소 파일 속 지시문) 회귀 테스트.

결과(2026-10-24, `phase-3` 브랜치)

| 완료 기준                                    | 상태 | 근거                                                                                                                                                                                      |
| -------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 차단 목록 경로 접근 거부(링크·대소문자 우회) | 충족 | `packages/tools/test/fs-tools.test.ts`: `.ENV`, `src/../.env`, 역슬래시, 절대 경로, 파일 심볼릭 링크, 디렉터리 정션, Windows 8.3 짧은 이름, 대체 데이터 스트림. 목록·glob·검색에서도 제외 |
| 비대화형에서 `ask` → 거부                    | 충족 | `packages/policy/test/files-approval.test.ts`, `packages/core/test/agent-tools.test.ts`(기본 포트 = 비대화형)                                                                             |
| 프롬프트 인젝션 회귀                         | 충족 | `packages/core/test/agent-tools.test.ts`: README 속 지시문을 따르는 모델이 `.env` 읽기·검색·glob을 시도해도 비밀값이 모델 요청에 0회                                                      |

범위 결정

- Git 조회는 git 실행 파일 대신 순수 JS(isomorphic-git)로 구현([ADR 0004](ADR/0004-git-read-without-subprocess.md)). 악성 저장소 설정이 명령을 실행하지 않음을 회귀 테스트로 확인.
- 승인 범위는 "이번만" / "이 세션 동안 이 도구"(인자 패턴별 승인은 쓰기 도구가 생기는 Phase 4에서 검토). 승인 기록은 감사 로그에만 남기고 세션 DB 테이블은 만들지 않음.
- 읽기 범주 기본 규칙은 `allow`(관리자 도구 허용 목록이 이미 명시적 허가). 관리자는 `ask`·`deny`로, 사용자는 더 엄격하게만 바꿀 수 있음.
- 오래된 교환 요약 압축은 계속 미룸(Phase 4 이후).

## Phase 4 - 쓰기 도구·diff 승인·모드

설계: [ADR 0005](ADR/0005-phase4-write-tools.md)

- 파일 생성·편집(`create_file`, 찾아 바꾸기 `edit_file`), diff 미리보기 승인, 백업과 `/undo`·`/changes`
- 역할 모드 Plan / Architect / Code(Architect도 모든 경로 쓰기 가능, 역할 지시만 다름)
- 진행 방식 축: 수동 / 편집 자동 / 자동. 관리자 `tools.approvalModes`·`tools.approval.write`, 프로필 `maxApprovalMode`가 상한
- (2026-10-25, [ADR 0007](ADR/0007-unified-modes.md)) 위 두 축을 모드 하나(Plan · 수동 · 편집 자동 · 자동)로 통합. `/approval` 제거. 관리자 정책 schemaVersion 3에서 모드 설정을 `modes { allowed, approval }`로 모음(기본 전부·`allow`), 예전 파일은 같은 의미로 변환, `blackbear policy check`
- Phase 4b: `git_commit`(isomorphic-git, 훅 실행 없음, 승인 필요). push는 제공하지 않음

완료 기준: 승인 없이 파일 변경 0건 테스트, 동시 편집 충돌 감지(파일 해시 비교), 모드별 도구 상한 테스트.

| 기준               | 상태 | 테스트                                                                                                                                      |
| ------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 승인 없이 변경 0건 | 충족 | `packages/core/test/agent-write.test.ts`(비대화형·거부·승인 대기 중 취소: 내용·mtime·백업 불변)                                             |
| 충돌 감지          | 충족 | `packages/tools/test/write-tools.test.ts`(승인 대기 중 수정 → 쓰지 않음, 마지막 읽기 이후 수정 → 거부, `/undo` 대상을 사람이 고쳤으면 거부) |
| 모드별 도구 상한   | 충족 | `agent-write.test.ts`(Ask·Plan에서 쓰기 도구 미제공·호출 거부, 프로필 상한), `policy.test.ts`                                               |
| 진행 방식          | 충족 | `agent-write.test.ts`, `files-approval.test.ts`(관리자 `ask`·`approvalModes`·프로필 상한, auto-edit 자동 적용, 자동에서도 민감 파일 거부)   |
| 보안 회귀          | 충족 | `write-tools.test.ts`(민감 파일·`.git`·`node_modules`·밖 경로·링크), `tui.test.tsx`(승인 화면의 실제 diff, 제어 문자 표시)                  |

4b(2026-10-25): `git_commit` 구현. 범주 `commit`(관리자 `tools.approval.commit`, 기본 `ask`, 진행 방식 자동에서만 자동 가능), 승인 화면에 메시지·파일·작성자, 다른 스테이징 파일이 있으면 거부, 승인 뒤 변경 감지, 감사 `git.committed`. 테스트: `packages/tools/test/git-commit.test.ts`, `agent-write.test.ts`.

남은 일: 실제 vLLM에서 쓰기·커밋 수동 점검(점검표 37~45).

## Phase 5 - 실행 도구·OS 집행 어댑터

- `EnforcementAdapter` 인터페이스, `doctor` 표시
- Linux/WSL: `bwrap --unshare-net` + 허용 목록 프록시, WSL interop 차단 확인
- Windows: **결정 필요** - AppContainer 도우미 PoC vs WSL 경유 실행. PoC 결과로 ADR 작성
- 셸 도구: 어댑터 L2 이상일 때만 활성, 명령별 승인, Debug 모드

완료 기준: 플랫폼별 CI에서 샌드박스 내부 → 허용 목록 밖 TCP 연결 실패, 허용 대상 성공, 어댑터 불가 시 셸 도구 비활성 테스트.

## Phase 5c - 웹 검색 (2026-10-26, [ADR 0009](ADR/0009-web-search.md))

- `web_search`(SearXNG, 관리자 지정 엔진), `web_fetch`(검색 결과·사용자 메시지의 주소만, 사내망 주소 거부), `/search on|off`, 상태줄 🌐

## Phase 5d - 대화 압축 (2026-10-26, [ADR 0010](ADR/0010-compact.md))

- `/compact`(최근 요청 2개 보존, 요약, 새 세션으로 이어 저장), context 80%·90% 안내

## Phase 6 - 관측성·진단

- `@opentelemetry/api` 계측, SDK·OTLP 익스포터(관리자 정책으로만 활성)
- 속성 허용 목록, 로그 보존 기간·회전, 성능 지표(TTFT, 토큰/초, 도구 시간)
- `doctor` 확장: 어댑터·세션 DB·수집기 연결

완료 기준: 표식 문자열 누출 테스트(로그·span·metric 전체), 수집기 미허용 시 전송 0건.

구현(2026-10-26, [ADR 0011](ADR/0011-observability.md)): OpenTelemetry SDK 대신 OTLP/HTTP JSON 자체 구현, 속성 허용 목록, 지표 8종·span 2종, `/status` 성능 행, 로그 일별·크기 회전과 보존 삭제, `doctor`(세션 DB·로그·수집기·검색 서버). 완료 기준 두 가지는 `packages/core/test/telemetry.test.ts`, `packages/cli/test/telemetry.test.ts`로 확인.

## Phase 7 - 기업 정책

- 정책 파일 위치 ACL 검사(Windows/Linux), 비관리형 표시
- 서명된 정책(Ed25519/JWS, 공개 키 고정, 만료·롤백 방지)
- MCP 허용 목록, 감사 로그 해시 체인·수집기 전송
- 원격 정책 서버는 설계·인터페이스(`PolicySource`)까지만

완료 기준: 서명 불일치·만료·롤백 시 기본 거부 테스트, 쓰기 가능한 정책 위치 감지 테스트.

구현(2026-10-27, [ADR 0012](ADR/0012-enterprise-policy.md)): 정책 위치 권한 검사(Windows ACL·POSIX), 서명된 정책(Ed25519 JWS, `policy keygen`·`sign`, 만료·롤백 거부), 감사 로그 해시 체인(`audit verify`)과 OTLP logs 전송, 원격 정책 서버 인터페이스(`RemotePolicySource`). MCP 허용 목록은 MCP 기능과 함께(미구현 기능의 설정을 미리 두지 않음).

## Phase 8 - 패키징·배포

- 설치 산출물(Windows: 설치 프로그램 + 정책 폴더 ACL, Linux: 패키지/tarball). Node 단일 실행 파일(SEA) 검토
- `bb` 단축 실행 파일: 설치 시 PATH 전체에서 `bb` 존재 여부 검사 → 있으면 등록하지 않고 안내만, 덮어쓰기는 명시 동의 시에만(알려진 충돌 예: babashka의 `bb`)
- 서명된 바이너리, SBOM·고지 파일 동봉

완료 기준: 깨끗한 VM(Windows 11, Ubuntu, WSL)에서 설치→`doctor`→대화→제거 시나리오 통과, `bb` 충돌 시 미등록 테스트.

구현(2026-10-27, [ADR 0013](ADR/0013-packaging.md)): 정책 배포 스크립트(`install-policy.cmd`·`.sh`, 관리자만 쓰기), 압축에 CycloneDX SBOM·설명서, 릴리스 `SHA256SUMS.txt`, `install.ps1 -NoPath`, 설치 시나리오 자동 테스트(`npm run test:install`: Windows 임시 프로필·WSL, `bb` 충돌 미등록 포함). 남은 것: 깨끗한 VM 확인, 관리자 권한 정책 배포 확인, 코드 서명(인증서 필요), SEA(보류).

추가(2026-10-27, [ADR 0014](ADR/0014-msi-and-one-line-install.md)): MSI(WiX 5.0.2, 사용자 정의 동작 없음, PC 전체 설치, `POLICYDIR`로 관리형 정책 폴더), 한 줄 설치(`install/get.ps1`·`get.sh`, 체크섬 확인, 사내 미러).

1차 구현(2026-10-24, Phase 7 전 사내 시험용):

- `npm run package`: esbuild 단일 번들 + Node.js 공식 런타임(체크섬 검증) + 실행·설치·제거 스크립트 → Windows x64 zip, Linux x64 tar.gz. 사용자 단위 설치(관리자 권한 없음), `bb` 충돌 시 미등록.
- 확인: 개발 PC(Windows 11)에서 압축 풀기→설치→`doctor`→질문→제거(PATH 복원), WSL Ubuntu 24.04에서 같은 순서, 번들 TUI를 가상 터미널로 실행해 vLLM과 대화. 깨끗한 VM 검증과 `bb` 충돌 시나리오는 아직.
- Node SEA 단일 exe는 보류: Node 24의 SEA는 CommonJS만 받는데 Ink·yoga-layout이 최상위 await을 써서 묶이지 않음.
- 남은 것: 정책 폴더 ACL을 다루는 설치 프로그램(Phase 7과 함께), 코드 서명, macOS·ARM 패키지.

## 편집기 연동 (2026-11-03~04, [ADR 0017](ADR/0017-engine-and-editor-protocol.md)·[ADR 0018](ADR/0018-vscode-extension.md))

- 엔진 패키지 분리와 `blackbear serve --stdio`(JSON-RPC 프로토콜).
- VS Code 확장 골격: 대화 창, 승인 카드, 모드 바꾸기, "격리 없음" 표시. CLI와 같은 버전으로 같은 릴리스에 `.vsix`를 따로 올림.
- 추가(2026-11-04): 답변 Markdown 표시, 편집기 diff 열기, 모델의 선택지 질문, 이전 대화 열기.
- 남은 것: 원격(SSH·WSL) 환경 확인, 사내 PC에서 사람이 직접 하는 점검.
