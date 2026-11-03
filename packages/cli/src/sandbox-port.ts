// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { Agent } from '@blackbear/core';
import {
  ISOLATION_LABEL,
  ISOLATION_LEVEL,
  SensitivePathMatcher,
  resolveExecution,
  updateUserConfigFile,
} from '@blackbear/policy';
import type { PolicyNote } from '@blackbear/policy';
import { createExecRunner } from '@blackbear/tools';
import type { SandboxChange, SandboxPort, SandboxView } from '@blackbear/tui';
import type { Runtime } from '@blackbear/engine';

/**
 * `/sandbox` backend (ADR 0006 E): shows where and how commands run and saves
 * the user's choices. Choices are resolved against the admin policy exactly
 * like at start-up, so nothing wider than the admin allows takes effect; the
 * running agent switches to the new runner at once.
 */
export function createSandboxPort(runtime: Runtime, agent: Agent): SandboxPort {
  const view = (): SandboxView => {
    const e = runtime.policy.execution;
    const runner = agent.exec;
    return {
      enabled: e.shell === 'enabled',
      isolation: e.isolation,
      choices: e.isolations.map((id) => ({
        id,
        label: ISOLATION_LABEL[id],
        level: ISOLATION_LEVEL[id],
      })),
      label: runner?.label ?? '명령 실행 꺼짐',
      level: runner?.level ?? null,
      writable: e.sandbox.writable,
      gitWritable: e.sandbox.gitWritable,
      showHome: e.sandbox.showHome,
      network: e.network.mode,
    };
  };

  return {
    view,
    set: (change: SandboxChange) => {
      const admin = runtime.admin.policy;
      if (!admin || admin.execution.shell !== 'enabled') {
        return ['관리자 정책이 명령 실행을 허용하지 않아 바꿀 것이 없습니다(execution.shell).'];
      }
      const config = updateUserConfigFile(runtime.user.source.path, (raw) => {
        const execution = { ...((raw['execution'] ?? {}) as Record<string, unknown>) };
        const sandbox = { ...((execution['sandbox'] ?? {}) as Record<string, unknown>) };
        if (change.isolation !== undefined) execution['isolation'] = change.isolation;
        if (change.network !== undefined) execution['network'] = change.network;
        if (change.writable !== undefined) sandbox['writable'] = change.writable;
        if (change.gitWritable !== undefined) sandbox['gitWritable'] = change.gitWritable;
        if (change.showHome !== undefined) sandbox['showHome'] = change.showHome;
        execution['sandbox'] = sandbox;
        raw['execution'] = execution;
      });
      const notes: PolicyNote[] = [];
      const execution = resolveExecution(
        {
          admin: {
            shell: admin.execution.shell,
            isolation: admin.execution.isolation,
            wslDistro: admin.execution.wslDistro,
            sandbox: admin.execution.sandbox,
            network: admin.network.tools,
          },
          user: {
            isolation: config.execution.isolation,
            sandbox: config.execution.sandbox,
            network: config.execution.network,
          },
          platform: process.platform,
        },
        notes,
      );
      runtime.config = { ...runtime.config, execution: config.execution };
      runtime.policy = { ...runtime.policy, execution };
      agent.setExec(
        createExecRunner(execution, { files: new SensitivePathMatcher(runtime.policy.files.deny) }),
      );
      runtime.logger.info('sandbox.changed', {
        data: {
          isolation: execution.isolation ?? 'none-available',
          network: execution.network.mode,
        },
      });
      return notes.map((n) => `  관리자 정책 범위 밖이라 적용하지 않음: ${n.detail}`);
    },
    check: async () => {
      const runner = agent.exec;
      if (!runner) return '명령 실행이 꺼져 있거나 쓸 수 있는 실행 위치가 없습니다.';
      const probe = await runner.probe();
      return probe.ok ? `확인됨: ${probe.detail}` : `쓸 수 없음: ${probe.reason}`;
    },
  };
}
