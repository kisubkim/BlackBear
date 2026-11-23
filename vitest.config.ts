// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests run against the TypeScript sources, so no build is needed beforehand.
const pkg = (name: string): string =>
  fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@blackbear/shared': pkg('shared'),
      '@blackbear/policy': pkg('policy'),
      '@blackbear/core': pkg('core'),
      '@blackbear/engine': pkg('engine'),
      '@blackbear/session': pkg('session'),
      '@blackbear/tui': pkg('tui'),
      '@blackbear/tools': pkg('tools'),
      '@blackbear/providers': pkg('providers'),
      '@blackbear/telemetry': pkg('telemetry'),
    },
  },
  test: {
    include: [
      'packages/*/test/**/*.test.{ts,tsx}',
      'tools/*/test/**/*.test.ts',
      'extensions/*/test/**/*.test.ts',
    ],
    environment: 'node',
    // Each run writes its temporary folders under one folder, removed at the end.
    globalSetup: ['tools/test-tmp.ts'],
    // Ink only emits ANSI styles when colors are on; style regressions are tested on real SGR codes.
    env: { FORCE_COLOR: '1' },
    testTimeout: 10_000,
  },
});
