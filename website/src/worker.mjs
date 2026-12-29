/**
 * 官网 Worker 入口：接管 `/api/stars`、`/api/version` 与 `/go/*` 渠道跳转，其余请求一律交给静态资源
 * （wrangler.jsonc 里 `run_worker_first` 列了 `/api/*` 和 `/go/*`，别的路径根本不经过这里）。
 *
 * 为什么不让浏览器直接调 GitHub / npm：未登录的 GitHub API 每个 IP 每小时只给 60 次，访客走共用的
 * 代理出口时很快被拒，页面只能一直显示本地缓存里的旧值；部分网络环境直连 api.github.com / registry.npmjs.org 还常超时。
 * 改由边缘去取并缓存：
 *   - `/api/stars`：缓存 10 分钟，过期后先回最近一次成功值（留 7 天）并在后台刷新；
 *   - `/api/version`：缓存 3 分钟，过期后**先同步刷新**（总超时 2 秒内依次尝试 npm / GitHub），
 *     仅当所有上游都不可达时才回退最近一次成功值并标 `stale: true`，避免冷门 PoP 把几天前的旧版本号直接吐给访客。
 *   - 命中 `caches.default` 时重新构造响应头，防止 Cloudflare Zone 默认 4 小时 Browser Cache TTL 把短 TTL 抬高到 `max-age=14400`。
 *   - `/go/<key>`：白名单出站跳转（Cursor / VS Code 一键安装、npm、GitHub、文档），
 *     用于给 README 和社区帖子里的按钮做渠道归因。只认 GO_TARGETS 里的 key，避免开放重定向；
 *     每次跳转把 `{ event: 'go', target, from, referer }` 打到 Workers Logs，
 *     若配置了 Analytics Engine 绑定 `GO_STATS` 则同时写一个数据点（可选，不配也能用）。
 * 配了 `GITHUB_TOKEN`（`wrangler secret put GITHUB_TOKEN`，不需要任何权限）就带上它，
 * GitHub 额度变成每小时 5000 次；不配也能用。
 */

import { VERSION_SOURCES, normalizeVersion } from './release.mjs';

const REPO_API = 'https://api.github.com/repos/xmtlzzz/dsh-any-agent';
const STARS_FRESH_S = 600;
const VERSION_FRESH_S = 180;
const LAST_GOOD_S = 7 * 24 * 3600;
// 升级缓存 key 版本，部署后各 PoP 立即绕过历史遗留的旧版本 last-good 缓存，无需手动清全站缓存。
const VERSION_CACHE_SCHEMA = 'v2';

const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'cross-origin-resource-policy': 'same-origin',
};
const json = (body, maxAge, status = 200) => new Response(body, {
  status,
  headers: { ...jsonHeaders, 'cache-control': maxAge === null ? 'no-store' : `public, max-age=${maxAge}` },
});
const versionJson = (body, status = 200) => json(body, null, status);

/** `/go/<key>` 的出站跳转目标白名单；`/` 开头的目标按站点相对路径解析。 */
export const GO_TARGETS = Object.freeze({
  cursor: 'https://cursor.com/install-mcp?name=dsh-any-agent&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImRzaC1hbnktYWdlbnRAbGF0ZXN0Il19',
  vscode: 'https://vscode.dev/redirect/mcp/install?name=dsh-any-agent&config=%7B%22name%22%3A%22dsh-any-agent%22%2C%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22dsh-any-agent%40latest%22%5D%7D',
  npm: 'https://www.npmjs.com/package/dsh-any-agent',
  github: 'https://github.com/xmtlzzz/dsh-any-agent',
  discussions: 'https://github.com/xmtlzzz/dsh-any-agent/discussions',
  issues: 'https://github.com/xmtlzzz/dsh-any-agent/issues',
  install: '/docs/install/',
  demo: '/docs/demo/',
});

/** `?from=` 只接受短的渠道标识，其他值丢弃，避免把任意字符串写进日志。 */
const FROM_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/**
 * 处理 `/go/<key>` 渠道跳转：302 到 GO_TARGETS 里的目标，并把来源记一条结构化日志。
 * @param {Request} request
 * @param {{ GO_STATS?: { writeDataPoint?: (point: { indexes: string[], blobs: string[] }) => void } }} [env]
 * @returns {Response}
 */
export function handleGo(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405, headers: { ...jsonHeaders, allow: 'GET, HEAD', 'cache-control': 'no-store' },
    });
  }
  const url = new URL(request.url);
  const key = url.pathname.slice('/go/'.length).replace(/\/+$/, '');
  if (!Object.hasOwn(GO_TARGETS, key)) {
    return new Response(JSON.stringify({ error: 'Not Found' }), {
      status: 404, headers: { ...jsonHeaders, 'cache-control': 'no-store' },
    });
  }
  const target = GO_TARGETS[/** @type {keyof typeof GO_TARGETS} */ (key)];
  const location = target.startsWith('/') ? new URL(target, url.origin).href : target;
  const rawFrom = url.searchParams.get('from') ?? '';
  const from = FROM_PATTERN.test(rawFrom) ? rawFrom : '';
  const referer = (request.headers.get('referer') ?? '').slice(0, 200);
  try {
    console.log(JSON.stringify({ event: 'go', target: key, from, referer }));
  } catch { /* 日志失败不影响跳转 */ }
  try {
    env?.GO_STATS?.writeDataPoint?.({ indexes: [key], blobs: [from, referer] });
  } catch { /* Analytics Engine 未配置时直接跳转 */ }
  const headers = {
    location,
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  };
  return new Response(request.method === 'HEAD' ? null : `Redirecting to ${location}`, { status: 302, headers });
}

async function cacheResult(cache, key, body, maxAge) {
  try { await cache.put(key, json(body, maxAge)); } catch { /* The upstream result is still usable. */ }
}

/**
 * 页面那边 3 秒就放弃这个请求（release.mjs），所以：
 *   - 有最近一次成功的值就**立刻**回它，再在后台去 GitHub 刷新（GitHub 卡住时访客也不用等）；
 *   - 什么都没缓存时才等 GitHub，最多 2 秒，赶在页面放弃之前回 503。
 */
export async function handleStars(
  request,
  env,
  { fetchImpl = fetch, cache = caches.default, now = Date.now, waitUntil = () => {}, timeoutMs = 2000 } = {},
) {
  const origin = new URL(request.url).origin;
  const freshKey = new Request(`${origin}/api/stars`);
  const lastGoodKey = new Request(`${origin}/api/stars?last-good`);
  const hit = await cache.match(freshKey);
  if (hit) return json(await hit.text(), STARS_FRESH_S);

  /** 问一次 GitHub；成功就写两份缓存并返回响应体，失败返回 null。 */
  const refresh = async () => {
    let stars = null;
    try {
      const headers = { accept: 'application/vnd.github+json', 'user-agent': 'dsh-any-agent-site' };
      if (env?.GITHUB_TOKEN) headers.authorization = `Bearer ${env.GITHUB_TOKEN}`;
      const res = await fetchImpl(REPO_API, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) {
        const data = await res.json();
        if (Number.isFinite(data?.stargazers_count) && data.stargazers_count >= 0) stars = data.stargazers_count;
      }
    } catch {
      /* 由调用方决定回什么 */
    }
    if (stars === null) return null;
    const body = JSON.stringify({ stars, fetched_at: new Date(now()).toISOString() });
    await Promise.all([cacheResult(cache, freshKey, body, STARS_FRESH_S), cacheResult(cache, lastGoodKey, body, LAST_GOOD_S)]);
    return body;
  };

  const lastGood = await cache.match(lastGoodKey);
  if (lastGood) {
    waitUntil(refresh());
    return json(await lastGood.text(), 60);
  }
  const body = await refresh();
  return body ? json(body, STARS_FRESH_S) : json(JSON.stringify({ stars: null }), null, 503);
}

/**
 * 边缘查询并缓存最新发布的版本号（npm latest → GitHub release → GitHub tag）。
 * 过期时先在总超时预算内同步刷新，避免冷门 PoP 把几天前的 last-good 旧版本号返回给访客；
 * 仅在所有上游都失败或超时时才回退 last-good，并带 `stale: true` 标记。
 */
export async function handleVersion(
  request,
  env,
  { fetchImpl = fetch, cache = caches.default, now = Date.now, timeoutMs = 2000 } = {},
) {
  const origin = new URL(request.url).origin;
  const freshKey = new Request(`${origin}/api/version?cache=${VERSION_CACHE_SCHEMA}`);
  const lastGoodKey = new Request(`${origin}/api/version?last-good&cache=${VERSION_CACHE_SCHEMA}`);
  const hit = await cache.match(freshKey);
  if (hit) return versionJson(await hit.text());

  const refresh = async () => {
    const deadline = Date.now() + timeoutMs;
    const perSourceCap = Math.max(1, Math.ceil(timeoutMs * 0.6));
    for (let i = 0; i < VERSION_SOURCES.length; i += 1) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const source = VERSION_SOURCES[i];
      const attemptMs = i === VERSION_SOURCES.length - 1 ? remaining : Math.min(remaining, perSourceCap);
      try {
        const isGitHub = source.url.startsWith('https://api.github.com/');
        const headers = {
          accept: isGitHub ? 'application/vnd.github+json' : 'application/json',
          'user-agent': 'dsh-any-agent-site',
        };
        if (isGitHub && env?.GITHUB_TOKEN) headers.authorization = `Bearer ${env.GITHUB_TOKEN}`;
        const res = await fetchImpl(source.url, {
          headers,
          cache: 'no-store',
          signal: AbortSignal.timeout(attemptMs),
        });
        if (!res?.ok) continue;
        const version = normalizeVersion(source.pick(await res.json()));
        if (!version) continue;
        const body = JSON.stringify({ version, source: source.id, fetched_at: new Date(now()).toISOString() });
        await Promise.all([
          cacheResult(cache, freshKey, body, VERSION_FRESH_S),
          cacheResult(cache, lastGoodKey, body, LAST_GOOD_S),
        ]);
        return body;
      } catch {
        /* 换下一个来源 */
      }
    }
    return null;
  };

  const body = await refresh();
  if (body) return versionJson(body);

  const lastGood = await cache.match(lastGoodKey);
  if (lastGood) {
    try {
      const parsed = JSON.parse(await lastGood.text());
      if (normalizeVersion(parsed?.version)) {
        return versionJson(JSON.stringify({ ...parsed, stale: true }));
      }
    } catch {
      /* 损坏的旧缓存直接走 503 */
    }
  }
  return versionJson(JSON.stringify({ version: null }), 503);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/go/')) return handleGo(request, env);
    if (pathname !== '/api/stars' && pathname !== '/api/version') return env.ASSETS.fetch(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
        status: 405, headers: { ...jsonHeaders, allow: 'GET, HEAD', 'cache-control': 'no-store' },
      });
    }
    const res = pathname === '/api/stars'
      ? await handleStars(request, env, { waitUntil: (p) => ctx.waitUntil(p) })
      : await handleVersion(request, env);
    return request.method === 'HEAD' ? new Response(null, res) : res;
  },
};
