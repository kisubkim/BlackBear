# ADR 0044: MIT License로 전환

- 상태: 채택
- 날짜: 2026-12-04
- 관련: [라이선스 전략](../LICENSING_STRATEGY.md)

## 배경

- Blackbear는 처음부터 독점(All Rights Reserved)으로 관리했습니다. 원래는 권리자가 개인 시간에 자기가 쓰려고 만든 도구입니다.
- 사람의 결정: 회사에서도 쓰려면 MIT로 공개하는 것이 좋음. 회사는 MIT 조건으로 가져가 고쳐 쓰고, 이 저장소는 권리자가 개인적으로 계속 업데이트함. 개인 시간에 만들어 권리 문제가 없음을 권리자가 확인함.

## 확인한 것

- 의존성: 외부 패키지 365개 중 금지·불명 0건(GPL 계열은 처음부터 막음). 배포에 들어가는 것은 MIT·Apache-2.0·BSD·ISC 등 관대한 라이선스와, 수정 없이 라이브러리로만 쓰는 EPL-2.0(elkjs, 파일 단위 copyleft라 고친 EPL 파일만 공개 의무) 하나입니다. 모두 MIT 배포와 함께 쓸 수 있고, 고지는 THIRD_PARTY_NOTICES로 보존합니다.
- 함께 배포하는 Node.js 런타임(MIT)과 그 고지(`node/LICENSE`)는 그대로입니다.
- 다른 코딩 도구(Claude Code, Codex, OpenCode, Roo Code)의 코드는 가져오지 않았습니다(처음부터의 규칙).
- Git 이력(181개 커밋)에 실제 비밀값은 없습니다(테스트용 가짜 토큰 문자열만). 커밋 작성자 메일은 GitHub noreply 주소입니다.

## 결정

- 원저작물의 라이선스를 MIT로 바꿉니다. `COPYRIGHT`를 없애고 MIT 전문의 `LICENSE`를 둡니다.
- 소스 헤더는 `// Copyright (c) 2026 Kisub Kim` + `// SPDX-License-Identifier: MIT`(스크립트·설치 파일도 같은 저작권 줄). ESLint 헤더 규칙도 바꿉니다.
- 모든 `package.json`의 `license`를 `MIT`로 하고, npm에는 올리지 않으므로 `"private": true`는 유지합니다. 라이선스 검사의 자체 패키지 확인도 `MIT`를 요구합니다.
- 배포물(zip, tar.gz, MSI, VS Code 확장)에는 `LICENSE`가 들어가고, VS Code 확장 매니페스트에 라이선스를 적습니다.
- 의존성 정책(GPL·AGPL·SSPL 금지, 그 밖은 검토)은 그대로 둡니다.
- 과거 기록(DEVELOPMENT_HISTORY, ROADMAP, 이전 ADR)은 그때의 사실이라 고치지 않습니다.

## 결과

- 누구나(회사 포함) MIT 조건으로 쓰고 고치고 배포할 수 있습니다. 조건은 저작권·허락 고지를 유지하는 것뿐이고, 보증은 없습니다.
- 공개한 버전의 MIT 허락은 되돌릴 수 없습니다. "Blackbear"라는 이름(상표)은 MIT에 포함되지 않습니다.
- GitHub 저장소를 공개로 바꾸는 것은 권리자가 따로 정합니다.
