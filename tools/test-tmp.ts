// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Vitest global setup: every test run gets its own temporary folder, and the
 * folders the tests make there (mkdtempSync(tmpdir())) go away with it at the
 * end. Before, each run left its bb-* and blackbear-* folders in %TEMP%.
 * Set BLACKBEAR_KEEP_TEST_TMP=1 to keep them for a look.
 */
export default function setup(): () => void {
  const run = mkdtempSync(join(tmpdir(), 'blackbear-test-run-'));
  // os.tmpdir() reads these on every call; test workers start after this and inherit them.
  process.env['TEMP'] = run;
  process.env['TMP'] = run;
  process.env['TMPDIR'] = run;
  return () => {
    if (process.env['BLACKBEAR_KEEP_TEST_TMP'] === '1') return;
    try {
      rmSync(run, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A file still held open (Windows) is left for the next cleanup.
    }
  };
}
