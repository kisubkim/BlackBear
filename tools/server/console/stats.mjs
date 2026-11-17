// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Usage numbers for the console from the web server's access log: the kit's
 * own server (serve.mjs / serve.py), nginx ("combined") and IIS (W3C). Only
 * counts leave this module, never client addresses.
 */

import { Buffer } from 'node:buffer';
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MONTHS = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

// 2026-11-17T01:02:03.456Z 10.0.0.7 GET /blackbear/mirror/latest.txt 200 6
const KIT = /^(\d{4}-\d{2}-\d{2}T\S+Z) (\S+) ([A-Z]+) (\S+) (\d{3}) (\d+)$/;
// 10.0.0.7 - - [17/Nov/2026:10:02:03 +0900] "GET /blackbear/mirror/x HTTP/1.1" 200 123 "-" "curl"
const COMBINED =
  /^(\S+) \S+ \S+ \[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})\] "([A-Z]+) (\S+)[^"]*" (\d{3}) (\d+|-)/;

/** One log line as { time, ip, method, path, status }, or null. `state` carries IIS #Fields. */
export function parseLine(line, state = {}) {
  const text = line.trimEnd();
  if (text === '') return null;
  if (text.startsWith('#')) {
    if (text.startsWith('#Fields:')) state.fields = text.slice(8).trim().split(/\s+/);
    return null;
  }
  let m = KIT.exec(text);
  if (m) {
    return { time: new Date(m[1]), ip: m[2], method: m[3], path: m[4], status: Number(m[5]) };
  }
  m = COMBINED.exec(text);
  if (m) {
    const [, ip, d, mon, y, hh, mm, ss, zone, method, path, status] = m;
    const sign = zone[0] === '-' ? -1 : 1;
    const offset = sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));
    const utc = Date.UTC(
      Number(y),
      MONTHS[mon] ?? 0,
      Number(d),
      Number(hh),
      Number(mm),
      Number(ss),
    );
    return {
      time: new Date(utc - offset * 60_000),
      ip,
      method,
      path: path.split('?')[0],
      status: Number(status),
    };
  }
  if (state.fields) {
    const values = text.split(' ');
    const get = (name) => values[state.fields.indexOf(name)];
    const date = get('date');
    const time = get('time');
    const method = get('cs-method');
    const path = get('cs-uri-stem');
    const status = get('sc-status');
    if (date && time && method && path && status) {
      return {
        time: new Date(`${date}T${time}Z`), // IIS writes UTC
        ip: get('c-ip') ?? '-',
        method,
        path,
        status: Number(status),
      };
    }
  }
  return null;
}

/** The last `maxBytes` of a file as lines (the first, cut line is dropped). */
export function readTail(file, maxBytes = 20 * 1024 * 1024) {
  if (!existsSync(file)) return [];
  const size = statSync(file).size;
  const start = Math.max(0, size - maxBytes);
  const buffer = Buffer.alloc(size - start);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    closeSync(fd);
  }
  const lines = buffer.toString('utf8').split('\n');
  if (start > 0) lines.shift();
  return lines;
}

const INSTALLERS = /^Blackbear-(?:vscode-)?\d+\.\d+\.\d+.*\.(zip|tar\.gz|msi|vsix)$/;
const day = (d) => d.toISOString().slice(0, 10);

/** What a request was, from its path: an installer download, a one-line install, a policy fetch... */
export function classify(path) {
  const parts = path.split('/');
  const name = decodeURIComponent(parts.at(-1) ?? '');
  const folder = parts.at(-2) ?? '';
  if (folder === 'mirror') {
    if (INSTALLERS.test(name)) return { kind: 'download', name };
    if (name === 'get.ps1' || name === 'get.sh') return { kind: 'install', name };
    if (name === 'latest.txt' || name === 'release.json') return { kind: 'update', name };
  }
  if (folder === 'policy' && name === 'policy.json') return { kind: 'policy', name };
  return null;
}

/** Counts over the last `days` days (and distinct clients of the policy server). */
export function computeStats(entries, { now = new Date(), days = 14 } = {}) {
  const since = now.getTime() - days * 86_400_000;
  const daily = new Map();
  for (let i = days - 1; i >= 0; i--) {
    daily.set(day(new Date(now.getTime() - i * 86_400_000)), {
      downloads: 0,
      installs: 0,
      policy: 0,
    });
  }
  const downloads = {};
  const installs = { 'get.ps1': 0, 'get.sh': 0 };
  let updateChecks = 0;
  let policyFetches = 0;
  const pcs1 = new Set();
  const pcs7 = new Set();
  let first = null;
  for (const e of entries) {
    if (!e || Number.isNaN(e.time.getTime())) continue;
    if (first === null || e.time < first) first = e.time;
    const t = e.time.getTime();
    if (t < since || t > now.getTime() + 60_000) continue;
    if (e.method !== 'GET') continue;
    const what = classify(e.path);
    if (!what) continue;
    const ok = e.status === 200 || e.status === 206 || e.status === 304;
    if (!ok) continue;
    const bucket = daily.get(day(e.time));
    if (what.kind === 'download' && e.status !== 304) {
      downloads[what.name] = (downloads[what.name] ?? 0) + 1;
      if (bucket) bucket.downloads++;
    } else if (what.kind === 'install') {
      installs[what.name]++;
      if (bucket) bucket.installs++;
    } else if (what.kind === 'update') {
      updateChecks++;
    } else if (what.kind === 'policy') {
      policyFetches++;
      if (bucket) bucket.policy++;
      if (t > now.getTime() - 86_400_000) pcs1.add(e.ip);
      if (t > now.getTime() - 7 * 86_400_000) pcs7.add(e.ip);
    }
  }
  return {
    days,
    since: new Date(since).toISOString(),
    firstRecord: first ? first.toISOString() : null,
    downloads,
    installs,
    updateChecks,
    policy: { fetches: policyFetches, clients24h: pcs1.size, clients7d: pcs7.size },
    daily: [...daily.entries()].map(([date, v]) => ({ date, ...v })),
  };
}

/**
 * Log files from what was configured: a file as is, a folder as its newest
 * *.log files (IIS and rotated nginx logs: one file per day).
 */
export function logFiles(paths, newest = 31) {
  const out = [];
  for (const p of paths) {
    if (existsSync(p) && statSync(p).isDirectory()) {
      const files = readdirSync(p)
        .filter((f) => /\.log$/i.test(f))
        .map((f) => join(p, f))
        .filter((f) => statSync(f).isFile())
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
        .slice(0, newest);
      out.push(...files);
    } else {
      out.push(p);
    }
  }
  return out;
}

/** Reads and counts the given log files or folders; `null` stats when none is configured. */
export function statsFromLogs(paths, options = {}) {
  if (!paths || paths.length === 0) return null;
  const files = logFiles(paths);
  const entries = [];
  const missing = [];
  for (const file of files) {
    if (!existsSync(file)) {
      missing.push(file);
      continue;
    }
    const state = {};
    for (const line of readTail(file)) {
      const e = parseLine(line, state);
      if (e) entries.push(e);
    }
  }
  return { ...computeStats(entries, options), logs: files.length, missingLogs: missing.length };
}
