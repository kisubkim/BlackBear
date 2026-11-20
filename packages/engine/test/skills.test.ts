// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProvider, createSession, loadRuntime } from '@blackbear/engine';
import type { Io } from '@blackbear/engine';
import type { MockProvider } from '@blackbear/providers';
import { packSkills } from '../../../tools/server/skills-zip.mjs';

function skill(root: string, name: string, description: string): void {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(
    join(root, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n${name} 지시문\n`,
  );
}

function setup(skills?: object) {
  const policyDir = mkdtempSync(join(tmpdir(), 'bb-skill-policy-'));
  const home = join(mkdtempSync(join(tmpdir(), 'bb-skill-home-')), '.blackbear');
  const ws = mkdtempSync(join(tmpdir(), 'bb-skill-ws-'));
  writeFileSync(
    join(policyDir, 'policy.json'),
    JSON.stringify({
      schemaVersion: 3,
      modelProfiles: { '*': { maxMode: 'manual' } },
      tools: { allowed: ['read_file'] },
      ...(skills ? { skills } : {}),
    }),
  );
  skill(join(policyDir, 'skills'), 'company-review', '회사 코드 리뷰 기준');
  skill(join(home, 'skills'), 'my-notes', '내 메모 형식');
  skill(join(ws, '.blackbear', 'skills'), 'repo-release', '저장소 릴리스 순서');
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: ws,
  };
  const runtime = loadRuntime({ mock: true }, io, {
    systemPolicyPath: join(policyDir, 'policy.json'),
    version: '9.9.9',
  });
  return runtime;
}

describe('skills through the policy (ADR 0029)', () => {
  it('reads the company and user skills by default, lists them to the model and offers use_skill', async () => {
    const runtime = setup();
    expect(runtime.policy.skills.sources).toEqual(['admin', 'user']);
    expect(runtime.policy.tools.allowed).toContain('use_skill');
    const session = await createSession(runtime, createProvider(runtime));
    expect(session.agent.skills.map((s) => s.name)).toEqual(['company-review', 'my-notes']);
    await session.agent.runTurn('안녕', new AbortController().signal);
    const request = (session.agent.llm as MockProvider).requests[0];
    const system = request?.messages[0]?.content ?? '';
    expect(system).toContain('- company-review (회사): 회사 코드 리뷰 기준');
    expect(system).not.toContain('repo-release');
    expect((request?.tools ?? []).map((t) => t.name)).toContain('use_skill');
    session.close();
  });

  it('reads project skills only when the policy lists them, and none when skills are off', async () => {
    const withProject = setup({ sources: ['admin', 'user', 'project'] });
    const s1 = await createSession(withProject, createProvider(withProject));
    expect(s1.agent.skills.map((s) => s.name)).toContain('repo-release');
    s1.close();

    const off = setup({ sources: [] });
    expect(off.policy.tools.allowed).not.toContain('use_skill');
    const s2 = await createSession(off, createProvider(off));
    expect(s2.agent.skills).toEqual([]);
    s2.close();
  });

  it('reads the company skills shipped as skills.zip in the policy folder, again when it changes', async () => {
    const runtime = setup();
    const policyDir = join(runtime.admin.source.path, '..');
    const zip = (name: string): Buffer =>
      packSkills([
        {
          path: `${name}/SKILL.md`,
          data: Buffer.from(`---\nname: ${name}\ndescription: 압축 스킬\n---\n본문\n`),
        },
      ]);
    writeFileSync(join(policyDir, 'skills.zip'), zip('zipped-one'));
    const s1 = await createSession(runtime, createProvider(runtime));
    expect(s1.agent.skills.find((s) => s.name === 'zipped-one')?.source).toBe('admin');
    writeFileSync(join(policyDir, 'skills.zip'), zip('zipped-two'));
    await s1.agent.refreshProject();
    expect(s1.agent.skills.map((s) => s.name)).toContain('zipped-two');
    expect(s1.agent.skills.map((s) => s.name)).not.toContain('zipped-one');
    // A broken zip gives no skills from it; the rest stay.
    writeFileSync(join(policyDir, 'skills.zip'), 'not a zip');
    await s1.agent.refreshProject();
    expect(s1.agent.skills.map((s) => s.name)).toEqual(['company-review', 'my-notes']);
    s1.close();
  });
});
