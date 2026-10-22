// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const HEADER =
  '// Copyright (c) 2026 Kisub Kim. All Rights Reserved.\n' +
  '// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary\n\n';

const eslint = new ESLint({ cwd: ROOT });

async function ruleIds(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? 'fatal');
}

describe('dependency direction (ARCHITECTURE §2.1)', () => {
  it.each([
    ['packages/core/src/probe.ts', "import { render } from 'ink';"],
    ['packages/core/src/probe.ts', "import { useState } from 'react';"],
    ['packages/core/src/probe.ts', "import { main } from '@blackbear/cli';"],
    ['packages/core/src/probe.ts', "import { main } from '../../cli/src/main.js';"],
    ['packages/policy/src/probe.ts', "import { Agent } from '@blackbear/core';"],
    ['packages/shared/src/probe.ts', "import { parseEndpoint } from '@blackbear/policy';"],
    ['packages/cli/src/probe.ts', "import { runLicenseCheck } from '@blackbear/compliance';"],
    ['tools/compliance/src/probe.ts', "import { Logger } from '@blackbear/shared';"],
    ['packages/providers/src/probe.ts', "import { resolvePolicy } from '@blackbear/policy';"],
    ['packages/telemetry/src/probe.ts', "import { resolvePolicy } from '@blackbear/policy';"],
    ['packages/tools/src/probe.ts', "import { Agent } from '@blackbear/core';"],
    ['packages/tui/src/probe.ts', "import { main } from '@blackbear/cli';"],
    ['packages/core/src/probe.ts', "import { App } from '@blackbear/tui';"],
    ['packages/core/src/probe.ts', "import { x } from '../../tui/src/App.js';"],
  ])('%s rejects %s', async (file, code) => {
    expect(await ruleIds(file, `${HEADER}${code}\nexport const x = 1;\n`)).toContain(
      'no-restricted-imports',
    );
  });

  it.each([
    ['packages/core/src/probe.ts', "import { Logger } from '@blackbear/shared';"],
    ['packages/core/src/probe.ts', "import { parseEndpoint } from '@blackbear/policy';"],
    ['packages/cli/src/probe.ts', "import { render } from 'ink';"],
    ['packages/tui/src/probe.ts', "import { render } from 'ink';"],
    ['packages/tools/src/probe.ts', "import { evaluateToolPermission } from '@blackbear/policy';"],
    ['packages/core/src/probe.ts', "import { ToolRegistry } from '@blackbear/tools';"],
    ['packages/core/src/providers/probe.ts', "import { readSseData } from './sse.js';"],
  ])('%s allows %s', async (file, code) => {
    expect(await ruleIds(file, `${HEADER}${code}\nexport const x = 1;\n`)).not.toContain(
      'no-restricted-imports',
    );
  });
});

describe('copyright header', () => {
  it('reports a missing header and accepts it after a shebang', async () => {
    expect(await ruleIds('packages/core/src/probe.ts', 'export const x = 1;\n')).toContain(
      'blackbear/copyright-header',
    );
    expect(
      await ruleIds(
        'packages/cli/src/probe.ts',
        `#!/usr/bin/env node\n${HEADER}export const x = 1;\n`,
      ),
    ).not.toContain('blackbear/copyright-header');
  });

  it('autofixes by inserting the header', async () => {
    const fixer = new ESLint({ cwd: ROOT, fix: true });
    const [result] = await fixer.lintText('export const x = 1;\n', {
      filePath: 'packages/core/src/probe.ts',
    });
    expect(result?.output?.startsWith(HEADER)).toBe(true);
  });
});
