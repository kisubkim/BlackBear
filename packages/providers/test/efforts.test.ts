// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_EFFORTS,
  OpenAICompatibleProvider,
  effortAllowed,
  parseEffort,
  presetEfforts,
} from '@blackbear/providers';
import { startFakeServer } from './fake-openai-server.js';
import type { FakeServer } from './fake-openai-server.js';

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('reasoning effort per model', () => {
  it('knows DeepSeek V4.1, gemma4 and gpt-oss by name', () => {
    const deepseek = presetEfforts('deepseek-ai/DeepSeek-V4.1-Flash-1017');
    expect(deepseek).toMatchObject({
      levels: ['none', 'low', 'high', 'xhigh', 'max'],
      numbers: true,
    });
    expect(deepseek && effortAllowed('medium', deepseek)).toBe(false);
    expect(deepseek && effortAllowed(80, deepseek)).toBe(true);
    const gemma = presetEfforts('gemma4:12b');
    expect(gemma).toMatchObject({ levels: ['none', 'low', 'medium', 'high'], numbers: false });
    expect(gemma && effortAllowed(50, gemma)).toBe(false);
    expect(presetEfforts('openai/gpt-oss-120b')?.levels).toEqual(['low', 'medium', 'high']);
    expect(presetEfforts('Qwen/Qwen2.5-1.5B-Instruct')).toBeNull();
    expect(DEFAULT_EFFORTS.levels).toEqual(['low', 'medium', 'high']);
  });

  it('parses level names and whole numbers 1-100', () => {
    expect(parseEffort('XHigh')).toBe('xhigh');
    expect(parseEffort('75')).toBe(75);
    expect(parseEffort('0')).toBeNull();
    expect(parseEffort('101')).toBeNull();
    expect(parseEffort('7.5')).toBeNull();
    expect(parseEffort('ultra')).toBeNull();
  });

  it('sends a level as reasoning_effort and a number to the chat template', async () => {
    server = await startFakeServer();
    const provider = new OpenAICompatibleProvider({
      baseUrl: server.baseUrl,
      model: 'test-model',
      timeoutMs: 5_000,
      stream: true,
      toolCalling: false,
      guard: () => undefined,
    });
    const drain = async (effort: 'none' | number): Promise<void> => {
      for await (const chunk of provider.streamChat({
        model: 'test-model',
        messages: [{ role: 'user', content: 'hi' }],
        reasoningEffort: effort,
      })) {
        void chunk;
      }
    };
    await drain('none');
    await drain(80);
    expect(server.requests[0]?.body).toMatchObject({ reasoning_effort: 'none' });
    expect(server.requests[1]?.body).toMatchObject({
      chat_template_kwargs: { reasoning_effort: 80 },
    });
    expect(server.requests[1]?.body).not.toHaveProperty('reasoning_effort');
  });
});
