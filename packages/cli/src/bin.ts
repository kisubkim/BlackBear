#!/usr/bin/env node
// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { processIo } from './io.js';
import { trustSystemCertificates } from './trust.js';
import { suppressSqliteExperimentalWarning } from './warnings.js';

suppressSqliteExperimentalWarning();
// Company HTTPS servers often use an internal CA known only to the system store.
trustSystemCertificates();

// Ctrl+C outside the TUI (e.g. during `blackbear ask`): first press cancels the
// running operation gracefully, a second press exits immediately.
const controller = new AbortController();
process.on('SIGINT', () => {
  if (controller.signal.aborted) process.exit(130);
  controller.abort();
});
process.on('SIGTERM', () => controller.abort());

// React's development build records every render with performance.measure() and
// Node keeps those entries, so memory grew with each turn. React picks its build
// when first loaded, hence the late import.
process.env['NODE_ENV'] ??= 'production';
const { main } = await import('./main.js');
const code = await main(process.argv.slice(2), processIo(), { signal: controller.signal });
process.exitCode = code;
