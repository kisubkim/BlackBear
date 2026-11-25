// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * The console's own OTLP collector (ADR 0036): Blackbear PCs send OTLP/HTTP
 * JSON to <console>/v1/traces, /v1/metrics and /v1/logs. Only small records
 * derived from the trace spans (one per request, one per tool call) and the
 * audit log names are kept, one file per day, so the totals are exact over
 * many PCs. Metrics are cumulative per Blackbear process and carry no PC id,
 * so they are accepted and dropped.
 *
 * What Blackbear sends is already allow-listed (no questions, code or paths,
 * ADR 0011); this keeps even less.
 */

import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

export const OTLP_PATHS = ['/v1/traces', '/v1/metrics', '/v1/logs'];
const MAX_BODY = 4 * 1024 * 1024;
/** A day's file stops growing here: a flood cannot fill the disk. */
const MAX_DAY_BYTES = 200 * 1024 * 1024;
const FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** The plain value of an OTLP attribute value. */
function plain(v) {
  if (!v || typeof v !== 'object') return undefined;
  if ('stringValue' in v) return String(v.stringValue);
  if ('boolValue' in v) return Boolean(v.boolValue);
  if ('intValue' in v) return Number(v.intValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  return undefined;
}

function attrs(list) {
  const out = {};
  for (const a of Array.isArray(list) ? list : []) {
    if (a && typeof a.key === 'string') out[a.key] = plain(a.value);
  }
  return out;
}

const ms = (nanos) => {
  const n = Number(BigInt(String(nanos ?? '0')) / 1_000_000n);
  return Number.isFinite(n) ? n : 0;
};
const text = (v, max = 80) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Records worth keeping from one OTLP request; anything else in it is dropped. */
export function deriveRecords(kind, body) {
  const out = [];
  if (kind === 'traces') {
    for (const rs of body?.resourceSpans ?? []) {
      const resource = attrs(rs?.resource?.attributes);
      if (resource['service.name'] !== 'blackbear') continue;
      const v = text(resource['service.version'], 20);
      for (const ss of rs?.scopeSpans ?? []) {
        for (const s of ss?.spans ?? []) {
          const a = attrs(s?.attributes);
          const end = ms(s?.endTimeUnixNano);
          const dur = Math.max(0, end - ms(s?.startTimeUnixNano));
          if (s?.name === 'bb.turn') {
            out.push({
              k: 'turn',
              t: end,
              v,
              model: text(a['bb.model']),
              mode: text(a['bb.mode'], 20),
              status: text(a['bb.status'], 20),
              ms: dur,
              it: num(a['bb.iterations']),
              tin: num(a['bb.tokens.prompt']),
              tout: num(a['bb.tokens.completion']),
              err: text(a['bb.error.code'], 40),
            });
          } else if (s?.name === 'bb.tool') {
            out.push({
              k: 'tool',
              t: end,
              v,
              name: text(a['bb.tool.name']),
              ok: a['bb.tool.ok'] === true,
              denied: a['bb.status'] === 'denied' ? text(a['bb.reason'], 40) : undefined,
              ms: dur,
            });
          }
        }
      }
    }
  } else if (kind === 'logs') {
    for (const rl of body?.resourceLogs ?? []) {
      if (attrs(rl?.resource?.attributes)['service.name'] !== 'blackbear') continue;
      for (const sl of rl?.scopeLogs ?? []) {
        if (sl?.scope?.name !== 'blackbear.audit') continue;
        for (const r of sl?.logRecords ?? []) {
          const event = plain(r?.body);
          if (typeof event !== 'string' || !event.startsWith('security.')) continue;
          out.push({ k: 'audit', t: ms(r?.timeUnixNano), event: event.slice(0, 60) });
        }
      }
    }
  }
  return out;
}

const dayOf = (t) => {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Reads a request body as JSON, up to 4MB. */
export function readOtlpBody(req) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('not JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/** Constant-time check of "Bearer <token>". */
export function tokenMatches(header, token) {
  if (!token) return true;
  const want = Buffer.from(`Bearer ${token}`);
  const got = Buffer.from(String(header ?? ''));
  return got.length === want.length && timingSafeEqual(got, want);
}

export class OtlpStore {
  /** `dir`: the console's telemetry folder; `retentionDays`: older day files are removed. */
  constructor(dir, { retentionDays = 90, now = () => Date.now() } = {}) {
    this.dir = dir;
    this.retentionDays = retentionDays;
    this.now = now;
    this.lastPrune = 0;
  }

  /** Keeps the records of one request; returns how many. */
  ingest(kind, body) {
    const records = deriveRecords(kind, body);
    if (records.length === 0) return 0;
    mkdirSync(this.dir, { recursive: true });
    const byDay = new Map();
    for (const r of records) {
      // Late deliveries keep their day (up to a week); a PC clock far off is filed as now,
      // so it cannot open files for other years.
      const now = this.now();
      const t = r.t > now + 86_400_000 || r.t < now - 7 * 86_400_000 ? now : r.t;
      const day = dayOf(t);
      const line = `${JSON.stringify({ ...r, t })}\n`;
      byDay.set(day, (byDay.get(day) ?? '') + line);
    }
    let kept = 0;
    for (const [day, lines] of byDay) {
      const file = join(this.dir, `${day}.jsonl`);
      const size = existsSync(file) ? statSync(file).size : 0;
      if (size + lines.length > MAX_DAY_BYTES) continue;
      appendFileSync(file, lines);
      kept += lines.split('\n').length - 1;
    }
    this.prune();
    return kept;
  }

  prune() {
    const now = this.now();
    if (now - this.lastPrune < 3_600_000) return;
    this.lastPrune = now;
    const oldest = dayOf(now - this.retentionDays * 86_400_000);
    for (const name of existsSync(this.dir) ? readdirSync(this.dir) : []) {
      const m = FILE.exec(name);
      if (m && m[1] < oldest) rmSync(join(this.dir, name), { force: true });
    }
  }

  /** Totals of the last `days` days (today included). */
  summary(days = 7) {
    const now = this.now();
    const wanted = [];
    for (let i = days - 1; i >= 0; i--) wanted.push(dayOf(now - i * 86_400_000));
    const perDay = new Map(
      wanted.map((d) => [d, { day: d, turns: 0, errors: 0, tin: 0, tout: 0 }]),
    );
    const models = new Map();
    const modes = new Map();
    const statuses = new Map();
    const tools = new Map();
    const errors = new Map();
    const versions = new Map();
    const audits = new Map();
    const durations = [];
    const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
    for (const day of wanted) {
      const file = join(this.dir, `${day}.jsonl`);
      if (!existsSync(file)) continue;
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (line === '') continue;
        let r;
        try {
          r = JSON.parse(line);
        } catch {
          continue;
        }
        if (r.k === 'turn') {
          const d = perDay.get(day);
          d.turns += 1;
          d.tin += r.tin ?? 0;
          d.tout += r.tout ?? 0;
          if (r.status !== 'completed' && r.status !== 'cancelled') d.errors += 1;
          const m = models.get(r.model ?? '?') ?? {
            model: r.model ?? '?',
            turns: 0,
            tin: 0,
            tout: 0,
            ms: 0,
          };
          m.turns += 1;
          m.tin += r.tin ?? 0;
          m.tout += r.tout ?? 0;
          m.ms += r.ms ?? 0;
          models.set(m.model, m);
          bump(modes, r.mode ?? '?');
          bump(statuses, r.status ?? '?');
          if (r.err) bump(errors, r.err);
          if (r.v) bump(versions, r.v);
          durations.push(r.ms ?? 0);
        } else if (r.k === 'tool') {
          const t = tools.get(r.name ?? '?') ?? {
            name: r.name ?? '?',
            calls: 0,
            failed: 0,
            denied: 0,
            ms: 0,
          };
          t.calls += 1;
          if (r.denied) t.denied += 1;
          else if (!r.ok) t.failed += 1;
          t.ms += r.ms ?? 0;
          tools.set(t.name, t);
        } else if (r.k === 'audit') {
          bump(audits, r.event);
        }
      }
    }
    durations.sort((a, b) => a - b);
    const pick = (q) =>
      durations.length
        ? durations[Math.min(durations.length - 1, Math.floor(q * durations.length))]
        : null;
    const sorted = (map, key = 'n') =>
      [...map].map(([k, n]) => ({ [key]: k, n })).sort((a, b) => b.n - a.n);
    const turns = durations.length;
    return {
      days,
      from: wanted[0],
      to: wanted.at(-1),
      totals: {
        turns,
        errors: [...perDay.values()].reduce((s, d) => s + d.errors, 0),
        tin: [...perDay.values()].reduce((s, d) => s + d.tin, 0),
        tout: [...perDay.values()].reduce((s, d) => s + d.tout, 0),
        medianMs: pick(0.5),
        p95Ms: pick(0.95),
      },
      perDay: [...perDay.values()],
      models: [...models.values()]
        .map((m) => ({ ...m, avgMs: m.turns ? Math.round(m.ms / m.turns) : 0 }))
        .sort((a, b) => b.turns - a.turns),
      modes: sorted(modes, 'mode'),
      statuses: sorted(statuses, 'status'),
      errorCodes: sorted(errors, 'code').slice(0, 10),
      tools: [...tools.values()]
        .map((t) => ({ ...t, avgMs: t.calls ? Math.round(t.ms / t.calls) : 0 }))
        .sort((a, b) => b.calls - a.calls)
        .slice(0, 20),
      versions: sorted(versions, 'version'),
      audit: sorted(audits, 'event').slice(0, 15),
    };
  }
}
