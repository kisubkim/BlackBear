// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { AgentMode } from '@blackbear/policy';

const WORKING =
  '요청한 변경을 작고 정확하게 하세요. 바꾸기 전에 read_file로 현재 내용을 읽고, ' +
  '기존 파일은 edit_file(정확히 한 번 나오는 문자열을 바꿈), 새 파일은 create_file로 만드세요. ' +
  'run_command가 있으면 수정 후 테스트·빌드로 확인하세요(대화형 명령은 쓰지 말 것).';

const ASKED =
  ' 변경과 명령은 사용자 승인 후 적용되며, 거부되면 같은 요청을 반복하지 말고 이유를 물어보세요.';

/**
 * Role instruction appended to the system prompt for each mode. It shapes
 * what the model tries to do; what it can do is enforced separately by the
 * mode's tool categories and the approval engine, never by this text.
 */
export const MODE_INSTRUCTIONS: Record<AgentMode, string> = {
  plan:
    '현재 모드: Plan. 코드를 읽고 질문에 답하거나, 무엇을 어떤 순서로 바꿀지 단계별 계획을 세우세요. ' +
    '각 단계에 대상 파일과 확인 방법을 적으세요. 코드·설정 파일은 바꿀 수 없고 커밋과 명령 실행도 할 수 없습니다. ' +
    '문서(.md, .txt 등)는 create_file·edit_file로 쓸 수 있으니, 계획이나 설계를 파일로 남기라는 요청에는 문서로 작성하세요.',
  manual: `현재 모드: 수동. ${WORKING}${ASKED}`,
  'auto-edit': `현재 모드: 편집 자동. ${WORKING} 파일 변경은 바로 적용되고, 커밋과 명령 실행은 사용자 승인 후 진행됩니다.`,
  auto: `현재 모드: 자동. ${WORKING} 관리자가 허용한 범위에서 변경·커밋·명령 실행이 승인 없이 진행되니, 되돌리기 어려운 작업은 먼저 설명하세요.`,
};
