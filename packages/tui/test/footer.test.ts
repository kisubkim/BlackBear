// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { FooterLine, TerminalTitle, withFooter } from '@blackbear/tui';

const ESC = String.fromCharCode(27);
const BEGIN = `${ESC}[?2026h`;
const END = `${ESC}[?2026l`;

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
  return { stream: stream as unknown as NodeJS.WriteStream, written };
}

describe('withFooter', () => {
  it('after each update draws the footer into the last row and puts the cursor on the input', () => {
    const { stream, written } = fakeTty(30);
    const footer = new FooterLine();
    const screen = withFooter(stream, footer);
    footer.set('안내 줄');
    footer.setCursor({ x: 2, y: 27 });
    screen.stream.write(BEGIN);
    screen.stream.write('frame part 1 ');
    screen.stream.write('part 2');
    expect(written).toHaveLength(3); // nothing added before the update ends
    screen.stream.write(END);
    expect(written.slice(3)).toEqual([
      END,
      `${ESC}7${ESC}[30;1H안내 줄${ESC}[K${ESC}8`,
      `${ESC}[28;3H`,
    ]);
  });

  it('replays the last whole update on a cleared screen', () => {
    const { stream, written } = fakeTty(30);
    const footer = new FooterLine();
    const screen = withFooter(stream, footer);
    for (const chunk of [BEGIN, 'old frame', END, BEGIN, 'new frame', ' + cursor', END]) {
      screen.stream.write(chunk);
    }
    written.length = 0;
    screen.repaint();
    expect(written[0]).toBe(`${ESC}[2J${ESC}[Hnew frame + cursor`);
  });

  it('passes other properties through', () => {
    const { stream } = fakeTty(42);
    const screen = withFooter(stream, new FooterLine());
    expect(screen.stream.rows).toBe(42);
    expect(screen.stream.columns).toBe(80);
    expect(screen.stream.isTTY).toBe(true);
  });
});

describe('TerminalTitle', () => {
  it('writes OSC 0 once per change and drops control characters', () => {
    const written: string[] = [];
    const title = new TerminalTitle((d) => written.push(d));
    title.set('✧ Blackbear');
    title.set('✧ Blackbear');
    title.set(`a${ESC}]b`);
    title.reset();
    expect(written).toEqual([
      `${ESC}]0;✧ Blackbear${String.fromCharCode(7)}`,
      `${ESC}]0;a]b${String.fromCharCode(7)}`,
      `${ESC}]0;${String.fromCharCode(7)}`,
    ]);
  });
});
