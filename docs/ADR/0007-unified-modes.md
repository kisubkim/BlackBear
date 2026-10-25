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

### 2. 관리자 정책 v3

모드에 관한 설정이 v2에서는 `modelProfiles.*.maxMode`·`maxApprovalMode`, `tools.approval`, `tools.approvalModes`에 흩어져 있었습니다. v3는 `modes` 한 곳에 모읍니다.

```jsonc
{
  "schemaVersion": 3,
  "modelProfiles": { "*": { "maxMode": "auto" } }, // 모델별 상한(기본 auto)
  "tools": { "allowed": ["read_file", "edit_file", "git_commit", "run_command"] },
  "modes": {
    "allowed": ["plan", "manual", "auto-edit", "auto"], // 생략 = 전부, plan은 항상
    "approval": { "read": "allow", "write": "allow", "commit": "allow", "execute": "allow" }, // 생략 = 모두 allow
  },
}
```

- `modes.allowed`: 사용자가 고를 수 있는 모드. **생략하면 네 개 모두**(사람의 지시: 관리자 기본은 auto).
- `modes.approval`: 범주별 규칙. `allow` = 모드대로, `ask` = 모드와 관계없이 항상 승인, `deny` = 금지. 기본은 모두 `allow`. execute는 사람의 지시이고, write·commit도 같은 이유(기본 상태에서 편집 자동·자동이 실제로 동작하도록)로 `allow`입니다.
- 이 기본값이 바로 위험해지지 않는 이유: 도구는 `tools.allowed`에 있어야 하고, 명령 실행은 `execution.shell: "enabled"`가 있어야 하며(기본 `disabled`), 관리자 정책 파일이 없으면 모든 범주가 `deny`이고 모드는 Plan뿐입니다.
- v2의 `tools.shell`·`tools.untrusted`는 `"disabled"`만 가질 수 있어 정보가 없으므로 없앴습니다(잠금은 내장 상수, 명령 실행은 `execution.shell`).
- 모드와 규칙을 합친 결과(자동·승인·금지·없음)는 `modeOutcome`/`describeMode` 한 함수로 계산해 `policy show`, `policy check`, `/mode` 목록, Shift+Tab 안내가 같은 내용을 보여 줍니다.

### 3. 예전 설정 읽기

정책 파일은 형식이 틀리면 무효(fail closed)이므로 예전 형식을 계속 받습니다. 관리자 파일의 변환은 `policy-file.ts` 한 곳에 모았고, **예전 파일은 예전 의미 그대로** 옮깁니다(새 기본값은 v3 파일에만 적용).

| 예전(v2)                                              | v3                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| 프로필 `maxMode` `ask`·`plan`·`architect`(기본 `ask`) | `plan` (Architect는 모든 파일 쓰기 → 문서만, 좁아짐)                    |
| 프로필 `maxMode` `code`·`debug`                       | `auto`, 단 `maxApprovalMode`가 있으면 그것과 비교해 더 엄격한 쪽        |
| `tools.approval`(기본 read allow, 나머지 ask)         | `modes.approval`(적지 않은 값도 v2 기본 그대로)                         |
| `tools.approvalModes`(기본 `["manual"]`)              | `modes.allowed` = `plan`·`manual` + 나열한 것                           |
| schemaVersion 1                                       | v2를 거쳐 최대 모드 `plan`, 쓰기·커밋·실행 `deny`(v1보다 넓어지지 않음) |

v2에서 Ask·Plan이던 모델은 이제 Plan에서 문서를 쓸 수 있습니다(매번 승인). 그 밖에는 v2 파일이 허용하던 것보다 넓어지지 않습니다.

사용자 설정에는 버전이 없어 읽을 때 바꿉니다: `agent.mode`의 `ask`·`plan`·`architect` → `plan`, `code`·`debug` → 함께 적힌 `approvalMode`(없으면 `manual`), `agent.approvalMode`만 있으면 그 값. `/mode default`로 저장하면 새 형식으로 다시 씁니다.

### 4. 사용자 화면

- `/mode`: 목록을 열어 고르거나 `/mode auto`처럼 바로 바꿉니다. 목록과 Shift+Tab 안내에는 지금 정책에서 그 모드가 하는 일이 나옵니다. `/mode default <모드>`는 바꾸면서 시작 모드(사용자 설정 `agent.mode`)로 저장합니다. Shift+Tab은 허용된 모드를 차례로 돕니다. **`/approval`은 없앴습니다.** CLI 옵션 `--approval`은 `--mode`로 바꿨습니다.
- 상태줄 맨 왼쪽에 모드 하나만 표시합니다(Plan 파랑, 수동 초록, 편집 자동 노랑, 자동 빨강). "격리 없음" 표시는 그대로입니다.
- Plan에서 답이 끝나면 "계획대로 진행하려면 Shift+Tab 또는 `/mode …`"를 안내합니다. 계획은 대화에 남아 다음 모드에서 이어서 씁니다.
- 사용자 설정 `agent.mode`의 기본은 `manual`입니다. `--resume`으로 연 세션은 저장된 모드를 되살리지 않습니다(예전 세션이 자동 모드로 열리지 않도록).
- 모드를 바꾸면 "이 세션 동안 허용" 승인을 모두 잊습니다. 한 모드에서 받은 승인이 다른 모드로 넘어가지 않게 하기 위해서입니다.

### 5. 관리자 도구

- `blackbear policy check <파일>`: 설치하지 않은 정책 파일(어느 버전이든)을 검사해 오류, 모드별 동작, 명령 실행 설정을 보여 줍니다. `--json`은 같은 의미의 v3 JSON을 출력합니다(예전 파일 이전용).
- `blackbear policy show`: 적용 중인 정책에 같은 "모드와 승인" 표가 나옵니다.

## 결과

- 정책 우선순위(잠금 > 관리자 > 모델 프로필 > 모드 > 사용자)는 그대로이고, 모드 단계가 도구 범주와 자동 진행을 함께 정합니다.
- 감사 로그 `agent.turn_start`의 `approvalMode` 필드가 없어지고 `mode`에 새 값이 들어갑니다.
- 테스트: `packages/policy/test/files-approval.test.ts`(모드 선택·자동 진행·문서 판정·`describeMode`, v2 기본값 보존), `packages/cli/test/main.test.ts`(`policy check` 검사·변환·재검사), `policy.test.ts`(예전 설정 변환), `v1-conversion.property.test.ts`, `packages/core/test/agent-write.test.ts`(Plan 문서 쓰기·코드 거부, 모드 변경 시 세션 승인 초기화), `packages/tui/test/tui.test.tsx`(`/mode`, Shift+Tab, 상태줄, Plan 안내).
