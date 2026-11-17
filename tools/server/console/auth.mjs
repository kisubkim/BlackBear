// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Accounts and sessions of the admin console (console.mjs).
 *
 * - Accounts live in a JSON file outside the served folder, with scrypt
 *   password hashes only. Files are written with owner-only permissions where
 *   the system has them.
 * - Sessions are random tokens kept in memory (a restart logs everyone out),
 *   stored by their SHA-256 so a memory dump of the map is not a login.
 * - Failed logins are counted per client address and per account name; too
 *   many in a short time block further tries for a while.
 */

import { Buffer } from 'node:buffer';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

export const USER_NAME = /^[A-Za-z0-9._-]{1,32}$/;
export const MIN_PASSWORD = 12;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 32;

/** "scrypt$N$r$p$salt$hash" (base64url parts). */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEY_LENGTH, SCRYPT);
  return [
    'scrypt',
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString('base64url'),
    hash.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Used when the account does not exist, so the answer takes as long either way. */
let dummyHash = null;
async function dummy() {
  dummyHash ??= await hashPassword(randomBytes(16).toString('hex'));
  return dummyHash;
}

export function readUsers(file) {
  if (!existsSync(file)) return { users: [] };
  const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  return { users: Array.isArray(data.users) ? data.users : [] };
}

function writeUsers(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.new`, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

/** Adds an account or changes its password. */
export async function setUser(file, name, password, now = new Date()) {
  if (!USER_NAME.test(name)) throw new Error('계정 이름은 영문·숫자·. _ - 32자 이내입니다');
  if (typeof password !== 'string' || [...password].length < MIN_PASSWORD) {
    throw new Error(`암호는 ${MIN_PASSWORD}자 이상이어야 합니다`);
  }
  const data = readUsers(file);
  const hash = await hashPassword(password);
  const existing = data.users.find((u) => u.name === name);
  if (existing) {
    existing.hash = hash;
    existing.changedAt = now.toISOString();
  } else {
    data.users.push({ name, hash, createdAt: now.toISOString() });
  }
  writeUsers(file, data);
  return existing ? 'changed' : 'added';
}

export function removeUser(file, name) {
  const data = readUsers(file);
  const left = data.users.filter((u) => u.name !== name);
  if (left.length === data.users.length) throw new Error(`계정이 없습니다: ${name}`);
  writeUsers(file, { users: left });
}

/** True when `name` / `password` match an account (constant work for unknown names). */
export async function checkLogin(file, name, password) {
  const user = readUsers(file).users.find((u) => u.name === name);
  const ok = await verifyPassword(String(password ?? ''), user?.hash ?? (await dummy()));
  return Boolean(user) && ok;
}

const sha = (text) => createHash('sha256').update(text).digest('hex');

/** In-memory sessions with an idle and an absolute limit. */
export class Sessions {
  constructor({ idleMs = 30 * 60_000, maxMs = 8 * 60 * 60_000 } = {}) {
    this.idleMs = idleMs;
    this.maxMs = maxMs;
    this.map = new Map();
  }

  create(user, now = Date.now()) {
    const token = randomBytes(32).toString('base64url');
    this.map.set(sha(token), { user, created: now, seen: now });
    return token;
  }

  /** The session for `token`, or null; using it keeps it alive. */
  get(token, now = Date.now()) {
    if (!token) return null;
    const key = sha(token);
    const s = this.map.get(key);
    if (!s) return null;
    if (now - s.seen > this.idleMs || now - s.created > this.maxMs) {
      this.map.delete(key);
      return null;
    }
    s.seen = now;
    return s;
  }

  destroy(token) {
    if (token) this.map.delete(sha(token));
  }
}

/** Failed-login counter: `limit` failures within `windowMs` block for `blockMs`. */
export class Throttle {
  constructor({ limit = 5, windowMs = 15 * 60_000, blockMs = 15 * 60_000 } = {}) {
    Object.assign(this, { limit, windowMs, blockMs });
    this.map = new Map();
  }

  blocked(key, now = Date.now()) {
    const e = this.map.get(key);
    return Boolean(e && e.until > now);
  }

  fail(key, now = Date.now()) {
    const e = this.map.get(key);
    const recent = (e?.times ?? []).filter((t) => now - t < this.windowMs);
    recent.push(now);
    const until = recent.length >= this.limit ? now + this.blockMs : 0;
    this.map.set(key, { times: recent, until });
  }

  clear(key) {
    this.map.delete(key);
  }
}
