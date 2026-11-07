// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Network bridge for isolated commands (ADR 0006 B), run with the python3 of
 * the WSL distribution or Linux host (Python standard library only).
 *
 * The isolation has no network of its own (bwrap --unshare-net). Inside it,
 * "inside" listens on 127.0.0.1:3128 (HTTP proxy) and on each allowed host
 * port, and passes every connection through a Unix socket bound into the
 * isolation. Outside it, "outside" reads a one-line header ("PROXY" or
 * "PORT <n>"), checks the allowlist and only then connects:
 *   - PROXY: an HTTP proxy request; CONNECT host:port or an absolute http:// URL,
 *     allowed only for listed host/port pairs;
 *   - PORT n: 127.0.0.1:n of the machine, allowed only for listed ports.
 * Refusals answer 403 (proxy) or close the connection.
 *
 * Unlisted hosts (ADR 0021 §3): when the config names an "askDir", a host
 * outside the allowlist is not refused at once. The bridge writes
 * "q-<n>.json" ({host, port, nonce}) there and waits for "a-<n>" holding
 * "<nonce> allow" or "<nonce> deny", written by Blackbear after asking the
 * person. The folder is outside the isolation and the nonce is known only to
 * Blackbear and the bridge, so the command cannot answer for itself. Each
 * host:port is asked once per command; anything odd counts as "deny".
 */
export const BRIDGE_PY = String.raw`
import json, os, re, socket, sys, threading, time

HOST_RE = re.compile(r'^[A-Za-z0-9.:-]{1,253}$')
ASK_WAIT_SECONDS = 900

class Asker:
    def __init__(self, cfg):
        self.dir = cfg.get('askDir')
        self.nonce = cfg.get('nonce') or ''
        self.lock = threading.Lock()
        self.cache = {}
        self.seq = 0

    def allowed(self, host, port):
        if not self.dir or not self.nonce or not HOST_RE.match(host):
            return False
        key = '%s:%d' % (host, port)
        with self.lock:
            if key in self.cache:
                return self.cache[key]
            self.seq += 1
            question = os.path.join(self.dir, 'q-%d.json' % self.seq)
            answer = os.path.join(self.dir, 'a-%d' % self.seq)
            ok = False
            try:
                with open(question + '.tmp', 'w') as f:
                    json.dump({'host': host, 'port': port, 'nonce': self.nonce}, f)
                os.rename(question + '.tmp', question)
                deadline = time.time() + ASK_WAIT_SECONDS
                while time.time() < deadline:
                    if os.path.exists(answer):
                        with open(answer) as f:
                            ok = f.read().strip() == self.nonce + ' allow'
                        break
                    time.sleep(0.1)
            except OSError:
                ok = False
            self.cache[key] = ok
            return ok

def permitted(rules, asker, host, port):
    host = host.lower().rstrip('.')
    return host_allowed(rules, host, port) or asker.allowed(host, port)

def splice(a, b):
    def pump(src, dst):
        try:
            while True:
                data = src.recv(65536)
                if not data:
                    break
                dst.sendall(data)
        except OSError:
            pass
        finally:
            for s in (src, dst):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
    t = threading.Thread(target=pump, args=(b, a), daemon=True)
    t.start()
    pump(a, b)
    t.join()
    a.close()
    b.close()

def read_line(conn):
    data = b''
    while not data.endswith(b'\n') and len(data) < 8192:
        chunk = conn.recv(1)
        if not chunk:
            break
        data += chunk
    return data

def host_allowed(rules, host, port):
    host = host.lower().rstrip('.')
    for rule in rules:
        h = rule['host'].lower()
        if (host == h or host.endswith('.' + h)) and port in rule['ports']:
            return True
    return False

def handle_proxy(conn, rules, asker):
    first = read_line(conn)
    head = b''
    while True:
        line = read_line(conn)
        head += line
        if line in (b'\r\n', b'\n', b''):
            break
    parts = first.decode('latin-1').split()
    if len(parts) < 3:
        conn.close()
        return
    method, target = parts[0], parts[1]
    if method.upper() == 'CONNECT':
        host, _, port = target.rpartition(':')
        port = int(port or 443)
        host = host.strip('[]')
        if not permitted(rules, asker, host, port):
            conn.sendall(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
            conn.close()
            return
        try:
            upstream = socket.create_connection((host, port), timeout=15)
        except OSError:
            conn.sendall(b'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
            conn.close()
            return
        conn.sendall(b'HTTP/1.1 200 Connection Established\r\n\r\n')
        splice(conn, upstream)
        return
    if not target.startswith('http://'):
        conn.sendall(b'HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n')
        conn.close()
        return
    rest = target[len('http://'):]
    authority, slash, path = rest.partition('/')
    host, _, port = authority.rpartition(':') if ':' in authority else (authority, '', '80')
    port = int(port or 80)
    if not permitted(rules, asker, host, port):
        conn.sendall(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
        conn.close()
        return
    try:
        upstream = socket.create_connection((host, port), timeout=15)
    except OSError:
        conn.sendall(b'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
        conn.close()
        return
    upstream.sendall(('%s /%s %s\r\n' % (method, path, parts[2])).encode('latin-1') + head)
    splice(conn, upstream)

def handle_outside(conn, rules, ports, asker):
    try:
        kind = read_line(conn).decode('ascii', 'replace').split()
        if kind and kind[0] == 'PROXY':
            handle_proxy(conn, rules, asker)
        elif len(kind) == 2 and kind[0] == 'PORT' and int(kind[1]) in ports:
            splice(conn, socket.create_connection(('127.0.0.1', int(kind[1])), timeout=15))
        else:
            conn.close()
    except (OSError, ValueError):
        conn.close()

def outside(path, config):
    cfg = json.loads(config)
    rules, ports = cfg['allow'], set(cfg['hostPorts'])
    asker = Asker(cfg)
    if os.path.exists(path):
        os.unlink(path)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(path)
    os.chmod(path, 0o666)
    server.listen(64)
    while True:
        conn, _ = server.accept()
        threading.Thread(target=handle_outside, args=(conn, rules, ports, asker), daemon=True).start()

def inside(path, ports):
    def serve(port, header):
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind(('127.0.0.1', port))
        server.listen(64)
        while True:
            conn, _ = server.accept()
            def forward(c=conn):
                try:
                    u = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    u.connect(path)
                    u.sendall(header)
                    splice(c, u)
                except OSError:
                    c.close()
            threading.Thread(target=forward, daemon=True).start()
    threads = [threading.Thread(target=serve, args=(3128, b'PROXY\n'), daemon=True)]
    for p in ports:
        threads.append(threading.Thread(target=serve, args=(p, ('PORT %d\n' % p).encode()), daemon=True))
    for t in threads:
        t.start()
    for t in threads:
        t.join()

if __name__ == '__main__':
    if sys.argv[1] == 'outside':
        outside(sys.argv[2], sys.argv[3])
    else:
        inside(sys.argv[2], [int(p) for p in sys.argv[3:]])
`;
