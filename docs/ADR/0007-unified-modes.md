# ADR 0007: 모드 통합 (Plan · 수동 · 편집 자동 · 자동)

- 상태: 채택(Accepted)
- 날짜: 2026-10-25
- 결정자: 권리자(Kisub Kim)
- 대체: [ADR 0005](0005-phase4-write-tools.md) §8(진행 방식)과 [ADR 0006](0006-phase5-exec-sandbox.md) C·D 가운데 모드 관련 부분
- 관련: [ADR 0002](0002-security-policy.md)(정책 우선순위)

## 배경

Phase 4·5까지는 두 축을 따로 골랐습니다.

- 역할 모드(`/mode`): Ask · Plan · Architect · Code. 어떤 도구 범주를 쓸 수 있는지
- 진행 방식(Shift+Tab, `/approval`): 수동 · 편집 자동 · 자동. 무엇을 묻지 않고 진행하는지

직접 써 보니 두 축을 오가는 것이 번거로웠습니다. 사람의 지시는 "계획만 세우는 Plan과 수동·편집 자동·자동, 네 개로 합치고, 명령은 `/mode`로"였습니다.

## 결정

### 1. 모드는 네 개, 한 줄로 정렬

| 모드                    | 할 수 있는 것                                        | 묻지 않고 진행(관리자 규칙이 `allow`일 때) |
| ----------------------- | ---------------------------------------------------- | ------------------------------------------ |
| Plan (`plan`)           | 읽기, **문서만** 쓰기. 코드 수정·커밋·명령 실행 없음 | 읽기                                       |
| 수동 (`manual`)         | 전부                                                 | 읽기                                       |
| 편집 자동 (`auto-edit`) | 전부                                                 | 읽기, 파일 변경                            |
| 자동 (`auto`)           | 전부                                                 | 읽기, 파일 변경, 커밋, 명령 실행           |

- 순서 `plan < manual < auto-edit < auto`가 그대로 상한 비교에 쓰입니다(관리자 목록, 모델 프로필 `maxMode`).
- Plan의 문서: 확장자 `.md .markdown .txt .rst .adoc .asciidoc .org`(`isDocumentPath`). 문서 안의 코드 블록은 문제 삼지 않습니다(사람의 지시: "문서 내용에 있는 내용은 제외"). `.mdx`처럼 코드가 섞이는 형식은 넣지 않았습니다.
- Plan의 문서 쓰기는 승인 후 적용합니다(수동과 같음). 문서가 아닌 쓰기는 승인 전에 `mode_not_permitted`로 거부하고 감사 로그 `tool.denied`를 남깁니다.
- Plan에서 명령 실행을 막은 이유: 어떤 명령이 "읽기만" 하는지 Blackbear가 보장할 수 없기 때문입니다.

### 2. 관리자 정책

- `agent.modes`: 사용자가 고를 수 있는 모드. **생략하면 네 개 모두**(사람의 지시: 관리자 기본은 auto). Plan은 항상 포함됩니다.
- `tools.approval.write`·`commit`·`execute`의 기본을 `ask`에서 **`allow`**로 바꿨습니다. `allow`는 "모드가 결정"이라는 뜻이고, `ask`로 두면 모드와 관계없이 묻습니다. execute는 사람의 지시이고, write·commit은 같은 이유(기본 상태에서 편집 자동·자동이 실제로 동작하도록)로 함께 바꿨습니다.
- 이 기본값이 바로 위험해지지 않는 이유: 도구는 여전히 `tools.allowed`에 있어야 하고, 명령 실행은 `execution.shell: "enabled"`가 있어야 하며(기본 `disabled`), 관리자 정책 파일이 없으면 모든 범주가 `deny`이고 모드는 Plan뿐입니다.
- 모델 프로필 `maxMode`의 기본도 `auto`가 됩니다(예전 기본 `ask`).

### 3. 예전 설정 읽기

정책 파일은 형식이 틀리면 무효(fail closed)이므로, 예전 키를 계속 받아 새 모드로 옮깁니다.

| 예전                                | 새 값                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| 모드 `ask` · `plan` · `architect`   | `plan`                                                                       |
| 모드 `code` · `debug`               | 사용자 설정: 함께 적힌 `approvalMode`(없으면 `manual`) / 모델 프로필: `auto` |
| 모델 프로필 `maxApprovalMode`       | `maxMode`와 비교해 더 엄격한 쪽                                              |
| 관리자 `tools.approvalModes: [...]` | `agent.modes`가 없을 때 `plan`·`manual` + 나열한 것                          |
| 사용자 `agent.approvalMode`         | `agent.mode`에 합침                                                          |
| schemaVersion 1                     | 최대 모드 `plan`, 쓰기·커밋·실행 `deny`(v1보다 넓어지지 않음)                |

알려진 차이: `maxMode`를 적지 않은 예전 모델 프로필은 예전에는 Ask(읽기 전용)였지만 이제는 `auto`가 상한입니다. 관리자 정책을 업데이트할 때 확인해야 합니다.

### 4. 사용자 화면

- `/mode`: 목록을 열어 고르거나 `/mode auto`처럼 바로 바꿉니다. Shift+Tab은 허용된 모드를 차례로 돕니다. **`/approval`은 없앴습니다.** CLI 옵션 `--approval`은 `--mode`로 바꿨습니다.
- 상태줄 맨 왼쪽에 모드 하나만 표시합니다(Plan 파랑, 수동 초록, 편집 자동 노랑, 자동 빨강). "격리 없음" 표시는 그대로입니다.
- Plan에서 답이 끝나면 "계획대로 진행하려면 Shift+Tab 또는 `/mode …`"를 안내합니다. 계획은 대화에 남아 다음 모드에서 이어서 씁니다.
- 사용자 설정 `agent.mode`의 기본은 `manual`입니다. `--resume`으로 연 세션은 저장된 모드를 되살리지 않습니다(예전 세션이 자동 모드로 열리지 않도록).
- 모드를 바꾸면 "이 세션 동안 허용" 승인을 모두 잊습니다. 한 모드에서 받은 승인이 다른 모드로 넘어가지 않게 하기 위해서입니다.

## 결과

- 정책 우선순위(잠금 > 관리자 > 모델 프로필 > 모드 > 사용자)는 그대로이고, 모드 단계가 도구 범주와 자동 진행을 함께 정합니다.
- 감사 로그 `agent.turn_start`의 `approvalMode` 필드가 없어지고 `mode`에 새 값이 들어갑니다.
- 테스트: `packages/policy/test/files-approval.test.ts`(모드 선택·자동 진행·문서 판정), `policy.test.ts`(예전 설정 변환), `v1-conversion.property.test.ts`, `packages/core/test/agent-write.test.ts`(Plan 문서 쓰기·코드 거부, 모드 변경 시 세션 승인 초기화), `packages/tui/test/tui.test.tsx`(`/mode`, Shift+Tab, 상태줄, Plan 안내).
