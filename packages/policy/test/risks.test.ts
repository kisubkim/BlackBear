// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { policyRisks } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const risky = {
  schemaVersion: 3,
  network: { model: { allow: [{ url: 'http://127.0.0.1:11434/v1' }] } },
  modelProfiles: { '*': { maxMode: 'auto' } },
  tools: { allowed: ['read_file', 'run_command'] },
  execution: { shell: 'enabled', isolation: ['none'] },
};

const ids = (admin: unknown, user: unknown = {}): string[] =>
  policyRisks(policyFrom(admin, user, 'win32')).map((r) => r.id);

describe('policy risks (ADR 0021 §5)', () => {
  it('warns about auto mode running commands without isolation or questions', () => {
    expect(ids(risky)).toEqual(['auto-unisolated-commands']);
  });

  it('flags the allow-all example', () => {
    const raw: unknown = JSON.parse(
      readFileSync(
        new URL('../../../examples/admin-policy.allow-all.example.json', import.meta.url),
        'utf8',
      ),
    );
    expect(ids(raw)).toEqual(['auto-unisolated-commands']);
    const safe: unknown = JSON.parse(
      readFileSync(new URL('../../../examples/admin-policy.example.json', import.meta.url), 'utf8'),
    );
    expect(ids(safe)).toEqual([]);
    // The recommended "keep going within boundaries" policy: auto mode, but always isolated.
    const bounded: unknown = JSON.parse(
      readFileSync(
        new URL('../../../examples/admin-policy.auto-bounded.example.json', import.meta.url),
        'utf8',
      ),
    );
    expect(ids(bounded)).toEqual([]);
    const p = policyFrom(bounded, {}, 'win32');
    expect(p.execution.isolations).not.toContain('none');
    expect(Object.values(p.approval).every((r) => r === 'allow')).toBe(true);
    expect(p.execution.network.mode).toBe('allowlist');
  });

  it('stays quiet when any part of the combination is missing', () => {
    expect(ids({ ...risky, execution: { shell: 'disabled', isolation: ['none'] } })).toEqual([]);
    expect(ids({ ...risky, execution: { shell: 'enabled', isolation: ['appcontainer'] } })).toEqual(
      [],
    );
    expect(ids({ ...risky, modes: { allowed: ['plan', 'manual', 'auto-edit'] } })).toEqual([]);
    expect(ids({ ...risky, modes: { approval: { execute: 'ask' } } })).toEqual([]);
    expect(ids({ ...risky, tools: { allowed: ['read_file'] } })).toEqual([]);
    expect(ids({ ...risky, modelProfiles: { '*': { maxMode: 'auto-edit' } } })).toEqual([]);
    expect(
      ids({ ...risky, modelProfiles: { '*': { maxMode: 'auto', tools: ['read_file'] } } }),
    ).toEqual([]);
  });

  it('still warns when isolation is listed but none remains selectable', () => {
    // The admin ceiling decides: a user picking WSL does not remove the risk for others.
    expect(
      ids(
        { ...risky, execution: { shell: 'enabled', isolation: ['wsl', 'none'] } },
        { execution: { isolation: 'wsl' } },
      ),
    ).toEqual(['auto-unisolated-commands']);
  });
});
