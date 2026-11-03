// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ServerAddOptions } from '@blackbear/tui';
import { ConnectionManager } from '../connections.js';
import { ExitCode } from '../io.js';
import type { Runtime, RuntimeDeps } from '@blackbear/engine';

/** `blackbear server ...`: the same connection list as `/server` in the TUI. */

export function serverList(runtime: Runtime, json: boolean): number {
  const list = new ConnectionManager(runtime, null).list();
  const { io } = runtime;
  if (json) {
    io.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
    return ExitCode.Ok;
  }
  if (list.length === 0) {
    io.stdout.write('저장된 연결이 없습니다. 추가: blackbear server add <주소> [이름]\n');
    return ExitCode.Ok;
  }
  for (const c of list) {
    const tools = c.toolCalling ? '도구 O' : '도구 X';
    const context = c.contextTokens ? ` · context ${c.contextTokens}` : '';
    const denied = c.denied ? ` (정책상 사용 불가: ${c.denied})` : '';
    io.stdout.write(
      `${c.current ? '*' : ' '} ${c.name.padEnd(16)} ${c.server} · ${c.baseUrl} · ${c.model ?? '모델 미정'} · ${tools}${context}${denied}\n`,
    );
  }
  return ExitCode.Ok;
}

export async function serverAdd(
  runtime: Runtime,
  url: string,
  options: ServerAddOptions,
  signal: AbortSignal,
  deps: RuntimeDeps = {},
): Promise<number> {
  const manager = new ConnectionManager(runtime, null, deps.fetch);
  runtime.io.stderr.write(`${url} 확인 중… (모델 목록, 도구 호출 지원 여부)\n`);
  const result = await manager.add(url, options, signal);
  runtime.io.stdout.write(
    [
      `연결을 저장하고 기본으로 정했습니다: ${result.name}`,
      ...result.notes.map((n) => `  ${n}`),
    ].join('\n') + '\n',
  );
  return ExitCode.Ok;
}

export async function serverUse(
  runtime: Runtime,
  name: string,
  signal: AbortSignal,
  deps: RuntimeDeps = {},
): Promise<number> {
  const used = await new ConnectionManager(runtime, null, deps.fetch).use(name, signal);
  runtime.io.stdout.write(
    `기본 연결: ${name} (${used.server} · ${used.baseUrl} · ${used.model ?? ''})\n`,
  );
  return ExitCode.Ok;
}

export function serverRemove(runtime: Runtime, name: string): number {
  new ConnectionManager(runtime, null).remove(name);
  runtime.io.stdout.write(`연결을 삭제했습니다: ${name}\n`);
  return ExitCode.Ok;
}
