// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

const GLOBAL = `전역 옵션:
  -c, --config <path>    사용자 설정 파일 경로 (기본: ~/.blackbear/config.json, 환경 변수 BLACKBEAR_CONFIG)
  -m, --model <id>       모델 ID 지정 (설정 파일 값보다 우선)
      --base-url <url>   LLM 서버 base URL 지정 (관리자 허용 목록 검사 대상)
      --mock             내장 Mock 프로바이더 사용 (네트워크 없음)
      --log-level <lv>   로그 수준: debug | info | warn | error | silent
      --json             show/list 명령 결과를 JSON으로 출력
  -h, --help             도움말
  -v, --version          버전`;

const MAIN = `blackbear - 사내 로컬 LLM용 터미널 코딩 에이전트

사용법:
  blackbear [옵션]                 대화형 TUI 시작
  blackbear ask "<질문>" [옵션]     한 번 질문하고 응답을 표준 출력으로 스트리밍
  blackbear doctor                 설정·정책·서버 연결 진단
  blackbear model list             허용된 LLM 서버의 모델 목록
  blackbear config show            적용 중인 사용자 설정 표시
  blackbear policy show            적용 중인 보안 정책(우선순위 반영 결과) 표시
  blackbear help <명령>            명령별 도움말

${GLOBAL}

대화형 모드 단축키:
  Enter        전송
  Esc          진행 중인 응답 취소
  Ctrl+C       응답 중이면 취소, 대기 중이면 종료
  /help /clear /exit

종료 코드: 0 성공, 1 실행 오류, 2 사용법 오류, 3 설정·정책 거부, 130 사용자 취소`;

const TOPICS: Record<string, string> = {
  doctor: `blackbear doctor

Node.js 버전, 관리자 정책, 사용자 설정, 엔드포인트 허용 여부, 모델 허용 여부,
API 키 환경 변수, LLM 서버 연결(/models)을 순서대로 점검합니다.
실패(FAIL) 항목이 있으면 종료 코드 1을 반환합니다.`,
  model: `blackbear model list [--json]

설정된 OpenAI 호환 서버의 /models 결과를 표시합니다.
서버 주소가 관리자 허용 목록에 없으면 요청을 보내지 않고 거부합니다.`,
  config: `blackbear config show [--json]

사용자 설정 파일 위치와 CLI 옵션까지 반영된 최종 설정을 표시합니다.
API 키 값은 저장·표시하지 않으며, 키를 담은 환경 변수 이름과 설정 여부만 보여 줍니다.`,
  policy: `blackbear policy show [--json]

관리자 정책과 사용자 설정을 우선순위대로 합친 최종 정책을 표시합니다.
우선순위: 내장 잠금 > 관리자 정책 > 사용자 설정(축소만 가능) > 기본 거부`,
  ask: `blackbear ask "<질문>" [--mock] [-m <모델>]

대화형 TUI 없이 한 번 질문하고 응답을 스트리밍합니다. 도구 이벤트와 오류는 표준 오류로 출력합니다.
Ctrl+C로 취소할 수 있습니다.`,
};

export function helpText(topic?: string): string {
  if (topic === undefined) return MAIN;
  const text = TOPICS[topic];
  return text === undefined
    ? `${MAIN}\n\n(알 수 없는 도움말 주제: ${topic})`
    : `${text}\n\n${GLOBAL}`;
}
