# Blackbear 개발 이력

AI 보조 개발의 결정·범위·사람의 판단을 기록합니다. 새 항목을 위에 추가합니다.

형식: 날짜 · 작업 · 수행 주체(사람/AI 도구·모델) · 사람의 결정 · 추가·변경된 의존성

---

## 2026-10-23 · Phase 0 기초 설계 문서

- 수행: Claude Code (모델: Claude Opus 5.5), 사람의 지시·검토
- 산출: `README.md`, `AGENTS.md`, `COPYRIGHT`, `.gitignore`, `docs/PRODUCT_REQUIREMENTS.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY_ARCHITECTURE.md`, `docs/THREAT_MODEL.md`, `docs/LICENSING_STRATEGY.md`, `docs/ROADMAP.md`, `docs/ADR/0001`, `docs/ADR/0002`, 이 파일
- 사람의 결정
  - 제품명은 요청서 원문의 "Baekgom/baekgom/wb" 대신 **Blackbear / `blackbear` / `bb`**로 확정.
  - 작업 순서를 바로잡음: 기초 설계(이 작업)가 Phase 1 구현보다 먼저였어야 함. 이미 작성된 Phase 1 코드는 폐기하지 않고, 설계 문서와의 차이를 `ARCHITECTURE.md` §10에 기록한 뒤 이후 단계에서 맞춤.
- 코드 변경: 없음(문서만).
- 의존성 변경: 없음.

## 2026-10-23 · Phase 1 최소 동작 CLI (설계 문서보다 먼저 수행됨)

- 수행: Claude Code (모델: Claude Opus 5.5), 사람의 지시
- 경위: 당시 저장소가 비어 있어 요청서가 참조한 `AGENTS.md`·아키텍처 문서 없이 요청서만으로 구현.
- 산출: npm workspaces 모노레포(`shared`, `security`, `core`, `cli`), Ink TUI, OpenAI 호환·Mock 프로바이더, 기본 거부 정책 엔진, 구조화 로그·감사 이벤트, 단위 테스트 133개.
- 검증: `npm run validate` 통과. 로컬 Ollama(OpenAI 호환)로 스트리밍 대화·도구 호출 왕복 확인. 실제 vLLM 서버로는 미검증. TUI는 ConPTY에서 시작·입력·종료 확인(이름 변경 전).
- 사람의 결정: 작업 도중 이름을 `baekgom` → `blackbear`, 단축 명령 `bb`로 변경. 오류 코드 접두사 `BG_` → `BB_`.
- 추가된 의존성과 이유

| 패키지                                                                                                              | 이유                  | 라이선스         |
| ------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------- |
| ink, react                                                                                                          | 요청된 TUI 프레임워크 | MIT              |
| ink-text-input                                                                                                      | 입력 상자(임시)       | MIT              |
| zod                                                                                                                 | 정책·설정 런타임 검증 | MIT              |
| typescript, vitest, eslint, @eslint/js, typescript-eslint, prettier, ink-testing-library, @types/node, @types/react | 빌드·테스트·린트      | Apache-2.0 / MIT |

- 알려진 한계: [ARCHITECTURE.md §10](ARCHITECTURE.md#10-현재-구현phase-1-프로토타입과-목표-설계의-차이) 참조.
