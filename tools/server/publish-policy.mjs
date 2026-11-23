#!/usr/bin/env node
// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Puts a signed policy on the policy server (ADR 0016, docs/SERVER_OPERATIONS.md):
 *
 *   node publish-policy.mjs <signed policy> <policy folder> [--signing policy-signing.json] [--force]
 *
 * Checks before it replaces <policy folder>/policy.json:
 *   - the file is a signed policy (`blackbear policy sign`), never a plain one;
 *   - with --signing, the signature matches one of its keys (recommended);
 *   - it has not expired, and expires in more than 14 days (warns otherwise);
 *   - its version is higher than the one being served (PCs refuse lower
 *     versions as a rollback); --force allows the same version again.
 * The file is written next to the old one and renamed over it, so a PC never
 * downloads half a file. The previous file is kept as policy.json.previous.
 * With --signing the public key file is published as policy-signing.json as
 * well: the one-line installers (get.ps1, get.sh) install both on a new PC.
 * Private keys never come here: signing is done on the admin PC.
 */

import { Buffer } from 'node:buffer';
import { createPublicKey, verify } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILLS_ZIP, readSkillsZip } from './skills-zip.mjs';

const WARN_DAYS = 14;

/** The signed policy's header and envelope, or an error for the person. */
export function readSigned(text) {
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('JSON이 아닙니다');
  }
  const keys = raw && typeof raw === 'object' ? Object.keys(raw).sort().join(',') : '';
  if (keys !== 'payload,protected,signature') {
    throw new Error(
      '서명된 정책이 아닙니다. 관리 PC에서 blackbear policy sign 으로 서명한 파일을 올리세요.',
    );
  }
  let header;
  let envelope;
  try {
    header = JSON.parse(Buffer.from(raw.protected, 'base64url').toString('utf8'));
    envelope = JSON.parse(Buffer.from(raw.payload, 'base64url').toString('utf8'));
  } catch {
    throw new Error('서명된 정책의 형식이 올바르지 않습니다');
  }
  if (header.alg !== 'EdDSA' || typeof header.kid !== 'string') {
    throw new Error('서명 머리말이 올바르지 않습니다');
  }
  if (!Number.isInteger(envelope.policyVersion) || typeof envelope.expiresAt !== 'string') {
    throw new Error('정책 버전이나 만료일이 없습니다');
  }
  return {
    raw,
    kid: header.kid,
    version: envelope.policyVersion,
    expiresAt: new Date(envelope.expiresAt),
  };
}

/** True when the signature matches the key `kid` in the signing file. */
export function signatureMatches(signed, signingText) {
  const signing = JSON.parse(signingText.replace(/^\uFEFF/, ''));
  const key = (signing.keys ?? []).find((k) => k.kid === signed.kid);
  if (!key) throw new Error(`서명 공개 키 파일에 키 ${signed.kid} 가 없습니다`);
  const publicKey = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey },
    format: 'jwk',
  });
  return verify(
    null,
    Buffer.from(`${signed.raw.protected}.${signed.raw.payload}`, 'ascii'),
    publicKey,
    Buffer.from(signed.raw.signature, 'base64url'),
  );
}

/** Writes `text` to `target` through a .new file, so readers never see half a file. */
function replaceFile(target, text) {
  writeFileSync(`${target}.new`, text);
  renameSync(`${target}.new`, target);
}

/** Checks and publishes; returns lines to print. */
export function publish({
  source,
  folder,
  signing,
  config,
  skills,
  release,
  mirrorFolder,
  force = false,
  now = new Date(),
}) {
  const signed = readSigned(readFileSync(source, 'utf8'));
  const notes = [];
  let signingText = null;
  if (signing) {
    signingText = readFileSync(signing, 'utf8').replace(/^\uFEFF/, '');
    if (!signatureMatches(signed, signingText)) {
      throw new Error('서명이 공개 키와 맞지 않습니다(파일이 바뀌었거나 다른 키로 서명)');
    }
    notes.push(`서명 확인: 키 ${signed.kid}`);
    const remote = JSON.parse(signingText).remote?.url;
    if (typeof remote !== 'string') {
      notes.push(
        '주의: 공개 키 파일에 remote.url 이 없어, 한 줄 설치로 정책을 받은 PC가 이 서버에서 새 정책을 받지 않습니다.',
      );
    }
  } else {
    notes.push(
      '서명은 확인하지 않았습니다. --signing policy-signing.json 을 주면 서명을 확인하고, 한 줄 설치가 정책을 함께 설치하도록 공개 키 파일도 올립니다.',
    );
  }
  if (Number.isNaN(signed.expiresAt.getTime()) || signed.expiresAt <= now) {
    throw new Error(`이미 만료된 정책입니다(${signed.expiresAt.toISOString()}). 다시 서명하세요.`);
  }
  const days = Math.floor((signed.expiresAt.getTime() - now.getTime()) / 86_400_000);
  if (days < WARN_DAYS) notes.push(`주의: ${days}일 뒤 만료됩니다. 곧 다시 서명해 올리세요.`);
  const target = join(folder, 'policy.json');
  if (existsSync(target)) {
    let current;
    try {
      current = readSigned(readFileSync(target, 'utf8'));
    } catch {
      current = null;
    }
    if (current && signed.version < current.version) {
      throw new Error(
        `지금 올라가 있는 버전(${current.version})보다 낮습니다(${signed.version}). PC는 낮은 버전을 롤백으로 거부합니다.`,
      );
    }
    if (current && signed.version === current.version && !force) {
      throw new Error(
        `지금과 같은 버전(${current.version})입니다. 내용을 바꿨다면 버전을 올려 다시 서명하세요(같은 파일을 다시 올리려면 --force).`,
      );
    }
    copyFileSync(target, `${target}.previous`);
  }
  mkdirSync(folder, { recursive: true });
  // The public key file first: an installer that reads both never pairs the
  // new policy with keys that cannot check it.
  if (signingText !== null) {
    replaceFile(join(folder, 'policy-signing.json'), signingText);
    notes.push(
      `공개 키 파일도 올렸습니다: ${join(folder, 'policy-signing.json')} (한 줄 설치가 정책과 함께 설치)`,
    );
  }
  replaceFile(target, `${JSON.stringify(signed.raw)}\n`);
  // The users' starting config (ADR 0027): plain JSON, picked up by the one-line install.
  if (config) {
    const text = readFileSync(config, 'utf8').replace(/^\uFEFF/, '');
    const value = JSON.parse(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`기본 설정이 JSON 객체가 아닙니다: ${config}`);
    }
    replaceFile(join(folder, 'config.json'), text);
    notes.push(
      `사용자 기본 설정도 올렸습니다: ${join(folder, 'config.json')} (한 줄 설치가 함께 설치)`,
    );
  }
  // Company skills (ADR 0029): one checked zip next to the policy.
  if (skills) {
    const data = readFileSync(skills);
    const list = readSkillsZip(data).filter((e) => e.path.endsWith('/SKILL.md'));
    replaceFile(join(folder, SKILLS_ZIP), data);
    notes.push(
      `회사 스킬도 올렸습니다: ${join(folder, SKILLS_ZIP)} (${list.length}개, 한 줄 설치가 함께 설치)`,
    );
  }
  // The signed release list made on the admin PC (ADR 0028) goes into the mirror folder:
  // by default the kit's layout, <BB_ROOT>/mirror next to <BB_ROOT>/policy.
  if (release) {
    const text = readFileSync(release, 'utf8').replace(/^\uFEFF/, '');
    const list = JSON.parse(text);
    if (typeof list.payload !== 'string' || typeof list.signature !== 'string') {
      throw new Error(`서명된 릴리스 목록이 아닙니다: ${release}`);
    }
    const version = JSON.parse(Buffer.from(list.payload, 'base64url').toString('utf8')).version;
    const mirror = mirrorFolder ?? join(dirname(folder), 'mirror');
    if (!existsSync(mirror)) {
      notes.push(
        `릴리스 목록은 올리지 않았습니다: 미러 폴더(${mirror})가 없습니다. --mirror-folder 로 지정하세요.`,
      );
    } else {
      replaceFile(join(mirror, 'release.json'), `${text.trimEnd()}\n`);
      const latestFile = join(mirror, 'latest.txt');
      const latest = existsSync(latestFile) ? readFileSync(latestFile, 'utf8').trim() : null;
      notes.push(
        latest && latest !== version
          ? `릴리스 목록(버전 ${version})을 올렸지만 미러의 최신은 ${latest}입니다. PC는 ${version}까지만 자동 설치합니다. 관리 PC에서 prepare-policy를 다시 실행하세요.`
          : `릴리스 목록도 올렸습니다: ${join(mirror, 'release.json')} (버전 ${version}, PC가 자동 설치)`,
      );
    }
  }
  return [
    `올렸습니다: ${target} (버전 ${signed.version}, 만료 ${signed.expiresAt.toISOString().slice(0, 10)})`,
    ...notes,
    'PC는 다음 시작 때(refreshMinutes가 지났으면) 받아 갑니다. 바로 받게 하려면 PC에서 blackbear policy pull',
  ];
}

function main(argv) {
  const positional = argv.filter((a) => !a.startsWith('--'));
  const at = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const signing = at('--signing');
  // A config.json next to the signed policy goes along unless --config names another.
  const config = at('--config');
  const skills = at('--skills');
  const release = at('--release');
  const mirrorFolder = at('--mirror-folder');
  const [source, folder] = positional.filter(
    (a) => ![signing, config, skills, release, mirrorFolder].includes(a),
  );
  if (!source || !folder) {
    throw new Error(
      '사용법: node publish-policy.mjs <서명된 정책> <정책 폴더> [--signing policy-signing.json] [--config config.json] [--skills skills.zip] [--release release.json] [--mirror-folder 폴더] [--force]',
    );
  }
  const nextTo = join(dirname(resolve(source)), 'config.json');
  const lines = publish({
    source: resolve(source),
    folder: resolve(folder),
    ...(signing ? { signing: resolve(signing) } : {}),
    ...(config ? { config: resolve(config) } : existsSync(nextTo) ? { config: nextTo } : {}),
    ...(skills
      ? { skills: resolve(skills) }
      : existsSync(join(dirname(resolve(source)), SKILLS_ZIP))
        ? { skills: join(dirname(resolve(source)), SKILLS_ZIP) }
        : {}),
    ...(release
      ? { release: resolve(release) }
      : existsSync(join(dirname(resolve(source)), 'release.json'))
        ? { release: join(dirname(resolve(source)), 'release.json') }
        : {}),
    ...(mirrorFolder ? { mirrorFolder: resolve(mirrorFolder) } : {}),
    force: argv.includes('--force'),
  });
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
