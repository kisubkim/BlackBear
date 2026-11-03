// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { Agent } from '@blackbear/core';
import { isModelAllowed, recordAudit } from '@blackbear/policy';
import type { ModelInfo } from '@blackbear/providers';
import { toBlackbearError } from '@blackbear/shared';
import type { ModelChoice, ModelPort } from '@blackbear/tui';
import type { ConnectionManager } from './connections.js';
import type { Runtime } from '@blackbear/engine';

const LIST_TIMEOUT_MS = 5_000;

/**
 * `/model` backend. Lists the models of every saved connection (`/server`)
 * the policy allows, plus the current server when it is not a saved one, so
 * a model on another server can be picked directly: that switches servers.
 * Switching is checked against the model profiles of the effective policy and
 * audited, and the choice is saved as the default. The offline mock provider
 * has no policy-bound models, so any of its models may be selected.
 */
export function createModelPort(
  runtime: Runtime,
  agent: Agent,
  connections: ConnectionManager | null,
): ModelPort {
  const { policy, logger } = runtime;
  const offline = (): boolean => agent.llm.id === 'mock';
  const allowed = (id: string): boolean => offline() || isModelAllowed(id, policy);

  const choices = (models: readonly ModelInfo[], connection?: string): ModelChoice[] =>
    models.map((m) => ({
      id: m.id,
      allowed: allowed(m.id),
      ...(connection === undefined ? {} : { connection }),
      current: m.id === agent.model && connection === connections?.currentName,
    }));

  return {
    list: async () => {
      const current = connections?.currentName;
      const saved = offline() ? [] : (connections?.list().filter((c) => !c.denied) ?? []);
      // One unreachable server must not hide the others.
      const lists = await Promise.all(
        saved.map((c) =>
          (c.name === current
            ? agent.llm.listModels(AbortSignal.timeout(LIST_TIMEOUT_MS))
            : (connections?.listModels(c.name, AbortSignal.timeout(LIST_TIMEOUT_MS)) ??
              Promise.resolve([]))
          ).then(
            (models) => choices(models, c.name),
            () => [],
          ),
        ),
      );
      if (current === undefined || !saved.some((c) => c.name === current)) {
        lists.unshift(choices(await agent.llm.listModels(AbortSignal.timeout(LIST_TIMEOUT_MS))));
      }
      return lists.flat();
    },
    select: async (id, connection) => {
      if (!allowed(id)) {
        recordAudit(logger, { type: 'model.denied', model: id });
        return { ok: false, reason: `관리자 정책이 허용하지 않은 모델입니다: ${id}` };
      }
      if (connection !== undefined && connection !== connections?.currentName) {
        if (!connections) return { ok: false, reason: '이 실행에서는 서버를 바꿀 수 없습니다.' };
        try {
          await connections.use(connection, undefined, id);
        } catch (err) {
          return { ok: false, reason: toBlackbearError(err).message };
        }
      } else {
        agent.setModel(id);
        if (!offline()) connections?.rememberModel(id);
      }
      logger.info('agent.model_changed', { data: { model: id, mode: agent.mode } });
      return { ok: true };
    },
  };
}
