// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { FileChange } from './changes.js';
import { asArgs, stringArg } from './fs-tools.js';
import type { Tool } from './tools.js';
import type { ApplyPlan } from './workcopy.js';
import { argsError } from './workspace.js';

/**
 * apply_changes (ADR 0026): brings a writing sub-agent's changes from its
 * work copy into the workspace. It is a write like edit_file: the approval
 * shows every file's diff (and follows the mode, as other writes do), each
 * file is checked for conflicts right before writing and backed up for
 * /undo. Files changed in the workspace meanwhile are never overwritten.
 */

/** The agent's change sets of this turn's writing sub-agents. */
export interface ChangeSetPort {
  plan(id: string): Promise<ApplyPlan>;
  /** The set was applied (`written` are the files that went in); its copy goes away. */
  done(id: string, written: readonly FileChange[]): Promise<void>;
}

const MAX_DETAIL_LINES = 1_200;

export const applyChangesTool: Tool = {
  spec: {
    name: 'apply_changes',
    description:
      'write: true로 맡긴 하위 작업의 변경(changeSet)을 작업 폴더에 적용합니다. 사용자는 파일마다의 diff를 보고 승인합니다. 적용하기 전에 결과 요약과 변경 목록을 확인하고, 필요 없는 변경이면 적용하지 마세요. 그사이 작업 폴더에서 바뀐 파일은 적용되지 않습니다.',
    parameters: {
      type: 'object',
      properties: {
        changeSet: { type: 'string', description: 'delegate_tasks 결과의 changeSet 값' },
      },
      required: ['changeSet'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'write',
  capabilities: ['fs.write'],
  summarize: (raw) => {
    const id = asArgs(raw)['changeSet'];
    return typeof id === 'string' ? `변경 묶음 ${id}` : '';
  },
  async prepare(raw, ctx) {
    const id = stringArg(asArgs(raw), 'changeSet', true).trim();
    if (id === '') throw argsError('changeSet 인자가 비어 있습니다.');
    const port = ctx.changeSets;
    const journal = ctx.changes;
    if (!port || !journal) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        '이 실행에서는 변경 묶음을 적용할 수 없습니다.',
      );
    }
    const plan = await port.plan(id);
    if (plan.changes.length === 0) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        plan.conflicts.length > 0
          ? `적용할 수 있는 변경이 없습니다. 작업 폴더에서 그사이 바뀐 파일: ${plan.conflicts.join(', ')}`
          : '적용할 변경이 없습니다.',
      );
    }
    const lines: string[] = plan.changes.map(
      (c) =>
        `${c.created ? '새 파일' : '수정'} ${c.relative} (+${c.preview.added} -${c.preview.removed})`,
    );
    if (plan.conflicts.length > 0) {
      lines.push('', `적용 안 함(작업 폴더에서 그사이 바뀜): ${plan.conflicts.join(', ')}`);
    }
    for (const s of plan.skipped) lines.push(`적용 안 함: ${s.path} - ${s.reason}`);
    for (const c of plan.changes) lines.push('', `── ${c.relative}`, ...c.preview.lines);
    const single = plan.changes.length === 1 ? plan.changes[0] : undefined;
    return {
      ...(single ? { preview: single.preview } : {}),
      grantKey: `apply_changes:${id}`,
      grantLabel: '이 변경 묶음 적용',
      details: {
        title: `하위 작업의 변경 ${plan.changes.length}개 파일 적용`,
        lines: lines.slice(0, MAX_DETAIL_LINES),
      },
      run: async () => {
        const written: FileChange[] = [];
        const failed: string[] = [];
        for (const change of plan.changes) {
          try {
            await journal.apply(change);
            written.push(change);
          } catch (err) {
            if (ctx.signal.aborted) throw err;
            failed.push(change.relative);
          }
        }
        await port.done(id, written);
        return [
          `파일 ${written.length}개를 작업 폴더에 적용했습니다: ${written.map((c) => c.relative).join(', ') || '(없음)'}`,
          ...(failed.length > 0 ? [`쓰기 직전에 바뀌어 적용하지 않음: ${failed.join(', ')}`] : []),
          ...(plan.conflicts.length > 0
            ? [`그사이 바뀌어 적용하지 않음: ${plan.conflicts.join(', ')}`]
            : []),
          ...plan.skipped.map((s) => `적용 안 함: ${s.path} - ${s.reason}`),
        ].join('\n');
      },
    };
  },
  async execute(raw, ctx) {
    const prepared = await this.prepare?.(raw, ctx);
    if (!prepared) throw new BlackbearError(ErrorCode.ToolFailed, '준비하지 못했습니다.');
    return prepared.run();
  },
};
