#!/usr/bin/env node
// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Turns an admin policy and a signing key into the files to deploy, in one
 * step (docs/POLICY_DEPLOYMENT.md). Runs on the admin PC, where the private
 * key is:
 *
 *   node prepare-policy.mjs <policy.json> --keys <key folder> --url <policy.json URL>
 *        [--out <folder>] [--version N] [--expires YYYY-MM-DD | --days N]
 *        [--refresh-minutes N] [--kid ID] [--blackbear <blackbear.mjs>]
 *        [--publish <policy server folder>] [--config <config.json>]
 *        [--mirror <mirror URL>|none] [--mirror-folder <local mirror folder>]
 *
 * <key folder> is what `blackbear policy keygen` made: <kid>.private.pem and
 * policy-signing.json. The result in <out> (default: "deploy" next to the
 * policy) is exactly the two files PCs need, and nothing else, so the folder
 * can be given to the MSI as POLICYDIR as is:
 *   policy.json           the policy, checked and signed (`blackbear policy sign`)
 *   policy-signing.json   the public keys, with remote.url set to --url
 *   config.json           (with --config, or a config.json next to the policy) the
 *                         users' starting config, plain (ADR 0027)
 * The version is one more than the highest one known (the last deploy folder,
 * the policy server, minPolicyVersion) unless --version is given. The private
 * key is only read, never copied.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { publish, readSigned, signatureMatches } from './publish-policy.mjs';
import { SKILLS_ZIP, checkSkills, folderEntries, packSkills } from './skills-zip.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SIGNING = 'policy-signing.json';
const DEFAULT_DAYS = 180;

/** The Blackbear program to check and sign with, and the Node.js to run it. */
export function findBlackbear(explicit, env = process.env) {
  const candidates = [];
  if (explicit) candidates.push(resolve(explicit));
  if (env.BLACKBEAR_MJS) candidates.push(resolve(env.BLACKBEAR_MJS));
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (dir) candidates.push(join(dir, 'blackbear.mjs'));
  }
  if (env.ProgramFiles) candidates.push(join(env.ProgramFiles, 'Blackbear', 'blackbear.mjs'));
  if (env.LOCALAPPDATA)
    candidates.push(join(env.LOCALAPPDATA, 'Programs', 'Blackbear', 'blackbear.mjs'));
  candidates.push(join(homedir(), '.local', 'share', 'blackbear', 'blackbear.mjs'));
  // Development checkout: the kit is tools/server, the bundle dist/release.
  candidates.push(join(here, '..', '..', 'dist', 'release', 'blackbear.mjs'));
  const mjs = candidates.find((p) => existsSync(p));
  if (!mjs) {
    throw new Error(
      '흑곰(blackbear.mjs)을 찾지 못했습니다. 이 PC에 흑곰을 설치하거나 --blackbear <blackbear.mjs 경로>를 주세요.',
    );
  }
  // Blackbear needs a recent Node.js: prefer the one installed with it.
  const bundled = join(dirname(mjs), 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  const node = existsSync(bundled) ? bundled : process.execPath;
  return { node, mjs };
}

/** Runs `blackbear <args>`; returns { status, output }. */
function blackbear(bb, args, cwd) {
  const r = spawnSync(bb.node, [bb.mjs, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  return { status: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** The key to sign with: --kid, or the only key with a private key file in the folder. */
export function pickKey(keysDir, signing, kid) {
  const ids = signing.keys.map((k) => k.kid);
  if (kid) {
    if (!ids.includes(kid))
      throw new Error(`${SIGNING}에 키 ${kid} 가 없습니다(있는 키: ${ids.join(', ')})`);
    const pem = join(keysDir, `${kid}.private.pem`);
    if (!existsSync(pem)) throw new Error(`개인 키 파일이 없습니다: ${pem}`);
    return { kid, pem };
  }
  const usable = ids.filter((id) => existsSync(join(keysDir, `${id}.private.pem`)));
  if (usable.length === 0) {
    throw new Error(
      `${keysDir} 에 개인 키(<키 ID>.private.pem)가 없습니다. 먼저 blackbear policy keygen ${keysDir} <키 ID>`,
    );
  }
  if (usable.length > 1) {
    throw new Error(`개인 키가 여러 개입니다(${usable.join(', ')}). --kid 로 고르세요.`);
  }
  return { kid: usable[0], pem: join(keysDir, `${usable[0]}.private.pem`) };
}

/** Version of a signed policy file, or 0 when there is none or it cannot be read. */
function fileVersion(path) {
  try {
    return readSigned(readFileSync(path, 'utf8')).version;
  } catch {
    return 0;
  }
}

/** Version served at `url` (no redirects, 10 s), or null with the reason. */
export async function serverVersion(url) {
  try {
    const r = await globalThis.fetch(url, {
      redirect: 'manual',
      signal: globalThis.AbortSignal.timeout(10_000),
    });
    if (r.status === 404) return { version: 0, note: '정책 서버에 아직 정책이 없음' };
    if (!r.ok) return { version: null, note: `정책 서버 응답 HTTP ${r.status}` };
    return { version: readSigned(await r.text()).version, note: null };
  } catch (error) {
    const cause = error?.cause?.code ?? (error instanceof Error ? error.message : String(error));
    return { version: null, note: `정책 서버에 연결하지 못함(${cause})` };
  }
}

/** YYYY-MM-DD `days` after `now`. */
export function daysLater(now, days) {
  return new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

function checkUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`정책 서버 주소 형식이 아닙니다: ${text}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('정책 서버 주소는 http:// 또는 https:// 여야 합니다');
  }
  if (!url.pathname.endsWith('.json')) {
    throw new Error(
      `정책 서버 주소는 policy.json 파일 주소여야 합니다(예: https://files.corp.local/blackbear/policy/policy.json): ${text}`,
    );
  }
  return url.href;
}

/**
 * Where the server kit remembers which key signs the mirror's release list
 * (ADR 0028): the kit folder, never the folder the server publishes. Only
 * the key folder's path and the key id are kept.
 */
export const RELEASE_SIGNING_STATE = join(here, 'state', 'release-signing.json');

export function writeReleaseSigning(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readReleaseSigning(path = RELEASE_SIGNING_STATE) {
  if (!existsSync(path)) return null;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    return typeof value.keys === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** A mirror folder made by make-mirror (latest.txt and checksums). */
export function hasMirror(folder) {
  return existsSync(join(folder, 'latest.txt')) && existsSync(join(folder, 'SHA256SUMS.txt'));
}

/** Signs the mirror's release list (`blackbear release sign`) with a key of `keysDir`. */
export function signReleaseList({ folder, keysDir, kid: kidArg, expires, bb }) {
  const signing = JSON.parse(readFileSync(join(keysDir, SIGNING), 'utf8').replace(/^\uFEFF/, ''));
  const { kid, pem } = pickKey(keysDir, signing, kidArg);
  const release = blackbear(bb, ['release', 'sign', folder, pem, kid, expires]);
  if (release.status !== 0) {
    throw new Error(`미러의 릴리스 목록을 서명하지 못했습니다:\n${release.output.trim()}`);
  }
  return { kid, expires };
}

export const RELEASE_FILE = 'release.json';

/**
 * The mirror's latest.txt and SHA256SUMS.txt over HTTP (no redirects, 5 s),
 * to sign the release list on the PC that has the key (ADR 0028).
 */
export async function mirrorLists(mirror, fetchImpl = globalThis.fetch) {
  const get = async (name) => {
    const response = await fetchImpl(`${mirror}/${name}`, {
      redirect: 'manual',
      signal: globalThis.AbortSignal.timeout(5_000),
    });
    if (response.status !== 200) throw new Error(`${name}: HTTP ${response.status}`);
    return response.text();
  };
  try {
    const latest = await get('latest.txt');
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}\s*$/.test(latest)) throw new Error('latest.txt 형식이 다름');
    return { ok: true, latest, sums: await get('SHA256SUMS.txt') };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The mirror folder URL for update checks (ADR 0028): --mirror, "none" for no
 * checks, or by default the server kit's layout (<base>/policy/policy.json and
 * <base>/mirror/).
 */
export function mirrorUrl(policyUrl, explicit) {
  if (explicit === 'none') return null;
  const value = explicit ?? new URL('../mirror/', policyUrl).href;
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`미러 주소는 http(s)여야 합니다: ${value}`);
  }
  return parsed.href.replace(/\/+$/, '');
}

/**
 * Checks, signs and writes the deploy folder; returns lines to print.
 * `bb` is { node, mjs } (findBlackbear) or a test double with the same shape.
 */
export async function prepare({
  policy,
  keys,
  url: urlArg,
  out,
  version: versionArg,
  expires,
  days = DEFAULT_DAYS,
  refreshMinutes,
  kid: kidArg,
  bb,
  publishTo,
  config: configArg,
  skills: skillsArg,
  mirror: mirrorArg,
  mirrorFolder,
  releaseState = RELEASE_SIGNING_STATE,
  fetchMirror = globalThis.fetch,
  now = new Date(),
  lookup = serverVersion,
}) {
  const lines = [];
  const url = checkUrl(urlArg);
  if (url.startsWith('http://'))
    lines.push('주의: 정책 서버가 http입니다. 사내 운영은 https를 쓰세요.');
  if (refreshMinutes !== undefined && (refreshMinutes < 5 || refreshMinutes > 1440)) {
    throw new Error('--refresh-minutes 는 5~1440 입니다');
  }
  if (!existsSync(policy)) throw new Error(`정책 파일이 없습니다: ${policy}`);
  const signingPath = join(keys, SIGNING);
  if (!existsSync(signingPath)) {
    throw new Error(
      `${signingPath} 가 없습니다. 먼저 blackbear policy keygen ${keys} <키 ID> 로 키를 만드세요.`,
    );
  }
  const signing = JSON.parse(readFileSync(signingPath, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(signing.keys) || signing.keys.length === 0) {
    throw new Error(`${signingPath} 에 공개 키가 없습니다`);
  }
  const { kid, pem } = pickKey(keys, signing, kidArg);

  // 1. The policy itself.
  const check = blackbear(bb, ['policy', 'check', policy]);
  if (check.status !== 0) {
    throw new Error(`정책이 유효하지 않습니다:\n${check.output.trim()}`);
  }
  lines.push(`1. 정책 확인: ${policy} (유효함)`);
  // The update mirror PCs check (ADR 0028): the kit's layout puts it next to policy/.
  const mirror = mirrorUrl(url, mirrorArg);

  // 1b. The users' starting config (ADR 0027): plain, checked like a user config.
  const nextTo = join(dirname(policy), 'config.json');
  const config = configArg ?? (existsSync(nextTo) ? nextTo : undefined);
  if (config) {
    if (!existsSync(config)) throw new Error(`기본 설정 파일이 없습니다: ${config}`);
    const checked = blackbear(bb, ['config', 'check', config]);
    if (checked.status !== 0) {
      throw new Error(`기본 설정(config.json)이 유효하지 않습니다:\n${checked.output.trim()}`);
    }
    lines.push(`   사용자 기본 설정 확인: ${config} (유효함, 평문으로 함께 배포)`);
  }

  // 1c. Company skills (ADR 0029): a skills folder next to the policy becomes skills.zip.
  const skillsDir = skillsArg ?? join(dirname(policy), 'skills');
  let skillsZip = null;
  if (skillsArg && !existsSync(skillsArg)) throw new Error(`스킬 폴더가 없습니다: ${skillsArg}`);
  if (existsSync(skillsDir)) {
    const entries = folderEntries(skillsDir);
    const skills = checkSkills(entries);
    if (skills.length > 0) {
      skillsZip = packSkills(entries);
      lines.push(
        `   회사 스킬 확인: ${skills.map((s) => s.name).join(', ')} (${SKILLS_ZIP}로 함께 배포)`,
      );
    }
  }

  // 2. Version: above everything already out there.
  const previous = fileVersion(join(out, 'policy.json'));
  const served = await lookup(url);
  const floor = Number.isInteger(signing.minPolicyVersion) ? signing.minPolicyVersion : 0;
  const known = Math.max(previous, served.version ?? 0, floor);
  let version;
  if (versionArg !== undefined) {
    version = versionArg;
    if (!Number.isSafeInteger(version) || version < 1)
      throw new Error('정책 버전은 1 이상의 정수입니다');
    if (version <= known) {
      throw new Error(
        `정책 버전 ${version} 은 이미 있는 버전(${known})보다 커야 합니다. PC는 같거나 낮은 버전을 받지 않습니다.`,
      );
    }
  } else {
    version = known + 1;
  }
  lines.push(
    `2. 정책 버전: ${version} (이전 배포 폴더 ${previous || '없음'}, 정책 서버 ${
      served.version ?? '알 수 없음'
    }${served.note ? ` - ${served.note}` : ''}, 최소 버전 ${floor})`,
  );
  if (served.version === null) {
    lines.push(
      '   정책 서버의 버전을 몰라 이전 배포 폴더 기준으로 정했습니다. 다르면 --version 으로 주세요.',
    );
  }
  const expiresAt = expires ?? daysLater(now, days);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresAt))
    throw new Error(`만료일 형식은 YYYY-MM-DD 입니다: ${expiresAt}`);

  // 3. Sign in a scratch folder (sign writes <name>.signed.json next to its input).
  const work = mkdtempSync(join(tmpdir(), 'bb-prepare-'));
  try {
    // The skills.zip hash goes into the signed policy (ADR 0038): PCs fetch that zip when theirs differs.
    const source = JSON.parse(readFileSync(policy, 'utf8').replace(/^\uFEFF/, ''));
    if (source.schemaVersion === 3) {
      const skillsSection = { ...(source.skills ?? {}) };
      if (skillsZip) {
        skillsSection.zipSha256 = createHash('sha256').update(skillsZip).digest('hex');
      } else delete skillsSection.zipSha256;
      if (Object.keys(skillsSection).length > 0) source.skills = skillsSection;
      else delete source.skills;
    }
    writeFileSync(join(work, 'policy.json'), `${JSON.stringify(source, null, 2)}\n`);
    const signed = blackbear(bb, [
      'policy',
      'sign',
      join(work, 'policy.json'),
      pem,
      kid,
      String(version),
      expiresAt,
    ]);
    if (signed.status !== 0) throw new Error(`서명하지 못했습니다:\n${signed.output.trim()}`);

    // 4. The deploy folder: exactly policy.json and policy-signing.json.
    mkdirSync(out, { recursive: true });
    const strays = readdirSync(out).filter(
      (f) => /^policy.*\.json$/i.test(f) && f !== 'policy.json' && f !== SIGNING,
    );
    if (strays.length > 0) {
      throw new Error(
        `${out} 에 다른 정책 파일이 있습니다(${strays.join(', ')}). MSI의 POLICYDIR은 policy*.json을 모두 복사하므로 지우거나 다른 --out 을 쓰세요.`,
      );
    }
    const deploySigning = {
      ...signing,
      remote: { url, refreshMinutes: refreshMinutes ?? signing.remote?.refreshMinutes ?? 60 },
      ...(mirror ? { updates: { source: mirror } } : {}),
    };
    if (!mirror) delete deploySigning.updates;
    writeFileSync(join(out, `${SIGNING}.new`), `${JSON.stringify(deploySigning, null, 2)}\n`);
    renameSync(join(out, `${SIGNING}.new`), join(out, SIGNING));
    const signedText = readFileSync(join(work, 'policy.signed.json'), 'utf8');
    writeFileSync(join(out, 'policy.json.new'), signedText);
    renameSync(join(out, 'policy.json.new'), join(out, 'policy.json'));
    if (config) {
      copyFileSync(config, join(out, 'config.json.new'));
      renameSync(join(out, 'config.json.new'), join(out, 'config.json'));
    }
    if (skillsZip) {
      writeFileSync(join(out, `${SKILLS_ZIP}.new`), skillsZip);
      renameSync(join(out, `${SKILLS_ZIP}.new`), join(out, SKILLS_ZIP));
    } else {
      rmSync(join(out, SKILLS_ZIP), { force: true });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  // 5. Check the result the way a PC will.
  const result = readSigned(readFileSync(join(out, 'policy.json'), 'utf8'));
  if (!signatureMatches(result, readFileSync(join(out, SIGNING), 'utf8'))) {
    throw new Error('만든 정책의 서명이 공개 키와 맞지 않습니다');
  }
  lines.push(
    `3. 서명: 키 ${kid}, 만료 ${expiresAt} (만료 전에 다시 만들어 올리세요)`,
    `4. 배포 폴더: ${out}`,
    `   policy.json          서명된 정책 (버전 ${version})`,
    `   ${SIGNING}  공개 키 + 정책 서버 주소 ${url}`,
    mirror
      ? `                         업데이트 확인 미러 ${mirror} (PC가 정책 키로 서명된 새 버전을 자동 설치, 끄려면 --mirror none)`
      : '                         업데이트 확인 없음(--mirror none)',
    ...(config
      ? ['   config.json          사용자 기본 설정 (처음 실행할 때 사용자 설정으로 복사)']
      : []),
    ...(skillsZip ? ['   skills.zip           회사 스킬 (흑곰이 풀어서 회사 스킬로 읽음)'] : []),
    '   개인 키는 이 폴더에 없습니다. 이 폴더는 그대로 배포해도 됩니다.',
  );

  // 4b. The release list for automatic updates (ADR 0028), signed here where the
  // key is: from the mirror's latest.txt and SHA256SUMS.txt fetched over HTTP.
  // (A mirror folder on this PC is signed in place below instead.)
  rmSync(join(out, RELEASE_FILE), { force: true });
  if (mirror && !(mirrorFolder && hasMirror(mirrorFolder))) {
    const got = await mirrorLists(mirror, fetchMirror);
    if (got.ok) {
      const tmp = mkdtempSync(join(tmpdir(), 'bb-release-'));
      try {
        writeFileSync(join(tmp, 'latest.txt'), got.latest);
        writeFileSync(join(tmp, 'SHA256SUMS.txt'), got.sums);
        signReleaseList({ folder: tmp, keysDir: keys, kid, expires: expiresAt, bb });
        copyFileSync(join(tmp, RELEASE_FILE), join(out, RELEASE_FILE));
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      lines.push(
        `   ${RELEASE_FILE}         미러의 버전 ${got.latest.trim()}을 서명한 릴리스 목록 (publish-policy가 미러 폴더에 놓음, 만료 ${expiresAt})`,
        '                        미러에 새 버전을 넣으면 이 PC에서 prepare-policy를 다시 실행하세요',
      );
    } else {
      lines.push(
        `   ${RELEASE_FILE} 없음: 미러(${mirror})의 목록을 받지 못했습니다(${got.reason}).`,
        '                        PC는 새 버전을 알리기만 하고 자동 설치하지 않습니다. 미러를 만든 뒤 다시 실행하세요',
      );
    }
  }

  if (publishTo) {
    const published = publish({
      source: join(out, 'policy.json'),
      folder: publishTo,
      signing: join(out, SIGNING),
      ...(config ? { config: join(out, 'config.json') } : {}),
      ...(skillsZip ? { skills: join(out, SKILLS_ZIP) } : {}),
      ...(existsSync(join(out, RELEASE_FILE)) ? { release: join(out, RELEASE_FILE) } : {}),
      ...(mirrorFolder ? { mirrorFolder } : {}),
      now,
    });
    lines.push('5. 정책 서버에 올림:', ...published.map((l) => `   ${l}`));
  } else {
    lines.push('');
  }

  // 6. Automatic updates (ADR 0028): the mirror's release list, signed with the
  // same key, so PCs install only versions this key vouches for.
  if (mirrorFolder && mirror) {
    // make-mirror signs new versions by itself from now on (the key folder's
    // location only; the key stays where it is).
    writeReleaseSigning(releaseState, { keys, kid, days: days ?? DEFAULT_DAYS });
    if (hasMirror(mirrorFolder)) {
      signReleaseList({ folder: mirrorFolder, keysDir: keys, kid, expires: expiresAt, bb });
      lines.push(
        `6. 자동 업데이트: ${join(mirrorFolder, 'release.json')} 서명 (만료 ${expiresAt}). 이후 make-mirror가 새 버전을 넣을 때마다 자동으로 다시 서명합니다.`,
      );
    } else {
      lines.push(
        `6. 자동 업데이트: ${mirrorFolder} 에 미러가 아직 없습니다. make-mirror가 버전을 넣을 때 같은 키로 서명합니다.`,
      );
    }
  }
  if (!publishTo) {
    lines.push(
      '',
      '다음 단계 (docs/POLICY_DEPLOYMENT.md):',
      `  정책 서버: 배포 폴더를 서버로 옮겨 publish-policy <폴더>\\policy.json <폴더>\\${SIGNING}`,
      '  처음 설치하는 PC: 사내 미러의 한 줄 설치(자동), MSI POLICYDIR=<배포 폴더>, 또는 install-policy',
      '  이미 정책이 있는 PC: 정책 서버에 올리면 다음 시작 때 받아 감(바로: blackbear policy pull)',
    );
  }
  return lines;
}

function parse(argv) {
  const values = {};
  const named = [
    'keys',
    'url',
    'out',
    'version',
    'expires',
    'days',
    'refresh-minutes',
    'kid',
    'blackbear',
    'publish',
    'config',
    'mirror',
    'mirror-folder',
    'skills',
  ];
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const key = a.slice(2);
    if (!named.includes(key) || argv[i + 1] === undefined) {
      throw new Error(`알 수 없는 인자이거나 값이 없습니다: ${a}`);
    }
    values[key] = argv[++i];
  }
  if (positional.length !== 1 || !values.keys || !values.url) {
    throw new Error(
      [
        '사용법: node prepare-policy.mjs <policy.json> --keys <키 폴더> --url <정책 서버의 policy.json 주소>',
        '        [--out <배포 폴더>] [--version N] [--expires YYYY-MM-DD | --days N] [--kid 키ID]',
        '        [--refresh-minutes N] [--blackbear <blackbear.mjs>] [--publish <정책 서버 폴더>]',
      ].join('\n'),
    );
  }
  return { policy: positional[0], ...values };
}

async function main(argv) {
  const a = parse(argv);
  const policy = resolve(a.policy);
  const int = (v, name) => {
    if (v === undefined) return undefined;
    if (!/^\d+$/.test(v)) throw new Error(`${name} 은 숫자입니다: ${v}`);
    return Number(v);
  };
  const lines = await prepare({
    policy,
    keys: resolve(a.keys),
    url: a.url,
    out: resolve(a.out ?? join(dirname(policy), 'deploy')),
    version: int(a.version, '--version'),
    expires: a.expires,
    days: int(a.days, '--days') ?? DEFAULT_DAYS,
    refreshMinutes: int(a['refresh-minutes'], '--refresh-minutes'),
    kid: a.kid,
    bb: findBlackbear(a.blackbear),
    publishTo: a.publish ? resolve(a.publish) : undefined,
    config: a.config ? resolve(a.config) : undefined,
    skills: a.skills ? resolve(a.skills) : undefined,
    mirror: a.mirror,
    mirrorFolder: a['mirror-folder'] ? resolve(a['mirror-folder']) : undefined,
  });
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
