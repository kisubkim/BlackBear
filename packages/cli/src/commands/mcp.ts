// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Io } from '@blackbear/engine';
import { ExitCode } from '../io.js';

/**
 * `blackbear mcp hash <file>...` (ADR 0037): the SHA-256 of a stdio MCP
 * server's files, as the policy's `files` list wants them. Run it on a PC
 * with the same files the users will have.
 */
export function mcpHash(io: Io, files: readonly string[]): number {
  const entries: { path: string; sha256: string }[] = [];
  for (const f of files) {
    const path = resolve(io.cwd, f);
    try {
      entries.push({ path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') });
    } catch {
      io.stderr.write(`파일을 읽지 못했습니다: ${path}\n`);
      return ExitCode.Failure;
    }
  }
  io.stdout.write(
    [
      '정책의 mcp.servers.<이름>.files 에 넣을 값입니다(command 파일도 들어 있어야 합니다):',
      JSON.stringify(entries, null, 2),
      '파일이 바뀌면(서버 업데이트) 해시도 다시 넣어야 PC에서 서버가 시작됩니다.',
      '',
    ].join('\n'),
  );
  return ExitCode.Ok;
}
