// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { hostIsDenied, remotePolicyConfig, userHomeDir } from '@blackbear/policy';
import { COMPANY_SKILLS_ZIP, SKILL_FILE, parseSkill, readZipEntries } from '@blackbear/tools';
import type { Runtime } from './runtime.js';

/**
 * Skills that change after installation (ADR 0038).
 *
 * Company skills: the signed policy names the SHA-256 of skills.zip. When the
 * copy in the policy folder is another one, Blackbear fetches skills.zip from
 * the policy server (next to policy.json) and uses it only if it has that
 * hash: the signature on the policy vouches for it. Without it, the policy
 * folder's copy stays in use.
 *
 * A person's own skills: `skill add <URL>` fetches a SKILL.md or a zip of
 * skills once into ~/.blackbear/skills, after showing them; `skill update`
 * fetches them again from where they came. They are the person's like the
 * skills they write themselves (the policy must allow the user's skills).
 */

const MAX_DOWNLOAD = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const SOURCE_FILE = '.source.json';

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

function fileHash(path: string): string | null {
  try {
    return sha256(readFileSync(path));
  } catch {
    return null;
  }
}

/** Fetches `url` (no redirects), at most 10MB. */
async function download(url: string, fetchImpl: typeof fetch): Promise<Buffer> {
  const response = await fetchImpl(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_DOWNLOAD) {
      await reader.cancel();
      throw new Error('10MB를 넘습니다');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Hashes already tried in this process, so a failing server is asked once. */
const triedCompany = new Set<string>();

/**
 * The skills.zip to unpack as the company's: the policy folder's copy, or a
 * newer one from the policy server when the signed policy names its hash.
 */
export async function companySkillsZip(
  runtime: Runtime,
  fetchImpl: typeof fetch = fetch,
): Promise<{ zip: string; note?: string }> {
  const folderZip = join(dirname(runtime.admin.source.path), COMPANY_SKILLS_ZIP);
  const expected = runtime.policy.skills.zipSha256;
  if (!expected || fileHash(folderZip) === expected) return { zip: folderZip };
  const cached = join(userHomeDir(runtime.io.env), 'cache', COMPANY_SKILLS_ZIP);
  if (fileHash(cached) === expected) return { zip: cached };
  const remote = remotePolicyConfig({
    env: runtime.io.env,
    systemPath: runtime.systemPolicyPath,
  })?.remote?.url;
  if (!remote || triedCompany.has(expected)) {
    return { zip: folderZip, note: '회사 스킬이 정책과 다른 버전입니다(정책 서버에서 받지 못함)' };
  }
  triedCompany.add(expected);
  try {
    const data = await download(new URL(COMPANY_SKILLS_ZIP, remote).toString(), fetchImpl);
    if (sha256(data) !== expected) throw new Error('받은 파일의 해시가 정책과 다릅니다');
    await mkdir(dirname(cached), { recursive: true });
    const temp = `${cached}.${randomBytes(4).toString('hex')}`;
    await writeFile(temp, data);
    await rename(temp, cached);
    runtime.logger.info('skills.company_updated', { data: { bytes: data.length } });
    return { zip: cached };
  } catch (error) {
    runtime.logger.warn('skills.company_update_failed', {
      data: { reason: error instanceof Error ? error.message : 'unknown' },
    });
    return {
      zip: folderZip,
      note: `새 회사 스킬을 받지 못해 정책 폴더의 것을 씁니다: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// ---------- a person's own skills from an address ----------

export interface FetchedSkill {
  name: string;
  description: string;
  files: { path: string; data: Buffer }[];
}

export interface SkillSource {
  url: string;
  sha256: string;
  installedAt: string;
}

const userSkillsDir = (runtime: Runtime): string => join(userHomeDir(runtime.io.env), 'skills');

/** Why skills cannot come from `url` under this policy, or null. */
function refuseUrl(runtime: Runtime, url: string): string | null {
  const { policy } = runtime;
  if (!policy.skills.sources.includes('user')) {
    return '정책이 개인 스킬을 쓰지 않게 했습니다(skills.sources에 user가 없음)';
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `주소 형식이 아닙니다: ${url}`;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'http(s) 주소만 됩니다';
  if (parsed.username !== '' || parsed.password !== '')
    return '주소에 계정 정보를 넣을 수 없습니다';
  if (policy.network.requireTls && parsed.protocol !== 'https:') {
    return '정책이 https만 허용합니다(network.model.requireTls)';
  }
  if (hostIsDenied(parsed.hostname.toLowerCase(), policy.network.deniedHosts)) {
    return `정책이 막은 호스트입니다: ${parsed.hostname}`;
  }
  return null;
}

/** The skills in a downloaded SKILL.md or zip; throws with the reason. */
export function skillsFromPackage(data: Buffer): FetchedSkill[] {
  const isZip = data.length > 4 && data.readUInt32LE(0) === 0x04034b50;
  if (!isZip) {
    const parsed = parseSkill(data.toString('utf8'));
    if ('error' in parsed) throw new Error(parsed.error);
    return [
      {
        name: parsed.name,
        description: parsed.description,
        files: [{ path: SKILL_FILE, data }],
      },
    ];
  }
  const entries = readZipEntries(data);
  // One skill at the top (SKILL.md beside its files), or one folder per skill.
  const top = entries.find((e) => e.path === SKILL_FILE);
  const groups = new Map<string, { path: string; data: Buffer }[]>();
  for (const e of entries) {
    const [head, ...rest] = e.path.split('/');
    if (top) groups.set('', [...(groups.get('') ?? []), e]);
    else if (rest.length > 0 && head) {
      groups.set(head, [...(groups.get(head) ?? []), { path: rest.join('/'), data: e.data }]);
    }
  }
  const skills: FetchedSkill[] = [];
  for (const files of groups.values()) {
    const md = files.find((f) => f.path === SKILL_FILE);
    if (!md) continue;
    const parsed = parseSkill(md.data.toString('utf8'));
    if ('error' in parsed) throw new Error(parsed.error);
    skills.push({ name: parsed.name, description: parsed.description, files });
  }
  if (skills.length === 0) throw new Error('SKILL.md가 있는 스킬이 없습니다');
  return skills;
}

function readSource(dir: string): SkillSource | null {
  try {
    const v = JSON.parse(readFileSync(join(dir, SOURCE_FILE), 'utf8')) as Partial<SkillSource>;
    return typeof v.url === 'string' ? (v as SkillSource) : null;
  } catch {
    return null;
  }
}

/** Fetches what `url` holds and says what installing it would do; nothing is written. */
export async function previewSkills(
  runtime: Runtime,
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ skills: FetchedSkill[]; sha256: string; conflicts: string[] }> {
  const refused = refuseUrl(runtime, url);
  if (refused) throw new Error(refused);
  const data = await download(url, fetchImpl);
  const skills = skillsFromPackage(data);
  const root = userSkillsDir(runtime);
  // A skill the person wrote (no recorded address) or got from elsewhere is never replaced.
  const conflicts = skills
    .map((s) => s.name)
    .filter((name) => {
      const dir = join(root, name);
      if (!existsSync(dir)) return false;
      return readSource(dir)?.url !== url;
    });
  return { skills, sha256: sha256(data), conflicts };
}

async function writeSkill(root: string, skill: FetchedSkill, source: SkillSource): Promise<void> {
  const fresh = join(root, `.${skill.name}.new-${randomBytes(4).toString('hex')}`);
  for (const f of skill.files) {
    const target = join(fresh, ...f.path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, f.data);
  }
  await writeFile(join(fresh, SOURCE_FILE), `${JSON.stringify(source, null, 2)}\n`);
  const dir = join(root, skill.name);
  await rm(dir, { recursive: true, force: true });
  await rename(fresh, dir);
}

/** `skill add <URL>`: installs into ~/.blackbear/skills (after the person saw the preview). */
export async function installSkills(
  runtime: Runtime,
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const preview = await previewSkills(runtime, url, fetchImpl);
  if (preview.conflicts.length > 0) {
    throw new Error(
      `같은 이름의 스킬이 이미 있습니다(직접 만들었거나 다른 주소): ${preview.conflicts.join(', ')}. 먼저 지우거나 이름을 바꾸세요`,
    );
  }
  const root = userSkillsDir(runtime);
  await mkdir(root, { recursive: true });
  const source = { url, sha256: preview.sha256, installedAt: new Date().toISOString() };
  for (const s of preview.skills) await writeSkill(root, s, source);
  runtime.logger.info('skills.installed', { data: { count: preview.skills.length } });
  return preview.skills.map((s) => s.name);
}

/** The person's skills that came from an address. */
export function installedSkills(runtime: Runtime): { name: string; source: SkillSource }[] {
  const root = userSkillsDir(runtime);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => ({ name: e.name, source: readSource(join(root, e.name)) }))
    .filter((s): s is { name: string; source: SkillSource } => s.source !== null);
}

/** `skill update [name]`: fetches again; returns one line per address. */
export async function updateSkills(
  runtime: Runtime,
  name?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const all = installedSkills(runtime);
  const chosen = name === undefined ? all : all.filter((s) => s.name === name);
  if (name !== undefined && chosen.length === 0) {
    throw new Error(`주소에서 받은 스킬이 아닙니다: ${name}`);
  }
  const urls = [...new Set(chosen.map((s) => s.source.url))];
  const lines: string[] = [];
  for (const url of urls) {
    try {
      const preview = await previewSkills(runtime, url, fetchImpl);
      const before = chosen.find((s) => s.source.url === url)?.source.sha256;
      if (before === preview.sha256) {
        lines.push(`그대로: ${url}`);
        continue;
      }
      const names = await installSkills(runtime, url, fetchImpl);
      lines.push(`새로 받음: ${names.join(', ')} (${url})`);
    } catch (error) {
      lines.push(`받지 못함: ${url} - ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (lines.length === 0) lines.push('주소에서 받은 스킬이 없습니다.');
  return lines;
}

/** `skill remove <name>`: only a skill in the person's folder. */
export async function removeSkill(runtime: Runtime, name: string): Promise<void> {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`스킬 이름이 아닙니다: ${name}`);
  const dir = join(userSkillsDir(runtime), name);
  if (!existsSync(join(dir, SKILL_FILE))) {
    throw new Error(`내 스킬 폴더에 없는 스킬입니다: ${name} (회사 스킬은 지울 수 없음)`);
  }
  await rm(dir, { recursive: true, force: true });
  runtime.logger.info('skills.removed', { data: {} });
}
