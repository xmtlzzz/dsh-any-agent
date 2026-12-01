/**
 * 只读 dashboard：本地 HTTP + SSE，把 live 事件流渲染成调用链页面。
 *
 * 安全边界（页面能看到命令预览、路径等，所以按"本机私有页面"对待）：
 *   - 只监听 127.0.0.1；端口默认随机。
 *   - 每次启动生成一次性 token，所有请求都要带 `?t=<token>`（EventSource 不能设请求头）。
 *   - 校验 Host 头只能是 127.0.0.1:<port> / localhost:<port>，挡 DNS rebinding。
 *   - 只有 GET；不提供任何会改变状态的接口（没有控制面，见设计稿 §9）。
 *   - CSP 禁止外部资源；Referrer-Policy: no-referrer，避免 token 随 Referer 外泄。
 */

import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HTML_FILE = join(HERE, 'live-dashboard.html');
/** Recheck writer liveness even when the event files haven't changed. */
const IDLE_PUSH_MS = 5000;
const KEEPALIVE_MS = 15000;

const MAX_SSE_CLIENTS = 32;
const MAX_PENDING_BYTES = 2 * 1024 * 1024;

function securityHeaders(page) {
  const hashes = Array.from(page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi),
    ([, body]) => "'sha256-" + createHash('sha256').update(body).digest('base64') + "'");
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      `default-src 'none'; script-src ${hashes.join(' ') || "'none'"}; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

function tokenOk(given, token) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 起 dashboard。返回 {url, port, token, server, close()}。
 * @param {object} opts
 * @param {import('./live-view.mjs').LiveTail} [opts.tail]
 * @param {number} [opts.port] 0 = 随机
 * @param {number} [opts.pollMs]
 * @param {string} [opts.token] 测试用；缺省随机
 * @param {string} [opts.html] 测试用；缺省读 live-dashboard.html
 */
export async function startDashboard({ tail, port = 0, pollMs = 500, token = randomBytes(18).toString('base64url'), html } = {}) {
  const page = (html ?? readFileSync(HTML_FILE, 'utf8')).replace(/\r\n?/g, '\n');
  const headers = securityHeaders(page);
  const clients = new Set();
  let snapshot = '';
  let snapshotTime;

  const send = (res, frame) => {
    try {
      if (res.writableLength <= MAX_PENDING_BYTES) {
        res.write(frame);
        return;
      }
    } catch { /* close failed streams below */ }
    clients.delete(res);
    res.destroy();
  };

  let lastPush = Date.now();
  const refresh = (force = false) => {
    let changed = false;
    try {
      changed = tail.poll();
    } catch {
      changed = false;
    }
    if (!force && !changed && Date.now() - lastPush < IDLE_PUSH_MS) return;
    const latest = tail.view();
    lastPush = Date.now();
    // generated_at dates the published snapshot. A liveness check alone mustn't change its identity.
    const next = JSON.stringify({ ...latest, generated_at: snapshotTime ?? latest.generated_at });
    if (next === snapshot) return;
    snapshotTime = latest.generated_at;
    snapshot = JSON.stringify(latest);
    for (const res of clients) send(res, `data: ${snapshot}\n\n`);
  };
  const pollTimer = setInterval(() => {
    if (clients.size) refresh();
  }, pollMs);
  const keepTimer = setInterval(() => {
    for (const res of clients) send(res, ': keepalive\n\n');
  }, KEEPALIVE_MS);
  pollTimer.unref?.();
  keepTimer.unref?.();

  const server = createServer((req, res) => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : 0;
    const host = String(req.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${actualPort}` && host !== `localhost:${actualPort}`) {
      res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
      res.end('misdirected request');
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8', ...headers });
      res.end('read-only');
      return;
    }
    let url;
    try {
      url = new URL(req.url ?? '/', `http://${host}`);
    } catch {
      res.writeHead(400, headers);
      res.end();
      return;
    }
    if (!tokenOk(url.searchParams.get('t'), token)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
      res.end('forbidden: open the URL printed by `dsh-any-agent dashboard`');
      return;
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
      res.end(page);
      return;
    }
    if (url.pathname === '/api/view') {
      refresh(true);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
      res.end(snapshot);
      return;
    }
    if (url.pathname === '/events') {
      if (clients.size >= MAX_SSE_CLIENTS) {
        res.writeHead(503, headers);
        res.end('too many event streams');
        return;
      }
      refresh(true);
      const disconnect = () => clients.delete(res);
      res.on('error', disconnect);
      res.once('close', disconnect);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        ...headers,
      });
      res.write('retry: 2000\n\n');
      clients.add(res);
      send(res, `data: ${snapshot}\n\n`);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
    res.end('not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const actual = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${actual}/?t=${encodeURIComponent(token)}`;

  return {
    url,
    port: actual,
    token,
    server,
    async close() {
      clearInterval(pollTimer);
      clearInterval(keepTimer);
      for (const res of clients) {
        try {
          res.end();
        } catch {}
      }
      clients.clear();
      const closed = new Promise((r) => server.close(() => r()));
      server.closeAllConnections?.();
      await closed;
    },
  };
}
