#!/usr/bin/env node
/**
 * 每周分发指标快照（零依赖，Node >= 22.15）。
 *
 * 一次抓取并打印：
 *   - npm 下载：last-week / last-month / 最近 N 天逐日合计 / 上周各版本分布
 *   - GitHub 流量：近 14 天 views 与 clones（uniques 更接近真人；clones 会混入自家 CI checkout）
 *
 * 用法：
 *   node scripts/metrics-snapshot.mjs                 # 打印 Markdown 摘要（默认最近 14 天）
 *   node scripts/metrics-snapshot.mjs --days 30       # npm 逐日窗口改成 30 天
 *   node scripts/metrics-snapshot.mjs --json          # 只打印 JSON
 *   node scripts/metrics-snapshot.mjs --out metrics/2026-12-29.json
 *
 * GitHub 流量需要认证：优先用 GITHUB_TOKEN 环境变量，否则调用本机已登录的 `gh api`。
 * 两者都没有时 npm 部分照常输出，GitHub 部分记为 error。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const PACKAGE = 'dsh-any-agent';
const REPO = 'xmtlzzz/dsh-any-agent';

/**
 * @typedef {object} Snapshot
 * @property {string} fetched_at
 * @property {string} package
 * @property {Record<string, any>} npm
 * @property {Record<string, any>} github
 */

/**
 * @param {string} url
 * @param {{ headers?: Record<string, string> }} [options]
 * @returns {Promise<any>}
 */
async function getJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'dsh-any-agent-metrics', ...options.headers },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

/**
 * GitHub API：有 GITHUB_TOKEN 就直接 fetch，否则用本机已登录的 gh CLI。
 * @param {string} path
 * @returns {Promise<any>}
 */
async function githubGet(path) {
  const token = process.env.GITHUB_TOKEN;
  if (token) {
    return getJson(`https://api.github.com/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    });
  }
  const out = execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out);
}

/**
 * @param {Date} date
 * @returns {string}
 */
function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

/**
 * @param {string[]} argv
 * @returns {{ days: number, out: string, jsonOnly: boolean }}
 */
function parseArgs(argv) {
  let days = 14;
  let out = '';
  let jsonOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') jsonOnly = true;
    else if (arg === '--out') {
      out = argv[i + 1] ?? '';
      if (!out) {
        console.error('--out needs a file path');
        process.exit(2);
      }
      i += 1;
    } else if (arg === '--days') {
      days = Number(argv[i + 1]);
      if (!Number.isInteger(days) || days < 1 || days > 90) {
        console.error('--days must be an integer between 1 and 90');
        process.exit(2);
      }
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/metrics-snapshot.mjs [--days 1-90] [--out FILE] [--json]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return { days, out, jsonOnly };
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {Snapshot} snapshot
 * @returns {string}
 */
function renderMarkdown(snapshot) {
  const lines = [`## ${snapshot.package} metrics — ${snapshot.fetched_at.slice(0, 10)}`];
  const npm = snapshot.npm;
  if (npm.error) {
    lines.push(`- npm: unavailable (${npm.error})`);
  } else {
    lines.push(
      `- npm downloads: last-week **${npm.last_week}**, last-month **${npm.last_month}**, ` +
        `${npm.window.days} days (${npm.window.start} → ${npm.window.end}) **${npm.window_downloads}**`,
    );
    /** @type {Array<[string, number]>} */
    const top = [];
    for (const [version, count] of Object.entries(npm.versions_last_week)) top.push([version, Number(count)]);
    top.sort((a, b) => b[1] - a[1]);
    top.splice(6);
    if (top.length) lines.push(`- npm versions last week: ${top.map(([version, count]) => `\`${version}\` ${count}`).join(', ')}`);
  }
  const github = snapshot.github;
  if (github.error) {
    lines.push(`- GitHub traffic: unavailable (${github.error})`);
  } else {
    lines.push(
      `- GitHub traffic (last ${github.traffic_days} days): views **${github.views.count}** / ` +
        `**${github.views.uniques}** unique; clones **${github.clones.count}** / **${github.clones.uniques}** unique ` +
        '(clones include Actions checkouts)',
    );
  }
  return lines.join('\n');
}

const { days, out, jsonOnly } = parseArgs(process.argv.slice(2));
const now = new Date();
const end = isoDay(now);
const start = isoDay(new Date(now.getTime() - (days - 1) * 86400_000));

/** @type {Snapshot} */
const snapshot = { fetched_at: now.toISOString(), package: PACKAGE, npm: {}, github: {} };

try {
  const [week, month, range, versions] = await Promise.all([
    getJson(`https://api.npmjs.org/downloads/point/last-week/${PACKAGE}`),
    getJson(`https://api.npmjs.org/downloads/point/last-month/${PACKAGE}`),
    getJson(`https://api.npmjs.org/downloads/range/${start}:${end}/${PACKAGE}`),
    getJson(`https://api.npmjs.org/versions/${PACKAGE}/last-week`),
  ]);
  snapshot.npm = {
    last_week: week.downloads,
    last_month: month.downloads,
    window: { start: range.start, end: range.end, days: range.downloads.length },
    window_downloads: range.downloads.reduce((sum, row) => sum + row.downloads, 0),
    daily: range.downloads,
    versions_last_week: versions.downloads,
  };
} catch (error) {
  snapshot.npm = { error: errorMessage(error) };
}

try {
  const [views, clones] = await Promise.all([
    githubGet(`repos/${REPO}/traffic/views`),
    githubGet(`repos/${REPO}/traffic/clones`),
  ]);
  snapshot.github = {
    traffic_days: views.views?.length ?? clones.clones?.length ?? 0,
    views: { count: views.count, uniques: views.uniques },
    clones: { count: clones.count, uniques: clones.uniques },
    daily: { views: views.views, clones: clones.clones },
  };
} catch (error) {
  snapshot.github = { error: errorMessage(error) };
}

if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(snapshot, null, 2) + '\n');
}

if (jsonOnly) {
  console.log(JSON.stringify(snapshot, null, 2));
} else {
  console.log(renderMarkdown(snapshot));
  if (out) console.log(`\nJSON snapshot written to ${out}`);
}
