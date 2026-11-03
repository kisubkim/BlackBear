// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { SessionSummary } from '@blackbear/session';
import { ExitCode } from '../io.js';
import type { Runtime } from '@blackbear/engine';
import { openSessionStore } from '@blackbear/engine';

function formatDate(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatSessionLine(s: SessionSummary, showWorkspace: boolean): string {
  const where = showWorkspace ? `  [${s.cwdLabel}${s.sameWorkspace ? ', 현재 폴더' : ''}]` : '';
  return `${s.id}  ${formatDate(s.updatedAt)}  ${String(s.messageCount).padStart(3)}개  ${s.title}${where}`;
}

async function storeOrFail(runtime: Runtime) {
  const store = await openSessionStore(runtime);
  if (!store) {
    throw new BlackbearError(
      ErrorCode.SessionDisabled,
      '세션 저장이 꺼져 있습니다(관리자 정책 session.persistence 또는 사용자 설정 session.enabled).',
    );
  }
  return store;
}

export async function sessionsList(runtime: Runtime, all: boolean, json: boolean): Promise<number> {
  const store = await storeOrFail(runtime);
  try {
    const sessions = store.list({ scope: all ? 'all' : 'workspace', limit: 50 });
    const { io } = runtime;
    if (json) {
      io.stdout.write(`${JSON.stringify(sessions, null, 2)}\n`);
      return ExitCode.Ok;
    }
    if (sessions.length === 0) {
      io.stdout.write(
        all
          ? '저장된 세션이 없습니다.\n'
          : '이 작업 폴더에 저장된 세션이 없습니다. (--all: 전체)\n',
      );
      return ExitCode.Ok;
    }
    for (const s of sessions) io.stdout.write(`${formatSessionLine(s, all)}\n`);
    io.stdout.write(
      `\n보존 기간 ${runtime.policy.session.retentionDays}일 · 이어가기: blackbear --resume <ID> 또는 --continue\n`,
    );
    return ExitCode.Ok;
  } finally {
    store.close();
  }
}

export async function sessionsDelete(runtime: Runtime, id: string | undefined): Promise<number> {
  const store = await storeOrFail(runtime);
  try {
    if (id === undefined) {
      const count = store.deleteAll();
      runtime.io.stdout.write(`세션 ${count}개를 삭제했습니다.\n`);
    } else {
      runtime.io.stdout.write(`세션 ${store.delete(id)}을(를) 삭제했습니다.\n`);
    }
    return ExitCode.Ok;
  } finally {
    store.close();
  }
}
