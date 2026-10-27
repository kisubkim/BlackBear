// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

describe('pasted images (memory)', () => {
  it('sends an image with its own turn only, then lets it go', async () => {
    const provider = new MockProvider({
      script: [
        { toolCalls: [{ name: 'current_time', arguments: {} }] },
        { text: '빨간 화면입니다' },
        { text: '네' },
      ],
    });
    const agent = new Agent(new Conversation('system'), {
      provider,
      model: 'mock-echo',
      tools: new ToolRegistry(builtinTools()),
      policy: policyFrom({
        schemaVersion: 3,
        modelProfiles: { 'mock-echo': {} },
        tools: { allowed: ['current_time'] },
      }),
      events: new EventDispatcher(),
      maxIterations: 4,
      turnTimeoutMs: 5_000,
      maxContextChars: 100_000,
      workspaceRoot: '.',
    });
    const image = { mime: 'image/png' as const, data: 'A'.repeat(1_000) };
    await agent.runTurn('이 화면 봐 [이미지 1]', undefined, [image]);
    // Both requests of that turn (before and after the tool call) carried the image.
    const withImage = (i: number): boolean =>
      provider.requests[i]?.messages.some(
        (m) => m.role === 'user' && (m.images?.length ?? 0) > 0,
      ) ?? false;
    expect(withImage(0)).toBe(true);
    expect(withImage(1)).toBe(true);
    // After the turn only the marker is left, and the next request does not resend it.
    expect(agent.conversation.messages[0]).toEqual({
      role: 'user',
      content: '이 화면 봐 [이미지 1]',
    });
    await agent.runTurn('고마워');
    expect(withImage(2)).toBe(false);
  });
});
