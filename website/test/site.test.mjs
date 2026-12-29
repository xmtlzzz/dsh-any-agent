import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { RECENT_RELEASE_LIMIT, RELEASES } from '../src/releases.mjs';
import { GO_TARGETS } from '../src/worker.mjs';
const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const html = await readFile(resolve(dist, 'index.html'), 'utf8');
const enHtml = await readFile(resolve(dist, 'en/index.html'), 'utf8');
const assets = await readdir(resolve(dist, 'assets'));

test('both copy-all buttons expose the exact multiline commands used by the clipboard fallback', async () => {
  for (const page of [html, enHtml]) {
    for (const [id, rows] of [['copy-all-install', 3], ['copy-only-all', 2]]) {
      const [, value] = page.match(new RegExp('id="' + id + '" data-copy="([^"]+)"'));
      assert.equal(value.split('&#10;').length, rows);
    }
  }
  const app = await readFile(resolve(dist, 'assets', assets.find(name => name.startsWith('app.') && name.endsWith('.mjs'))), 'utf8');
  assert.match(app, /commands\.value = text;[\s\S]*?commands\.select\(\)/);
  assert.match(app, /transition\.finished\.catch\(.*?\)\.finally\(/);
  assert.match(app, /await navigator\.clipboard\.writeText\(fullUrl\);\s*announce\(t\('faqLinkCopied'\)\);\s*\} catch \{[^}]*\}/);
  assert.equal(app.match(/announce\(t\('faqLinkCopied'\)\)/g)?.length, 1);
});

test('Every linked local asset exists in the deployable output', async () => {
  const paths = [...html.matchAll(/(?:href|src)="(\/[^"#]*)"/g)].map((m) => m[1]);
  assert.ok(paths.length >= 4);
  for (const raw of paths) {
    const path = new URL(raw, 'https://site.example').pathname;
    if (path.endsWith('/')) continue; // locale directory links, not assets
    if (path.startsWith('/go/')) {
      assert.ok(Object.hasOwn(GO_TARGETS, path.slice('/go/'.length)), `unknown /go target: ${path}`);
      continue;
    }
    assert.ok((await stat(resolve(dist, '.' + path))).isFile(), raw);
  }
  const modulePath = paths.find((p) => p.endsWith('.mjs'));
  const module = await readFile(resolve(dist, '.' + modulePath), 'utf8');
  const imports = [...module.matchAll(/from '\.\/([a-z]+\.[a-f0-9]+\.mjs)'/g)].map((m) => m[1]);
  assert.ok(imports.length >= 2, 'app should import demo and release assets');
  for (const imported of imports) assert.ok((await stat(resolve(dist, 'assets', imported))).isFile(), imported);
});

test('Navigation anchors resolve and public output contains no build placeholders or machine paths', () => {
  for (const page of [html, enHtml]) {
    const ids = new Set([...page.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    for (const match of page.matchAll(/href="#([^"\s]+)"/g)) assert.ok(ids.has(match[1]), match[1]);
    assert.doesNotMatch(page, /\{\{\w+\}\}|[CD]:\\|127\.0\.0\.1:8770/);
  }
});

test('English page is a real locale with hreflang alternates and its own canonical', () => {
  assert.match(enHtml, /<html lang="en">/);
  assert.match(enHtml, /hreflang="zh-CN" href="https:\/\/dsh-any-agent\.xmtlz\.dev\/"/);
  assert.match(enHtml, /hreflang="en" href="https:\/\/dsh-any-agent\.xmtlz\.dev\/en\/"/);
  assert.match(enHtml, /<link rel="canonical" href="https:\/\/dsh-any-agent\.xmtlz\.dev\/en\/">/);
  assert.match(enHtml, /href="\/en\/"|href="\/"/);
  assert.match(html, /hreflang="en" href="https:\/\/dsh-any-agent\.xmtlz\.dev\/en\/"/);
  assert.match(html, /href="\/en\/"/);
});

test('robots.txt mirrors the Cloudflare Managed AI-crawler policy instead of drifting', async () => {
  const robots = await readFile(resolve(dist, 'robots.txt'), 'utf8');
  assert.match(robots, /Content-Signal: search=yes, ai-train=no/);
  for (const bot of ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Amazonbot', 'Applebot-Extended', 'Bytespider', 'KimiBot']) {
    assert.match(robots, new RegExp(`User-agent: ${bot}\\nDisallow: /`));
  }
  assert.match(robots, /Sitemap: https:\/\/dsh-any-agent\.xmtlz\.dev\/sitemap\.xml/);
});

test('The pre-paint theme script is allowed by the CSP hash', async () => {
  const headers = await readFile(resolve(dist, '_headers'), 'utf8');
  assert.match(headers, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+' https:\/\/static\.cloudflareinsights\.com/);
  assert.match(html, /<script>try\{var t=localStorage\.getItem\('dsh-theme'\)/);
  assert.match(enHtml, /<script>try\{var t=localStorage\.getItem\('dsh-theme'\)/);
  assert.match(html, /matchMedia\('\(prefers-color-scheme: light\)'\)/);
});

test('Unknown routes have a real error page and metadata points to the selected brand asset', async () => {
  const notFound = await readFile(resolve(dist, '404.html'), 'utf8');
  assert.match(notFound, /href="\/"/);
  const heroName = assets.find((n) => /^hero\.[a-f0-9]{10}\.jpg$/.test(n));
  assert.ok(heroName, 'hashed hero asset exists');
  assert.match(html, new RegExp(`property="og:image" content="(?:https:\\/\\/[^"]+)?\\/assets\\/${heroName.replace('.', '\\.')}"`));
  const image = await readFile(resolve(dist, 'assets', heroName));
  assert.equal(image[0], 0xff); assert.equal(image[1], 0xd8);
  assert.ok(image.length < 400_000);
});

test('The release version is fetched at runtime, never baked into the page', async () => {
  for (const page of [html, enHtml]) {
    assert.match(page, /id="release-version">v—<\/span>/);
    assert.doesNotMatch(page, /\bv\d+\.\d+\.\d+\b/, 'no semver literal may be baked into the page');
  }
  const releaseName = assets.find((name) => /^release\.[a-f0-9]{10}\.mjs$/.test(name));
  assert.ok(releaseName, 'release module must be built as a hashed asset');
  const release = await readFile(resolve(dist, 'assets', releaseName), 'utf8');
  assert.match(release, /registry\.npmjs\.org\/dsh-any-agent\/latest/);
  assert.match(release, /api\.github\.com\/repos\/xmtlzzz\/dsh-any-agent\/releases\/latest/);
  assert.match(release, /api\.github\.com\/repos\/xmtlzzz\/dsh-any-agent\/tags\?per_page=1/);
});

test('CSP allows the runtime version endpoints and canonical uses the public domain', async () => {
  const headers = await readFile(resolve(dist, '_headers'), 'utf8');
  assert.match(headers, /connect-src 'self' https:\/\/registry\.npmjs\.org https:\/\/api\.github\.com https:\/\/cloudflareinsights\.com/);
  assert.match(html, /<link rel="canonical" href="https:\/\/dsh-any-agent\.xmtlz\.dev\/">/);
  assert.match(html, /property="og:image" content="https:\/\/dsh-any-agent\.xmtlz\.dev\/assets\/hero\.[a-f0-9]{10}\.jpg"/);
});

test('Install card notes use block wrappers and manual config note resides inside details', () => {
  for (const page of [html, enHtml]) {
    for (const match of page.matchAll(/<div class="install-card-note[^"]*">([\s\S]*?)<\/div>/g)) {
      assert.match(match[1], /^<span>↳<\/span><(?:div|p)>/, 'install-card-note must wrap text in a container element');
    }
    const manualConfig = /<details class="manual-config">([\s\S]*?)<\/details>/.exec(page);
    assert.ok(manualConfig, 'manual-config details must exist');
    assert.match(manualConfig[1], /class="install-card-note manual-note"/, 'manual note must be inside manual-config details');
    assert.doesNotMatch(page, /<\/details>\s*<p class="install-card-note"/);
  }
});

test('GitHub Star badge is rendered in the header and queries repository stars', async () => {
  for (const page of [html, enHtml]) {
    assert.match(page, /<span class="github-star-badge"[^>]*>[\s\S]*?<span data-github-stars="true">(?:\d+|—)<\/span>/);
    assert.match(page, /class="github-nav" href="https:\/\/github\.com\/xmtlzzz\/dsh-any-agent"/);
  }
  const releaseName = assets.find((name) => /^release\.[a-f0-9]{10}\.mjs$/.test(name));
  const release = await readFile(resolve(dist, 'assets', releaseName), 'utf8');
  assert.match(release, /api\.github\.com\/repos\/xmtlzzz\/dsh-any-agent/);
});

test('FAQ section uses expanded 2-column card rows without requiring clicks', () => {
  for (const page of [html, enHtml]) {
    const faqSection = /<section class="faq-section wrap" id="faq">([\s\S]*?)<\/section>/.exec(page);
    assert.ok(faqSection, 'faq-section must exist');
    assert.match(faqSection[1], /class="faq-card"/, 'faq-card must exist');
    const rows = [...faqSection[1].matchAll(/<article class="faq-row">/g)];
    assert.equal(rows.length, 10, 'must contain all 10 FAQ entries');
    assert.doesNotMatch(faqSection[1], /<details>/, 'FAQ must be expanded by default without details/summary');
  }
});

test('Website docs alignment: compatibility range, 15 tools, dashboard showcase, and client schemas', async () => {
  const appName = assets.find((name) => /^app\.[a-f0-9]{10}\.mjs$/.test(name));
  assert.ok(appName, 'app bundle exists');
  const app = await readFile(resolve(dist, 'assets', appName), 'utf8');
  assert.doesNotMatch(app, /Claude Desktop \/ Windsurf \/ Zed/, 'Zed must not be grouped under mcpServers');
  assert.match(app, /context_servers/, 'Zed manual example uses context_servers');
  assert.match(app, /"type":\s*"stdio"/, 'VS Code manual example includes stdio type');
  assert.match(app, /"type":\s*"local"/, 'opencode manual example includes local mcp format');

  const expectedTools = [
    'dsh_start', 'dsh_send', 'dsh_interject', 'dsh_interrupt', 'dsh_queue',
    'dsh_list', 'dsh_status', 'dsh_read', 'dsh_get', 'dsh_review',
    'dsh_inbox', 'dsh_approval_decide', 'dsh_takeover', 'dsh_release', 'dsh_doctor',
  ];
  assert.match(html, /0\.5\.0 起默认关闭/);
  assert.match(html, /dsh_send\(team=false\)<\/code> 只关闭实验版/);
  assert.match(enHtml, /Off by default since 0\.5\.0/);
  assert.match(enHtml, /dsh_send\(team=false\)<\/code> suppresses the experimental team hint/);
  for (const page of [html, enHtml]) {
    assert.match(page, /0\.1\.7 ~ 0\.3\.0/);
    assert.match(page, /0\.3\.0-rc\.2/);
    assert.match(page, /0\.8\.0/);
    assert.match(page, /0\.8\.1/);
    assert.doesNotMatch(page, /0\.7\.8/);
    assert.match(page, /0\.2\.2-rc\.3/);
    assert.match(page, /0\.2\.2-rc\.5/);
    assert.match(page, /0\.2\.2-rc\.2/);
    assert.match(page, /0\.1\.7-rc\.1 ~ 0\.2\.2-rc\.1/);
    assert.match(page, /0\.3\.1\+/);
    assert.match(page, /tools_used/);
    assert.match(page, /DSH_BIN/);
    assert.match(page, /~\/\.dsh\/sessions/);
    assert.doesNotMatch(page, /0\.2\.x 尚未验证|0\.2\.x is unverified/);
    assert.doesNotMatch(page, /思考内容永不写盘|never writes reasoning/);
    assert.match(page, /data-config="zed"/);
    assert.match(page, /data-config="opencode"/);
    assert.match(page, /src="\/assets\/dashboard-(?:zh|en)\.[a-f0-9]{10}\.png"/);
    for (const tool of expectedTools) assert.ok(page.includes(tool), `page includes ${tool}`);
  }
  assert.match(app, /DSH_BIN/);
  assert.match(app, /workspace_sync/);
  assert.match(app, /workspace sync/);
});

test('Single-client setup (--only), interactive 15-tool inspector, and repair commands are surfaced in both locales', async () => {
  const expectedTools = [
    'dsh_start', 'dsh_send', 'dsh_interject', 'dsh_interrupt', 'dsh_queue',
    'dsh_list', 'dsh_status', 'dsh_read', 'dsh_get', 'dsh_review',
    'dsh_inbox', 'dsh_approval_decide', 'dsh_takeover', 'dsh_release', 'dsh_doctor',
  ];
  const expectedClientIds = [
    'codex', 'claude-code', 'claude-desktop', 'cursor', 'windsurf',
    'zed', 'gemini', 'antigravity', 'opencode', 'vscode',
  ];
  assert.match(html, /href="\/docs\/changelog\/"/);
  assert.match(enHtml, /href="\/docs\/en\/changelog\/"/);
  for (const page of [html, enHtml]) {
    assert.match(page, /id="tool-detail"/, 'interactive tool detail panel must exist');
    assert.match(page, /id="copy-all-install"/, 'copy-all install button must exist');
    assert.match(page, /id="copy-only-all"/, 'copy-both single-client button must exist');
    assert.match(page, /id="image-lightbox"/, 'dashboard lightbox must exist');
    for (const tool of expectedTools) {
      assert.match(page, new RegExp(`class="tool-chip"[^>]*data-tool="${tool}"`), `interactive tool-chip ${tool}`);
    }
    assert.match(page, /dsh-any-agent-setup --only codex<\/code>/);
    assert.match(page, /dsh-any-agent-setup --only codex --yes<\/code>/);
    assert.match(page, /dsh-any-agent-setup --help/);
    assert.match(page, /dsh-any-agent-setup --repair --yes/);
    assert.match(page, /dsh-any-agent-setup --reset-env/);
    assert.match(page, /CHECK_INBOX/);
    for (const id of expectedClientIds) {
      assert.match(page, new RegExp(`data-only-client="${id}"`), `page includes single-client chip ${id}`);
    }
  }
  const appName = assets.find((name) => /^app\.[a-f0-9]{10}\.mjs$/.test(name));
  const app = await readFile(resolve(dist, 'assets', appName), 'utf8');
  assert.match(app, /\$\$\('\[data-only-client\]'\)\.forEach/);
  assert.match(app, /\$\$\('\[data-copy\]'\)\.forEach/);
  assert.match(app, /\$\$\('\[data-jump-config\]'\)\.forEach/);
  assert.doesNotMatch(app, /(?:^|[^$])\$\('\[data-(?:only-client|copy|jump-config|scenario|client|job|config)\]'\)\.forEach/m);
  assert.match(app, /TOOL_INFO/);
  assert.match(app, /\$\$\('\.tool-chip'\)\.forEach/);
});

test('Install section links the tracked one-click routes in both locales', () => {
  for (const page of [html, enHtml]) {
    assert.match(page, /class="quick-install"/);
    assert.match(page, /href="\/go\/cursor\?from=site"/);
    assert.match(page, /href="\/go\/vscode\?from=site"/);
    assert.doesNotMatch(page, /href="https:\/\/cursor\.com\/install-mcp/);
    assert.doesNotMatch(page, /href="https:\/\/vscode\.dev\/redirect\/mcp\/install/);
  }
});

test('Homepage recent-releases timeline shows at most the latest four CHANGELOG releases', async () => {
  assert.equal(RECENT_RELEASE_LIMIT, 4);
  for (const release of RELEASES) {
    assert.match(release.version, /^\d+\.\d+\.\d+$/);
    assert.match(release.date, /^\d{4}-\d{2}-\d{2}$/);
    for (const locale of ['zh', 'en']) {
      assert.ok(release[locale].summary.trim().length > 0, `${release.version} ${locale} summary`);
      assert.ok(release[locale].highlights.length >= 2, `${release.version} ${locale} highlights`);
    }
  }
  for (const [locale, file, page] of [['zh', '../../CHANGELOG.zh.md', html], ['en', '../../CHANGELOG.md', enHtml]]) {
    const changelog = await readFile(resolve(dist, file), 'utf8');
    const latest = [...changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\] — (\d{4}-\d{2}-\d{2})/gm)].slice(0, RECENT_RELEASE_LIMIT);
    assert.equal(latest.length, 4);
    const section = /<section class="releases-section wrap" id="releases"[\s\S]*?<\/section>/.exec(page);
    assert.ok(section, 'releases section exists');
    const articles = [...section[0].matchAll(/<article class="release( is-latest)?">\n([\s\S]*?)\n<\/article>/g)];
    assert.equal(articles.length, latest.length, `${locale} release count`);
    assert.ok(articles.length <= RECENT_RELEASE_LIMIT, 'at most four releases by default');
    latest.forEach((match, i) => {
      assert.ok(articles[i][2].includes(`<span>${match[1]}</span>`), `${locale} shows ${match[1]}`);
      assert.ok(articles[i][2].includes(`<time datetime="${match[2]}">${match[2]}</time>`), `${locale} ${match[1]} date`);
      assert.ok(articles[i][2].includes('<p class="release-summary">'), `${locale} ${match[1]} summary`);
      assert.ok((articles[i][2].match(/<li>/g) ?? []).length >= 2, `${locale} ${match[1]} highlights`);
    });
    assert.match(articles[0][0], /is-latest/);
    assert.match(articles[0][2], /class="latest-badge"/);
    for (const article of articles.slice(1)) assert.doesNotMatch(article[0], /is-latest/);
    assert.doesNotMatch(section[0], /\{\{/);
    assert.match(section[0], locale === 'zh' ? /href="\/docs\/changelog\/"/ : /href="\/docs\/en\/changelog\/"/);
  }
  assert.match(html, /href="#releases"/);
  assert.match(enHtml, /href="#releases"/);
});
