// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode } from '@blackbear/shared';

/** Upper bound for a single buffered SSE event, to cap memory on a misbehaving server. */
const MAX_EVENT_BYTES = 4 * 1024 * 1024;

/**
 * Yields the `data:` payload of each Server-Sent Event in `body`.
 * Multi-line data fields are joined with "\n"; comments and other fields are ignored.
 */
export async function* readSseData(
  body: ReadableStream<Uint8Array>,
  onChunk: () => void = () => undefined,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = '';
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      onChunk();
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_EVENT_BYTES) {
        throw new BlackbearError(
          ErrorCode.ProviderBadResponse,
          '스트리밍 이벤트가 허용 크기를 초과했습니다.',
        );
      }
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer)) !== null) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = parseBlock(block);
        if (data !== null) yield data;
      }
    }
    buffer += decoder.decode();
    const tail = parseBlock(buffer);
    if (tail !== null) yield tail;
  } finally {
    // Consumer stopped early (cancel, error): close the connection instead of draining it.
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function parseBlock(block: string): string | null {
  const lines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    lines.push(line.slice(line.startsWith('data: ') ? 6 : 5));
  }
  return lines.length > 0 ? lines.join('\n') : null;
}
