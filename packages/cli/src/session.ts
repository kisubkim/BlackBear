// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { ProviderSetup, Runtime } from './runtime.js';
import { ToolRegistry, builtinTools } from '@blackbear/tools';

export const DEFAULT_SYSTEM_PROMPT =
  '당신은 Blackbear, 사내 개발자를 돕는 터미널 코딩 어시스턴트입니다. 간결하고 정확하게 답하세요. ' +
  '제공된 도구만 사용할 수 있으며, 셸 명령은 실행할 수 없습니다.';

export interface Session {
  agent: Agent;
  events: EventDispatcher;
  model: string;
}

export function createSession(runtime: Runtime, setup: ProviderSetup): Session {
  const { config, policy, logger } = runtime;
  const events = new EventDispatcher((_error, event) => {
    logger.error('events.handler_failed', { data: { eventType: event.type } });
  });
  const model = setup.model ?? 'unknown';
  const agent = new Agent(new Conversation(config.agent.systemPrompt ?? DEFAULT_SYSTEM_PROMPT), {
    provider: setup.provider,
    model,
    mode: config.agent.mode,
    tools: new ToolRegistry(builtinTools()),
    policy,
    events,
    logger,
    maxIterations: config.agent.maxIterations,
    turnTimeoutMs: config.agent.turnTimeoutMs,
    maxContextChars: config.agent.maxContextChars,
    contextTokens: config.provider.contextTokens,
    workspaceRoot: runtime.io.cwd,
    temperature: config.provider.temperature,
    maxTokens: config.provider.maxTokens,
  });
  return { agent, events, model };
}
