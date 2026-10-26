# ADR 0011: 관측성 - 추적·지표, 로그 보존·회전, 진단 (Phase 6)

- 상태: 채택(Accepted)
- 날짜: 2026-10-26
- 결정자: 권리자(Kisub Kim)
- 관련: [ADR 0001](0001-technology-stack.md)(관측 기술), [ADR 0002](0002-security-policy.md)(정책), ARCHITECTURE §7, SECURITY_ARCHITECTURE §3.3

## 맥락

Phase 6의 목표는 다음 셋입니다.

- 성능 지표: 첫 토큰까지 시간(TTFT), 토큰/초, 도구 시간.
- 사내 수집기 연동(관리자 정책으로만).
- 로그 보존 기간·회전, `doctor` 확장.

완료 기준은 두 가지입니다.

- 로그·span·metric 어디에도 표식 문자열이 새지 않을 것.
- 수집기를 허용하지 않으면 전송이 0건일 것.

## 결정

### 1. 계측: 이벤트 구독, 속성 허용 목록

- 에이전트 이벤트를 `recordAgentTelemetry`(core)가 구독해 span과 지표로 바꿉니다. 이벤트의 이름·코드·수·시간만 쓰고, 텍스트(답변, 도구 요약·결과)는 읽지 않습니다.
- 속성은 `ATTRIBUTE_TYPES`(telemetry)의 키만, 정해진 형식으로만 받습니다.
  - 문자열은 식별자 모양(`^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,63}$`)이어야 합니다.
  - 공백·한글·경로 구분자 `\`가 들어간 값, 긴 값은 줄이지 않고 버립니다. 버린 개수는 `droppedAttributes`에 셉니다.
- 모델이 지어낸 도구 이름은 모델 출력이므로 `unknown`으로 보냅니다. 같은 이유로 기존 감사 로그 `tool.denied(unknown_tool)`도 이름을 `unknown`으로 바꿨습니다. 표식 누출 테스트가 이 누출을 찾았습니다.
- 서버가 준 도구 호출 ID는 감사 로그에 남습니다. 그래서 식별자 모양 64자 이하만 받고, 그 밖의 ID는 `call_<번호>`로 바꿉니다.
- span:
  - `bb.turn`: 턴 하나. 모델·모드·프로바이더, 상태, 반복 수, 토큰 수, 오류 코드.
  - `bb.tool`: 도구 호출 하나. `bb.turn`의 자식이며, 도구 이름과 성공 여부.
- 지표:
  - `bb.turns`
  - `bb.turn.duration`
  - `bb.llm.ttft`
  - `bb.llm.duration`
  - `bb.llm.tokens`(prompt/completion)
  - `bb.llm.output_rate`(턴의 출력 토큰 ÷ 모델 응답 시간)
  - `bb.tool.duration`
  - `bb.policy.denials`(도구·사유별)

### 2. 내보내기: OTLP/HTTP JSON을 직접 구현 (ADR 0001에서 바꿈)

- ADR 0001은 OpenTelemetry JS SDK와 OTLP 익스포터를 예정했습니다. 대신 OTLP/HTTP JSON(`/v1/traces`, `/v1/metrics`)을 약 200줄로 직접 구현합니다. 이유는 다음과 같습니다.
  - 폐쇄망에 배포할 패키지 수와 검토 부담을 늘리지 않습니다(SDK·익스포터·리소스 패키지 묶음).
  - 요청 본문을 허용 목록을 거친 데이터로만 만들므로, 무엇이 나가는지 코드 한 곳에서 보입니다.
  - 전송 횟수를 시험하기 쉽습니다(`fetch` 주입).
- 형식:
  - ID는 hex, 64비트 정수는 10진 문자열입니다(OTLP JSON 규칙).
  - 지표는 누적(cumulative)입니다.
  - 리소스 속성은 `service.name`과 `service.version`뿐입니다. 호스트·사용자·폴더 이름은 넣지 않습니다.
- 전송 방식:
  - `intervalMs`(기본 60초)마다, 그리고 종료할 때 보냅니다. 종료할 때는 최대 3초만 기다립니다.
  - 실패하면 재시도하지 않고 버립니다. 로그에는 결과 코드와 개수만 남깁니다.
  - 리다이렉트는 따르지 않습니다(`redirect: 'error'`).
- 표준 SDK가 필요해지면 같은 `TelemetryExporter` 인터페이스 뒤에서 바꿀 수 있습니다.

### 3. 정책: 관리자가 수집기를 지정할 때만

- 관리자 `telemetry.otlp`의 설정 항목:
  - `endpoint`
  - `headersEnv`: 헤더 이름 → 환경 변수 이름. 토큰 값은 정책 파일에 두지 않습니다.
  - `timeoutMs`
  - `intervalMs`
- 이것이 없으면 `Telemetry.local()`이 됩니다. 지표는 메모리에서만 모아 `/status`의 "성능" 행에 보이고, 아무것도 보내지 않습니다.
- 수집기 주소는 모델 네트워크 규칙을 따릅니다.
  - `network.model.requireTls`면 https만 쓸 수 있습니다.
  - `network.model.deny` 호스트는 쓸 수 없습니다.
  - 규칙을 어기면 내보내기를 끄고 정책 참고(note)를 남깁니다.
- 사용자는 `telemetry.export: false`로 끌 수만 있고, 켜거나 주소를 바꿀 수는 없습니다.
- 내보내기가 켜지면 감사 이벤트 `telemetry.export_enabled`(scheme·host·port)를 남깁니다.
- 집행 수준은 앱 수준(L1)입니다. 모델 트래픽과 같고, OS 수준 차단은 방화벽이 맡습니다.

### 4. 로그 보존·회전

- 파일은 하루에 하나(`blackbear-YYYY-MM-DD.log`)입니다. `logging.maxFileMB`(기본 20MB)에 닿으면 `.1.log`, `.2.log` …로 이어 씁니다. 재시작해도 그날의 다음 부분부터 씁니다.
- 시작할 때 `logging.retentionDays`(기본 30일)보다 오래된 파일을 지웁니다. 이 값은 관리자 `logging.maxRetentionDays`가 상한입니다. 지우는 것은 정확히 `blackbear-날짜[.번호].log` 모양의 파일뿐입니다.

### 5. `doctor`

- 추가한 점검 항목:
  - 세션 DB: 없으면 만들지 않고 알리기만 하고, 있으면 `PRAGMA quick_check`와 세션·메시지 수를 봅니다.
  - 로그: 파일 수, 보존 기간, 파일 크기 한도.
  - 텔레메트리 수집기: 빈 export로 연결만 확인하고, 데이터는 보내지 않습니다.
  - 수집기 인증 환경 변수.
  - 웹 검색 서버: SearXNG `/config`만 열고, 검색어는 보내지 않습니다.
- 기존의 어댑터(명령 실행 위치) 점검은 그대로입니다.

## 결과

- 테스트:
  - `packages/telemetry/test/telemetry.test.ts`: 허용 목록, 집계, span 부모·자식, 내보내기 실패.
  - `otlp.test.ts`: OTLP JSON 형식, 실패 코드, 빈 export 점검.
  - `log-files.test.ts`: 회전, 재시작, 보존 삭제 범위.
  - `packages/policy/test/observability.test.ts`: 수집기 규칙, 사용자 끄기, 보존 상한.
  - `packages/core/test/telemetry.test.ts`: 지표·span 생성. 그리고 **표식 누출 테스트**: 질문·파일 이름·파일 내용·도구 인자·지어낸 도구 이름·답변·오류 메시지에 표식을 넣고, 로그·OTLP 본문·지표 어디에도 없는지 확인.
  - `packages/cli/test/telemetry.test.ts`: 수집기 없음·TLS 위반·사용자 끔이면 **전송 0건**, 허용 시 traces·metrics 전송(질문 없음, 토큰은 로그에 없음), `policy show`·`doctor` 표시.
- 남는 한계:
  - 식별자 모양의 짧은 문자열(모델 이름, 서버가 준 호출 ID)은 그대로 나갑니다. 모델 이름은 설정값이고, 호출 ID는 서버가 만듭니다.
  - 수집기 쪽 저장과 접근 통제는 Blackbear 밖의 일입니다.
