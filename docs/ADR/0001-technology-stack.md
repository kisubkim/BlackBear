# ADR 0001: 기술 스택

- 상태: 채택(Accepted) - 일부 항목은 조건부(아래 "재평가 조건")
- 날짜: 2026-10-23

## 맥락

Windows 11·Linux·WSL에서 동작하는 인라인 터미널 코딩 에이전트가 필요합니다. 외부 클라우드 없이 로컬 vLLM과 동작하고, 독점 라이선스로 상용화할 수 있어야 하며, 의존성은 관대한 라이선스여야 합니다.

## 결정

| 영역        | 선택                                                       | 라이선스     | 이유                                                                                               |
| ----------- | ---------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------- |
| 언어        | TypeScript(strict, `noUncheckedIndexedAccess`)             | Apache-2.0   | 타입 안전, 생태계                                                                                  |
| 런타임      | Node.js LTS(최소 22.13, 개발 권장 24 - `.nvmrc`)           | MIT 등       | 크로스 플랫폼, 내장 `fetch`·`AbortSignal`·`node:sqlite`                                            |
| 모노레포    | npm workspaces + TS project references                     | -            | 추가 도구 없음                                                                                     |
| TUI         | Ink 6 + React 19                                           | MIT          | 인라인 렌더링, `<Static>` 스크롤백, 검증된 사용 사례(여러 코딩 CLI)                                |
| 입력 편집기 | 자체 구현(Phase 2)                                         | -            | `ink-text-input`은 한 줄·IME 처리 한계                                                             |
| 검증        | zod 3                                                      | MIT          | 정책·설정 런타임 검증, 엄격 모드(알 수 없는 키 거부)                                               |
| 테스트      | Vitest                                                     | MIT          | ESM·TS 기본 지원, 빠름                                                                             |
| 린트·포맷   | ESLint + typescript-eslint, Prettier                       | MIT          | 표준                                                                                               |
| 세션 저장   | SQLite: `node:sqlite` 우선, `better-sqlite3` 대안          | (내장) / MIT | 네이티브 빌드 없는 배포                                                                            |
| 관측        | OpenTelemetry JS(`@opentelemetry/api`, SDK, OTLP 익스포터) | Apache-2.0   | 벤더 중립, 자체 수집기 연동. **변경**: OTLP/HTTP JSON 자체 구현([ADR 0011](0011-observability.md)) |
| HTTP        | Node 내장 `fetch`(undici)                                  | MIT          | 추가 의존성 없음, `redirect: 'manual'` 지원                                                        |

새 의존성은 이유·대안·라이선스를 기록한 뒤에만 추가합니다([LICENSING_STRATEGY](../LICENSING_STRATEGY.md)).

## Ink 평가 요약

상세 표는 [ARCHITECTURE §8.1](../ARCHITECTURE.md#81-ink-평가). 인라인 출력·스크롤백·스트리밍·모달 승인은 적합하고, 여러 줄 입력·IME·크기 변경 후 재배치는 자체 구현이나 수용이 필요합니다. 전체 화면(alt screen) TUI는 요구사항상 피하며, 도입하려면 별도 ADR이 필요합니다. → 2026-10-24 [ADR 0003](0003-fullscreen-tui.md)으로 전체 화면을 채택했습니다.

## `node:sqlite` vs `better-sqlite3`

| 기준      | `node:sqlite`                                                                             | `better-sqlite3`                                            |
| --------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 설치      | 내장, 네이티브 빌드 없음                                                                  | 네이티브 애드온(프리빌드 있으나 플랫폼·Node 버전 맞춤 필요) |
| 안정성    | Node 22.13+/23.4+ 플래그 없이 사용 가능하나 **실험적 경고** 출력(2026-10 Node 24.14 확인) | 성숙                                                        |
| 최소 Node | 22.13                                                                                     | 20                                                          |

결정: `SessionStore` 인터페이스 뒤에 `node:sqlite` 구현을 기본으로 둡니다. 최소 Node 버전은 Phase 1.5에서 **22.13으로 확정**했습니다(Node 20은 2026-04 지원 종료, `engines`와 `.npmrc`의 `engine-strict`로 강제). 실험 경고·API 변경이 문제가 되면 `better-sqlite3`로 교체합니다.

## 고려한 대안

- **Rust + ratatui**(Codex 계열): 단일 바이너리·성능 우수. 팀 생산성·기존 TS 프로토타입 고려해 보류.
- **Go + Bubble Tea**: 동일 사유로 보류. 둘 다 MIT/Apache라 라이선스 문제는 없음.
- **Bun + OpenTUI**: Windows·Node 호환 성숙도 미검증.
- **blessed 계열**: 유지보수 정체, 전체 화면 지향.

## 재평가 조건

다음 중 하나가 Phase 2 종료 시 측정에서 확인되면 렌더러 교체 ADR을 작성합니다.

- Windows Terminal에서 스트리밍 중 깜박임·커서 튐이 사용성 점검표 기준 초과
- 키 입력 → 화면 반영 지연 50ms 초과(일반 PC)
- 한글 IME 조합 중 입력 손상이 자체 편집기로 해결 불가

## 결과

- TS/Node 단일 스택으로 CLI·정책·프로바이더·테스트를 공유합니다.
- 배포는 Node 런타임 의존(Phase 8에서 SEA 단일 실행 파일 검토).
- OS 격리는 Node만으로 불가하므로 플랫폼별 외부 도구·네이티브 도우미가 필요할 수 있습니다(ADR 0002).
