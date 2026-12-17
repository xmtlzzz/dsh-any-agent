import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncDocs } from './sync-docs.mjs';
import { RELEASES, RECENT_RELEASE_LIMIT } from '../src/releases.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist'), assets = join(dist, 'assets');
const docs = join(dist, 'docs');
const site = JSON.parse(await readFile(join(root, 'site.config.json'), 'utf8'));
const configuredURL = process.env.SITE_URL || site.url;
const origin = configuredURL ? new URL(configuredURL).origin : '';

await syncDocs();
const astroPackage = join(root, 'node_modules/astro/package.json');
let astro;
try {
  astro = JSON.parse(await readFile(astroPackage, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  throw Error('Astro is missing. Run npm --prefix website install before building the website.');
}
const astroBin = resolve(dirname(astroPackage), typeof astro.bin === 'string' ? astro.bin : astro.bin.astro);
const build = spawnSync(process.execPath, [astroBin, 'build', '--root', join(root, 'docs-app')], {
  cwd: root, stdio: 'inherit', env: { ...process.env, SITE_URL: configuredURL },
});
if (build.error) throw build.error;
if (build.status !== 0) throw Error(`Astro build failed (${build.signal || 'exit ' + build.status}).`);

await mkdir(assets, { recursive: true });
// Clean only known generated assets, never a computed recursive directory.
for (const name of await readdir(assets)) if (/^(?:app|demo|release|style)\.[a-f0-9]{10}\.(?:mjs|css)$/.test(name) || /^(?:hero|favicon|promo-poster|dashboard-(?:zh|en))\.[a-f0-9]{10}\.(?:jpg|svg|png)$/.test(name) || /^promo\.[a-f0-9]{10}\.mp4$/.test(name)) await unlink(join(assets, name));
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 10);
const base64 = value => createHash('sha256').update(value).digest('base64');
const demo = await readFile(join(root, 'src/demo.mjs'), 'utf8');
const demoName = `demo.${hash(demo)}.mjs`;
const release = await readFile(join(root, 'src/release.mjs'), 'utf8');
const releaseName = `release.${hash(release)}.mjs`;
const app = (await readFile(join(root, 'src/app.mjs'), 'utf8'))
  .replace("'./demo.mjs'", `'./${demoName}'`)
  .replace("'./release.mjs'", `'./${releaseName}'`);
const appName = `app.${hash(app)}.mjs`;
const css = await readFile(join(root, 'src/style.css'), 'utf8'), cssName = `style.${hash(css)}.css`;
const hero = await readFile(join(root, '../docs/brand/header.jpg'));
const heroName = `hero.${hash(hero)}.jpg`;
const dashboardZh = await readFile(join(root, '../docs/images/dashboard.zh.png'));
const dashboardZhName = `dashboard-zh.${hash(dashboardZh)}.png`;
const dashboardEn = await readFile(join(root, '../docs/images/dashboard.en.png'));
const dashboardEnName = `dashboard-en.${hash(dashboardEn)}.png`;
const favicon = await readFile(join(root, 'src/favicon.svg'));
const faviconName = `favicon.${hash(favicon)}.svg`;
// Promo video: a web-sized encode of video/out/dsh-any-agent-promo.mp4 (see video/README.md),
// committed under src/media so the site builds without rendering the video.
const promo = await readFile(join(root, 'src/media/promo.mp4'));
const promoName = `promo.${hash(promo)}.mp4`;
const promoPoster = await readFile(join(root, 'src/media/promo-poster.jpg'));
const promoPosterName = `promo-poster.${hash(promoPoster)}.jpg`;
const pkg = JSON.parse(await readFile(join(root, '../package.json'), 'utf8'));

// Pre-paint theme: avoid a dark flash for light-system users. The CSP hash is
// inserted into dist/_headers, so this stays compatible with script-src 'self'.
const themeScript = "try{var t=localStorage.getItem('dsh-theme');if(t!=='light'&&t!=='dark')t=localStorage.getItem('starlight-theme');if(t!=='light'&&t!=='dark')t=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';document.documentElement.dataset.theme=t;}catch(e){}";
const themeHash = `'sha256-${base64(themeScript)}'`;

const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const inlineMarkup = value => escapeHtml(value).replace(/`([^`]+)`/g, '<code>$1</code>');

/** Render the homepage's brief release timeline (newest first, capped at RECENT_RELEASE_LIMIT). */
function renderReleases(lang, limit = RECENT_RELEASE_LIMIT) {
  return RELEASES.slice(0, limit).map((release, index) => {
    const copy = release[lang];
    const latest = index === 0;
    const badge = latest ? `<span class="latest-badge">${lang === 'en' ? 'Latest' : '最新'}</span>` : '';
    const highlights = copy.highlights.map(item => `<li>${inlineMarkup(item)}</li>`).join('');
    const tags = release.tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('');
    return [
      `<article class="release${latest ? ' is-latest' : ''}">`,
      '  <div class="release-marker" aria-hidden="true"></div>',
      '  <div class="release-head">',
      `    <div class="release-version"><span>${escapeHtml(release.version)}</span>${badge}</div>`,
      `    <time datetime="${escapeHtml(release.date)}">${escapeHtml(release.date)}</time>`,
      '  </div>',
      `  <p class="release-summary">${inlineMarkup(copy.summary)}</p>`,
      `  <ul class="release-list">${highlights}</ul>`,
      `  <div class="release-tags">${tags}</div>`,
      '</article>',
    ].join('\n');
  }).join('\n');
}

function render(template, lang) {
  const pageURL = lang === 'en' ? `${origin}/en/` : `${origin}/`;
  const canonical = origin ? `<link rel="canonical" href="${pageURL}">` : '';
  const hreflang = origin
    ? `<link rel="alternate" hreflang="zh-CN" href="${origin}/"><link rel="alternate" hreflang="en" href="${origin}/en/"><link rel="alternate" hreflang="x-default" href="${origin}/">`
    : '';
  const values = {
    YEAR: String(new Date().getFullYear()),
    STYLE: `/assets/${cssName}`,
    APP: `/assets/${appName}`,
    HERO: `/assets/${heroName}`,
    DASHBOARD: `/assets/${lang === 'en' ? dashboardEnName : dashboardZhName}`,
    RELEASES: renderReleases(lang),
    ICON: `/assets/${faviconName}`,
    VIDEO: `/assets/${promoName}`,
    VIDEO_POSTER: `/assets/${promoPosterName}`,
    OG_IMAGE: `${origin}/assets/${heroName}`,
    CANONICAL_URL: pageURL,
    CANONICAL: canonical,
    HREFLANG: hreflang,
    THEME_SCRIPT: themeScript,
  };
  let out = template;
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{{${key}}}`, value);
  if (/\{\{\w+\}\}/.test(out)) throw Error(`Unresolved build template (${lang})`);
  return out;
}

const zhTemplate = await readFile(join(root, 'src/index.html'), 'utf8');
const enTemplate = await readFile(join(root, 'src/index.en.html'), 'utf8');
const docHashes = new Set();
const routes = new Set(['/', '/en/']);
for (const file of await readdir(docs, { recursive: true })) {
  if (/^sitemap-[^/\\]+\.xml$/.test(file)) {
    await unlink(join(docs, file));
    continue;
  }
  if (!file.endsWith('.html')) continue;
  const path = join(docs, file);
  const markup = await readFile(path, 'utf8');
  // Starlight may advertise its own generated sitemap from the document head,
  // Markdown tables need a rounded scroll container to keep full width on desktop,
  // and Expressive Code copy tooltips follow the root locale unless localized for /en/.
  const isEnDoc = file === 'en/index.html' || file.startsWith(`en${sep}`);
  let html = markup
    .replace(/(<link\b[^>]*?\shref=["'])(?:[^"']*\/)?sitemap-[^/"']+\.xml(["'])/gi, '$1/sitemap.xml$2')
    .replace(/(?<!<div class="docs-table-wrap">)<table\b[\s\S]*?<\/table>/gi, table => `<div class="docs-table-wrap">${table}</div>`);
  if (isEnDoc) {
    html = html
      .replaceAll('title="复制到剪贴板"', 'title="Copy to clipboard"')
      .replaceAll('data-copied="已复制！"', 'data-copied="Copied!"');
  }
  if (html !== markup) await writeFile(path, html);
  for (const [, attributes, body] of html.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = new Map();
    for (const [, key, double, single, bare] of attributes.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs.set(key.toLowerCase(), (double ?? single ?? bare ?? '').trim().toLowerCase());
    }
    if (attrs.has('src') || ['application/ld+json', 'application/json', 'importmap'].includes(attrs.get('type'))) continue;
    docHashes.add(`'sha256-${base64(body)}'`);
  }
  const url = '/docs/' + file.split(sep).join('/');
  if (url.endsWith('/index.html')) routes.add(url.slice(0, -'index.html'.length));
}
const headers = (await readFile(join(root, 'src/_headers'), 'utf8'))
  .replaceAll('{{THEME_SCRIPT_HASH}}', themeHash)
  .replaceAll('{{DOCS_SCRIPT_HASHES}}', [...docHashes].sort().join(' '));
if (/\{\{[^}]*\}\}/.test(headers)) throw Error('Unresolved _headers template');
await mkdir(join(dist, 'en'), { recursive: true });

const entries = [...routes].sort().map(route => {
  const zh = route.replace(/^\/en\/$/, '/').replace(/^\/docs\/en\//, '/docs/');
  const en = zh === '/' ? '/en/' : zh.replace('/docs/', '/docs/en/');
  if (!routes.has(zh) || !routes.has(en)) throw Error(`Missing sitemap translation for ${route}`);
  return `<url><loc>${origin}${route}</loc><xhtml:link rel="alternate" hreflang="zh-CN" href="${origin}${zh}"/><xhtml:link rel="alternate" hreflang="en" href="${origin}${en}"/></url>`;
});
const sitemap = origin ? `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join('\n')}\n</urlset>\n` : null;

await Promise.all([
  writeFile(join(assets, demoName), demo),
  writeFile(join(assets, releaseName), release),
  writeFile(join(assets, appName), app),
  writeFile(join(assets, cssName), css),
  writeFile(join(dist, 'index.html'), render(zhTemplate, 'zh')),
  writeFile(join(dist, 'en/index.html'), render(enTemplate, 'en')),
  writeFile(join(assets, heroName), hero),
  writeFile(join(assets, dashboardZhName), dashboardZh),
  writeFile(join(assets, dashboardEnName), dashboardEn),
  writeFile(join(assets, faviconName), favicon),
  writeFile(join(assets, promoName), promo),
  writeFile(join(assets, promoPosterName), promoPoster),
  writeFile(join(dist, '_headers'), headers),
  writeFile(join(dist, '_redirects'), '/en/docs /docs/en/ 301\n/en/docs/* /docs/en/:splat 301\n'),
  // Source policy for the origin. Cloudflare Managed robots / Content Signals
  // may be prepended in production; mirror that policy here so non-Cloudflare
  // hosts and the repository agree instead of drifting.
  writeFile(
    join(dist, 'robots.txt'),
    '# Origin policy. Cloudflare may prepend Managed content in production.\n' +
      'User-agent: *\nAllow: /\nContent-Signal: search=yes, ai-train=no, use=reference\n\n' +
      'User-agent: Amazonbot\nDisallow: /\n\n' +
      'User-agent: Applebot-Extended\nDisallow: /\n\n' +
      'User-agent: Bytespider\nDisallow: /\n\n' +
      'User-agent: CCBot\nDisallow: /\n\n' +
      'User-agent: ClaudeBot\nDisallow: /\n\n' +
      'User-agent: Diffbot\nDisallow: /\n\n' +
      'User-agent: Google-Extended\nDisallow: /\n\n' +
      'User-agent: GPTBot\nDisallow: /\n\n' +
      'User-agent: omgili\nDisallow: /\n\n' +
      'User-agent: anthropic-ai\nDisallow: /\n\n' +
      'User-agent: Claude-Web\nDisallow: /\n\n' +
      'User-agent: cohere-ai\nDisallow: /\n\n' +
      'User-agent: MistralAI-Training\nDisallow: /\n\n' +
      'User-agent: meta-externalagent\nDisallow: /\n\n' +
      'User-agent: GoogleOther\nDisallow: /\n\n' +
      'User-agent: Baiduspider\nDisallow: /\n\n' +
      'User-agent: PetalBot\nDisallow: /\n\n' +
      'User-agent: AwarioSmartBot\nUser-agent: AwarioRssBot\nDisallow: /\n\n' +
      'User-agent: Google-CloudVertexBot\nDisallow: /\n\n' +
      'User-agent: QualifiedBot\nDisallow: /\n\n' +
      'User-agent: Cotoyogi\nDisallow: /\n\n' +
      'User-agent: ICC-Crawler\nDisallow: /\n\n' +
      'User-agent: atlassian-bot\nDisallow: /\n\n' +
      'User-agent: FishBot\nDisallow: /\n\n' +
      'User-agent: BorderxBot\nDisallow: /\n\n' +
      'User-agent: NavuBot\nDisallow: /\n\n' +
      'User-agent: SemrushBot-SWA\nDisallow: /\n\n' +
      'User-agent: WARDBot\nDisallow: /\n\n' +
      'User-agent: magpie-crawler\nDisallow: /\n\n' +
      'User-agent: KimiBot\nDisallow: /\n\n' +
      'User-agent: CitibotSiteCrawler\nDisallow: /\n\n' +
      (origin ? `Sitemap: ${origin}/sitemap.xml\n` : ''),
  ),
  writeFile(
    join(dist, '404.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>页面未找到 · Page not found · dsh-any-agent</title><link rel="stylesheet" href="/assets/' +
      cssName +
      '"></head><body><main class="wrap" style="padding:12vh 24px;max-width:720px"><p class="tiny-label">404 · NOT FOUND</p><h1>这条路还没有任务。 / This path has no task yet.</h1><p>你访问的页面不存在，或者已经被移动。 / The page does not exist or has moved.</p><p><a class="button primary" href="/">返回 dsh-any-agent 首页 →</a> <a class="button secondary" href="/docs/">查看文档 →</a> <a class="button secondary" href="/en/">English home →</a></p></main></body></html>',
  ),
]);
if (sitemap) await writeFile(join(dist, 'sitemap.xml'), sitemap);
else await unlink(join(dist, 'sitemap.xml')).catch(error => { if (error.code !== 'ENOENT') throw error; });
const files = await readdir(assets);
console.log(`Built dsh-any-agent v${pkg.version}: ${files.length} static assets → ${dist} (zh + en)`);
