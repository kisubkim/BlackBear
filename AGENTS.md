# AGENTS.md

사람 개발자와 AI 코딩 에이전트(Claude Code 등)가 이 저장소에서 작업할 때 지키는 규칙입니다.

## 1. 작업 전에 읽을 것

1. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - 모듈 경계, 의존 방향, 현재 구현과의 차이(§10)
2. [docs/SECURITY_ARCHITECTURE.md](docs/SECURITY_ARCHITECTURE.md) - 정책 모델, 집행 수준(L0~L3)
3. [docs/ROADMAP.md](docs/ROADMAP.md) - 지금 어느 단계인지, 완료 기준
4. 관련 ADR(`docs/ADR/`)

요청이 로드맵 단계 순서나 ADR과 충돌하면 구현 전에 사람에게 확인합니다.

## 2. 이름과 범위

- 제품명 **Blackbear**, 실행 파일 `blackbear`, 단축 실행 파일 `bb`(충돌 검사 없이 등록 금지).
- 오류 코드 접두사 `BB_`, 환경 변수 접두사 `BLACKBEAR_`, 패키지 범위 `@blackbear/*`.
- 요청된 단계 범위를 넘는 기능을 미리 만들지 않습니다.

## 3. 명령

```bash
npm install && npm run build      # tsc -b
npm test                          # Vitest (빌드·LLM 서버 불필요)
npx vitest run <파일>             # 파일 하나
npx vitest run -t "<이름>"        # 테스트 하나
npm run validate                  # typecheck(테스트 포함) + lint + format:check + test + license:check
npm run license:check             # 의존성 라이선스 검사 (license-policy.json)
npm run notices                   # THIRD_PARTY_NOTICES.txt 생성
npx eslint --fix <파일>           # 저작권 헤더 자동 삽입
npm run -s blackbear -- <args>    # CLI 실행 (npx blackbear 금지: 공개 레지스트리로 조회됨)
```

작업을 끝내기 전에 `npm run validate`를 실행하고 결과를 그대로 보고합니다.

## 4. 코드 규칙

- TypeScript strict. 상대 import는 `.js` 확장자(NodeNext ESM). Node 22.13 이상.
- 모든 소스·테스트·설정 파일 맨 위에 저작권 헤더 2줄(린트로 강제).
- 코드 주석은 영어, UI 문구·문서·커밋 메시지는 한국어.
- 패키지는 아래 계층에서 위로만 의존합니다: shared → telemetry → policy → providers → tools → session → core → engine → tui → cli (`eslint.config.js`의 `LAYERS`). `core`·`engine`은 `ink`/`react`를 쓰지 않고, 조립은 `engine`(화면과 무관한 공통 조립)과 `cli`에서만([ADR 0017](docs/ADR/0017-engine-and-editor-protocol.md)).
- 정책 스키마에는 집행·테스트가 있는 항목만 추가합니다(SECURITY_ARCHITECTURE §3.2).
- 정규식에 유니코드 범위가 필요하면 코드 포인트 숫자 비교를 우선합니다(편집 도구가 유니코드 이스케이프를 실제 문자로 바꿔 저장한 사례가 있음).
- 모듈 간 통신은 타입이 정해진 도메인 이벤트 또는 포트 인터페이스로.
- 패키지 경계를 넘는 오류는 `BlackbearError`만. `message`에 프롬프트·응답 본문·비밀값 금지, 외부 문구는 `hint`(화면 전용).
- 작은 컴포넌트, 과도한 추상화 금지. 인터페이스는 구현이 둘 이상이거나 테스트 대역이 필요할 때만.
- 모든 새 동작에 단위 테스트. 외부 서버가 필요한 테스트는 가짜 서버(`packages/core/test/fake-openai-server.ts`)를 씁니다.

## 5. 보안 규칙 (위반 시 작업 중단 후 확인)

- 기본 거부·실패 시 거부를 약화하는 변경 금지.
- 사용자 설정이 관리자 정책을 넓히는 경로를 만들지 않습니다.
- 앱 수준(L1) 통제를 "차단"이라고 문서·UI에 쓰지 않습니다. 집행 수준과 테스트 여부를 함께 적습니다.
- 명령 실행은 [ADR 0006](docs/ADR/0006-phase5-exec-sandbox.md)을 따릅니다. 기본은 비활성이고 관리자 정책이 열어야 합니다. 격리 없는 실행(L0)은 관리자가 명시적으로 허용할 때만 고를 수 있고, 화면에 항상 "격리 없음"을 표시합니다.
- 모델이 생성한 명령은 모드가 "자동"이고 관리자 `modes.approval.execute`가 `allow`일 때만 승인 없이 실행합니다. 그 밖에는 명령마다 승인하고, Plan 모드에서는 실행하지 않습니다([ADR 0007](docs/ADR/0007-unified-modes.md)).
- 로그·텔레메트리에 소스 코드, 프롬프트, 파일 내용, 셸 출력 원문, 비밀값을 넣지 않습니다. 새 로그 필드는 식별자·개수·시간만.
- 보안 관련 결정에는 `SecurityAuditEvent` 타입을 추가·사용합니다.
- 비밀값을 설정 파일·테스트 픽스처·커밋에 넣지 않습니다.

## 6. 의존성 규칙

- 추가 전에 기록: 필요한 이유, 표준 라이브러리·기존 의존성으로 안 되는 이유, 라이선스, 유지보수 상태.
- 허용: MIT, Apache-2.0, BSD-2/3-Clause. 그 외는 [LICENSING_STRATEGY](docs/LICENSING_STRATEGY.md) §4에 따라 검토. GPL/AGPL/SSPL 금지.
- 버전은 lockfile로 고정하고, 갓 나온 버전(2주 미만)은 피합니다.

## 7. 원저작성

- Claude Code, Codex, OpenCode, Roo Code 등의 코드·프롬프트·시각 자산을 복사하지 않습니다. 동작만 참고하고 새로 구현합니다.
- 부득이 외부 코드를 쓰면 출처·라이선스를 기록하고 사람의 승인을 받습니다.
- AI 보조 작업은 [docs/DEVELOPMENT_HISTORY.md](docs/DEVELOPMENT_HISTORY.md)에 기록합니다(날짜, 도구·모델, 범위, 사람의 결정, 의존성 변경).

## 8. 금지 행위

- push, publish, 배포, 저장소 밖 파일 수정.
- 파괴적 작업(파일 대량 삭제, 이력 재작성, 강제 덮어쓰기)은 사람의 승인 후에만.
