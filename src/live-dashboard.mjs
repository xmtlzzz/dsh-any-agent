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

function contentSecurityPolicy(page, standalone) {
  const hashes = [];
  for (const [, attrs, body] of page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const type = /\s+type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const mime = (type?.[1] ?? type?.[2] ?? type?.[3] ?? '').trim().toLowerCase();
    if (mime && mime !== 'module' && !/^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(mime)) continue;
    hashes.push("'sha256-" + createHash('sha256').update(body).digest('base64') + "'");
  }
  return "default-src 'none'; script-src " + (hashes.join(' ') || "'none'") +
    "; style-src 'unsafe-inline'; connect-src " + (standalone ? "'none'" : "'self'") +
    "; img-src 'self' data:; base-uri 'none'; form-action 'none';";
}

function securityHeaders(page, standalone = false) {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': contentSecurityPolicy(page, standalone) + " frame-ancestors 'none'",
  };
}

/** Embed data and an offline CSP without changing the executable scripts. */
export function renderSnapshotHtml(page, snapshot) {
  const normalized = page.replace(/\r\n?/g, '\n');
  const safeJson = JSON.stringify(snapshot).replace(/[<>&\u2028\u2029]/g, (c) =>
    '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const data = '<script id="dsh-snapshot" type="application/json">' + safeJson + '</script>\n';
  const csp = '<meta http-equiv="Content-Security-Policy" content="' + contentSecurityPolicy(normalized, true) + '">';
  return normalized.replace(/<head>/i, (head) => head + '\n' + csp)
    .replace(/<\/head>/i, (head) => data + head);
}

/** @param {ReturnType<import('./live-view/state.mjs').LiveState['view']>} view */
function selectSnapshot(view, convId, runId, stepParam, lang) {
  const conv = view.groups.flatMap((g) => g.conversations).find((c) => c.id === convId);
  if (!conv) return null;
  const run = runId === null ? null : conv.runs.find((r) => r.run === runId);
  if (runId !== null && !run) return null;
  const runs = (run ? [run] : conv.runs).map((r) => ({
    ...r,
    writer: null,
    items: run ? r.items.map((item) => item.pending_run && item.pending_run !== run.run
      ? { ...item, pending_run: null } : item) : r.items,
  }));
  const c = { ...conv, writer: null, writer_alive: false, runs };
  if (run) {
    c.client = run.client ?? c.client;
    c.last_ts = run.ended_at ?? run.started_at ?? run.queued_at;
    c.state = run.status === 'running' || run.status === 'queued' ? run.status : 'idle';
    c.tokens = run.tokens;
    c.context = run.context;
  }
  const stepRun = run ?? runs.at(-1);
  const step = /^[0-9]+$/.test(stepParam ?? '') ? Number(stepParam) : 0;
  return {
    scope: run ? 'run' : 'conversation',
    exported_at: new Date().toISOString(),
    lang: lang === 'zh' || lang === 'en' ? lang : undefined,
    target: {
      conv: c.id,
      ...(run ? { run: run.run } : {}),
      ...(step > 0 && Number.isSafeInteger(step) && stepRun?.items.some((it) => it.step === step)
        ? { run: stepRun.run, step } : {}),
    },
    totals: {
      conversations: 1,
      running: Number(c.state === 'running'),
      queued: runs.filter((r) => r.status === 'queued').length,
      pending_approvals: runs.reduce((n, r) => n + r.pending_approvals, 0),
      escalations: runs.reduce((n, r) => n + r.escalations, 0),
      tokens: c.tokens,
    },
    groups: [{ client: c.client, pid: null, alive: false, conversations: [c] }],
  };
}

function redactSnapshotText(value, token) {
  const text = value.replace(/\b(http:\/\/(?:127\.0\.0\.1|localhost):\d+\/\?t=)[\w-]+/g, '$1[redacted]');
  return token ? text.replaceAll(token, '[redacted]') : text;
}

export function snapshotFilename(id, token = '') {
  const safe = redactSnapshotText(id, token).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
  return `dsh-timeline-${safe}.html`;
}

/** @param {ReturnType<import('./live-view/state.mjs').LiveState['view']>} view */
export function exportSnapshotHtml(view, { conv, run = null, step = null, lang = null, html = undefined, token = '' }) {
  const selected = selectSnapshot(view, conv, run, step, lang);
  if (!selected) return null;
  const data = JSON.parse(JSON.stringify(selected, (_, value) =>
    typeof value === 'string' ? redactSnapshotText(value, token) : value));
  return renderSnapshotHtml(html ?? readFileSync(HTML_FILE, 'utf8'), data);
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
  const exportHeaders = securityHeaders(page, true);
  const clients = new Set();
  let snapshot = '';
  let publishedView;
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
    publishedView = latest;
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
    if (url.pathname === '/export') {
      const params = url.searchParams;
      const conv = params.get('conv');
      const run = params.get('run');
      if (!conv?.trim() || (run !== null && !run.trim())) {
        res.writeHead(400, exportHeaders);
        res.end('conv is required and run must be non-empty when supplied');
        return;
      }
      refresh(true);
      const exported = exportSnapshotHtml(publishedView, { conv, run, step: params.get('step'), lang: params.get('lang'), html: page, token });
      if (!exported) {
        res.writeHead(404, exportHeaders);
        res.end('conversation or run not found');
        return;
      }
      res.writeHead(200, {
        ...exportHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'attachment; filename="' + snapshotFilename(run ?? conv, token) + '"',
      });
      res.end(exported);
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
