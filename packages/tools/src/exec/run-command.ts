// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { PreparedCall, Tool, ToolContext } from '../tools.js';
import { argsError } from '../workspace.js';

/**
 * run_command (ADR 0006): one shell command in the workspace, where the
 * policy says (isolated, or directly when the admin allows "none"). Commands
 * are approved one at a time unless the approval mode is "auto" and the admin
 * rule for "execute" is "allow".
 */

const COMMAND_MAX = 4000;
const TIMEOUT_DEFAULT_S = 120;
const TIMEOUT_MAX_S = 600;

function seconds(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)}초` : `${Math.round(ms / 1000)}초`;
}

async function prepareRun(raw: unknown, ctx: ToolContext): Promise<PreparedCall> {
  const args = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const command = args['command'];
  if (typeof command !== 'string' || command.trim() === '' || command.includes('\0')) {
    throw argsError('command 인자는 비어 있지 않은 문자열이어야 합니다.');
  }
  if (command.length > COMMAND_MAX) throw argsError(`명령은 ${COMMAND_MAX}자까지입니다.`);
  const timeoutArg = args['timeoutSeconds'];
  if (
    timeoutArg !== undefined &&
    (typeof timeoutArg !== 'number' || !Number.isInteger(timeoutArg) || timeoutArg < 1)
  ) {
    throw argsError('timeoutSeconds는 1 이상의 정수여야 합니다.');
  }
  const timeoutS = Math.min(TIMEOUT_MAX_S, (timeoutArg as number | undefined) ?? TIMEOUT_DEFAULT_S);
  const runner = ctx.exec;
  if (!runner) {
    throw new BlackbearError(
      ErrorCode.ToolFailed,
      '이 PC에서 명령을 실행할 수 있는 위치가 없습니다.',
    );
  }
  const probe = await runner.probe();
  if (!probe.ok) {
    throw new BlackbearError(
      ErrorCode.ToolFailed,
      `명령 실행 위치를 쓸 수 없습니다: ${probe.reason}`,
    );
  }
  const unisolated = runner.level === 'L0';
  const prepared: PreparedCall = {
    details: {
      title: `명령 실행 승인${unisolated ? ' (격리 없음)' : ''}: ${command.split('\n')[0]?.slice(0, 60) ?? ''}`,
      lines: [
        '명령:',
        ...command.split('\n').map((l) => `  ${l}`),
        '',
        `작업 폴더: ${ctx.workspaceRoot}`,
        `실행 위치: ${runner.label} (${runner.level})`,
        `시간 제한: ${timeoutS}초`,
        ...(ctx.askNetwork
          ? ['허용 목록에 없는 주소에 연결하려 하면 주소마다 따로 묻습니다.']
          : []),
        ...(unisolated
          ? ['', '⚠ 격리 없이 이 PC의 사용자 권한으로 실행됩니다. 파일·네트워크 제한이 없습니다.']
          : []),
      ],
    },
    // Every command is its own question: a session approval never covers the next one.
    grantKey: `exec:${createHash('sha256').update(command).digest('hex')}:${Date.now()}`,
    run: async () => {
      const result = await runner.run({
        command,
        cwd: ctx.workspaceRoot,
        timeoutMs: timeoutS * 1000,
        signal: ctx.signal,
        ...(ctx.askNetwork ? { askHost: ctx.askNetwork } : {}),
      });
      prepared.outcome = {
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        outputBytes: result.outputBytes,
        commandHash: createHash('sha256').update(command).digest('hex').slice(0, 12),
      };
      if (result.cancelled)
        throw new BlackbearError(ErrorCode.AgentCancelled, '명령을 취소했습니다.');
      const status = result.timedOut
        ? `시간 제한(${timeoutS}초)을 넘어 종료함`
        : `종료 코드 ${result.exitCode ?? '없음'}`;
      const body = result.output.trimEnd() === '' ? '(출력 없음)' : result.output.trimEnd();
      return `${status} · ${seconds(result.durationMs)} · ${runner.label}\n${body}`;
    },
  };
  return prepared;
}

export const runCommandTool: Tool = {
  spec: {
    name: 'run_command',
    description:
      '작업 폴더에서 셸 명령 한 줄을 실행하고 출력(최대 64KB)과 종료 코드를 돌려줍니다. ' +
      '테스트·빌드·린트 확인에 쓰세요. 실행 위치와 네트워크 허용 범위는 정책이 정하며, 대개 바깥 네트워크가 막혀 있습니다. ' +
      '연결 오류(이름 확인 실패, 연결 거부 등)가 나면 정책으로 막힌 것이니 같은 명령을 되풀이하지 말고, 네트워크 없이 할 방법을 찾거나 사용자에게 알리세요. ' +
      '대화형 명령(입력을 기다리는 명령)은 쓰지 마세요. 사용자 승인 후 실행됩니다(자동 모드면 바로 실행).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '실행할 셸 명령' },
        timeoutSeconds: {
          type: 'integer',
          minimum: 1,
          maximum: TIMEOUT_MAX_S,
          description: `시간 제한(초, 기본 ${TIMEOUT_DEFAULT_S})`,
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'execute',
  capabilities: ['shell.exec'],
  summarize: (args) => {
    const command = (args as Record<string, unknown> | null)?.['command'];
    return typeof command === 'string' ? (command.split('\n')[0] ?? '') : '';
  },
  prepare: prepareRun,
  async execute(args, ctx) {
    return (await prepareRun(args, ctx)).run();
  },
};
