// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserConfigSchema, parseAdminPolicy, resolvePolicy } from '@blackbear/policy';
import { Logger, MemorySink } from '@blackbear/telemetry';
import {
  companySkillsZip,
  installSkills,
  installedSkills,
  previewSkills,
  removeSkill,
  updateSkills,
} from '@blackbear/engine';
import type { Runtime } from '@blackbear/engine';
import { packSkills } from '../../../tools/server/skills-zip.mjs';

const zipOf = (files: Record<string, string>): Buffer =>
  packSkills(
    Object.entries(files).map(([path, text]) => ({ path, data: Buffer.from(text, 'utf8') })),
  );
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const skillMd = (name: string, description: string, body = '본문') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

/** Files served at /p/<name>; "redirect" answers 302. */
const served = new Map<string, Buffer | 'redirect'>();
let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    const body = served.get((req.url ?? '').replace(/^\/p\//, ''));
    if (body === 'redirect') res.writeHead(302, { location: 'http://example.com/' }).end();
    else if (body) res.writeHead(200).end(body);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}/p`;
});
afterAll(() => server.close());

/** A runtime over a temporary policy folder and home, enough for these functions. */
function runtime(options: {
  admin?: Record<string, unknown>;
  personal?: boolean;
  user?: Record<string, unknown>;
}) {
  const root = mkdtempSync(join(tmpdir(), 'bb-skills-sync-'));
  const policyDir = join(root, 'system');
  const home = join(root, 'home');
  mkdirSync(policyDir, { recursive: true });
  const adminPath = options.personal
    ? join(home, 'personal-policy.json')
    : join(policyDir, 'policy.json');
  const sink = new MemorySink();
  const policy = resolvePolicy({
    admin: {
      source: {
        status: 'loaded',
        path: adminPath,
        ...(options.personal ? { personal: true } : {}),
      },
      policy: (() => {
        const p = parseAdminPolicy({ schemaVersion: 3, ...(options.admin ?? {}) });
        if (!p.success) throw new Error(JSON.stringify(p.error.issues));
        return p.data;
      })(),
    },
    user: {
      source: { status: 'absent', path: join(home, 'config.json') },
      config: UserConfigSchema.parse(options.user ?? {}),
    },
  });
  const rt = {
    admin: { source: { status: 'loaded', path: adminPath, personal: options.personal } },
    policy,
    io: { env: { BLACKBEAR_HOME: home }, cwd: root },
    systemPolicyPath: join(policyDir, 'policy.json'),
    logger: new Logger({ level: 'debug', sink }),
  } as unknown as Runtime;
  return { rt, policyDir, home, logs: () => JSON.stringify(sink.records) };
}

const parsed = (admin: Record<string, unknown>) => admin;

describe('company skills from the policy server (ADR 0038)', () => {
  it('fetches the zip the signed policy names, and keeps using it', async () => {
    const fresh = zipOf({ 'review/SKILL.md': skillMd('review', '새 기준') });
    const old = zipOf({ 'review/SKILL.md': skillMd('review', '옛 기준') });
    served.set('skills.zip', fresh);
    const h = runtime({ admin: parsed({ skills: { zipSha256: sha(fresh) } }) });
    writeFileSync(join(h.policyDir, 'skills.zip'), old);
    writeFileSync(
      join(h.policyDir, 'policy-signing.json'),
      JSON.stringify({
        keys: [{ kid: 'k', publicKey: 'A'.repeat(43) }],
        remote: { url: `${base}/policy.json` },
      }),
    );
    const got = await companySkillsZip(h.rt);
    expect(got.note).toBeUndefined();
    expect(got.zip).toBe(join(h.home, 'cache', 'skills.zip'));
    expect(sha(readFileSync(got.zip))).toBe(sha(fresh));
    // Next time the cached copy answers without the server.
    served.delete('skills.zip');
    expect((await companySkillsZip(h.rt)).zip).toBe(got.zip);
    expect(h.logs()).toContain('skills.company_updated');
  });

  it('uses the policy folder copy when it matches, and refuses a zip with another hash', async () => {
    const zip = zipOf({ 'a/SKILL.md': skillMd('a', 'A') });
    const same = runtime({ admin: parsed({ skills: { zipSha256: sha(zip) } }) });
    writeFileSync(join(same.policyDir, 'skills.zip'), zip);
    expect((await companySkillsZip(same.rt)).zip).toBe(join(same.policyDir, 'skills.zip'));

    const other = zipOf({ 'b/SKILL.md': skillMd('b', 'B') });
    served.set('skills.zip', other);
    const h = runtime({ admin: parsed({ skills: { zipSha256: 'f'.repeat(64) } }) });
    writeFileSync(join(h.policyDir, 'skills.zip'), zip);
    writeFileSync(
      join(h.policyDir, 'policy-signing.json'),
      JSON.stringify({
        keys: [{ kid: 'k', publicKey: 'A'.repeat(43) }],
        remote: { url: `${base}/policy.json` },
      }),
    );
    const got = await companySkillsZip(h.rt);
    expect(got.zip).toBe(join(h.policyDir, 'skills.zip'));
    expect(got.note).toContain('해시가 정책과 다릅니다');
    expect(existsSync(join(h.home, 'cache', 'skills.zip'))).toBe(false);
  });

  it('has no company skills in personal mode', () => {
    const h = runtime({ personal: true });
    expect(h.rt.policy.skills.sources).toEqual(['user']);
    expect(h.rt.policy.skills.zipSha256).toBeNull();
  });
});

describe('a person’s skills from an address (ADR 0038)', () => {
  it('shows, installs, updates and removes skills from a SKILL.md or a zip', async () => {
    const h = runtime({});
    served.set('one/SKILL.md', Buffer.from(skillMd('commit-style', '커밋 메시지 규칙')));
    const preview = await previewSkills(h.rt, `${base}/one/SKILL.md`);
    expect(preview.skills.map((s) => s.name)).toEqual(['commit-style']);
    expect(existsSync(join(h.home, 'skills', 'commit-style'))).toBe(false); // nothing written yet

    expect(await installSkills(h.rt, `${base}/one/SKILL.md`)).toEqual(['commit-style']);
    expect(readFileSync(join(h.home, 'skills', 'commit-style', 'SKILL.md'), 'utf8')).toContain(
      '커밋 메시지 규칙',
    );

    const pack = zipOf({
      'review/SKILL.md': skillMd('review', '리뷰'),
      'review/checklist.md': '- 보안',
      'deploy/SKILL.md': skillMd('deploy', '배포'),
    });
    served.set('team.zip', pack);
    expect((await installSkills(h.rt, `${base}/team.zip`)).sort()).toEqual(['deploy', 'review']);
    expect(existsSync(join(h.home, 'skills', 'review', 'checklist.md'))).toBe(true);
    expect(
      installedSkills(h.rt)
        .map((s) => s.name)
        .sort(),
    ).toEqual(['commit-style', 'deploy', 'review']);

    // Nothing changed, then the team zip changes.
    expect(await updateSkills(h.rt, 'review')).toEqual([`그대로: ${base}/team.zip`]);
    served.set(
      'team.zip',
      zipOf({
        'review/SKILL.md': skillMd('review', '리뷰 v2'),
        'deploy/SKILL.md': skillMd('deploy', '배포'),
      }),
    );
    const lines = await updateSkills(h.rt);
    expect(lines.join('\n')).toContain('새로 받음');
    expect(readFileSync(join(h.home, 'skills', 'review', 'SKILL.md'), 'utf8')).toContain('리뷰 v2');

    await removeSkill(h.rt, 'deploy');
    expect(existsSync(join(h.home, 'skills', 'deploy'))).toBe(false);
    await expect(removeSkill(h.rt, 'nope')).rejects.toThrow('내 스킬 폴더에 없는');
  });

  it('never replaces a skill the person wrote', async () => {
    const h = runtime({});
    mkdirSync(join(h.home, 'skills', 'review'), { recursive: true });
    writeFileSync(join(h.home, 'skills', 'review', 'SKILL.md'), skillMd('review', '내 것'));
    served.set('r/SKILL.md', Buffer.from(skillMd('review', '남의 것')));
    expect((await previewSkills(h.rt, `${base}/r/SKILL.md`)).conflicts).toEqual(['review']);
    await expect(installSkills(h.rt, `${base}/r/SKILL.md`)).rejects.toThrow('이미 있습니다');
    expect(readFileSync(join(h.home, 'skills', 'review', 'SKILL.md'), 'utf8')).toContain('내 것');
  });

  it('follows the policy: user skills allowed, https when required, no denied hosts, no redirects', async () => {
    served.set('x/SKILL.md', Buffer.from(skillMd('x', 'x')));
    const noUser = runtime({ admin: parsed({ skills: { sources: ['admin'] } }) });
    await expect(previewSkills(noUser.rt, `${base}/x/SKILL.md`)).rejects.toThrow('개인 스킬');
    const tls = runtime({ admin: parsed({ network: { model: { requireTls: true } } }) });
    await expect(previewSkills(tls.rt, `${base}/x/SKILL.md`)).rejects.toThrow('https만');
    const denied = runtime({ admin: parsed({ network: { model: { deny: ['127.0.0.1'] } } }) });
    await expect(previewSkills(denied.rt, `${base}/x/SKILL.md`)).rejects.toThrow('막은 호스트');
    served.set('moved', 'redirect');
    await expect(previewSkills(runtime({}).rt, `${base}/moved`)).rejects.toThrow();
    served.set('bad', Buffer.from('그냥 글'));
    await expect(previewSkills(runtime({}).rt, `${base}/bad`)).rejects.toThrow('---');
  });
});
