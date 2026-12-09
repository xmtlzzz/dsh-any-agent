import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');
const source = join(root, 'docs-app/src/content/docs');
const guides = ['install', 'demo', 'usage', 'caveats', 'locking', 'security', 'team',
  'reference', 'compatibility', 'limits', 'architecture'];
const externalGuides = ['tests', 'live-view-design', 'release'];
const conciseGuides = new Set(['install', 'usage', 'caveats']);
const slugs = ['index', ...guides, 'changelog'];
const locales = ['', 'en/'];
const site = new URL(process.env.SITE_URL || JSON.parse(await readFile(join(root, 'site.config.json'), 'utf8')).url);
const read = path => readFile(join(dist, path), 'utf8');
const hash = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const route = (locale, slug) => `/docs/${locale}${slug === 'index' ? '' : slug + '/'}`;

function original(locale, slug) {
  const suffix = locale ? '.md' : '.zh.md';
  if (slug === 'index') return 'README' + suffix;
  if (slug === 'changelog') return 'CHANGELOG' + suffix;
  return `docs/${locale ? 'en' : 'zh'}/${slug}.md`;
}

test('synced Markdown has complete bilingual metadata, working guide links, and intact code fences', async () => {
  const files = (await readdir(source, { recursive: true })).filter(name => name.endsWith('.md'));
  assert.equal(files.length, 2 * slugs.length);
  for (const locale of locales) {
    for (const slug of slugs) {
      const name = locale + slug + '.md';
      const markdown = await readFile(join(source, name), 'utf8');
      // JSON double-quoted scalars are valid YAML and preserve punctuation in both languages.
      const front = /^---\ntitle: (.+)\ndescription: (.+)\neditUrl: (.+)(?:\nlastUpdated: (\d{4}-\d{2}-\d{2}))?\n---\n\n/.exec(markdown);
      assert.ok(front, name);
      const [title, description, editUrl] = front.slice(1, 4).map(value => JSON.parse(value));
      assert.ok(title.length && description.length, name);
      assert.equal(editUrl, 'https://github.com/xmtlzzz/dsh-any-agent/edit/main/' + original(locale, slug));
      const body = markdown.slice(front[0].length);
      const fences = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm;
      const prose = body.replace(fences, '');
      assert.doesNotMatch(prose, /^ {0,3}#\s|^> (?:返回|Back to) \[README\]/m, name);
      const links = prose.replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, 'code');
      assert.doesNotMatch(links, /\]\((?!https?:\/\/)[^)\s]*\.md(?:#[^)]*)?\)/, name);
      if (slug === 'index') {
        for (const child of [...guides, 'changelog']) assert.ok(body.includes('href="' + route(locale, child) + '"'), child);
        for (const ext of externalGuides) {
          assert.ok(body.includes(`github.com/xmtlzzz/dsh-any-agent/blob/main/docs/${locale ? 'en' : 'zh'}/${ext}.md`), ext);
        }
      } else if (conciseGuides.has(slug)) {
        assert.ok(body.includes('class="docs-github-more"'), name);
        assert.ok(body.includes(`github.com/xmtlzzz/dsh-any-agent/blob/main/${original(locale, slug)}`), name);
      } else if (slug === 'changelog') {
        const versionHeads = body.match(/^## \[\d/gm) ?? [];
        assert.equal(versionHeads.length, 5, name);
        assert.ok(body.includes('class="docs-github-more"'), name);
      } else if (slug === 'compatibility') {
        assert.ok(body.includes('class="docs-github-more"'), name);
        assert.ok(body.includes(`github.com/xmtlzzz/dsh-any-agent/blob/main/${original(locale, slug)}`), name);
      } else {
        const input = (await readFile(join(root, '..', original(locale, slug)), 'utf8')).replaceAll('\r\n', '\n');
        assert.deepEqual(body.match(fences), input.match(fences), name);
        if (slug === 'architecture') {
          const heading = input.match(/^# (.+)$/m)[1];
          assert.ok(body.startsWith('## ' + heading + '\n'), name);
        }
      }
    }
  }
});

async function documents() {
  const files = await readdir(join(dist, 'docs'), { recursive: true });
  const html = new Map();
  for (const file of files.filter(file => file.endsWith('.html'))) {
    html.set('/docs/' + file.split(sep).join('/'), await read('docs/' + file));
  }
  return html;
}

function decodeEntities(text) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return text.replace(/&(amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, (_, code) => {
    if (code[0] !== '#') return named[code.toLowerCase()];
    return String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
  });
}

function values(markup, attribute) {
  const pattern = new RegExp(`\\s${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'gi');
  return Array.from(markup.matchAll(pattern), match => decodeEntities(match[1] ?? match[2] ?? match[3]));
}

test('both locales have every page, one page title, and a Pagefind search index', async () => {
  const html = await documents();
  assert.ok(!html.has('/docs/404.html'), 'the site serves the shared bilingual 404 page');
  for (const ext of externalGuides) {
    assert.ok(!html.has(`/docs/${ext}/index.html`), `${ext} belongs on GitHub`);
    assert.ok(!html.has(`/docs/en/${ext}/index.html`), `en/${ext} belongs on GitHub`);
  }
  for (const locale of locales) {
    for (const slug of slugs) {
      const path = route(locale, slug) + 'index.html';
      const page = html.get(path);
      assert.ok(page, path);
      assert.equal(page.match(/<h1\b/gi)?.length, 1, path);
    }
  }
  const search = await readdir(join(dist, 'docs/pagefind'), { recursive: true });
  assert.ok(search.includes('pagefind.js'));
  assert.ok(search.some(file => /\.(?:pf_meta|wasm)$/.test(file)));
  for (const [locale, dir] of [['', 'zh'], ['en/', 'en']]) {
    for (const slug of slugs) {
      const rawPath = join(dist, 'docs/raw', dir, slug + '.md');
      assert.ok((await stat(rawPath)).isFile(), rawPath);
      const page = html.get(route(locale, slug) + 'index.html');
      assert.match(page, new RegExp(`data-copy-md="/docs/raw/${dir}/${slug}\\.md"`));
      assert.match(page, /id="docs-open-trigger"/);
      assert.match(page, /id="docs-sidebar-toggle"/);
      assert.doesNotMatch(page, /<starlight-(?:theme|lang)-select>/);
      if (dir === 'en') {
        assert.doesNotMatch(page, /title="复制到剪贴板"|data-copied="已复制！"/);
      }
    }
  }
});

test('documentation links, assets, and decoded fragment IDs resolve from every page', async () => {
  const html = await documents();
  html.set('/index.html', await read('index.html'));
  html.set('/en/index.html', await read('en/index.html'));
  const ids = new Map();
  const checked = new Set();
  for (const [from, page] of html) {
    const markup = page.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    for (const href of values(markup, 'href')) {
      const target = new URL(href, new URL(from.replace(/index\.html$/, ''), site));
      if (target.origin !== site.origin) continue;
      const path = decodeURIComponent(target.pathname);
      if (from.startsWith('/docs/') && !/^\/docs\/raw\/(?:zh|en)\/[a-z-]+\.md$/.test(path)) {
        assert.doesNotMatch(path, /\.md$/i, from + ' → ' + href);
      }
      if (!path.startsWith('/docs/') || checked.has(target.href)) continue;
      const file = path.endsWith('/') ? path + 'index.html' : path;
      const context = from + ' → ' + href;
      assert.ok(html.has(file) || (await stat(join(dist, file)).catch(() => null))?.isFile(), context);
      if (target.hash) {
        if (!ids.has(file)) ids.set(file, new Set(values(html.get(file) ?? await read(file), 'id')));
        assert.ok(ids.get(file).has(decodeURIComponent(target.hash.slice(1))), context);
      }
      checked.add(target.href);
    }
  }
});

test('public docs contain no build-machine paths or local preview addresses', async () => {
  // The guides and release notes deliberately document Windows paths (including a quoting bug).
  // Permit only path tokens already published in the corresponding repository source.
  const tokens = text => text.match(/[CD]:\\(?:Program Files\\)?[^\s\x00-\x1f\x7f<>"'`&，、）)]*/gi) ?? [];
  for (const [file, html] of await documents()) {
    const [, locale = '', slug = 'index'] = /^\/docs\/(en\/)?(?:([\w-]+)\/)?index\.html$/.exec(file) ?? [];
    const input = await readFile(join(root, '..', original(locale, slug)), 'utf8');
    const examples = new Set(tokens(input));
    const rendered = decodeEntities(html.replace(/<\/?span\b[^>]*>/gi, ''));
    for (const path of tokens(rendered)) assert.ok(examples.has(path), file + ' contains ' + path);
    assert.doesNotMatch(html, /127\.0\.0\.1:8770/, file);
  }
});

test('home and docs CSPs cover their inline scripts and scope WASM to docs', async () => {
  const headers = await read('_headers');
  assert.doesNotMatch(headers, /\{\{[^}]*\}\}/);
  const blocks = new Map([...headers.matchAll(/^(\/\S*)\n((?:[ \t]+[^\n]+\n?)+)/gm)].map(m => [m[1], m[2]]));
  assert.doesNotMatch(blocks.get('/*'), /Content-Security-Policy/i);
  assert.match(blocks.get('/docs/_astro/*'), /^[ \t]+! Cache-Control\n[ \t]+Cache-Control: public, max-age=31536000, immutable$/m);
  const homeScript = (await read('index.html')).match(/<script>(try\{var t=[\s\S]*?)<\/script>/)[1];
  for (const path of ['/', '/index.html', '/en/', '/en/index.html', '/404.html']) {
    const policy = blocks.get(path);
    assert.ok(policy.includes(`script-src 'self' ${hash(homeScript)} https://static.cloudflareinsights.com;`), path);
    assert.doesNotMatch(policy, /wasm-unsafe-eval/);
  }
  const scripts = blocks.get('/docs/*').match(/script-src ([^;]+);/)[1].split(/\s+/);
  assert.ok(scripts.includes("'wasm-unsafe-eval'"));
  const inline = new Set();
  for (const [path, html] of await documents()) {
    for (const [, tag, content] of html.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/gi)) {
      if (/\ssrc(?:[\s=>])/i.test(tag)) continue;
      if (['application/ld+json', 'application/json', 'importmap'].includes(values(tag, 'type')[0]?.toLowerCase())) continue;
      inline.add(hash(content));
      assert.ok(scripts.includes(hash(content)), path + ' missing ' + hash(content));
    }
  }
  assert.ok(inline.size);
  assert.deepEqual(scripts.filter(token => token.startsWith("'sha256-")), [...inline].sort());
});

test('legacy redirects and the unified sitemap cover both locales', async () => {
  const redirects = await read('_redirects');
  assert.match(redirects, /^\/en\/docs\s+\/docs\/en\/\s+301$/m);
  assert.match(redirects, /^\/en\/docs\/\*\s+\/docs\/en\/:splat\s+301$/m);
  const files = await readdir(join(dist, 'docs'));
  assert.ok(!files.some(name => /^sitemap-.*\.xml$/.test(name)));
  const sitemap = await read('sitemap.xml');
  const entries = new Map([...sitemap.matchAll(/<url>\s*<loc>([^<]+)<\/loc>([\s\S]*?)<\/url>/g)].map(m => [m[1], m[2]]));
  const pairs = [['/', '/en/'], ...slugs.map(slug => locales.map(locale => route(locale, slug)))];
  for (const [zh, en] of pairs) {
    for (const path of [zh, en]) {
      const alternates = entries.get(site.origin + path);
      assert.ok(alternates?.includes(`hreflang="zh-CN" href="${site.origin}${zh}"`), path);
      assert.ok(alternates.includes(`hreflang="en" href="${site.origin}${en}"`), path);
    }
  }
});

test('the built docs and homepage share theme preferences', async () => {
  const html = await documents();
  for (const locale of locales) {
    const page = html.get(route(locale, 'index') + 'index.html');
    assert.match(page, /localStorage\.getItem\('dsh-theme'\)/);
    assert.match(page, /localStorage\.setItem\('starlight-theme'/);
    assert.match(page, /localStorage\.removeItem\('dsh-theme'\)/);
  }
  const asset = (await readdir(join(dist, 'assets'))).find(file => /^app\.\w+\.mjs$/.test(file));
  const app = await read('assets/' + asset);
  for (const key of ['dsh-theme', 'starlight-theme']) assert.ok(app.includes(`localStorage.setItem('${key}',`));
});
