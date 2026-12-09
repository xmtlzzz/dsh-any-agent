import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { sidebar } from '../scripts/sync-docs.mjs';

const { url } = JSON.parse(readFileSync(new URL('../site.config.json', import.meta.url), 'utf8'));

// Runs inline in the head so returning visitors see their preferred theme & sidebar state before paint.
const themeBridge = `(() => {
  try {
    const root = document.documentElement;
    const explicit = value => value === 'light' || value === 'dark';
    const picker = () => localStorage.getItem('starlight-theme');
    const apply = value => {
      root.dataset.theme = explicit(value) ? value : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    };
    const mirror = () => {
      const value = picker();
      if (explicit(value)) localStorage.setItem('dsh-theme', value);
      else localStorage.removeItem('dsh-theme');
    };
    const stored = localStorage.getItem('dsh-theme');
    if (explicit(stored)) localStorage.setItem('starlight-theme', stored);
    apply(picker());
    mirror();
    if (localStorage.getItem('dsh-docs-sidebar') === 'collapsed') root.dataset.sidebar = 'collapsed';
    window.addEventListener('storage', event => {
      if (event.key === 'dsh-theme') {
        if (explicit(event.newValue)) localStorage.setItem('starlight-theme', event.newValue);
        else localStorage.removeItem('starlight-theme');
        apply(event.newValue);
        return;
      }
      if (event.key === 'starlight-theme' || event.key === null) {
        apply(picker());
        mirror();
      }
    });
  } catch {}
})();`;

export default defineConfig({
  site: process.env.SITE_URL || url,
  base: '/docs',
  outDir: '../dist/docs',
  trailingSlash: 'always',
  integrations: [
    starlight({
      disable404Route: true,
      lastUpdated: true,
      title: { 'zh-CN': 'dsh-any-agent 文档', en: 'dsh-any-agent Docs' },
      defaultLocale: 'root',
      locales: {
        root: { label: '简体中文', lang: 'zh-CN' },
        en: { label: 'English', lang: 'en' },
      },
      favicon: '/favicon.svg',
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/xmtlzzz/dsh-any-agent' }],
      pagefind: true,
      customCss: ['./src/styles/custom.css'],
      components: {
        SiteTitle: './src/components/SiteTitle.astro',
        PageTitle: './src/components/PageTitle.astro',
        ThemeSelect: './src/components/ThemeSelect.astro',
        LanguageSelect: './src/components/LanguageSelect.astro',
      },
      expressiveCode: { themes: ['github-dark-default', 'github-light-default'] },
      head: [{ tag: 'script', content: themeBridge }],
      sidebar,
    }),
  ],
});
