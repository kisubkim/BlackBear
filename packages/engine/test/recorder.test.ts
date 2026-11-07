// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { Conversation } from '@blackbear/core';
import type { Agent } from '@blackbear/core';
import { SessionStore } from '@blackbear/session';
import { Logger } from '@blackbear/telemetry';
import { SessionRecorder } from '@blackbear/engine';
import type { Runtime } from '@blackbear/engine';

describe('SessionRecorder after /compact (ADR 0010)', () => {
  it('keeps the long conversation and goes on with the compacted one in a new session', async () => {
    const store = await SessionStore.open({
      path: ':memory:',
      cwd: '/work',
      now: () => new Date(),
    });
    const conversation = new Conversation('system');
    const agent = {
      conversation,
      model: 'm',
      mode: 'manual',
      onConversationReset: () => undefined,
    } as unknown as Agent;
    const recorder = new SessionRecorder(store, agent, {
      logger: Logger.silent(),
    } as unknown as Runtime);
    for (const content of ['하나', '둘', '셋']) {
      conversation.append({ role: 'user', content });
      conversation.append({ role: 'assistant', content: `${content} 답` });
    }
    recorder.save();
    const first = recorder.currentId;
    // Shorter history (as after /compact): appending to the old session would fail.
    conversation.replace([
      { role: 'user', content: '[이전 대화 요약] 하나\n\n요약' },
      { role: 'assistant', content: '확인' },
      { role: 'user', content: '셋' },
      { role: 'assistant', content: '셋 답' },
    ]);
    expect(recorder.continueInNew()).toBe(first);
    expect(recorder.currentId).not.toBe(first);
    expect(store.load(first ?? '').messages).toHaveLength(6);
    expect(store.load(recorder.currentId ?? '').messages).toHaveLength(4);
    store.close();
  });
});
