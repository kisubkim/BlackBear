// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { diagramHtml, mermaidScriptPath } from '../src/diagram.js';

describe('/diagram page', () => {
  it('escapes the diagram, blocks the network and keeps the library inline', () => {
    const html = diagramHtml(
      'flowchart LR\n  A["<img src=x onerror=alert(1)>"] --> B',
      'var lib = "</script><b>";',
      '흑곰 <그림>',
    );
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain('connect-src');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
    // The library cannot end its own script tag early.
    expect(html).toContain('var lib = "<\\/script><b>";');
    expect(html).toContain("securityLevel: 'strict'");
    expect(html).toContain('<title>흑곰 &lt;그림&gt;</title>');
  });

  it('finds mermaid.js (from node_modules in development)', () => {
    expect(mermaidScriptPath()).toMatch(/mermaid\.min\.js$/);
  });
});
