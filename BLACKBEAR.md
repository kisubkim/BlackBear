# Blackbear

로컬 LLM(vLLM 등)과 연동하여 작동하는 로컬 우선(Local-first) 터미널 AI 코딩 에이전트입니다. 외부 클라우드 의존성 없이 보안이 강화된 개발 환경을 제공합니다.

## 명령
- 실행 및 빌드
```bash
# 빌드
npm run build

# 실행 (대화형 TUI)
npm run -s blackbear
# 실행 (단발성 질문)
npm run -s blackbear -- ask "질문 내용"
```
- 테스트
```bash
# 전체 테스트
npm test

# 특정 테스트 하나만 실행 (이름으로 필터링)
npx vitest run -t "테스트이름"
```

## 구조
- `packages/core`: 에이전트 루프, 대화 및 컨텍스트 관리
- `packages/tui`: Ink 기반의 전체 화면 UI와 슬래시 명령
- `packages/tools`: 파일 읽기, 검색, Git 관련 도구 구현
- `packages/policy`: 보안 정책 및 모드(plan, manual, auto-edit, auto) 정의
- `packages/session`: SQLite 기반 대화 세션 저장
- `packages/providers`: LLM 프로바이더(vLLM, Ollama, llama.cpp 등) 통합
- `packages/cli`: 엔트리포인트 및 CLI 인터페이스
- `packages/shared`: 공통 유틸리티 및 에러 처리

## 규칙
- **코드 스타일**: TypeScript(strict), ESLint, Prettier 준수.
- **언어**: 코드 주석은 영어, 문서·UI 문구·커밋 메시지는 한국어.
- **보안**: 민감 정보(API 키, 인증서 등)는 마스킹 처리하며, 승인된 도구 외의 시스템 명령은 제한됨.
- **모드**: 작업의 성격에 맞는 모드(plan, manual, auto-edit, auto)를 선택하여 작업 수행.
- **커밋**: 작업을 끝내기 전 `npm run validate`(타입·린트·형식·테스트·라이선스) 통과, 커밋 메시지는 한국어.

## 참고
- `README.md`: 프로젝트 전체 개요 및 설치 안내
- `docs/`: 상세 아키텍처(ADR), 보안 모델, 로드맵 포함
- `AGENTS.md`: AI 에이전트를 위한 상세 작동 규칙
- `CLAUDE.md`: (참고용) 모델 지침 파일
