import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = resolve(import.meta.dirname, '../..');
const conciseRoot = join(repo, 'website/docs-app/src/concise');
const output = join(repo, 'website/docs-app/src/content/docs');
const rawOutput = join(repo, 'website/docs-app/public/raw');
const github = 'https://github.com/xmtlzzz/dsh-any-agent';

const CONCISE_SLUGS = new Set(['install', 'usage', 'caveats']);
const CHANGELOG_LIMIT = 5;
const COMPAT_ROW_LIMIT = 5;

// Minimal monochrome 16px Lucide-style SVG inner paths for sidebar items and overview cards.
export const iconPaths = {
  index: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/><path d="M8 7h6"/>',
  install: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  demo: '<polygon points="6 3 20 12 6 21 6 3"/>',
  usage: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  caveats: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  team: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  locking: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  security: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  reference: '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>',
  compatibility: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  limits: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  changelog: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  architecture: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  'live-view-design': '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  tests: '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>',
  release: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
};

// On-site concise user documentation pages (13 per locale).
export const pages = {
  index: {
    zh: ['文档总览', '快速安装 dsh-any-agent、掌握异步派活与旁路查看，按需跳转 GitHub 查阅完整工程文档。'],
    en: ['Overview', 'Install dsh-any-agent, master async dispatch and live view, or jump to GitHub for deep engineering docs.'],
  },
  install: {
    zh: ['安装与配置', '前置要求、三条命令完成注册、自检与常用维护开关。'],
    en: ['Install & Setup', 'Requirements, three-command registration, self-check, and maintenance commands.'],
  },
  demo: {
    zh: ['5 分钟案例', '从派活、中途插话到调用方复核验收的完整端到端示例。'],
    en: ['5-Minute Demo', 'End-to-end walkthrough of dispatch, mid-turn interject, and caller review.'],
  },
  usage: {
    zh: ['工具与用法', '异步派活与验收、Worktree 隔离、旁路看板与思考内容控制。'],
    en: ['Tools & Usage', 'Async dispatch and review, worktree isolation, live dashboard, and reasoning controls.'],
  },
  caveats: {
    zh: ['高频注意事项', '五条必看核心坑、运行边界与常见报错速查表。'],
    en: ['Key Caveats', 'Five must-know pitfalls, operational boundaries, and quick troubleshooting table.'],
  },
  locking: {
    zh: ['写锁机制', '四类写锁持有者、GUI 争用规则与安全接管（dsh_takeover）。'],
    en: ['Write Lock', 'Four lock holder classes, GUI contention rules, and safe takeover.'],
  },
  security: {
    zh: ['权限与隐私', '权限档位、审批策略、沙箱边界、GUI 可见性与日志留存。'],
    en: ['Permissions & Privacy', 'Permission tiers, approvals, sandbox boundaries, GUI visibility, and logging.'],
  },
  team: {
    zh: ['团队模式', '按需启用、验证与撤销团队模式及各客户端配置细节。'],
    en: ['Team Mode', 'Opt-in team mode behavior, verification, and rollback steps across clients.'],
  },
  reference: {
    zh: ['环境变量', '全部 DSH_MCP_* 配置开关、交互关系与默认值参考。'],
    en: ['Environment Variables', 'Complete reference for every DSH_MCP_* switch and its default value.'],
  },
  compatibility: {
    zh: ['兼容性矩阵', 'DSH 已验证版本区间、近期实测记录、对外契约与升级建议。'],
    en: ['Compatibility', 'Verified DSH version range, recent test records, contracts, and upgrade guidance.'],
  },
  limits: {
    zh: ['已知限制', '当前运行边界、使用约束与历史 profile 命名说明。'],
    en: ['Known Limitations', 'Current operational limits and history of the dsh-mcp profile name.'],
  },
  architecture: {
    zh: ['架构设计', '为什么选择 ACP 驱动长驻会话，以及与 CLI / SDK / 插件方案对比。'],
    en: ['Architecture', 'Why the server uses ACP over long-lived sessions versus CLI/SDK/plugin wrappers.'],
  },
  changelog: {
    zh: ['近期更新', '最近 5 个版本的新特性与修复摘要（完整历史见 GitHub）。'],
    en: ['Recent Releases', 'Highlights from the latest 5 releases (full history on GitHub).'],
  },
};

// Maintainer & deep-engineering docs hosted directly on GitHub to keep the website crisp and focused.
export const externalDocs = {
  tests: {
    zh: ['测试体系（GitHub）', '42 个离线套件与 15 个真实模型集成套件的完整覆盖明细。'],
    en: ['Test Suites (GitHub)', 'Complete coverage details for all 42 offline suites and 15 real-provider model suites.'],
  },
  'live-view-design': {
    zh: ['实时查看设计稿（GitHub）', '事件流 JSONL 协议契约、Token 来源与工程方案取舍 RFC。'],
    en: ['Live View Design RFC (GitHub)', 'Event-stream JSONL contract, token accounting sources, and design trade-offs.'],
  },
  release: {
    zh: ['发布流程（GitHub）', '维护者发版前门禁检查、升级实测与 npm / GitHub 发布清单。'],
    en: ['Release Process (GitHub)', 'Maintainer pre-release gates, upgrade checks, and npm / GitHub publishing checklist.'],
  },
};

export const groups = [
  { zh: '快速上手', en: 'Getting Started', slugs: ['index', 'install', 'demo'] },
  { zh: '核心指南', en: 'Core Guides', slugs: ['usage', 'caveats', 'locking', 'security', 'team'] },
  { zh: '参考与版本', en: 'Reference & Releases', slugs: ['reference', 'compatibility', 'limits', 'architecture', 'changelog'] },
];

export const groupBySlug = Object.fromEntries(
  groups.flatMap(group => group.slugs.map(slug => [slug, { zh: group.zh, en: group.en }])),
);

export const sidebar = groups.map(group => ({
  label: group.zh,
  translations: { en: group.en },
  items: group.slugs.map(slug => ({
    slug,
    label: pages[slug].zh[0],
    translations: { en: pages[slug].en[0] },
  })),
}));

function route(locale, slug = '') {
  return `/docs/${locale === 'en' ? 'en/' : ''}${slug ? slug + '/' : ''}`;
}

function githubDocUrl(locale, slug, hash = '') {
  return `${github}/blob/main/docs/${locale}/${slug}.md${hash}`;
}

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function gitUpdatedDate(source) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', source], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : '';
  } catch {
    return '';
  }
}

function rewriteTarget(target, locale) {
  const [, path, hash = ''] = /^([^#]*)(#.*)?$/.exec(target);
  if (path === '../../README.zh.md') return hash === '#快速开始' ? '/#install' : route('zh') + hash;
  if (path === '../../README.md') return hash === '#quick-start' ? '/en/#install' : route('en') + hash;
  const relative = path.replace(/^(?:\.\.\/\.\.\/|\.\/)/, '');
  if (relative === 'CHANGELOG.zh.md' || relative === 'CHANGELOG.md') {
    return route(relative === 'CHANGELOG.md' ? 'en' : 'zh', 'changelog') + hash;
  }
  const guide = /^(?:(?:(?:\.\.\/\.\.\/)?docs|\.\.)\/(en|zh)\/|\.\/)?([a-z-]+)\.md$/.exec(path);
  if (guide) {
    const targetLocale = guide[1] || locale;
    const slug = guide[2];
    if (Object.hasOwn(externalDocs, slug)) return githubDocUrl(targetLocale, slug, hash);
    if (slug !== 'index' && slug !== 'changelog' && Object.hasOwn(pages, slug)) {
      return route(targetLocale, slug) + hash;
    }
  }
  if (path.startsWith('../../')) return `${github}/${path.endsWith('/') ? 'tree' : 'blob'}/main/${relative}${hash}`;
  return target;
}

function rewriteLinks(prose, locale) {
  const spans = [];
  return prose
    .replace(/(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g, span => `\0${spans.push(span) - 1}\0`)
    .replace(/(\[[^\]\n]*\]\()([^\s()]+)(\))/g, (_, start, target, end) => start + rewriteTarget(target, locale) + end)
    .replace(/\0(\d+)\0/g, (_, i) => spans[i]);
}

const alternateTitles = {
  compatibility: /^Compatibility matrix$/i,
  demo: /^(?:5 分钟：|Five minutes:)/i,
  locking: /^(?:写锁：|The write lock:)/i,
  security: /^(?:权限|Permissions)$/i,
  team: /^(?:团队模式（按需开启）|Team mode \(opt-in\))$/i,
};

function transform(markdown, locale, slug) {
  const lines = markdown.replaceAll('\r\n', '\n').trimStart().split('\n');
  const back = /^> (?:返回|Back to) \[README\]\(\.\.\/\.\.\/README(?:\.zh)?\.md\)/;
  let inIntro = true;
  let first = true;
  let fence = '';
  let paragraph = [];
  const result = [];
  function flush() {
    if (paragraph.length) result.push(rewriteLinks(paragraph.join('\n'), locale));
    paragraph = [];
  }
  for (let line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence || marker) {
      flush();
      result.push(line);
      if (!fence) fence = marker[1];
      else if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      inIntro = first = false;
      continue;
    }
    if (inIntro && back.test(line)) continue;
    if (!line.trim()) {
      flush();
      result.push('');
      continue;
    }
    if (/^ {0,3}#\s/.test(line)) {
      const heading = line.replace(/^ {0,3}#\s+[^\p{L}\p{N}]*/u, '').trim();
      const duplicate = heading.toLowerCase() === pages[slug][locale][0].toLowerCase() || alternateTitles[slug]?.test(heading);
      if (first && duplicate) {
        first = false;
        continue;
      }
      line = line.replace('#', '##');
    }
    inIntro = first = false;
    paragraph.push(line);
  }
  flush();
  return result.join('\n').trim() + '\n';
}

function githubMoreCard(lead, linkLabel, href) {
  return `\n<div class="docs-github-more">\n  <strong>${escapeHtml(lead)}</strong>\n  <a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(linkLabel)} ↗</a>\n</div>\n`;
}

/** Keep only the latest CHANGELOG_LIMIT releases for fast scanning and crisp search relevance. */
function trimChangelog(markdown, locale) {
  const sections = markdown.split(/(?=^## \[)/m);
  const releases = sections.filter(part => /^## \[\d/.test(part));
  const kept = releases.slice(0, CHANGELOG_LIMIT).map(part => part.trimEnd());
  const total = releases.length;
  const file = locale === 'en' ? 'CHANGELOG.md' : 'CHANGELOG.zh.md';
  const href = `${github}/blob/main/${file}`;
  const intro = locale === 'en'
    ? `Showing the latest **${kept.length}** of **${total}** releases. For the complete version archive and compare links, view the full changelog on GitHub.`
    : `官网精选展示最近 **${kept.length}** 个版本（共 **${total}** 个发布版本）。完整历史变更与版本对比请查看 GitHub 原文。`;
  const more = locale === 'en'
    ? githubMoreCard(`Want all ${total} releases back to 0.1.0?`, 'View full CHANGELOG on GitHub', href)
    : githubMoreCard(`需要查阅从 0.1.0 至今全部 ${total} 个版本的完整变更？`, '在 GitHub 查看完整更新日志', href);
  return `${intro}\n\n${kept.join('\n\n')}\n${more}`;
}

/** Keep verified range + latest COMPAT_ROW_LIMIT matrix rows + all practical contract/runtime/upgrade sections. */
function trimCompatibility(markdown, locale) {
  const lines = markdown.split('\n');
  const out = [];
  let inVersionTable = false;
  let tableHeaderRows = 0;
  let dataRows = 0;
  let omittedRows = 0;
  for (const line of lines) {
    if (!inVersionTable && /^\| dsh-any-agent \|/.test(line)) {
      inVersionTable = true;
      tableHeaderRows = 1;
      out.push(line);
      continue;
    }
    if (inVersionTable) {
      if (line.startsWith('|')) {
        if (tableHeaderRows < 2) {
          tableHeaderRows += 1;
          out.push(line);
        } else if (dataRows < COMPAT_ROW_LIMIT) {
          dataRows += 1;
          out.push(line);
        } else {
          omittedRows += 1;
        }
        continue;
      }
      inVersionTable = false;
      if (omittedRows > 0) {
        const href = githubDocUrl(locale, 'compatibility');
        out.push(
          '',
          locale === 'en'
            ? githubMoreCard(
                `Showing the latest ${COMPAT_ROW_LIMIT} verification entries (${omittedRows} earlier records archived on GitHub).`,
                'View full historical compatibility matrix on GitHub',
                href,
              ).trim()
            : githubMoreCard(
                `此处展示最近 ${COMPAT_ROW_LIMIT} 条实测记录（另有 ${omittedRows} 条早期版本记录保留在 GitHub）。`,
                '在 GitHub 查看完整历史兼容性矩阵',
                href,
              ).trim(),
          '',
        );
      }
    }
    out.push(line);
  }
  return out.join('\n').trim() + '\n';
}

function renderCard(href, slug, title, description, { featured = false, external = false } = {}) {
  const icon = iconPaths[slug] || iconPaths.index;
  const cls = [
    'docs-card',
    featured ? 'docs-card-featured' : '',
    external ? 'docs-card-external' : '',
  ].filter(Boolean).join(' ');
  const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : '';
  const arrow = external ? '↗' : '→';
  return `<a class="${cls}" href="${href}"${attrs}><span class="docs-card-top"><span class="docs-card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></span><strong>${escapeHtml(title)}</strong><span class="docs-card-arrow" aria-hidden="true">${arrow}</span></span><span class="docs-card-desc">${escapeHtml(description)}</span></a>`;
}

function overview(locale) {
  const sections = groups.map((group, idx) => {
    const featured = idx === 0;
    const cards = group.slugs
      .filter(slug => slug !== 'index')
      .map(slug => {
        const [title, description] = pages[slug][locale];
        return renderCard(route(locale, slug), slug, title, description, { featured });
      })
      .join('\n');
    return `## ${group[locale]}\n\n<div class="docs-card-grid">\n${cards}\n</div>`;
  });

  const extHeading = locale === 'en' ? 'Deep Dives & Maintainers (GitHub)' : '完整工程与维护文档（GitHub）';
  const extCards = [
    ...Object.entries(externalDocs).map(([slug, meta]) => {
      const [title, description] = meta[locale];
      return renderCard(githubDocUrl(locale, slug), slug, title, description, { external: true });
    }),
    renderCard(
      `${github}/blob/main/${locale === 'en' ? 'CHANGELOG.md' : 'CHANGELOG.zh.md'}`,
      'changelog',
      locale === 'en' ? 'Full Changelog Archive (GitHub)' : '完整版本更新日志（GitHub）',
      locale === 'en'
        ? 'Every historical release note and version compare link since 0.1.0.'
        : '从 0.1.0 至今的全部历史发版说明与版本对比链接。',
      { external: true },
    ),
  ].join('\n');
  sections.push(`## ${extHeading}\n\n<div class="docs-card-grid">\n${extCards}\n</div>`);
  return sections.join('\n\n') + '\n';
}

function overviewRaw(locale) {
  const [title, description] = pages.index[locale];
  const sections = groups.map(group => {
    const links = group.slugs
      .filter(slug => slug !== 'index')
      .map(slug => {
        const [itemTitle, itemDesc] = pages[slug][locale];
        return `- [${itemTitle}](${route(locale, slug)}) — ${itemDesc}`;
      });
    return `## ${group[locale]}\n\n${links.join('\n')}`;
  });
  const extHeading = locale === 'en' ? 'Deep Dives & Maintainers (GitHub)' : '完整工程与维护文档（GitHub）';
  const extLinks = Object.entries(externalDocs).map(([slug, meta]) => {
    const [itemTitle, itemDesc] = meta[locale];
    return `- [${itemTitle}](${githubDocUrl(locale, slug)}) — ${itemDesc}`;
  });
  sections.push(`## ${extHeading}\n\n${extLinks.join('\n')}`);
  return `# ${title}\n\n${description}\n\n${sections.join('\n\n')}\n`;
}

export async function syncDocs() {
  const files = new Map();
  const rawFiles = new Map();
  const siteSlugs = Object.keys(pages);
  for (const locale of ['zh', 'en']) {
    const suffix = locale === 'zh' ? '.zh.md' : '.md';
    for (const slug of siteSlugs) {
      const repoSource = slug === 'index'
        ? 'README' + suffix
        : slug === 'changelog'
          ? 'CHANGELOG' + suffix
          : `docs/${locale}/${slug}.md`;
      const [title, description] = pages[slug][locale];
      const editUrl = `${github}/edit/main/${repoSource}`;
      const updated = gitUpdatedDate(repoSource);
      const frontmatter = { title, description, editUrl };
      if (updated) frontmatter.lastUpdated = updated;
      const metadata = Object.entries(frontmatter).map(([key, value]) =>
        key === 'lastUpdated' ? `${key}: ${value}` : `${key}: ${JSON.stringify(value)}`,
      );
      let body;
      let rawMarkdown;
      if (slug === 'index') {
        body = overview(locale);
        rawMarkdown = overviewRaw(locale);
      } else if (CONCISE_SLUGS.has(slug)) {
        const conciseText = await readFile(join(conciseRoot, locale, `${slug}.md`), 'utf8');
        body = conciseText.replaceAll('\r\n', '\n').trim() + '\n';
        rawMarkdown = `# ${title}\n\n${body}`;
      } else {
        const sourceText = await readFile(join(repo, repoSource), 'utf8');
        let transformed = transform(sourceText, locale, slug);
        if (slug === 'changelog') transformed = trimChangelog(transformed, locale);
        else if (slug === 'compatibility') transformed = trimCompatibility(transformed, locale);
        body = transformed;
        rawMarkdown = `# ${title}\n\n${body}`;
      }
      const name = `${locale === 'en' ? 'en/' : ''}${slug}.md`;
      files.set(name, `---\n${metadata.join('\n')}\n---\n\n${body}`);
      rawFiles.set(`${locale}/${slug}.md`, rawMarkdown);
    }
  }
  await Promise.all([
    rm(output, { recursive: true, force: true }),
    rm(rawOutput, { recursive: true, force: true }),
  ]);
  await Promise.all([
    mkdir(join(output, 'en'), { recursive: true }),
    mkdir(join(rawOutput, 'zh'), { recursive: true }),
    mkdir(join(rawOutput, 'en'), { recursive: true }),
  ]);
  await Promise.all([
    ...Array.from(files, ([name, body]) => writeFile(join(output, name), body)),
    ...Array.from(rawFiles, ([name, body]) => writeFile(join(rawOutput, name), body)),
  ]);
  return files.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(`Synced ${await syncDocs()} documentation pages.`);
}
