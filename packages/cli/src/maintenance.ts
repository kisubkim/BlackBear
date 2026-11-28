// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  PERSONAL_BLOCK_FILE,
  PERSONAL_POLICY_FILE,
  SIGNING_FILE,
  UserConfigSchema,
  addPersonalEndpoint,
  parseEndpoint,
  createPersonalPolicy,
  disablePersonalPolicy,
  parseAdminPolicy,
  personalModeBlocked,
  recordAudit,
  restorePersonalPolicy,
  userHomeDir,
} from '@blackbear/policy';
import type { Runtime } from '@blackbear/engine';
import { cliVersion } from './io.js';

/**
 * Personal mode (ADR 0033) and backups of settings and policy (ADR 0034):
 * shared by `blackbear personal|backup|restore` and the TUI's commands.
 */

const policyPathOf = (runtime: Runtime): string => runtime.systemPolicyPath;

const personalPathOf = (runtime: Runtime): string =>
  join(userHomeDir(runtime.io.env), PERSONAL_POLICY_FILE);

/** LLM server addresses in the user config: the one in use and the saved connections. */
function configuredServers(runtime: Runtime): string[] {
  const urls = [
    runtime.user.config.provider.baseUrl,
    ...Object.values(runtime.user.config.connections ?? {}).map((c) => c.baseUrl),
  ];
  return [
    ...new Set(urls.filter((u): u is string => typeof u === 'string' && parseEndpoint(u).ok)),
  ];
}

/** `personal on|off|status`: what happened, for the person. */
export function personalMode(runtime: Runtime, action: 'on' | 'off' | 'status'): string {
  const path = personalPathOf(runtime);
  const blocked = personalModeBlocked(policyPathOf(runtime));
  const active = runtime.admin.source.personal === true;
  if (action === 'status') {
    if (active) return `개인 모드 켜짐: ${path} (사용자가 정한 정책, 책임은 사용자에게)`;
    if (blocked) return `개인 모드를 쓸 수 없습니다: ${blocked}`;
    if (runtime.admin.source.override === true) {
      return '개발용 정책(BLACKBEAR_ADMIN_POLICY)을 쓰는 중이라 개인 모드는 쓰지 않습니다.';
    }
    return existsSync(path)
      ? `개인 모드 정책이 있지만 쓰지 않는 중입니다: ${path}`
      : '개인 모드 꺼짐. 회사 밖에서 혼자 쓰는 PC라면 personal on 으로 켭니다.';
  }
  if (action === 'off') {
    const kept = disablePersonalPolicy(path);
    if (!kept) return '개인 모드가 꺼져 있습니다.';
    recordAudit(runtime.logger, { type: 'personal.changed', on: false });
    return `개인 모드를 껐습니다. 정책은 ${kept} 에 남겨 두었고, 다시 켜면 그대로 씁니다. 흑곰을 다시 시작하면 적용됩니다.`;
  }
  if (blocked) return `개인 모드를 켤 수 없습니다: ${blocked}. 회사 PC는 회사 정책을 따릅니다.`;
  if (existsSync(path)) return `개인 모드가 이미 켜져 있습니다: ${path}`;
  const restored = restorePersonalPolicy(path);
  if (!restored) createPersonalPolicy(path);
  // The servers the person already set up are theirs to use: into the allow list.
  const servers = configuredServers(runtime);
  for (const url of servers) addPersonalEndpoint(path, url);
  recordAudit(runtime.logger, { type: 'personal.changed', on: true });
  return [
    `개인 모드를 켰습니다${restored ? '(이전에 쓰던 정책)' : ''}: ${path}`,
    '이제 이 PC의 정책은 사용자가 정하고, 그 책임도 사용자에게 있습니다.',
    '시작 설정: 읽기·편집·git 도구, 커밋은 승인, 명령 실행 꺼짐, 서버는 /server add 로 추가.',
    ...(servers.length > 0 ? [`설정에 있던 서버도 허용했습니다: ${servers.join(', ')}`] : []),
    '흑곰을 다시 시작하면 적용됩니다. 더 넓히려면 위 파일을 고치세요(형식은 관리자 정책과 같음).',
  ].join('\n');
}

/** Files a backup takes, per place. Missing ones are skipped. */
const USER_FILES = [
  PERSONAL_POLICY_FILE,
  `${PERSONAL_POLICY_FILE}.off`,
  'policy-state.json',
  'policy-remote.json',
];
const POLICY_FILES = [
  'policy.json',
  SIGNING_FILE,
  'config.json',
  'skills.zip',
  PERSONAL_BLOCK_FILE,
];

interface BackupEntry {
  scope: 'user' | 'policy';
  name: string;
  encoding: 'utf8' | 'base64';
  data: string;
}

interface BackupFile {
  format: 'blackbear-backup';
  version: 1;
  createdAt: string;
  blackbear: string;
  entries: BackupEntry[];
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;

export const backupDir = (runtime: Runtime): string => join(userHomeDir(runtime.io.env), 'backups');

function stamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function entry(scope: BackupEntry['scope'], name: string, path: string): BackupEntry | null {
  try {
    if (!existsSync(path) || statSync(path).size > MAX_FILE_BYTES) return null;
    const data = readFileSync(path);
    return name.endsWith('.zip')
      ? { scope, name, encoding: 'base64', data: data.toString('base64') }
      : { scope, name, encoding: 'utf8', data: data.toString('utf8') };
  } catch {
    return null; // Not readable here (permissions): left out.
  }
}

/** Where each backed-up name goes back to. */
function targets(runtime: Runtime): Record<BackupEntry['scope'], (name: string) => string> {
  const home = userHomeDir(runtime.io.env);
  const userConfig = runtime.user.source.path;
  const policyDir = dirname(policyPathOf(runtime));
  return {
    user: (name) => (name === 'config.json' ? userConfig : join(home, name)),
    policy: (name) => join(policyDir, name),
  };
}

/** A new file in the backup folder; never an existing one (two backups in one second). */
function freshBackupPath(runtime: Runtime): string {
  const base = join(backupDir(runtime), `blackbear-backup-${stamp(new Date())}`);
  let path = `${base}.json`;
  for (let n = 2; existsSync(path); n += 1) path = `${base}-${n}.json`;
  return path;
}

/** `backup [file]`: the user settings and the policy folder into one file. */
export function createBackup(runtime: Runtime, file?: string): string {
  const to = targets(runtime);
  const entries = [
    entry('user', 'config.json', to.user('config.json')),
    ...USER_FILES.map((n) => entry('user', n, to.user(n))),
    ...POLICY_FILES.map((n) => entry('policy', n, to.policy(n))),
  ].filter((e): e is BackupEntry => e !== null);
  const out = file ? resolve(runtime.io.cwd, file) : freshBackupPath(runtime);
  const backup: BackupFile = {
    format: 'blackbear-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    blackbear: cliVersion(),
    entries,
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(backup, null, 2)}\n`, { mode: 0o600 });
  recordAudit(runtime.logger, { type: 'backup.created', files: entries.length });
  const names = (scope: BackupEntry['scope']) =>
    entries
      .filter((e) => e.scope === scope)
      .map((e) => e.name)
      .join(', ') || '(없음)';
  return [
    `백업했습니다: ${out}`,
    `  사용자 설정: ${names('user')}`,
    `  정책 폴더(${dirname(policyPathOf(runtime))}): ${names('policy')}`,
    '  API 키 값은 설정에 없으므로(환경 변수 이름만) 백업에도 없습니다.',
  ].join('\n');
}

/** Backups in the default folder, newest first. */
export function listBackups(runtime: Runtime): { path: string; createdAt: string }[] {
  const dir = backupDir(runtime);
  if (!existsSync(dir)) return [];
  // Time stamp, then the -2, -3... of backups made in the same second.
  const key = (n: string): string => {
    const m = /^blackbear-backup-(\d{8}-\d{6})(?:-(\d+))?\.json$/.exec(n);
    return m ? `${m[1] ?? ''}-${(m[2] ?? '1').padStart(4, '0')}` : n;
  };
  return readdirSync(dir)
    .filter((n) => /^blackbear-backup-.*\.json$/.test(n))
    .sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0))
    .map((n) => ({ path: join(dir, n), createdAt: statSync(join(dir, n)).mtime.toISOString() }));
}

function readBackup(path: string): BackupFile {
  const raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\s+/, '')) as Partial<BackupFile>;
  if (raw.format !== 'blackbear-backup' || raw.version !== 1 || !Array.isArray(raw.entries)) {
    throw new Error('흑곰 백업 파일이 아닙니다');
  }
  for (const e of raw.entries) {
    const known =
      (e.scope === 'user' && (e.name === 'config.json' || USER_FILES.includes(e.name))) ||
      (e.scope === 'policy' && POLICY_FILES.includes(e.name));
    if (
      !known ||
      (e.encoding !== 'utf8' && e.encoding !== 'base64') ||
      typeof e.data !== 'string'
    ) {
      throw new Error(`백업에 모르는 항목이 있습니다: ${String(e.scope)}/${String(e.name)}`);
    }
  }
  return raw as BackupFile;
}

/** A file Blackbear would refuse to read is not put back. */
function checkContent(e: BackupEntry): void {
  if (e.encoding !== 'utf8' || !e.name.endsWith('.json')) return;
  const value = JSON.parse(e.data) as unknown;
  if (
    e.scope === 'user' &&
    e.name === 'config.json' &&
    !UserConfigSchema.safeParse(value).success
  ) {
    throw new Error('백업의 사용자 설정(config.json)이 올바르지 않습니다');
  }
  if (e.name.startsWith(PERSONAL_POLICY_FILE) && !parseAdminPolicy(value).success) {
    throw new Error('백업의 개인 정책이 올바르지 않습니다');
  }
}

/**
 * `restore <file|number>`: puts the user settings back at once (the current
 * ones are backed up first). The policy folder needs an administrator: its
 * files are written when that is allowed here, otherwise laid out in a folder
 * with the command to run as administrator.
 */
export function restoreBackup(runtime: Runtime, which: string): string {
  const list = listBackups(runtime);
  const byNumber = /^\d+$/.test(which) ? list[Number(which) - 1]?.path : undefined;
  const path = byNumber ?? resolve(runtime.io.cwd, which);
  if (!existsSync(path)) {
    throw new Error(
      list.length > 0
        ? `백업을 찾지 못했습니다: ${which} (번호는 backup list 의 순서)`
        : `백업을 찾지 못했습니다: ${which}`,
    );
  }
  const backup = readBackup(path);
  backup.entries.forEach(checkContent);
  // The present state first, so this restore can be undone too.
  const before = createBackup(runtime).split('\n')[0] ?? '';
  const to = targets(runtime);
  const bytes = (e: BackupEntry) => Buffer.from(e.data, e.encoding);
  let userFiles = 0;
  for (const e of backup.entries.filter((x) => x.scope === 'user')) {
    const target = to.user(e.name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes(e), { mode: 0o600 });
    userFiles += 1;
  }
  // Personal mode follows the backup: a policy it did not have is set aside.
  const personal = to.user(PERSONAL_POLICY_FILE);
  if (
    !backup.entries.some((e) => e.scope === 'user' && e.name === PERSONAL_POLICY_FILE) &&
    existsSync(personal)
  ) {
    disablePersonalPolicy(personal);
  }
  const policyEntries = backup.entries.filter((x) => x.scope === 'policy');
  const lines = [
    `복원했습니다: ${path}`,
    `  복원 전 상태는 따로 백업했습니다(${before.replace(/^백업했습니다: /, '')})`,
    `  사용자 설정 ${userFiles}개를 되돌렸습니다.`,
  ];
  let written = 0;
  if (policyEntries.length > 0) {
    const policyDir = dirname(policyPathOf(runtime));
    try {
      mkdirSync(policyDir, { recursive: true });
      for (const e of policyEntries) writeFileSync(to.policy(e.name), bytes(e));
      written = policyEntries.length;
      lines.push(`  정책 폴더 파일 ${written}개를 되돌렸습니다: ${policyDir}`);
    } catch {
      // Not an administrator: lay the files out for one.
      const staging = join(backupDir(runtime), `restore-${stamp(new Date())}`);
      mkdirSync(staging, { recursive: true });
      for (const e of policyEntries) writeFileSync(join(staging, e.name), bytes(e));
      lines.push(
        `  정책 폴더(${policyDir})는 관리자 권한이 필요해 파일 ${policyEntries.length}개를 여기에 두었습니다: ${staging}`,
        process.platform === 'win32'
          ? `  관리자 PowerShell에서: Copy-Item -Force '${staging}\\*' '${policyDir}\\'`
          : `  root로: sudo cp ${staging}/* ${policyDir}/`,
      );
    }
  }
  recordAudit(runtime.logger, {
    type: 'backup.restored',
    files: userFiles,
    policyFiles: written,
  });
  lines.push('흑곰을 다시 시작하면 되돌린 설정과 정책으로 동작합니다.');
  return lines.join('\n');
}

/** For listing: the backup's own time, else the file's. */
export function backupListText(runtime: Runtime): string {
  const list = listBackups(runtime);
  if (list.length === 0) return `백업이 없습니다(${backupDir(runtime)}).`;
  return [
    `백업 ${list.length}개 (${backupDir(runtime)}, 최근 것부터):`,
    ...list.map((b, i) => `  ${i + 1}. ${basename(b.path)}`),
    '되돌리기: restore <번호> 또는 restore <파일>',
  ].join('\n');
}
