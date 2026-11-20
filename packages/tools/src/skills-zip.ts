// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * Company skills shipped as one file (ADR 0029, stage 2): `skills.zip` in the
 * policy folder. It is unpacked into a cache of the user's (the policy folder
 * is read-only for users) and read from there as the company's skills. The
 * zip is unpacked again only when it changes. Paths that leave the folder,
 * oversized files and other compression methods are refused as a whole.
 */

export const COMPANY_SKILLS_ZIP = 'skills.zip';
const MAX_FILE = 64 * 1024;
const MAX_FILES = 500;
const MAX_TOTAL = 10 * 1024 * 1024;
const MARK = '.zip-sha256';

/** Entries of a zip (store or deflate); throws on anything unsafe or too large. */
export function readZipEntries(buf: Buffer): { path: string; data: Buffer }[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip 파일이 아닙니다');
  const count = buf.readUInt16LE(eocd + 10);
  if (count > MAX_FILES) throw new Error('파일이 너무 많습니다');
  let p = buf.readUInt32LE(eocd + 16);
  const out: { path: string; data: Buffer }[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 목록이 손상되었습니다');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const path = buf.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;
    if (path.endsWith('/')) continue;
    const parts = path.split('/');
    if (
      path.startsWith('/') ||
      /^[A-Za-z]:/.test(path) ||
      parts.some((s) => s === '' || s === '..')
    ) {
      throw new Error(`쓸 수 없는 경로: ${path}`);
    }
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: MAX_FILE + 1 });
    else throw new Error(`지원하지 않는 압축: ${path}`);
    if (data.length > MAX_FILE) throw new Error(`64KB를 넘는 파일: ${path}`);
    total += data.length;
    if (total > MAX_TOTAL) throw new Error('전체가 10MB를 넘습니다');
    out.push({ path, data });
  }
  return out;
}

/**
 * The folder holding the company skills unpacked from `zip` (under `cache`),
 * or null when there is no zip. A zip that cannot be read leaves no skills
 * from it (the previous unpacked copy is removed) and says why.
 */
export async function unpackCompanySkills(
  zip: string,
  cache: string,
): Promise<{ dir: string | null; problem?: string }> {
  if (!existsSync(zip)) {
    await rm(cache, { recursive: true, force: true }).catch(() => undefined);
    return { dir: null };
  }
  try {
    const buf = await readFile(zip);
    const sum = createHash('sha256').update(buf).digest('hex');
    const mark = join(cache, MARK);
    if (existsSync(mark) && (await readFile(mark, 'utf8')).trim() === sum) return { dir: cache };
    const entries = readZipEntries(buf);
    const fresh = `${cache}.new-${randomBytes(4).toString('hex')}`;
    for (const e of entries) {
      const target = join(fresh, ...e.path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, e.data);
    }
    await mkdir(fresh, { recursive: true });
    await writeFile(join(fresh, MARK), `${sum}\n`);
    await rm(cache, { recursive: true, force: true });
    await rename(fresh, cache);
    return { dir: cache };
  } catch (error) {
    await rm(cache, { recursive: true, force: true }).catch(() => undefined);
    return {
      dir: null,
      problem: `회사 스킬(${COMPANY_SKILLS_ZIP})을 풀지 못했습니다: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
