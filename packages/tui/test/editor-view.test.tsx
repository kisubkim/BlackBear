// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { EditorView } from '../src/EditorView.js';

const DIM = '\x1b[2m';

describe('EditorView', () => {
  it.each([false, true])('keeps the placeholder dim (busy=%s)', (dimmed) => {
    const app = render(
      <EditorView
        state={{ text: '', cursor: 0 }}
        placeholder="메시지를 입력하세요"
        dimmed={dimmed}
      />,
    );
    const frame = app.lastFrame() ?? '';
    const at = frame.indexOf('메시지를');
    // Dim must be active where the placeholder starts: the last dim-on (SGR 2)
    // comes after the last bold/dim reset (SGR 22).
    const before = frame.slice(0, at);
    expect(before.lastIndexOf(DIM)).toBeGreaterThan(before.lastIndexOf('\x1b[22m'));
    app.unmount();
  });
});
