# Blackbear 라이선스 전략

- 문서 상태: 초안 v0.1 (2026-10-23)
- 이 문서는 개발 운영 지침이며 법률 자문이 아닙니다. 상용 배포 전에 법무 검토를 받아야 합니다.

## 1. 원저작 코드

- Blackbear 원저작 소스는 **독점(proprietary), All Rights Reserved**입니다. MIT·Apache-2.0 등 공개 라이선스를 부여하지 않습니다.
- 저장소 루트 [`COPYRIGHT`](../COPYRIGHT) 파일에 권리 고지를 둡니다.
- `package.json`의 `license`는 `UNLICENSED`(npm 규약상 "사용 허락 없음")이고 모든 패키지는 `"private": true`입니다.
- 소스 파일 헤더(Phase 1.5부터 적용): `// Copyright (c) 2026 Kisub Kim. All Rights Reserved.` + `// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary`. ESLint 규칙 `blackbear/copyright-header`가 누락을 오류로 보고하고 `eslint --fix`로 삽입합니다.
- 저작권 고지만으로 법적 소유권이 성립하거나 증명되는 것은 아닙니다. 소유권은 저작 사실, 고용·용역 계약, 기여 기록 등으로 판단됩니다. 기여 기록은 Git 이력과 [DEVELOPMENT_HISTORY](DEVELOPMENT_HISTORY.md)로 남깁니다.

## 2. AI 보조 개발

- AI 도구(Claude Code 등)로 생성·수정한 코드는 기록합니다: 날짜, 도구·모델, 범위, 사람이 내린 결정·검토.
- 일부 법역(예: 미국 저작권청 지침)은 사람의 창작적 기여가 없는 AI 생성물의 저작권 보호를 인정하지 않습니다. 따라서 설계 결정·구조·검토·수정 등 **사람의 기여를 기록**하는 것이 중요합니다.
- AI 도구 이용 약관(출력물 권리 귀속)을 상용화 전에 확인합니다.

## 3. 타사 코드 참조 규칙

| 대상             | 라이선스(조사 시점 기준, 재확인 필요) | 규칙                                                          |
| ---------------- | ------------------------------------- | ------------------------------------------------------------- |
| Claude Code      | 독점(Anthropic 상용 약관)             | 코드·프롬프트·시각 자산 복제 금지. 사용성 아이디어만 참고     |
| OpenAI Codex CLI | Apache-2.0                            | 코드 복사 금지가 기본. 필요 시 리뷰 후 NOTICE 보존 조건으로만 |
| OpenCode         | MIT                                   | 같음                                                          |
| Roo Code         | Apache-2.0                            | 같음                                                          |

- "참고 후 독자 구현(clean-room 지향)": 다른 프로젝트의 소스를 열어 둔 채 같은 구조로 옮겨 쓰지 않습니다. 동작·요구사항만 문서화하고 구현은 새로 작성합니다.
- 코드 조각을 부득이 가져오면 출처·라이선스·커밋을 `THIRD_PARTY_NOTICES`와 해당 파일 주석에 기록합니다.

## 4. 의존성 라이선스 정책

| 분류         | 라이선스                                                                       | 처리                                                          |
| ------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| 허용         | MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause                                    | 사용 가능, 고지 보존                                          |
| 검토 후 허용 | ISC, 0BSD, BlueOak-1.0.0, CC0-1.0, `(MIT OR CC0-1.0)`, Python-2.0, Unicode-3.0 | 허용 라이선스와 동등하게 관대하나 목록 밖이므로 1회 검토 기록 |
| 검토 필요    | MPL-2.0, EPL, LGPL(링크·번들 방식에 따라), CDDL                                | 법무 검토·승인 기록 없이는 금지                               |
| 금지         | GPL, AGPL, SSPL, BUSL, Commons Clause, 라이선스 없음/불명                      | 사용 금지                                                     |

외부 실행 파일 호출(예: Linux `bwrap`, LGPL-2.0-or-later)은 링크가 아니라 별도 프로그램 실행이지만, **설치 패키지에 동봉하면 재배포 의무가 생길 수 있으므로** 동봉 전에 검토합니다. 기본 방침은 "OS 패키지 관리자로 설치된 것을 호출".

### 4.1 현재 의존성 (2026-10-23 조사)

런타임(프로덕션) 외부 의존성: 43개(Phase 2에서 `ink-text-input` 제거 후, `npm run notices` 기준). 금지·불명 라이선스 0건. 선택적 의존성(`react-devtools-core` 등)은 설치되지 않음. GPL 계열 없음.
개발 의존성 포함 전체: 외부 188개 - 허용 179, 검토 완료 9(ISC·BlueOak-1.0.0 등), 검토 필요·불명·금지 0 (`npm run license:check`, 2026-10-23).
Phase 3(2026-10-24) 후: 외부 244개 - 허용 231, 검토 완료 13(Zlib 검토 기록 추가: pako), 검토 필요·불명·금지 0.

| 직접 의존성                                       | 용도                                                                                    | 라이선스           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------ |
| `diff` (jsdiff)                                   | Git diff 텍스트 생성(Phase 3, ADR 0004)                                                 | BSD-3-Clause       |
| `ignore`                                          | 목록·검색에서 `.gitignore` 규칙 적용(isomorphic-git도 쓰는 같은 버전)                   | MIT                |
| `ink`                                             | TUI 렌더러                                                                              | MIT                |
| `isomorphic-git`                                  | 프로세스 실행 없이 Git 저장소 읽기(Phase 3, ADR 0004). 하위 의존성에 pako(MIT AND Zlib) | MIT                |
| `marked`                                          | TUI 답변 Markdown 파싱(렌더링은 자체 구현). 의존성 없음                                 | MIT                |
| `picomatch`                                       | 민감 파일 패턴·glob 도구 매칭                                                           | MIT                |
| `react`                                           | Ink 컴포넌트 모델                                                                       | MIT                |
| `node:sqlite` (Node 내장)                         | 세션 저장(Phase 2), 외부 의존성 아님                                                    | (Node.js 라이선스) |
| `wrap-ansi`                                       | TUI 줄바꿈 계산을 Ink 렌더링과 똑같이 맞추기 위해(Ink가 쓰는 것과 같은 버전)            | MIT                |
| `zod`                                             | 설정·정책 검증                                                                          | MIT                |
| `typescript` (dev)                                | 컴파일러                                                                                | Apache-2.0         |
| `vitest` (dev)                                    | 테스트                                                                                  | MIT                |
| `eslint`, `@eslint/js`, `typescript-eslint` (dev) | 린트                                                                                    | MIT                |
| `prettier` (dev)                                  | 포맷                                                                                    | MIT                |
| `ink-testing-library` (dev)                       | TUI 테스트                                                                              | MIT                |

## 5. SBOM과 자동 검사

- 도구: npm 내장 `npm sbom --sbom-format cyclonedx`(npm 10+, 추가 의존성 불필요).
- 정책 파일: 저장소 루트 `license-policy.json` (허용·검토 기록·검토 필요·금지 목록, 패키지별 예외 승인).
- 검사: `npm run license:check` (`npm run validate`에 포함). `npm sbom`을 배포 의존성(`--omit dev`)과 전체로 두 번 생성해 비교합니다.
  - 배포 의존성: 허용 또는 검토 완료여야 통과. 검토 필요·불명은 `packageExceptions`에 승인 기록이 있을 때만 통과.
  - 개발 전용 의존성: 금지만 실패, 나머지는 경고(배포물에 포함되지 않으므로).
  - 금지 라이선스는 예외 승인으로도 통과하지 않습니다.
  - SPDX 식: `OR`은 가장 좋은 선택지, `AND`는 가장 나쁜 쪽, `WITH`(예외 조항)는 항상 사람 검토.
  - 자체 패키지(`@blackbear/*`)가 모두 `private: true`·`UNLICENSED`인지도 확인합니다.
- 고지 파일: `npm run notices` → `THIRD_PARTY_NOTICES.txt`(배포 의존성의 LICENSE·NOTICE 원문). 라이선스 파일이 없는 패키지는 `tools/compliance/notice-overrides/<패키지>.txt`로 보충합니다(현재 `yoga-layout`, 원문 대조 필요).
- SBOM 파일: `npm run sbom` → `sbom.cdx.json`. 생성물은 커밋하지 않습니다(`.gitignore`).
- `license-policy.json`의 검토 기록(ISC, BlueOak-1.0.0, CC0-1.0)은 AI 초안이며 권리자 확인이 필요합니다.
- 새 의존성 추가 시 PR/작업 기록에 **필요한 이유, 대안, 라이선스, 유지보수 상태**를 적습니다([AGENTS.md](../AGENTS.md) 규칙).

## 의존성 수정 기록

| 패키지    | 라이선스 | 수정 내용                                                                             | 방법                                                                                                                                                                        |
| --------- | -------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ink 6.8.0 | MIT      | `build/measure-text.js`, `build/wrap-text.js`의 캐시에 2,000개 상한(메모리 누수 방지) | 설치 파일은 그대로 두고 번들(esbuild 플러그인)·개발 실행(Node 로드 훅) 때 메모리에서 바꿈: `tools/build/ink-patch.mjs`. 저작권·라이선스 고지는 THIRD_PARTY_NOTICES에 그대로 |

## 검토 후 허용한 라이선스 (2026-10-29)

| 라이선스              | 패키지                                          | 결정                      | 조건                                                                                                                                                                          |
| --------------------- | ----------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EPL-2.0               | elkjs (beautiful-mermaid·mermaid의 그래프 배치) | 권리자 승인               | 수정 없이 라이브러리로만 사용. 파일 단위 copyleft라 수정한 EPL 파일만 공개 의무. 고지(THIRD_PARTY_NOTICES)와 소스 위치(github.com/kieler/elkjs) 포함. 수정하게 되면 다시 검토 |
| Unlicense             | robust-predicates (mermaid 의존성)              | AI 초안, 권리자 확인 필요 | 퍼블릭 도메인 헌정, 의무 없음                                                                                                                                                 |
| MIT (메타데이터 누락) | khroma 2.1.0                                    | AI 초안, 권리자 확인 필요 | package.json에 license가 없지만 license 파일이 MIT 전문                                                                                                                       |

라이선스 검사(`tools/compliance`)는 정확한 라이선스 검토 기록이 같은 계열의 "검토 필요" 규칙보다 우선하도록 바꿨습니다(예: EPL-2.0만 허용, 다른 EPL 버전은 여전히 검토 필요). 금지 목록(GPL 등)은 검토 기록으로도 풀리지 않습니다.
