#!/usr/bin/env node
// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Web console of the mirror and policy server (docs/SERVER_OPERATIONS.md §6.4).
 * A separate process from the static server, on its own port:
 *
 *   node console.mjs --root <BB_ROOT> --data <console folder> --public-url <BB_PUBLIC_URL>
 *                    [--port 8090] [--host 0.0.0.0] [--log access.log]...
 *                    [--cert c.pem --key k.pem | --pfx c.pfx [--passphrase-env VAR | --passphrase-file F]]
 *                    [--blackbear blackbear.mjs] [--allow-http-login]
 *                    [--no-otlp] [--otlp-token-env VAR] [--otlp-days 90]
 *   node console.mjs user add|remove|list [<name>] --data <console folder>
 *
 * Anyone who reaches it sees the public page: the policy being served (the
 * same file every PC downloads), the mirror's files and usage counts from the
 * access log. Signed-in admins also get the policy and config.json builders,
 * and the usage totals of the PCs that send telemetry here (ADR 0036: the
 * console also takes OTLP/HTTP JSON at /v1/traces, /v1/metrics, /v1/logs).
 *
 * Security:
 * - Accounts: scrypt hashes in <data>/users.json; <data> must be outside the
 *   served folder. Sessions: random tokens in memory, HttpOnly SameSite=Strict
 *   cookies (Secure over https), 30 minutes idle, 8 hours at most.
 * - Logging in only over https (or from this machine) unless --allow-http-login.
 *   Five failures per address or account block it for 15 minutes.
 * - Changes are POST with JSON, a custom header and a same-origin check.
 * - The private signing key never comes here: the browser signs with the
 *   key file the admin picks on their own PC. The console only publishes a
 *   policy that verifies against the public keys already on the policy server
 *   (it never replaces them; a key change goes through publish-policy).
 * - Every login and publish is written to <data>/audit.log (no passwords,
 *   no policy contents).
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { publish, readSigned, signatureMatches } from '../publish-policy.mjs';
import { findBlackbear } from '../prepare-policy.mjs';
import { Sessions, Throttle, checkLogin, readUsers, removeUser, setUser } from './auth.mjs';
import { statsFromLogs } from './stats.mjs';
import { OTLP_PATHS, OtlpStore, readOtlpBody, tokenMatches } from './otlp.mjs';
import { SKILLS_ZIP, packSkills, readSkillsZip, skillHeader } from '../skills-zip.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(here, 'public');
const COOKIE = 'bb_console';
const MAX_BODY = 2 * 1024 * 1024;
const PRIVATE = /(\.(pem|key|pfx|p12|crt|cer|previous|new|tmp)|^web\.config)$/i;
const BOM = String.fromCharCode(0xfeff);

const TYPES = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
};
const PAGES = { '/': 'index.html', '/login': 'login.html', '/admin': 'admin.html' };

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const ALL_MODES = ['research', 'plan', 'manual', 'auto-edit', 'auto'];

// ---------- what is being served ----------

function sumsByName(text) {
  const out = new Map();
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line.trim());
    if (m) out.set(m[2], m[1]);
  }
  return out;
}

const versionOf = (name) => /(\d+)\.(\d+)\.(\d+)/.exec(name)?.slice(1).map(Number) ?? [0, 0, 0];
function compareVersion(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** The mirror folder: latest version, files with sizes and checksums. */
export function mirrorInfo(root) {
  const dir = join(root, 'mirror');
  if (!existsSync(dir)) return { present: false, files: [] };
  const read = (name) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null;
  const sums = sumsByName(read('SHA256SUMS.txt') ?? '');
  const files = readdirSync(dir)
    .filter((name) => !name.startsWith('.') && !PRIVATE.test(name))
    .map((name) => ({ name, stat: statSync(join(dir, name)) }))
    .filter((f) => f.stat.isFile())
    .map((f) => ({
      name: f.name,
      size: f.stat.size,
      modified: f.stat.mtime.toISOString(),
      sha256: sums.get(f.name) ?? null,
      version: /\d+\.\d+\.\d+/.exec(f.name)?.[0] ?? null,
    }))
    .sort(
      (a, b) =>
        compareVersion(versionOf(b.name), versionOf(a.name)) || a.name.localeCompare(b.name),
    );
  const getPs1 = read('get.ps1') ?? '';
  return {
    present: true,
    latest: (read('latest.txt') ?? '').trim() || null,
    signedReleaseList: existsSync(join(dir, 'release.json')),
    installsPolicy: /^\$policyBase = '([^']+)'/m.exec(getPs1)?.[1] ?? null,
    files,
  };
}

function decodePayload(signed) {
  return JSON.parse(Buffer.from(signed.raw.payload, 'base64url').toString('utf8'));
}

/** What a policy allows, in a few lines (the whole file is public anyway). */
export function policySummary(p) {
  const profiles = Object.entries(p.modelProfiles ?? {}).map(([id, v]) => ({
    id,
    maxMode: v?.maxMode ?? 'auto',
  }));
  return {
    models: (p.network?.model?.allow ?? []).map((r) => ({
      url: r.url,
      description: r.description ?? '',
    })),
    requireTls: Boolean(p.network?.model?.requireTls),
    profiles,
    modes: p.modes?.allowed ?? ALL_MODES,
    approval: {
      read: 'allow',
      write: 'allow',
      commit: 'allow',
      execute: 'allow',
      network: 'allow',
      ...(p.modes?.approval ?? {}),
    },
    tools: p.tools?.allowed ?? [],
    execution: {
      shell: p.execution?.shell ?? 'disabled',
      isolation: p.execution?.isolation ?? ['wsl', 'linux'],
    },
    toolNetwork: p.network?.tools?.mode ?? 'deny-all',
    webSearch: p.web?.search ? (p.web.search.provider ?? 'searxng') : null,
    session: {
      persistence: p.session?.persistence ?? true,
      maxRetentionDays: p.session?.maxRetentionDays ?? 30,
    },
    updates: p.updates?.mode ?? 'off',
    telemetry: Boolean(p.telemetry?.otlp),
  };
}

/** Entries of the published company skills (policy/skills.zip); [] without it. */
export function readSkills(root) {
  const file = join(root, 'policy', SKILLS_ZIP);
  return existsSync(file) ? readSkillsZip(readFileSync(file)) : [];
}

/** SHA-256 of the served policy/skills.zip, or null (ADR 0038: it goes into the signed policy). */
export function skillsZipSha256(root) {
  const file = join(root, 'policy', SKILLS_ZIP);
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
}

/** Writes policy/skills.zip (removed when no skill is left); checks it first. */
export function writeSkills(root, entries) {
  const file = join(root, 'policy', SKILLS_ZIP);
  if (entries.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  const data = packSkills(entries);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.new`, data);
  renameSync(`${file}.new`, file);
}

/** Skills as shown: name, description, body and their other files. */
export function skillsOf(entries) {
  return entries
    .filter((e) => e.path.endsWith('/SKILL.md') && e.path.split('/').length === 2)
    .map((e) => {
      const name = e.path.split('/')[0];
      const header = skillHeader(e.data.toString('utf8'));
      return {
        name,
        description: header.description ?? '',
        body: header.body ?? '',
        files: entries
          .filter((x) => x.path.startsWith(`${name}/`) && x.path !== e.path)
          .map((x) => x.path.slice(name.length + 1)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The policy being served and its public keys. */
export function policyInfo(root, now = new Date()) {
  const folder = join(root, 'policy');
  const file = join(folder, 'policy.json');
  const signingFile = join(folder, 'policy-signing.json');
  const signingText = existsSync(signingFile) ? readFileSync(signingFile, 'utf8') : null;
  let signing = null;
  if (signingText) {
    try {
      const s = JSON.parse(signingText.replace(BOM, ''));
      signing = {
        kids: (s.keys ?? []).map((k) => k.kid),
        remoteUrl: s.remote?.url ?? null,
        refreshMinutes: s.remote?.refreshMinutes ?? null,
        minPolicyVersion: s.minPolicyVersion ?? 0,
      };
    } catch {
      signing = { error: '공개 키 파일이 JSON이 아닙니다' };
    }
  }
  if (!existsSync(file)) return { present: false, signing };
  try {
    const signed = readSigned(readFileSync(file, 'utf8'));
    const envelope = decodePayload(signed);
    const daysLeft = Math.floor((signed.expiresAt.getTime() - now.getTime()) / 86_400_000);
    let verified = null;
    if (signingText) {
      try {
        verified = signatureMatches(signed, signingText);
      } catch {
        verified = false;
      }
    }
    return {
      present: true,
      valid: true,
      version: signed.version,
      kid: signed.kid,
      issuedAt: envelope.issuedAt,
      expiresAt: signed.expiresAt.toISOString(),
      daysLeft,
      verified,
      summary: policySummary(envelope.policy ?? {}),
      signing,
    };
  } catch (error) {
    return { present: true, valid: false, error: error.message, signing };
  }
}

// ---------- examples and checks ----------

function examplesDir() {
  for (const dir of [join(here, '..', 'examples'), join(here, '..', '..', '..', 'examples')]) {
    if (existsSync(join(dir, 'admin-policy.example.json'))) return dir;
  }
  return null;
}

const EXAMPLE_LABELS = {
  'admin-policy.example.json': '기본(권장 시작점)',
  'admin-policy.auto-bounded.example.json': '묻지 않고 진행 + 경계',
  'admin-policy.allow-all.example.json': '모든 기능 허용(시험용, 위험)',
  'config.example.json': 'vLLM',
  'config.ollama.example.json': 'Ollama',
  'config.llamacpp.example.json': 'llama.cpp',
};

export function templates() {
  const dir = examplesDir();
  const out = { policies: [], configs: [] };
  if (!dir) return out;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    let json;
    try {
      json = JSON.parse(readFileSync(join(dir, name), 'utf8').replace(BOM, ''));
    } catch {
      continue;
    }
    const item = { name, label: EXAMPLE_LABELS[name] ?? name, json };
    if (name.startsWith('admin-policy')) out.policies.push(item);
    else if (name.startsWith('config')) out.configs.push(item);
  }
  return out;
}

/** Runs `blackbear <kind> check` on `value`; { ok: null } when Blackbear is not here. */
export function runCheck(bb, kind, value) {
  if (!bb) {
    return {
      ok: null,
      output:
        '이 서버에서 흑곰을 찾지 못해 검사하지 못했습니다. 흑곰을 설치하거나 --blackbear 로 blackbear.mjs 를 지정하세요.',
    };
  }
  const dir = mkdtempSync(join(tmpdir(), 'bb-console-'));
  const name = kind === 'policy' ? 'policy.json' : 'config.json';
  try {
    writeFileSync(join(dir, name), JSON.stringify(value, null, 2));
    const r = spawnSync(bb.node, [bb.mjs, kind, 'check', name], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, NO_COLOR: '1', BLACKBEAR_HOME: dir },
    });
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}`
      .split(dir)
      .join('')
      .replace(/^[\\/]/gm, '')
      .trim();
    return { ok: r.status === 0, output };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Blackbear's built-in system prompt, from the Blackbear on this server
 * (`policy prompt --json`, ADR 0030), so admins see what the company prompt
 * is added to. null when Blackbear is not found or too old.
 */
export function builtinPrompt(bb) {
  if (!bb) return null;
  const dir = mkdtempSync(join(tmpdir(), 'bb-console-'));
  try {
    const r = spawnSync(bb.node, [bb.mjs, 'policy', 'prompt', '--json'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, NO_COLOR: '1', BLACKBEAR_HOME: dir, BLACKBEAR_ADMIN_POLICY: '' },
    });
    if (r.status !== 0) return null;
    return JSON.parse(r.stdout).builtin ?? null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const KEY = /^[A-Za-z0-9_-]{43}$/;

/** Checks the public key file the browser sends with a first publish. */
function checkSigning(signing) {
  if (!signing || !Array.isArray(signing.keys) || signing.keys.length === 0) {
    throw new Error('공개 키 파일(policy-signing.json)에 keys 가 없습니다');
  }
  for (const k of signing.keys) {
    if (typeof k?.kid !== 'string' || !KEY.test(k?.publicKey ?? '')) {
      throw new Error('공개 키 파일의 keys 항목이 올바르지 않습니다(kid, publicKey)');
    }
  }
  if (!/^https?:\/\//.test(signing.remote?.url ?? '')) {
    throw new Error('공개 키 파일에 정책 서버 주소(remote.url)가 없습니다');
  }
}

// ---------- HTTP ----------

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const isLoopback = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('요청이 너무 큽니다'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('JSON이 아닙니다'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/** The console's request handler; `options` as in start() (tests pass them directly). */
export function createConsole(options) {
  const root = resolve(options.root);
  const data = resolve(options.data);
  const usersFile = join(data, 'users.json');
  const auditFile = join(data, 'audit.log');
  const sessions = options.sessions ?? new Sessions();
  const throttle = new Throttle();
  const secure = Boolean(options.secure);
  const publicUrl = (options.publicUrl ?? '').replace(/\/+$/, '');
  let bb = null;
  if (options.blackbear !== false) {
    try {
      bb = findBlackbear(options.blackbear);
    } catch {
      bb = null;
    }
  }
  let statsCache = { at: 0, value: null };
  // Telemetry from the PCs (ADR 0036); on unless --no-otlp. A token is checked when set.
  const otlp =
    options.otlp === false
      ? null
      : new OtlpStore(join(data, 'telemetry'), {
          retentionDays: options.otlpDays ?? 90,
        });
  const otlpToken = options.otlpTokenEnv ? process.env[options.otlpTokenEnv] : options.otlpToken;

  const audit = (req, user, action, result) => {
    try {
      mkdirSync(data, { recursive: true });
      appendFileSync(
        auditFile,
        `${new Date().toISOString()} ${req.socket.remoteAddress ?? '-'} ${user ?? '-'} ${action} ${result}\n`,
      );
    } catch {
      // The console keeps working without its log.
    }
  };

  const send = (res, status, body, type, headers = {}) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'content-type': type,
      'content-length': String(buf.length),
      ...headers,
    });
    res.end(buf);
  };
  const json = (res, status, value, headers = {}) =>
    send(res, status, JSON.stringify(value), 'application/json; charset=utf-8', headers);

  const session = (req) => sessions.get(cookies(req)[COOKIE]);

  const status = () => {
    const now = Date.now();
    if (now - statsCache.at > 30_000) {
      statsCache = { at: now, value: statsFromLogs(options.logs ?? []) };
    }
    return {
      generatedAt: new Date().toISOString(),
      publicUrl: publicUrl || null,
      mirror: mirrorInfo(root),
      policy: policyInfo(root),
      skills: (() => {
        try {
          return skillsOf(readSkills(root)).map(({ name, description }) => ({ name, description }));
        } catch {
          return [];
        }
      })(),
      stats: statsCache.value,
      accounts: readUsers(usersFile).users.length > 0,
    };
  };

  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin) return true;
    return origin === `${secure ? 'https' : 'http'}://${req.headers.host}`;
  };

  let promptCache;
  const routes = {
    'GET /api/status': (req, res) => json(res, 200, status()),
    'GET /api/admin/usage': (req, res) => {
      if (!otlp) return json(res, 200, { off: true });
      const days = Number(new URL(req.url ?? '/', 'http://console').searchParams.get('days') ?? 7);
      const n = Number.isInteger(days) ? Math.min(90, Math.max(1, days)) : 7;
      return json(res, 200, { ...otlp.summary(n), tokenRequired: Boolean(otlpToken) });
    },
    'GET /api/me': (req, res) => {
      const s = session(req);
      json(res, 200, { user: s?.user ?? null, accounts: readUsers(usersFile).users.length > 0 });
    },
    'POST /api/login': async (req, res, body) => {
      const ip = req.socket.remoteAddress ?? '-';
      if (!secure && !isLoopback(ip) && !options.allowHttpLogin) {
        return json(res, 403, {
          error:
            '로그인은 https로만 됩니다(암호가 네트워크에 그대로 지나가지 않게). 운영 서버 가이드 8장의 인증서 설정을 하세요.',
        });
      }
      const name = String(body.user ?? '');
      if (throttle.blocked(`ip:${ip}`) || throttle.blocked(`user:${name}`)) {
        audit(req, name, 'login', 'blocked');
        return json(res, 429, {
          error: '로그인 실패가 많아 잠시 막았습니다. 15분 뒤에 다시 하세요.',
        });
      }
      const ok = await checkLogin(usersFile, name, body.password);
      if (!ok) {
        throttle.fail(`ip:${ip}`);
        throttle.fail(`user:${name}`);
        audit(req, name, 'login', 'failed');
        return json(res, 401, { error: '계정 이름이나 암호가 맞지 않습니다' });
      }
      throttle.clear(`ip:${ip}`);
      throttle.clear(`user:${name}`);
      const token = sessions.create(name);
      audit(req, name, 'login', 'ok');
      return json(
        res,
        200,
        { user: name },
        {
          'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`,
        },
      );
    },
    'POST /api/logout': (req, res) => {
      const token = cookies(req)[COOKIE];
      const s = sessions.get(token);
      sessions.destroy(token);
      if (s) audit(req, s.user, 'logout', 'ok');
      json(
        res,
        200,
        { ok: true },
        { 'set-cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` },
      );
    },
    'GET /api/admin/policy': (req, res) => {
      const folder = join(root, 'policy');
      const info = policyInfo(root);
      let policy = null;
      if (info.present && info.valid) {
        policy = decodePayload(
          readSigned(readFileSync(join(folder, 'policy.json'), 'utf8')),
        ).policy;
      }
      const signingFile = join(folder, 'policy-signing.json');
      const signing = existsSync(signingFile)
        ? JSON.parse(readFileSync(signingFile, 'utf8').replace(BOM, ''))
        : null;
      json(res, 200, {
        policy,
        version: info.version ?? 0,
        nextVersion: Math.max(info.version ?? 0, signing?.minPolicyVersion ?? 0) + 1,
        expiresAt: info.expiresAt ?? null,
        signing,
        remoteUrl: publicUrl ? `${publicUrl}/policy/policy.json` : null,
        checker: Boolean(bb),
        skillsSha256: skillsZipSha256(root),
      });
    },
    'GET /api/admin/templates': (req, res) => json(res, 200, templates()),
    // Company skills (ADR 0029): policy/skills.zip, rewritten as a whole on each change.
    'GET /api/admin/skills': (req, res) => {
      try {
        // Whether the served policy already names this skills.zip (else PCs keep the old one).
        const info = policyInfo(root);
        let named = null;
        if (info.present && info.valid) {
          named =
            decodePayload(readSigned(readFileSync(join(root, 'policy', 'policy.json'), 'utf8')))
              .policy?.skills?.zipSha256 ?? null;
        }
        json(res, 200, {
          skills: skillsOf(readSkills(root)),
          inPolicy: named === skillsZipSha256(root),
        });
      } catch (error) {
        json(res, 200, { skills: [], error: error.message });
      }
    },
    'POST /api/admin/skills/save': (req, res, body, s) => {
      const name = String(body.name ?? '');
      const description = String(body.description ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      const text = String(body.body ?? '');
      const md = `---\nname: ${name}\ndescription: ${description}\n---\n\n${text.trim()}\n`;
      try {
        const kept = readSkills(root).filter((e) => e.path !== `${name}/SKILL.md`);
        writeSkills(root, [...kept, { path: `${name}/SKILL.md`, data: Buffer.from(md, 'utf8') }]);
        audit(req, s.user, 'skill-save', name);
        json(res, 200, { ok: true, skills: skillsOf(readSkills(root)) });
      } catch (error) {
        audit(req, s.user, 'skill-save', 'refused');
        json(res, 400, { error: error.message });
      }
    },
    'POST /api/admin/skills/delete': (req, res, body, s) => {
      const name = String(body.name ?? '');
      try {
        const rest = readSkills(root).filter((e) => e.path.split('/')[0] !== name);
        writeSkills(root, rest);
        audit(req, s.user, 'skill-delete', name);
        json(res, 200, { ok: true, skills: skillsOf(rest) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
    },
    'GET /api/admin/audit': (req, res) => {
      const lines = existsSync(auditFile)
        ? readFileSync(auditFile, 'utf8').trim().split('\n').slice(-100).reverse()
        : [];
      json(res, 200, { lines });
    },
    // Blackbear's own system prompt, read-only next to the company's (ADR 0030).
    'GET /api/admin/prompt': (req, res) => {
      if (promptCache === undefined) promptCache = builtinPrompt(bb);
      json(res, 200, { builtin: promptCache });
    },
    'POST /api/admin/policy/check': (req, res, body) =>
      json(res, 200, runCheck(bb, 'policy', body.policy)),
    'POST /api/admin/config/check': (req, res, body) =>
      json(res, 200, runCheck(bb, 'config', body.config)),
    'POST /api/admin/policy/publish': (req, res, body, s) => {
      const folder = join(root, 'policy');
      const existing = join(folder, 'policy-signing.json');
      const work = mkdtempSync(join(tmpdir(), 'bb-console-'));
      try {
        const text = JSON.stringify(body.signed ?? null);
        const signed = readSigned(text);
        const inner = decodePayload(signed).policy;
        const check = runCheck(bb, 'policy', inner);
        if (check.ok === false) throw new Error(`정책이 유효하지 않습니다:\n${check.output}`);
        let signingPath = existing;
        if (!existsSync(existing)) {
          checkSigning(body.signing);
          signingPath = join(work, 'policy-signing.json');
          writeFileSync(signingPath, `${JSON.stringify(body.signing, null, 2)}\n`);
        } else if (!signatureMatches(signed, readFileSync(existing, 'utf8'))) {
          throw new Error(
            '정책 서버에 있는 공개 키로 서명이 확인되지 않습니다. 이미 배포된 키로 서명하세요(키를 바꾸려면 서버에서 publish-policy).',
          );
        }
        writeFileSync(join(work, 'policy.json'), `${text}\n`);
        const lines = publish({ source: join(work, 'policy.json'), folder, signing: signingPath });
        audit(req, s.user, 'publish', `version=${signed.version} kid=${signed.kid}`);
        statsCache = { at: 0, value: null };
        // Server paths are shown relative to the served folder.
        const shown = lines.map((l) => l.split(root).join('BB_ROOT'));
        json(res, 200, { ok: true, lines: shown, check: check.ok === null ? check.output : null });
      } catch (error) {
        audit(req, s.user, 'publish', 'refused');
        json(res, 400, { error: error.message });
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  };

  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://console');
      const path = url.pathname;
      // OTLP from the PCs: JSON only, no cookies or console headers (ADR 0036).
      if (OTLP_PATHS.includes(path)) {
        if (!otlp) return json(res, 404, { error: '이 콘솔은 텔레메트리를 받지 않습니다' });
        if (req.method !== 'POST') return json(res, 405, { error: 'POST만 됩니다' });
        if (!(req.headers['content-type'] ?? '').includes('application/json')) {
          return json(res, 415, { error: 'OTLP/HTTP JSON만 받습니다(protobuf 아님)' });
        }
        if (!tokenMatches(req.headers.authorization, otlpToken)) {
          return json(res, 401, { error: '토큰이 맞지 않습니다' });
        }
        const body = await readOtlpBody(req);
        otlp.ingest(path.slice(4), body);
        return json(res, 200, {});
      }
      if (req.method === 'GET' && PAGES[path]) {
        if (path === '/admin' && !session(req)) {
          return send(res, 303, '', 'text/plain; charset=utf-8', { location: 'login' });
        }
        return send(res, 200, readFileSync(join(PUBLIC, PAGES[path])), TYPES.html);
      }
      const asset = /^\/([a-z-]+\.(css|js))$/.exec(path);
      if (req.method === 'GET' && asset && existsSync(join(PUBLIC, asset[1]))) {
        return send(res, 200, readFileSync(join(PUBLIC, asset[1])), TYPES[asset[2]]);
      }
      const route = routes[`${req.method} ${path}`];
      if (!route) return json(res, 404, { error: '없는 주소입니다' });
      let s = null;
      if (path.startsWith('/api/admin/')) {
        s = session(req);
        if (!s) return json(res, 401, { error: '로그인하세요' });
      }
      let body = {};
      if (req.method === 'POST') {
        const type = req.headers['content-type'] ?? '';
        if (
          !type.includes('application/json') ||
          req.headers['x-bb-console'] !== '1' ||
          !sameOrigin(req)
        ) {
          return json(res, 403, { error: '허용되지 않은 요청입니다' });
        }
        body = await readBody(req);
      }
      return await route(req, res, body, s);
    } catch (error) {
      return json(res, error.status ?? 500, { error: error.status ? error.message : '서버 오류' });
    }
  };
}

// ---------- command line ----------

export function parseArgs(argv) {
  const o = { logs: [], port: 8090, host: '0.0.0.0' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} 에 값이 없습니다`);
      return v;
    };
    switch (a) {
      case '--root':
        o.root = value();
        break;
      case '--data':
        o.data = value();
        break;
      case '--public-url':
        o.publicUrl = value();
        break;
      case '--port':
        o.port = Number(value());
        break;
      case '--host':
        o.host = value();
        break;
      case '--log':
        o.logs.push(value());
        break;
      case '--cert':
        o.cert = value();
        break;
      case '--key':
        o.key = value();
        break;
      case '--pfx':
        o.pfx = value();
        break;
      case '--passphrase-env':
        o.passphraseEnv = value();
        break;
      case '--passphrase-file':
        o.passphraseFile = value();
        break;
      case '--blackbear':
        o.blackbear = value();
        break;
      case '--allow-http-login':
        o.allowHttpLogin = true;
        break;
      case '--no-otlp':
        o.otlp = false;
        break;
      case '--otlp-token-env':
        o.otlpTokenEnv = value();
        break;
      case '--otlp-days':
        o.otlpDays = Number(value());
        if (!Number.isInteger(o.otlpDays) || o.otlpDays < 1 || o.otlpDays > 3650) {
          throw new Error('--otlp-days 는 1~3650 사이의 정수입니다');
        }
        break;
      default:
        throw new Error(`알 수 없는 인자: ${a}`);
    }
  }
  if (!o.root || !o.data) {
    throw new Error(
      '사용법: node console.mjs --root <내주는 폴더> --data <콘솔 폴더> --public-url <주소> [--port 8090] [--log 접속 기록]...',
    );
  }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535)
    throw new Error('--port 가 올바르지 않습니다');
  if (o.pfx && (o.cert || o.key)) throw new Error('--pfx 와 --cert/--key 는 함께 쓸 수 없습니다');
  if (Boolean(o.cert) !== Boolean(o.key)) throw new Error('--cert 와 --key 는 함께 줍니다');
  const rel = relative(resolve(o.root), resolve(o.data));
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
    throw new Error('--data 폴더는 내주는 폴더(--root) 밖에 두세요(계정 파일이 공개되지 않게)');
  }
  return o;
}

export function start(o) {
  const secure = Boolean(o.pfx || o.cert);
  const handle = createConsole({ ...o, secure });
  let server;
  if (secure) {
    // The automatic certificate's password lives in a file next to it (console data folder).
    const passphrase = o.passphraseFile
      ? readFileSync(o.passphraseFile, 'utf8').trim()
      : o.passphraseEnv
        ? process.env[o.passphraseEnv]
        : undefined;
    const tls = o.pfx
      ? { pfx: readFileSync(o.pfx), ...(passphrase ? { passphrase } : {}) }
      : { cert: readFileSync(o.cert), key: readFileSync(o.key) };
    server = createHttpsServer({ ...tls, minVersion: 'TLSv1.2' }, handle);
  } else {
    server = createHttpServer(handle);
  }
  return new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => resolveStart(server));
  });
}

/** Asks for a password without showing it (or reads a line when not a terminal). */
function askHidden(question) {
  return new Promise((resolveAsk, reject) => {
    const stdin = process.stdin;
    stdin.setEncoding('utf8');
    if (!stdin.isTTY) {
      let text = '';
      const onData = (d) => {
        text += d;
        const i = text.indexOf('\n');
        if (i >= 0) {
          stdin.off('data', onData);
          stdin.pause();
          resolveAsk(text.slice(0, i).replace(/\r$/, ''));
        }
      };
      stdin.on('data', onData);
      stdin.once('end', () => resolveAsk(text.trim()));
      return;
    }
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    let value = '';
    const ENTER = [String.fromCharCode(13), String.fromCharCode(10)];
    const CTRL_C = String.fromCharCode(3);
    const BACK = [String.fromCharCode(127), String.fromCharCode(8)];
    const done = (error) => {
      stdin.off('data', onKey);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolveAsk(value);
    };
    const onKey = (chunk) => {
      for (const ch of chunk) {
        if (ENTER.includes(ch)) return done();
        if (ch === CTRL_C) return done(new Error('취소했습니다'));
        if (BACK.includes(ch)) value = [...value].slice(0, -1).join('');
        else value += ch;
      }
    };
    stdin.on('data', onKey);
  });
}

async function userCommand(argv) {
  const [action, name] = argv;
  const at = argv.indexOf('--data');
  const data = at >= 0 ? argv[at + 1] : undefined;
  if (!data)
    throw new Error('사용법: node console.mjs user add|remove|list [<이름>] --data <콘솔 폴더>');
  const file = join(resolve(data), 'users.json');
  if (action === 'list') {
    const users = readUsers(file).users;
    process.stdout.write(
      users.length === 0
        ? '계정이 없습니다.\n'
        : `${users.map((u) => `${u.name}  (만든 날 ${u.createdAt?.slice(0, 10) ?? '-'}${u.changedAt ? `, 암호 바꾼 날 ${u.changedAt.slice(0, 10)}` : ''})`).join('\n')}\n`,
    );
    return;
  }
  if (!name || name.startsWith('--')) throw new Error('계정 이름이 필요합니다');
  if (action === 'remove') {
    removeUser(file, name);
    process.stdout.write(`계정을 지웠습니다: ${name}\n`);
    return;
  }
  if (action !== 'add') throw new Error(`알 수 없는 user 명령: ${action} (add, remove, list)`);
  let password = process.env.BB_CONSOLE_PASSWORD;
  if (password === undefined && !process.stdin.isTTY) {
    // Piped in: the first line, and the second must match when there is one.
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    const [first = '', second] = Buffer.concat(chunks).toString('utf8').split(/\r?\n/);
    if (second !== undefined && second !== '' && second !== first)
      throw new Error('두 암호가 다릅니다');
    password = first;
  }
  if (password === undefined) {
    password = await askHidden('암호(12자 이상): ');
    const again = await askHidden('암호 다시: ');
    if (password !== again) throw new Error('두 암호가 다릅니다');
  }
  const result = await setUser(file, name, password);
  process.stdout.write(
    `${result === 'added' ? '계정을 만들었습니다' : '암호를 바꿨습니다'}: ${name} (${file})\n`,
  );
}

async function main(argv) {
  if (argv[0] === 'user') return userCommand(argv.slice(1));
  const o = parseArgs(argv);
  const server = await start(o);
  const scheme = o.pfx || o.cert ? 'https' : 'http';
  const users = readUsers(join(resolve(o.data), 'users.json')).users.length;
  process.stdout.write(
    [
      `흑곰 운영 콘솔: ${scheme}://${o.host === '0.0.0.0' ? 'localhost' : o.host}:${o.port}/`,
      `내주는 폴더: ${resolve(o.root)} · 콘솔 폴더: ${resolve(o.data)}`,
      users === 0
        ? '관리자 계정이 없습니다. 만들려면: add-console-user <이름> (Linux ./add-console-user.sh)'
        : `관리자 계정 ${users}개`,
      scheme === 'http'
        ? o.allowHttpLogin
          ? '주의: http인데 다른 PC의 관리자 로그인도 허용했습니다(BB_CONSOLE_ALLOW_HTTP). 암호가 암호화되지 않고 네트워크를 지나갑니다.'
          : '주의: http입니다. 관리자 로그인은 이 PC에서만 됩니다. 다른 PC에서 쓰려면 BB_CONSOLE_AUTO_CERT(자동 인증서)나 인증서를 설정하세요.'
        : '',
      '',
    ]
      .filter((l, i, a) => l !== '' || i === a.length - 1)
      .join('\n'),
  );
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
