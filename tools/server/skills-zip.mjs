// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Company skills as one file (ADR 0029, stage 2): `skills.zip` travels the
 * same way as config.json (prepare-policy, the policy server, the one-line
 * install, install-policy, MSI POLICYDIR). Each top folder is a skill with
 * SKILL.md. Written deterministically (sorted, fixed time) so the same skills
 * give the same file. Node.js only, no dependencies.
 */

import { Buffer } from 'node:buffer';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

export const SKILLS_ZIP = 'skills.zip';
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_FILE = 64 * 1024;
const MAX_FILES = 500;
const MAX_TOTAL = 10 * 1024 * 1024;

/** name and description of a SKILL.md, or the reason it is not a skill. */
export function skillHeader(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { error: 'SKILL.md가 "---" 앞부분으로 시작하지 않습니다' };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return { error: 'SKILL.md 앞부분이 "---"로 끝나지 않습니다' };
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (m) fields[m[1].toLowerCase()] = m[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  if (!NAME.test(fields.name ?? ''))
    return { error: `이름이 올바르지 않습니다: ${fields.name ?? ''}` };
  if (!fields.description) return { error: 'description이 비어 있습니다' };
  return {
    name: fields.name,
    description: fields.description,
    body: lines
      .slice(end + 1)
      .join('\n')
      .trim(),
  };
}

/** Checks entries ({ path, data }) as a skills set; returns the skills or throws. */
export function checkSkills(entries) {
  if (entries.length > MAX_FILES) throw new Error(`스킬 파일이 너무 많습니다(${MAX_FILES}개까지)`);
  let total = 0;
  const skills = [];
  for (const e of entries) {
    if (e.path.startsWith('/') || e.path.split('/').some((p) => p === '..' || p === '')) {
      throw new Error(`쓸 수 없는 경로: ${e.path}`);
    }
    if (e.data.length > MAX_FILE) throw new Error(`64KB를 넘는 파일: ${e.path}`);
    total += e.data.length;
    const [dir, file, ...rest] = e.path.split('/');
    if (file === 'SKILL.md' && rest.length === 0) {
      const header = skillHeader(e.data.toString('utf8'));
      if (header.error) throw new Error(`${dir}: ${header.error}`);
      if (header.name !== dir)
        throw new Error(`${dir}: 폴더 이름과 name(${header.name})이 다릅니다`);
      skills.push({ name: header.name, description: header.description });
    }
  }
  if (total > MAX_TOTAL) throw new Error('스킬 전체가 10MB를 넘습니다');
  const dirs = new Set(entries.map((e) => e.path.split('/')[0]));
  for (const d of dirs) {
    if (!skills.some((s) => s.name === d)) throw new Error(`${d}: SKILL.md가 없습니다`);
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/** Files of a skills folder (each subfolder one skill), relative with "/". */
export function folderEntries(dir) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      const st = statSync(join(dir, path));
      if (st.isDirectory()) walk(path);
      else if (st.isFile() && path.includes('/'))
        out.push({ path, data: readFileSync(join(dir, path)) });
    }
  };
  walk('');
  return out;
}

/** A zip of the entries (deflate, sorted, UTF-8 names, fixed time). */
export function packSkills(entries) {
  checkSkills(entries);
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of sorted) {
    const name = Buffer.from(e.path, 'utf8');
    const data = deflateRawSync(e.data);
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** The entries of a skills zip (store or deflate only), checked like packSkills. */
export function readSkillsZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip 파일이 아닙니다');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 목록이 손상되었습니다');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const path = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (path.endsWith('/')) continue; // folder entry
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    const data =
      method === 0
        ? Buffer.from(raw)
        : method === 8
          ? inflateRawSync(raw, { maxOutputLength: MAX_FILE + 1 })
          : null;
    if (!data) throw new Error(`지원하지 않는 압축: ${path}`);
    entries.push({ path: path.replace(/\\/g, '/'), data });
  }
  checkSkills(entries);
  return entries;
}
