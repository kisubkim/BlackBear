// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { FooterLine, TerminalTitle, overwriteInPlace, withFooter } from '@blackbear/tui';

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
  it('sends each update as one write ending with the footer row and the input cursor', () => {
    const { stream, written } = fakeTty(30);
    const footer = new FooterLine();
    const screen = withFooter(stream, footer);
    footer.set('안내 줄');
    footer.setCursor({ x: 2, y: 27 });
    screen.stream.write(BEGIN);
    screen.stream.write('frame part 1 ');
    screen.stream.write('part 2');
    expect(written).toHaveLength(0); // held until the update ends
    screen.stream.write(END);
    // One write: the terminal never shows the frame without its footer (no flicker).
    expect(written).toEqual([
      `${BEGIN}frame part 1 part 2${ESC}7${ESC}[30;1H안내 줄${ESC}[K${ESC}8${ESC}[28;3H${END}`,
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
    expect(written[0]).toContain(`${BEGIN}${ESC}[2J${ESC}[Hnew frame + cursor`);
    expect(written[0]?.endsWith(END)).toBe(true);
  });

  it('overwrites the frame in place instead of erasing every row first', () => {
    const erase = `${ESC}[2K${ESC}[1A${ESC}[2K${ESC}[1A${ESC}[2K${ESC}[G`;
    const hide = `${ESC}[?25l`;
    const update = `${hide}${erase}row 1\nrow 2\n${ESC}[2A${ESC}[3G`;
    expect(overwriteInPlace(update)).toBe(
      `${hide}${ESC}[Hrow 1${ESC}[K\nrow 2${ESC}[K\n${ESC}[2A${ESC}[3G`,
    );
    // No row is erased as a whole any more.
    expect(overwriteInPlace(update)).not.toContain(`${ESC}[2K`);
    // Updates without Ink's erase sequence (cursor moves) are left alone.
    expect(overwriteInPlace(`${ESC}[2A${ESC}[3G`)).toBe(`${ESC}[2A${ESC}[3G`);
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
