// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChatMessage } from '@blackbear/providers';

/**
 * Conversation compaction (`/compact`, ADR 0010): older messages become one
 * summary written by the model; the latest requests stay as they were.
 */

/** First line of the summary message (also what a session title starts with). */
export const SUMMARY_MARK = '[이전 대화 요약]';
/** Reply placed after the summary, so user and assistant turns keep alternating. */
export const SUMMARY_ACK = '요약을 확인했습니다. 이어서 진행하겠습니다.';
/** Latest user requests (with everything after them) kept word for word. */
export const COMPACT_KEEP_TURNS = 2;

const TOOL_ARGS_MAX = 300;
const TOOL_RESULT_MAX = 1500;

export const COMPACT_SYSTEM =
  '당신은 코딩 에이전트의 대화를 요약하는 도우미입니다. 요약은 다음 작업자가 대화 원문 없이 일을 이어 가는 데 쓰입니다. ' +
  '대화에 있던 사실만 쓰고, 파일 경로·함수 이름·명령·오류 문구·설정 값처럼 구체적인 것은 그대로 남기세요. ' +
  '비밀값(토큰·비밀번호·키)은 적지 마세요. 도구를 호출하지 말고 요약만 답하세요.';

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)} …(${text.length - max}자 생략)` : text;
}

/** One message as plain text for the summarizer. */
function render(m: ChatMessage): string {
  switch (m.role) {
    case 'user':
      return `사용자: ${m.content}`;
    case 'assistant': {
      const calls = (m.toolCalls ?? []).map(
        (c) => `(도구 호출 ${c.name}: ${cut(c.arguments, TOOL_ARGS_MAX)})`,
      );
      return ['Blackbear: ' + m.content, ...calls]
        .filter((l) => l.trim() !== 'Blackbear:')
        .join('\n');
    }
    case 'tool':
      return `(도구 결과 ${m.name}: ${cut(m.content, TOOL_RESULT_MAX)})`;
    default:
      return '';
  }
}

/**
 * Where to split: index of the first message kept as is (the start of the
 * `keep`-th last user request), or null when there is nothing older to summarize.
 */
export function compactSplit(messages: readonly ChatMessage[], keep: number): number | null {
  const users = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  if (users.length <= keep) return null;
  const at = users[users.length - keep] ?? 0;
  return at > 0 ? at : null;
}

/**
 * The older part as text for the summarizer, cut to `maxChars`. When it is too
 * long the earliest exchanges go first, but an earlier summary is kept.
 */
export function compactTranscript(older: readonly ChatMessage[], maxChars: number): string {
  const parts = older.map(render).filter((p) => p !== '');
  const previous = parts[0]?.startsWith(`사용자: ${SUMMARY_MARK}`) ? parts.shift() : undefined;
  let budget = maxChars - (previous?.length ?? 0);
  const kept: string[] = [];
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i] as string;
    if (p.length > budget) break;
    kept.unshift(p);
    budget -= p.length + 2;
  }
  const dropped = parts.length - kept.length;
  return [
    ...(previous ? [previous] : []),
    ...(dropped > 0 ? [`(오래된 메시지 ${dropped}개는 길어서 생략)`] : []),
    ...kept,
  ].join('\n\n');
}

/** The request to the summarizer. */
export function compactPrompt(transcript: string, focus?: string): string {
  return [
    '아래 대화를 요약해 주세요. 형식(한국어, 60줄 이내, 해당 없는 절은 생략):',
    '',
    '## 목표',
    '- 사용자가 이루려는 것',
    '## 지금까지 한 일',
    '- 한 일과 결과(확인·테스트 결과 포함)',
    '## 결정 사항',
    '- 정한 것과 이유',
    '## 바뀐 파일',
    '- 경로와 무엇을 바꿨는지',
    '## 진행 중·다음 할 일',
    '- 끝나지 않은 일, 바로 이어서 할 일',
    '## 중요한 사실',
    '- 경로, 명령, 오류 문구, 설정 값, 사용자가 말한 선호',
    ...(focus ? ['', `특히 이것을 자세히 남기세요: ${focus}`] : []),
    '',
    '----- 대화 -----',
    transcript,
  ].join('\n');
}

/** The compacted history: summary, acknowledgement, then the kept messages. */
export function compactedHistory(
  title: string,
  summary: string,
  recent: readonly ChatMessage[],
): ChatMessage[] {
  return [
    { role: 'user', content: `${SUMMARY_MARK} ${title}\n\n${summary.trim()}` },
    { role: 'assistant', content: SUMMARY_ACK },
    ...recent,
  ];
}
