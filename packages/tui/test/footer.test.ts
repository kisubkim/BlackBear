// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { FooterLine, withFooter } from '@blackbear/tui';

const ESC = String.fromCharCode(27);

function fakeTty(rows = 24) {
  const written: string[] = [];
  const stream = {
    rows,
    columns: 80,
    isTTY: true,
    write(data: string): boolean {
      written.push(data);
      return true;
    },
  };
  return { stream, written };
}

describe('withFooter', () => {
  it('draws the footer into the last row after each frame, keeping the cursor', () => {
    const { stream, written } = fakeTty(30);
    const footer = new FooterLine();
    const out = withFooter(stream as unknown as NodeJS.WriteStream, footer);
    footer.set('안내 줄');
    out.write('a frame that is long enough');
    expect(written).toEqual([
      'a frame that is long enough',
      `${ESC}7${ESC}[30;1H안내 줄${ESC}[K${ESC}8`,
    ]);
  });

  it('does not add the footer to short control writes (synchronized-update markers)', () => {
    const { stream, written } = fakeTty();
    const out = withFooter(stream as unknown as NodeJS.WriteStream, new FooterLine());
    out.write(`${ESC}[?2026h`);
    expect(written).toHaveLength(1);
  });

  it('passes other properties through', () => {
    const { stream } = fakeTty(42);
    const out = withFooter(stream as unknown as NodeJS.WriteStream, new FooterLine());
    expect(out.rows).toBe(42);
    expect(out.columns).toBe(80);
    expect(out.isTTY).toBe(true);
  });
});
