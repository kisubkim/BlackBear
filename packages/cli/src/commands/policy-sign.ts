// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  SIGNING_FILE,
  generateSigningKey,
  parseAdminPolicy,
  signPolicy,
  signingConfigSchema,
  verifySignedPolicy,
} from '@blackbear/policy';
import { ExitCode } from '../io.js';
import type { Io } from '@blackbear/engine';

/**
 * Admin tools for signed policies (ADR 0012). Neither needs a policy or a
 * server. The private key never leaves the admin's folder; Blackbear itself
 * only ever reads `policy-signing.json` (public keys).
 */

const KID = /^[A-Za-z0-9._-]{1,64}$/;

/** `blackbear policy keygen <folder> [kid]`: a key pair and the public key file to deploy. */
export function policyKeygen(io: Io, folder: string, kid?: string): number {
  const dir = resolve(io.cwd, folder);
  const id = kid ?? `key-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;
  if (!KID.test(id)) {
    io.stderr.write(`키 ID 형식이 올바르지 않습니다: ${id} (영문·숫자·. _ - 64자 이내)\n`);
    return ExitCode.Usage;
  }
  const privatePath = join(dir, `${id}.private.pem`);
  const publicPath = join(dir, SIGNING_FILE);
  for (const p of [privatePath, publicPath]) {
    if (existsSync(p)) {
      io.stderr.write(`이미 있는 파일은 덮어쓰지 않습니다: ${p}\n`);
      return ExitCode.Failure;
    }
  }
  const key = generateSigningKey();
  // A new key usually goes to a new folder.
  mkdirSync(dir, { recursive: true });
  writeFileSync(privatePath, key.privateKeyPem, { mode: 0o600 });
  writeFileSync(
    publicPath,
    `${JSON.stringify({ keys: [{ kid: id, publicKey: key.publicKey }], minPolicyVersion: 0 }, null, 2)}\n`,
  );
  io.stdout.write(
    [
      `개인 키: ${privatePath}`,
      '  서명하는 PC에만 두고 배포하지 마세요(유출되면 누구나 정책을 만들 수 있음).',
      `공개 키 파일: ${publicPath}`,
      `  정책 파일과 같은 폴더(예: C:\\ProgramData\\Blackbear\\)에 ${SIGNING_FILE}로 배포하세요.`,
      '  이 파일이 있으면 그 키로 서명된 정책만 받습니다.',
      '',
    ].join('\n'),
  );
  return ExitCode.Ok;
}

/**
 * `blackbear policy sign <policy.json> <private.pem> <kid> <version> <expires YYYY-MM-DD>`:
 * checks the policy, signs it and writes `<name>.signed.json` next to it.
 */
export function policySign(io: Io, args: readonly string[]): number {
  const [policyFile, keyFile, kid, versionText, expiresText] = args;
  if (!policyFile || !keyFile || !kid || !versionText || !expiresText) {
    io.stderr.write(
      '사용법: blackbear policy sign <정책.json> <개인키.pem> <키 ID> <정책 버전> <만료일 YYYY-MM-DD>\n',
    );
    return ExitCode.Usage;
  }
  const version = Number(versionText);
  const expiresAt = new Date(`${expiresText}T23:59:59Z`);
  if (!Number.isSafeInteger(version) || version < 1) {
    io.stderr.write(`정책 버전은 1 이상의 정수여야 합니다(이전 버전보다 크게): ${versionText}\n`);
    return ExitCode.Usage;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresText) || Number.isNaN(expiresAt.getTime())) {
    io.stderr.write(`만료일 형식은 YYYY-MM-DD입니다: ${expiresText}\n`);
    return ExitCode.Usage;
  }
  if (!KID.test(kid)) {
    io.stderr.write(`키 ID 형식이 올바르지 않습니다: ${kid}\n`);
    return ExitCode.Usage;
  }
  const source = resolve(io.cwd, policyFile);
  let policy: unknown;
  let pem: string;
  try {
    policy = JSON.parse(readFileSync(source, 'utf8'));
    pem = readFileSync(resolve(io.cwd, keyFile), 'utf8');
  } catch {
    io.stderr.write('정책 파일이나 개인 키를 읽지 못했습니다.\n');
    return ExitCode.Failure;
  }
  // Only a valid policy is signed; signing does not change what it means.
  const parsed = parseAdminPolicy(policy);
  if (!parsed.success) {
    io.stderr.write(
      `정책이 유효하지 않아 서명하지 않습니다. 먼저 blackbear policy check ${policyFile}\n`,
    );
    return ExitCode.Failure;
  }
  const issuedAt = new Date();
  if (expiresAt.getTime() <= issuedAt.getTime()) {
    io.stderr.write('만료일이 이미 지났습니다.\n');
    return ExitCode.Usage;
  }
  let jws: ReturnType<typeof signPolicy>;
  try {
    jws = signPolicy(policy, pem, { kid, policyVersion: version, issuedAt, expiresAt });
  } catch {
    io.stderr.write('개인 키로 서명하지 못했습니다(Ed25519 PKCS#8 PEM이어야 함).\n');
    return ExitCode.Failure;
  }
  // Check against the public key file next to the key, when there is one.
  const signingFile = join(dirname(resolve(io.cwd, keyFile)), SIGNING_FILE);
  if (existsSync(signingFile)) {
    const config = signingConfigSchema.safeParse(JSON.parse(readFileSync(signingFile, 'utf8')));
    const check = config.success ? verifySignedPolicy(jws, config.data) : null;
    if (!check?.ok) {
      const reason = check ? check.reason : `${SIGNING_FILE} 형식`;
      io.stderr.write(`서명 확인 실패(${reason}): 키 ID와 공개 키 파일을 확인하세요.\n`);
      return ExitCode.Failure;
    }
  }
  const out = join(dirname(source), `${basename(source, '.json')}.signed.json`);
  writeFileSync(out, `${JSON.stringify(jws, null, 2)}\n`);
  io.stdout.write(
    [
      `서명한 정책: ${out}`,
      `  키 ${kid} · 정책 버전 ${version} · 만료 ${expiresAt.toISOString()}`,
      '  이 파일을 policy.json으로 배포하세요(같은 폴더에 policy-signing.json 필요).',
      '  다음 배포 때는 정책 버전을 더 크게 하세요. 낮은 버전은 롤백으로 거부됩니다.',
      '',
    ].join('\n'),
  );
  return ExitCode.Ok;
}
