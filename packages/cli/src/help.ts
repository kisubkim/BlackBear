// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

const GLOBAL = `전역 옵션:
  -c, --config <path>    사용자 설정 파일 경로 (기본: ~/.blackbear/config.json, 환경 변수 BLACKBEAR_CONFIG)
  -m, --model <id>       모델 ID 지정 (설정 파일 값보다 우선)
      --base-url <url>   LLM 서버 base URL 지정 (관리자 허용 목록 검사 대상)
      --mock             내장 Mock 프로바이더 사용 (네트워크 없음)
  -r, --resume <ID>      저장된 세션 이어가기 (ID 앞 4자 이상)
      --continue         이 작업 폴더의 가장 최근 세션 이어가기
      --ephemeral        이번 대화를 저장하지 않음
      --mode <모드>      모드: research(자료 조사) | plan | manual(수동) | auto-edit(편집 자동) | auto(자동), 관리자 정책 범위 안에서만
      --log-level <lv>   로그 수준: debug | info | warn | error | silent
      --json             show/list 명령 결과를 JSON으로 출력
  -h, --help             도움말
  -v, --version          버전`;

const MAIN = `blackbear - 사내 로컬 LLM용 터미널 코딩 에이전트

사용법:
  blackbear [옵션]                 대화형 TUI 시작
  blackbear ask "<질문>" [옵션]     한 번 질문하고 응답을 표준 출력으로 스트리밍
  blackbear serve --stdio          편집기(VS Code 등) 연동: 표준 입출력으로 JSON-RPC 메시지 주고받기
  blackbear sessions list [--all]  저장된 세션 목록 (기본: 현재 작업 폴더)
  blackbear sessions delete <ID>   세션 삭제 (--all: 전체 삭제)
  blackbear doctor                 설정·정책·서버 연결 진단
  blackbear model list             허용된 LLM 서버의 모델 목록
  blackbear server [list]          저장된 LLM 서버 연결 목록 (TUI의 /server)
  blackbear server add <주소> [이름]  서버를 살펴보고 저장, 기본 연결로 지정
  blackbear server use <이름>       기본 연결 바꾸기
  blackbear config show            적용 중인 사용자 설정 표시
  blackbear config check <파일>    사용자 설정 파일(config.json) 검사
  blackbear policy show            적용 중인 보안 정책(우선순위 반영 결과) 표시
  blackbear policy check <파일>    관리자 정책 파일 검사(모드별 동작, 예전 형식은 새 형식으로)
  blackbear policy prompt [파일]   모델에 가는 시스템 프롬프트(흑곰 기본 + 회사)
  blackbear policy keygen <폴더> [키 ID]   정책 서명 키 만들기(개인 키, policy-signing.json)
  blackbear policy sign <정책> <개인키> <키 ID> <버전> <만료일>   정책 서명(<이름>.signed.json)
  blackbear policy pull            정책 서버에서 지금 정책 받기(policy-signing.json의 remote)
  blackbear audit verify          감사 로그 해시 체인 검사(빠지거나 바뀐 기록 찾기)
  blackbear update [check]         새 버전 확인·설치(관리자 정책 updates가 켜져 있을 때)
  blackbear release sign <미러 폴더> <개인키> <키 ID> <만료일>   미러의 릴리스 목록 서명(release.json)
  blackbear personal [on|off]      개인 모드(회사 정책이 없는 PC에서 사용자가 정하는 정책)
  blackbear skill add <주소> [-y]   주소(http·https)의 SKILL.md나 스킬 zip을 내 스킬 폴더로
  blackbear skill update [이름]    주소에서 받은 스킬을 다시 받기 · skill remove <이름> · skill sources
  blackbear mcp hash <파일>...     stdio MCP 서버 파일의 SHA-256(정책 mcp.servers.<이름>.files용)
  blackbear backup [파일|list]     사용자 설정·정책 폴더 백업, 백업 목록
  blackbear restore <번호|파일>    백업한 설정·정책으로 되돌리기
  blackbear help <명령>            명령별 도움말

${GLOBAL}

대화형 모드: TUI 안에서 /help 를 입력하면 단축키와 슬래시 명령을 볼 수 있습니다.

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
blackbear config check <파일>

show: 사용자 설정 파일 위치와 CLI 옵션까지 반영된 최종 설정을 표시합니다.
      API 키 값은 저장·표시하지 않으며, 키를 담은 환경 변수 이름과 설정 여부만 보여 줍니다.
check: 설정 파일을 쓰지 않고 형식만 검사합니다(배포할 config.json 확인용).`,
  policy: `blackbear policy show [--json]
blackbear policy check <파일> [--json]

show: 관리자 정책과 사용자 설정을 우선순위대로 합친 최종 정책을 표시합니다.
check: 정책 파일을 설치하지 않고 검사해 모드별 동작(자동·승인·금지)을 보여 줍니다.
       예전 형식(schemaVersion 1·2)이면 --json으로 같은 의미의 새 형식(3)을 출력합니다.
우선순위: 내장 잠금 > 관리자 정책 > 모델 프로필 > 모드 > 사용자 설정(축소만 가능) > 기본 거부`,
  ask: `blackbear ask "<질문>" [--mock] [-m <모델>] [--resume <ID> | --continue] [--ephemeral] [--mode <모드>]

대화형 TUI 없이 한 번 질문하고 응답을 스트리밍합니다. 도구 이벤트와 오류는 표준 오류로 출력합니다.
승인할 사람이 없으므로 승인이 필요한 호출(수동 방식의 파일 쓰기 등)은 거부합니다.
대화는 세션으로 저장되며(정책이 허용할 때), --resume/--continue로 이어갈 수 있습니다.
Ctrl+C로 취소할 수 있습니다.`,
  server: `blackbear server [list] [--json]
blackbear server add <주소> [이름] [model=모델] [key=환경변수] [context=토큰수]
blackbear server use <이름>
blackbear server remove <이름>

OpenAI 호환 서버(vLLM, Ollama, llama.cpp 등) 연결을 사용자 설정에 저장하고 고릅니다.
add는 /models로 모델과 서버 종류(vLLM은 context 길이도)를 알아내고, 정책이 허용한 모델로
도구 호출 지원 여부를 시험한 뒤 저장하고 기본 연결로 지정합니다.
주소는 관리자 정책(network.model.allow)이 허용한 것만 등록할 수 있습니다.
vLLM은 context 길이를 알려 주고, Ollama·llama.cpp는 context=<토큰 수>로 지정합니다
(Ollama: ollama ps의 CONTEXT 열, llama.cpp: -c 값).
"http://호스트:포트"만 주면 /v1을 붙입니다. API 키는 값이 아니라 환경 변수 이름(key=VLLM_API_KEY)으로 지정합니다.`,
  update: `blackbear update
blackbear update check

관리자 정책 updates가 켜져 있을 때 사내 미러(updates.source)에서 새 버전을 확인합니다.
check는 확인만 하고, update는 받아서 확인(서명된 release.json 또는 체크섬)한 뒤
흑곰이 끝나면 사용자 설치 폴더에 설치합니다(MSI로 설치했으면 새 MSI로). 지금보다 높은 버전만 설치합니다.
PC 전체 설치(Program Files)는 관리자 배포로 업데이트되므로 설치하지 않습니다.
자동 설치를 알림만으로 낮추려면 /config update notify, 알림도 끄려면 /config update quiet.`,
  personal: `blackbear personal [status]
blackbear personal on
blackbear personal off

회사 정책이 없는 PC(회사 밖에서 혼자 쓰는 PC)에서 사용자가 정책을 정해 쓰는 개인 모드입니다(ADR 0033).
on은 ~/.blackbear/personal-policy.json을 안전한 시작 설정(읽기·편집·git, 커밋 승인, 명령 실행 꺼짐)으로 만듭니다.
형식은 관리자 정책과 같고, /server add로 넣은 서버는 허용 목록에 더해집니다. 책임은 사용자에게 있습니다.
회사 정책, 회사 공개 키(policy-signing.json), 차단 파일(no-personal-mode)이 정책 폴더에 있으면 쓸 수 없습니다.
off는 파일을 personal-policy.json.off로 남겨 두고, 다시 on 하면 그대로 씁니다.`,
  backup: `blackbear backup [파일]
blackbear backup list
blackbear restore <번호|파일>

사용자 설정(config.json, 개인 정책, 정책 상태)과 정책 폴더(policy.json, policy-signing.json, config.json,
skills.zip)를 파일 하나로 백업합니다. 기본 위치: ~/.blackbear/backups (ADR 0034).
restore는 지금 상태를 먼저 백업한 뒤 되돌립니다. 정책 폴더는 관리자 권한이 필요해, 권한이 없으면
파일을 따로 두고 관리자 명령을 알려 줍니다. API 키 값은 설정에 없으므로 백업에도 없습니다.`,
  release: `blackbear release sign <미러 폴더> <개인키.pem> <키 ID> <만료일 YYYY-MM-DD>

npm run mirror로 만든 미러 폴더의 latest.txt·SHA256SUMS.txt로 서명된 릴리스 목록(release.json)을 씁니다.
키는 blackbear policy keygen으로 만들고, 공개 키를 관리자 정책 updates.keys에 넣습니다.`,
  serve: `blackbear serve --stdio [--mock] [-m <모델>] [--resume <ID> | --continue] [--ephemeral] [--mode <모드>]

편집기 확장(VS Code 등)이 흑곰을 하위 프로세스로 띄워 쓰는 방식입니다(ADR 0017).
표준 입력·출력으로 한 줄에 하나씩 JSON-RPC 2.0 메시지를 주고받습니다. 표준 출력에는 메시지만 나갑니다.
관리자 정책, 격리, 승인 규칙은 터미널과 같습니다. 승인이 필요한 호출은 편집기에 승인 요청(approval)을 보내고,
답이 없거나 승인하지 않으면 거부합니다. 메시지 형식은 docs/EDITOR_PROTOCOL.md에 있습니다.`,
  sessions: `blackbear sessions list [--all] [--json]
blackbear sessions delete <ID>
blackbear sessions delete --all

대화 세션은 ~/.blackbear/sessions/sessions.db(로컬 SQLite)에 저장됩니다. 대화 내용이 들어 있으므로
보존 기간(session.retentionDays, 관리자 상한 적용)이 지나면 자동 삭제됩니다.
관리자 정책 session.persistence=false 또는 사용자 설정 session.enabled=false면 저장하지 않습니다.`,
};

export function helpText(topic?: string): string {
  if (topic === undefined) return MAIN;
  const text = TOPICS[topic];
  return text === undefined
    ? `${MAIN}\n\n(알 수 없는 도움말 주제: ${topic})`
    : `${text}\n\n${GLOBAL}`;
}
