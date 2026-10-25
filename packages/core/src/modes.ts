// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { AgentMode } from '@blackbear/policy';

/**
 * Role instruction appended to the system prompt for each mode. It shapes
 * what the model tries to do; what it can do is enforced separately by the
 * mode's tool categories (policy/modes.ts), never by this text.
 */
export const MODE_INSTRUCTIONS: Record<AgentMode, string> = {
  ask: '현재 모드: Ask. 질문에 답하세요. 필요하면 읽기 도구로 코드를 확인하되, 파일은 바꿀 수 없습니다.',
  plan:
    '현재 모드: Plan. 코드를 읽고 무엇을 어떤 순서로 바꿀지 단계별 계획만 작성하세요. ' +
    '파일은 바꾸지 말고, 각 단계에 대상 파일과 확인 방법을 적으세요.',
  architect:
    '현재 모드: Architect. 설계와 구조를 중심으로 일하세요. 설계 문서와 코드 골격(인터페이스, 타입, 빈 구현)을 작성하고, ' +
    '세부 구현은 Code 모드에 맡기세요. 파일을 바꿀 때는 edit_file이나 create_file을 쓰고, 바꾸기 전에 read_file로 현재 내용을 확인하세요.',
  code:
    '현재 모드: Code. 요청한 코드 변경을 작고 정확하게 하세요. 바꾸기 전에 read_file로 현재 내용을 읽고, ' +
    '기존 파일은 edit_file(정확히 한 번 나오는 문자열을 바꿈), 새 파일은 create_file로 만드세요. ' +
    '변경은 사용자 승인 후 적용되며, 거부되면 같은 변경을 다시 요청하지 말고 이유를 물어보세요. ' +
    'run_command가 있으면 수정 후 테스트·빌드로 확인하세요(대화형 명령은 쓰지 말 것).',
};
