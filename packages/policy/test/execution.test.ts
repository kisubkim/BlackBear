// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { isolationsFor, parseAdminPolicy } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const ADMIN = {
  schemaVersion: 3,
  modelProfiles: { '*': { maxMode: 'auto' } },
  tools: { allowed: ['run_command'] },
};
const enabled = (execution: unknown = {}, network: unknown = {}) => ({
  ...ADMIN,
  execution: { shell: 'enabled', ...(execution as object) },
  network: { tools: network },
});

describe('command execution policy (ADR 0006)', () => {
  it('is off by default and without an admin policy', () => {
    expect(policyFrom(ADMIN).execution).toMatchObject({ shell: 'disabled', isolation: null });
    expect(policyFrom(null).execution).toMatchObject({ shell: 'disabled', isolation: null });
    // The rule lets the mode decide; commands still need execution.shell (ADR 0007).
    expect(policyFrom(ADMIN).approval.execute).toBe('allow');
  });

  it('offers only isolations the admin lists and this platform can run', () => {
    expect(isolationsFor('win32')).toEqual(['wsl', 'appcontainer', 'none']);
    expect(isolationsFor('linux')).toEqual(['linux', 'none']);
    expect(isolationsFor('darwin')).toEqual(['none']);
    // Default admin list is isolated only: no "none".
    const win = policyFrom(enabled(), {}, 'win32').execution;
    expect(win).toMatchObject({ shell: 'enabled', isolations: ['wsl'], isolation: 'wsl' });
    expect(policyFrom(enabled(), {}, 'darwin').execution.isolation).toBeNull();
  });

  it('lets the user pick "none" only when the admin lists it', () => {
    const refused = policyFrom(enabled(), { execution: { isolation: 'none' } }, 'win32');
    expect(refused.execution.isolation).toBe('wsl');
    expect(refused.notes.some((n) => n.detail.startsWith('execution.isolation'))).toBe(true);
    const allowed = policyFrom(
      enabled({ isolation: ['wsl', 'none'] }),
      { execution: { isolation: 'none' } },
      'win32',
    );
    expect(allowed.execution.isolation).toBe('none');
  });

  it('lets the user narrow the sandbox but never widen it', () => {
    const narrowed = policyFrom(
      enabled({ sandbox: { writable: ['src', 'test'], gitWritable: true } }),
      {
        execution: {
          sandbox: { writable: ['src/app', 'docs'], gitWritable: false, showHome: true },
        },
      },
      'linux',
    );
    expect(narrowed.execution.sandbox).toEqual({
      writable: ['src/app'],
      gitWritable: false,
      showHome: false,
      readable: [],
    });
    expect(narrowed.notes.map((n) => n.detail)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('execution.sandbox.writable'),
        expect.stringContaining('execution.sandbox.showHome'),
      ]),
    );
  });

  it('takes the network allowlist from the admin; the user may only turn it off', () => {
    const network = {
      mode: 'allowlist',
      allow: [{ host: 'registry.corp.local', ports: [443] }],
      hostPorts: [5432],
    };
    const p = policyFrom(enabled({}, network), {}, 'linux');
    // Hosts outside the list are refused unless the admin says "ask" (ADR 0021 §3).
    expect(p.execution.network).toEqual({ ...network, unlisted: 'deny' });
    const off = policyFrom(enabled({}, network), { execution: { network: 'deny-all' } }, 'linux');
    expect(off.execution.network.mode).toBe('deny-all');
  });

  it('validates the new policy fields', () => {
    expect(parseAdminPolicy(enabled({ isolation: ['wsl', 'appcontainer', 'none'] })).success).toBe(
      true,
    );
    expect(parseAdminPolicy(enabled({}, { allow: [{ host: 'x', ports: [70000] }] })).success).toBe(
      false,
    );
    expect(parseAdminPolicy(enabled({ isolation: ['docker'] })).success).toBe(false);
  });
});
