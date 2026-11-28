// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { Runtime, Session, SettingsPort } from '@blackbear/engine';
import { personalModeBlocked } from '@blackbear/policy';
import { BlackbearError, ErrorCode, toBlackbearError } from '@blackbear/shared';
import { ConnectionManager } from './connections.js';
import { createConfigPort } from './config-port.js';
import { createModelPort } from './model-port.js';
import { statusRows } from './status-rows.js';

/** The hint an editor looks for to offer turning personal mode on (ADR 0042). */
export const PERSONAL_HINT =
  '이 PC에는 회사 정책이 없습니다. 혼자 쓰는 PC라면 개인 모드를 켜세요(blackbear personal on), 흑곰을 다시 시작한 뒤 서버를 넣으면 됩니다.';

/** The terminal's wording of a /server add note, for the editor. */
export function editorNote(note: string): string {
  return note
    .replace('/model 로 고를 수 있습니다', '"서버·모델 바꾸기"에서 고를 수 있습니다')
    .replace(
      /정확히 하려면 \/server add .*$/,
      '정확히 하려면 터미널에서 /server add 로 context 토큰 수를 넣어 다시 등록하세요',
    );
}

/**
 * Servers and models for the editor protocol (ADR 0042), built on the same
 * ConnectionManager and model port as the terminal's /server and /model.
 */
export function createSettingsPort(
  runtime: Runtime,
  session: Session,
  fetchImpl?: typeof fetch,
): SettingsPort {
  const agent = session.agent;
  const connections = new ConnectionManager(runtime, agent, fetchImpl);
  const models = createModelPort(runtime, agent, connections);
  const config = createConfigPort(runtime, agent);
  // A PC without any policy refuses every server; personal mode is the way out.
  const explain = (err: unknown): never => {
    const error = toBlackbearError(err);
    const noPolicy =
      runtime.admin.source.status !== 'loaded' &&
      runtime.admin.source.personal !== true &&
      personalModeBlocked(runtime.systemPolicyPath) === null;
    if (error.code === ErrorCode.PolicyEndpointDenied && noPolicy) {
      throw new BlackbearError(error.code, error.message, { hint: PERSONAL_HINT, cause: err });
    }
    throw error;
  };
  return {
    servers: () =>
      connections.list().map((c) => ({
        name: c.name,
        server: c.server,
        baseUrl: c.baseUrl,
        model: c.model,
        toolCalling: c.toolCalling,
        current: c.current,
        ...(c.denied ? { denied: c.denied } : {}),
      })),
    addServer: async (params, signal) => {
      try {
        const added = await connections.add(
          params.url,
          {
            name: params.name,
            model: params.model,
            apiKeyEnv: params.apiKeyEnv,
            contextTokens: params.contextTokens,
          },
          signal,
        );
        return { name: added.name, notes: added.notes.map(editorNote) };
      } catch (err) {
        return explain(err);
      }
    },
    useServer: async (name, signal) => {
      try {
        await connections.use(name, signal);
      } catch (err) {
        explain(err);
      }
    },
    removeServer: (name) => {
      if (name === connections.currentName) {
        throw new BlackbearError(
          ErrorCode.CliUsage,
          '지금 쓰는 서버는 지울 수 없습니다. 다른 서버로 바꾼 뒤 지우세요.',
        );
      }
      connections.remove(name);
    },
    models: () => models.list(),
    setModel: (id, connection) => models.select(id, connection),
    config: () => ({
      settings: config.settings(),
      adminRows: config.adminRows(),
      paths: config.paths(),
    }),
    setConfig: (key, value) => config.set(key, value),
    policyText: () => config.policyText(),
    statusRows: () => statusRows(runtime, session),
  };
}
