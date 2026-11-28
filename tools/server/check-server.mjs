#!/usr/bin/env node
// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Checks a running mirror or policy server the way Blackbear and the
 * installers use it (docs/SERVER_OPERATIONS.md):
 *
 *   node --use-system-ca check-server.mjs mirror <mirror URL> [--hash]
 *   node --use-system-ca check-server.mjs policy <policy.json URL>
 *
 * mirror: latest.txt, SHA256SUMS.txt, get.ps1/get.sh (pointing at this URL, and
 *         whether the policy server they install from has the policy and keys),
 *         the files of the latest version (with --hash: downloaded and checked),
 *         release.json when present; no redirects, no folder listing.
 * policy: a signed policy (not a plain one), under 1MB, no redirect, not expired.
 * Exit code 0 when everything passed, 1 otherwise.
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_POLICY_BYTES = 1024 * 1024;

/** One request the way Blackbear makes it: redirects are not followed. */
function get(url, method = 'GET') {
  return globalThis.fetch(url, {
    method,
    redirect: 'manual',
    signal: globalThis.AbortSignal.timeout(30_000),
  });
}

/** Runs the mirror checks; returns { ok, lines }. */
export async function checkMirror(base, { hash = false } = {}) {
  const url = base.replace(/\/+$/, '');
  const lines = [];
  let ok = true;
  const pass = (text) => lines.push(`[OK]   ${text}`);
  const fail = (text) => {
    ok = false;
    lines.push(`[FAIL] ${text}`);
  };
  const warn = (text) => lines.push(`[WARN] ${text}`);
  if (url.startsWith('http://')) warn('http입니다. 사내 운영은 https를 쓰세요');

  const text = async (name) => {
    const r = await get(`${url}/${name}`);
    if (r.status >= 300 && r.status < 400) {
      fail(`${name}: 리디렉션(${r.status}) - 흑곰과 설치 스크립트는 따르지 않습니다`);
      return null;
    }
    if (!r.ok) {
      fail(`${name}: HTTP ${r.status}`);
      return null;
    }
    return r.text();
  };

  const latest = (await text('latest.txt'))?.trim();
  if (latest && /^\d+\.\d+\.\d+$/.test(latest)) pass(`latest.txt: ${latest}`);
  else if (latest !== undefined) fail(`latest.txt 내용이 버전이 아닙니다: ${latest}`);

  const sums = await text('SHA256SUMS.txt');
  const expected = new Map();
  for (const line of (sums ?? '').split('\n')) {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line.trim());
    if (m) expected.set(m[2], m[1]);
  }
  if (sums !== null) pass(`SHA256SUMS.txt: 파일 ${expected.size}개`);

  let policyBase = null;
  for (const name of ['get.ps1', 'get.sh']) {
    const body = await text(name);
    if (body === null) continue;
    if (body.includes(`'${url}'`)) pass(`${name}: 이 주소를 가리킴`);
    else fail(`${name}: 다른 주소를 가리킵니다. make-mirror 의 --url 을 이 주소로 다시 만드세요`);
    if (name === 'get.ps1') policyBase = /^\$policyBase = '([^']+)'/m.exec(body)?.[1] ?? '';
  }
  if (policyBase === '') {
    warn('한 줄 설치가 정책을 설치하지 않습니다(make-mirror 에 --policy-url 을 주면 함께 설치)');
  } else if (policyBase) {
    const missing = [];
    for (const name of ['policy.json', 'policy-signing.json']) {
      const r = await get(`${policyBase}/${name}`, 'HEAD');
      if (r.status !== 200) missing.push(`${name}(HTTP ${r.status})`);
    }
    if (missing.length === 0) pass(`한 줄 설치가 정책도 설치: ${policyBase}/`);
    else
      warn(
        `한 줄 설치가 정책을 받지 못합니다: ${policyBase}/ 에 ${missing.join(', ')}. publish-policy 에 공개 키 파일(policy-signing.json)을 함께 주세요`,
      );
  }

  if (latest) {
    const files = [
      `Blackbear-${latest}-win-x64.zip`,
      `Blackbear-${latest}-linux-x64.tar.gz`,
      `Blackbear-${latest}-x64.msi`,
      `Blackbear-vscode-${latest}-win32-x64.vsix`,
      `Blackbear-vscode-${latest}-linux-x64.vsix`,
    ];
    for (const [i, name] of files.entries()) {
      const required = i < 2;
      if (!expected.has(name)) {
        if (required) fail(`${name}: SHA256SUMS.txt에 없음`);
        continue;
      }
      const r = await get(`${url}/${name}`, hash ? 'GET' : 'HEAD');
      if (!r.ok) {
        (required ? fail : warn)(`${name}: HTTP ${r.status}`);
        continue;
      }
      if (hash) {
        const digest = createHash('sha256')
          .update(Buffer.from(await r.arrayBuffer()))
          .digest('hex');
        if (digest === expected.get(name)) pass(`${name}: 체크섬 일치`);
        else fail(`${name}: 체크섬 불일치`);
      } else {
        pass(
          `${name}: 있음 (${r.headers.get('content-length') ?? '?'} bytes, --hash 로 체크섬 확인)`,
        );
      }
    }
  }

  const release = await get(`${url}/release.json`);
  if (release.ok) pass('release.json: 있음(서명된 릴리스 목록, 흑곰 자동 업데이트용)');
  else if (release.status === 404)
    warn(
      'release.json 없음: 흑곰 자동 업데이트(updates.keys)를 쓰려면 blackbear release sign 으로 만드세요',
    );
  else fail(`release.json: HTTP ${release.status}`);

  const listing = await get(`${url}/`);
  if (listing.ok && (listing.headers.get('content-type') ?? '').includes('html')) {
    warn('폴더 주소가 목록을 보여 줍니다. 디렉터리 목록을 끄세요');
  } else {
    pass('폴더 목록 안 보임');
  }
  return { ok, lines };
}

/** Runs the policy checks; returns { ok, lines }. */
export async function checkPolicy(url, now = new Date()) {
  const lines = [];
  let ok = true;
  const pass = (text) => lines.push(`[OK]   ${text}`);
  const fail = (text) => {
    ok = false;
    lines.push(`[FAIL] ${text}`);
  };
  if (url.startsWith('http://')) lines.push('[WARN] http입니다. 사내 운영은 https를 쓰세요');
  const r = await get(url);
  if (r.status >= 300 && r.status < 400) {
    fail(
      `리디렉션(${r.status}) - 흑곰은 따르지 않습니다. 최종 주소를 policy-signing.json의 remote.url에 쓰세요`,
    );
    return { ok, lines };
  }
  if (r.status === 404) {
    fail('404 - 이 주소에 policy.json이 없습니다');
    return { ok, lines };
  }
  if (!r.ok) {
    fail(`HTTP ${r.status}`);
    return { ok, lines };
  }
  const body = await r.text();
  if (Buffer.byteLength(body) > MAX_POLICY_BYTES) fail('1MB를 넘습니다(흑곰은 받지 않음)');
  else
    pass(`응답 ${Buffer.byteLength(body)} bytes, ${r.headers.get('content-type') ?? '형식 없음'}`);
  let raw;
  try {
    raw = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    fail('JSON이 아닙니다');
    return { ok, lines };
  }
  if (!raw || typeof raw.payload !== 'string' || typeof raw.signature !== 'string') {
    fail('서명된 정책이 아닙니다(평문 정책은 올리지 마세요)');
    return { ok, lines };
  }
  try {
    const envelope = JSON.parse(Buffer.from(raw.payload, 'base64url').toString('utf8'));
    const expires = new Date(envelope.expiresAt);
    if (expires <= now) fail(`만료됨: ${envelope.expiresAt}`);
    else
      pass(`서명된 정책: 버전 ${envelope.policyVersion}, 만료 ${envelope.expiresAt.slice(0, 10)}`);
  } catch {
    fail('서명된 정책의 형식이 올바르지 않습니다');
  }
  lines.push('       서명 자체는 PC에서 blackbear doctor 로 확인하세요(공개 키가 PC에 있음)');
  return { ok, lines };
}

async function main(argv) {
  const [kind, url] = argv;
  if ((kind !== 'mirror' && kind !== 'policy') || !url) {
    throw new Error(
      '사용법: node --use-system-ca check-server.mjs mirror <미러 주소> [--hash]\n        node --use-system-ca check-server.mjs policy <policy.json 주소>',
    );
  }
  const result =
    kind === 'mirror'
      ? await checkMirror(url, { hash: argv.includes('--hash') })
      : await checkPolicy(url);
  process.stdout.write(
    `${result.lines.join('\n')}\n${result.ok ? '결과: 통과' : '결과: 문제 있음'}\n`,
  );
  return result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      const cause = error?.cause?.code ? ` (${error.cause.code})` : '';
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}${cause}\n`);
      // OpenSSL verification codes: CERT_*, *_SELF_SIGNED_*, UNABLE_TO_VERIFY_*, UNABLE_TO_GET_*.
      if (/CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)/.test(cause)) {
        process.stderr.write(
          [
            '인증서를 믿지 못했습니다.',
            '- 서버 인증서를 발급한 사내 CA 인증서를 이 PC의 "신뢰할 수 있는 루트 인증 기관"(Linux: /usr/local/share/ca-certificates)에 넣으세요.',
            '- 백신·프록시가 HTTPS를 검사하면 그 제품의 루트 인증서로 다시 서명합니다. 자체 서명 인증서는 이때 믿을 수 없는 인증서로 바뀌니, 사내 CA 인증서를 쓰세요.',
            '',
          ].join('\n'),
        );
      }
      process.exitCode = 1;
    },
  );
}
