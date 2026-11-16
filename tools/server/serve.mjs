#!/usr/bin/env node
// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Read-only static file server for the company mirror and the policy server
 * (docs/SERVER_OPERATIONS.md). Node.js built-ins only, so the Node.js that
 * ships with Blackbear (node\node.exe, node/node) can run it.
 *
 *   node serve.mjs --root <folder> [--port 8080] [--host 0.0.0.0] [--prefix /blackbear]
 *                  [--cert cert.pem --key key.pem | --pfx cert.pfx [--passphrase-env VAR]]
 *                  [--log access.log]
 *
 * What Blackbear needs from the server, and what this one does:
 *   - GET and HEAD of files only; other methods get 405.
 *   - No redirects (Blackbear does not follow them) and no folder listings.
 *   - Nothing outside --root, through "..", symbolic links or encoded paths.
 *   - Never serves hidden files (".…") or key material (*.pem, *.key, *.pfx,
 *     *.p12), so a private signing key put in the folder by mistake stays private.
 *   - Files that change in place (latest.txt, release.json, SHA256SUMS.txt,
 *     get.ps1, get.sh, policy.json) are sent with "no-cache"; versioned
 *     release files may be cached for a day.
 */

import { Buffer } from 'node:buffer';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTENT_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ps1': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.msi': 'application/x-msi',
  '.vsix': 'application/zip',
  '.html': 'text/html; charset=utf-8',
};

/** Files whose content changes under the same name: clients must check every time. */
const MUTABLE =
  /^(latest\.txt|release\.json|SHA256SUMS\.txt|get\.ps1|get\.sh|policy\.json|policy-signing\.json)$/i;
/** Never served, whatever folder they are in: key material and server configuration. */
const PRIVATE = /(\.(pem|key|pfx|p12|crt|cer|previous|new|tmp)|^web\.config)$/i;

/** Parses the command line; throws with a message for the person. */
export function parseArgs(argv) {
  const options = { port: 8080, host: '0.0.0.0', prefix: '' };
  const takes = new Set([
    'root',
    'port',
    'host',
    'prefix',
    'cert',
    'key',
    'pfx',
    'passphrase-env',
    'log',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const name = arg.replace(/^--/, '');
    if (!arg.startsWith('--') || !takes.has(name)) throw new Error(`알 수 없는 인자입니다: ${arg}`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${arg} 다음에 값이 필요합니다`);
    options[name.replace(/-(\w)/g, (_m, c) => c.toUpperCase())] = value;
  }
  if (!options.root) throw new Error('--root <폴더>가 필요합니다');
  options.port = Number(options.port);
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error('--port 는 1~65535 사이의 정수여야 합니다');
  }
  const prefix = `/${String(options.prefix).replace(/^\/+|\/+$/g, '')}`;
  options.prefix = prefix === '/' ? '' : prefix;
  if (options.pfx && (options.cert || options.key)) {
    throw new Error('--pfx 와 --cert/--key 는 함께 쓸 수 없습니다');
  }
  if (Boolean(options.cert) !== Boolean(options.key)) {
    throw new Error('--cert 와 --key 는 함께 지정해야 합니다');
  }
  return options;
}

/**
 * The file a request path names, or null (→ 404). The path must stay below
 * the root after decoding and after symbolic links are resolved.
 */
export function resolveRequest(root, prefix, urlPath) {
  const pathOnly = urlPath.split('?')[0] ?? '';
  let decoded;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  if (prefix) {
    if (!decoded.startsWith(`${prefix}/`)) return null;
    decoded = decoded.slice(prefix.length);
  }
  const parts = decoded.split('/').filter((p) => p !== '');
  if (parts.length === 0) return null;
  if (parts.some((p) => p === '..' || p === '.' || p.startsWith('.'))) return null;
  const name = parts[parts.length - 1] ?? '';
  if (PRIVATE.test(name)) return null;
  const realRoot = realpathSync(root);
  const target = resolve(realRoot, ...parts);
  if (!existsSync(target)) return null;
  const real = realpathSync(target);
  const rel = relative(realRoot, real);
  if (
    rel === '' ||
    rel.startsWith('..') ||
    isAbsolute(rel) ||
    rel.split(sep).some((p) => p.startsWith('.'))
  ) {
    return null;
  }
  const stat = statSync(real);
  return stat.isFile() ? { path: real, name, stat } : null;
}

function logLine(file, req, status, bytes) {
  const line = `${new Date().toISOString()} ${req.socket.remoteAddress ?? '-'} ${req.method} ${(req.url ?? '').split('?')[0]} ${status} ${bytes}\n`;
  process.stdout.write(line);
  if (file) appendFile(file, line).catch(() => undefined);
}

/** The request handler, separate from listening so tests can use it. */
export function handler(options) {
  const root = resolve(options.root);
  return (req, res) => {
    const send = (status, text) => {
      const body = Buffer.from(text ? `${text}\n` : '', 'utf8');
      res.writeHead(status, {
        'content-type': 'text/plain; charset=utf-8',
        'content-length': String(body.length),
        'x-content-type-options': 'nosniff',
        ...(status === 405 ? { allow: 'GET, HEAD' } : {}),
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      logLine(options.log, req, status, body.length);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'GET, HEAD만 받습니다');
    let file;
    try {
      file = resolveRequest(root, options.prefix, req.url ?? '/');
    } catch {
      file = null;
    }
    if (!file) return send(404, '없습니다');
    const etag = `"${file.stat.size.toString(16)}-${Math.floor(file.stat.mtimeMs).toString(16)}"`;
    const headers = {
      'content-type': CONTENT_TYPES[extname(file.name).toLowerCase()] ?? 'application/octet-stream',
      'last-modified': file.stat.mtime.toUTCString(),
      etag,
      'cache-control': MUTABLE.test(file.name) ? 'no-cache' : 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      logLine(options.log, req, 304, 0);
      return;
    }
    res.writeHead(200, { ...headers, 'content-length': String(file.stat.size) });
    if (req.method === 'HEAD') {
      res.end();
      logLine(options.log, req, 200, 0);
      return;
    }
    const stream = createReadStream(file.path);
    stream.on('error', () => res.destroy());
    stream.on('end', () => logLine(options.log, req, 200, file.stat.size));
    stream.pipe(res);
  };
}

/** Starts listening; resolves with the server once it accepts connections. */
export function start(options) {
  if (!existsSync(options.root) || !statSync(options.root).isDirectory()) {
    throw new Error(`--root 폴더가 없습니다: ${options.root}`);
  }
  const handle = handler(options);
  let server;
  if (options.pfx || options.cert) {
    const passphrase = options.passphraseEnv ? process.env[options.passphraseEnv] : undefined;
    const tls = options.pfx
      ? { pfx: readFileSync(options.pfx), ...(passphrase ? { passphrase } : {}) }
      : {
          cert: readFileSync(options.cert),
          key: readFileSync(options.key),
          ...(passphrase ? { passphrase } : {}),
        };
    server = createHttpsServer({ ...tls, minVersion: 'TLSv1.2' }, handle);
  } else {
    server = createHttpServer(handle);
  }
  return new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => resolveStart(server));
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const server = await start(options);
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  const scheme = options.pfx || options.cert ? 'https' : 'http';
  const lines = [
    `흑곰 운영 서버: ${scheme}://${options.host === '0.0.0.0' ? '<이 서버>' : options.host}:${port}${options.prefix}/`,
    `폴더: ${resolve(options.root)} (읽기 전용, 목록 없음, 리디렉션 없음)`,
  ];
  if (scheme === 'http') {
    lines.push('주의: http입니다. 사내 운영은 https를 쓰세요(docs/SERVER_OPERATIONS.md).');
  }
  lines.push('끝내려면 Ctrl+C');
  process.stdout.write(`${lines.join('\n')}\n`);
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
