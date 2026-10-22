#!/usr/bin/env node
import { main } from './main.js';
import { processIo } from './io.js';

// Ctrl+C outside the TUI (e.g. during `blackbear ask`): first press cancels the
// running operation gracefully, a second press exits immediately.
const controller = new AbortController();
process.on('SIGINT', () => {
  if (controller.signal.aborted) process.exit(130);
  controller.abort();
});
process.on('SIGTERM', () => controller.abort());

const code = await main(process.argv.slice(2), processIo(), { signal: controller.signal });
process.exitCode = code;
