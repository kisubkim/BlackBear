// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { Agent } from '@blackbear/core';
import { isModelAllowed, recordAudit } from '@blackbear/policy';
import type { ModelPort } from '@blackbear/tui';
import type { ConnectionManager } from './connections.js';
import type { Runtime } from './runtime.js';

const LIST_TIMEOUT_MS = 5_000;

/**
 * `/model` backend. Lists the models of the server in use (which `/server` can
 * change). Switching is checked against the model profiles of the effective
 * policy and audited, and the choice is saved as the default; the offline mock
 * provider has no policy-bound models, so any of its models may be selected.
 */
export function createModelPort(
  runtime: Runtime,
  agent: Agent,
  connections: ConnectionManager | null,
): ModelPort {
  const { policy, logger } = runtime;
  const offline = (): boolean => agent.llm.id === 'mock';
  const allowed = (id: string): boolean => offline() || isModelAllowed(id, policy);
  return {
    list: async () => {
      const models = await agent.llm.listModels(AbortSignal.timeout(LIST_TIMEOUT_MS));
      return models.map((m) => ({ id: m.id, allowed: allowed(m.id) }));
    },
    select: (id) => {
      if (!allowed(id)) {
        recordAudit(logger, { type: 'model.denied', model: id });
        return { ok: false, reason: `관리자 정책이 허용하지 않은 모델입니다: ${id}` };
      }
      agent.setModel(id);
      if (!offline()) connections?.rememberModel(id);
      logger.info('agent.model_changed', { data: { model: id, mode: agent.mode } });
      return { ok: true };
    },
  };
}
