/**
 * `dsh-any-agent watch` / `dsh-any-agent dashboard` 两个子命令的入口。
 *
 * 两者都是**独立进程**、只读 live 事件流，与 MCP 服务进程无关：不碰写锁、不连 DSH、
 * 不需要服务在跑（没有事件时就显示空）。
 */

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LIVE_DIR, PKG_ROOT, STATE_FILE } from './config.mjs';
import { retryWinTransientSync, writeFileAtomic, writeJsonAtomic } from './fs-atomic.mjs';
import { findPosixExecutable, hostPath, windowsSystemExecutable } from './host-executable.mjs';
import { LiveTail, TEXT, detectLang, diffFrame, layoutFrame, renderText } from './live-view.mjs';
import { isPidAlive, readProcessStartTime, terminateVerifiedProcess } from './locks.mjs';
import { withRegistryLockSync } from './registry.mjs';
import { readConversationMeta } from './titles.mjs';

const BOOLEAN_FLAGS = new Set(['once', 'no-color', 'running', 'open', 'detach', 'serve-detached', 'help', 'h']);

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const body = a.slice(2);
      const eq = body.indexOf('=');
      const k = eq < 0 ? body : body.slice(0, eq);
      if (eq >= 0) flags[k] = body.slice(eq + 1);
      else if (!BOOLEAN_FLAGS.has(k) && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) flags[k] = args[++i];
      else flags[k] = true;
    } else positional.push(a);
  }
  return { flags, positional };
}

const intFlag = (v, d, min, max) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

export function makeTail(dir = LIVE_DIR, stateFile = STATE_FILE) {
  return new LiveTail(dir, {
    stateFile,
    readTitle: (id) => readConversationMeta(id)?.title ?? null,
  });
}

export const WATCH_USAGE = {
  zh: '用法: dsh-any-agent watch [会话id前缀] [--once] [--running] [--interval 毫秒] [--runs N] [--items N] [--no-color] [--lang zh|en]\n',
  en: 'usage: dsh-any-agent watch [conversation id prefix] [--once] [--running] [--interval ms] [--runs N] [--items N] [--no-color] [--lang zh|en]\n',
};

/** watch：终端里实时显示调用链（Ctrl+C 退出）。`--once` 打印一次就退出。 */
export async function runWatch(args, { out = process.stdout } = {}) {
  const { flags, positional } = parseFlags(args);
  const lang = detectLang(typeof flags.lang === 'string' ? flags.lang : null);
  if (flags.help || flags.h || args.includes('-h')) {
    out.write(WATCH_USAGE[lang]);
    return 0;
  }
  const tail = makeTail(typeof flags.dir === 'string' ? flags.dir : LIVE_DIR);
  const opts = {
    conv: positional[0] ?? null,
    runs: intFlag(flags.runs, 3, 1, 30),
    items: intFlag(flags.items, 12, 1, 300),
    color: !flags['no-color'] && Boolean(out.isTTY),
    lang,
    onlyRunning: Boolean(flags.running),
  };
  tail.poll();
  if (flags.once) {
    out.write(renderText(tail.view(), opts) + '\n');
    return 0;
  }
  const interval = intFlag(flags.interval, 500, 100, 10_000);
  const tty = Boolean(out.isTTY);
  const clock = () => new Date().toTimeString().slice(0, 8);
  const frameText = () => renderText(tail.view(), opts) + `\n\n\x1b[2m${TEXT[lang].footer(clock(), tail.dir)}\x1b[0m`;

  // ★ 在 TTY 上用"备用屏幕"原地刷新（同 top / htop）：每帧只重写变化的行。
  //   旧实现每次 `ESC[2J` 清屏，Windows Terminal 会把被清掉的整屏推进回滚区，
  //   往上一翻就是一摞重复的帧。备用屏幕没有回滚区，退出时原样恢复用户的终端。
  let prev = null;
  let lastText = '';
  const draw = (force = false) => {
    const text = frameText();
    if (!tty) {
      // 管道 / 重定向：没有光标控制，内容变了才追加一帧（去掉时间行再比较，免得每次都算变化）。
      const body = text.slice(0, text.lastIndexOf('\n\n'));
      if (body !== lastText) out.write(text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') + '\n\n');
      lastText = body;
      return;
    }
    const next = layoutFrame(text, { cols: out.columns ?? 120, rows: out.rows ?? 40, lang });
    const seq = diffFrame(force ? null : prev, next);
    if (seq) out.write(seq);
    prev = next;
  };
  const restore = () => {
    if (tty) out.write('\x1b[0m\x1b[?25h\x1b[?1049l');
  };
  if (tty) out.write('\x1b[?1049h\x1b[?25l');
  process.once('exit', restore);
  draw(true);
  const onResize = () => draw(true);
  if (tty) out.on?.('resize', onResize);
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      // 有新事件才重算；时间行每秒在变，所以每次都会写，但 diffFrame 只重写真正变了的那几行。
      tail.poll();
      draw();
    }, interval);
    const stop = () => {
      clearInterval(timer);
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  out.off?.('resize', onResize);
  restore();
  process.off('exit', restore);
  return 0;
}

export const DASHBOARD_USAGE = {
  zh: '用法: dsh-any-agent dashboard [--detach] [--port 端口] [--interval 毫秒] [--dir 路径] [--open] [--lang zh|en] [--conv ID] [--run ID] [--step N]\n' +
    '      dsh-any-agent dashboard --export 会话ID或唯一前缀 [--run ID] [--step N] [--out 路径|-] [--dir 路径] [--lang zh|en]\n' +
    '      dsh-any-agent dashboard status|stop [--lang zh|en]\n',
  en: 'usage: dsh-any-agent dashboard [--detach] [--port port] [--interval ms] [--dir path] [--open] [--lang zh|en] [--conv ID] [--run ID] [--step N]\n' +
    '       dsh-any-agent dashboard --export conversation-id-or-unique-prefix [--run ID] [--step N] [--out path|-] [--dir path] [--lang zh|en]\n' +
    '       dsh-any-agent dashboard status|stop [--lang zh|en]\n',
};

const DASHBOARD_BANNER = {
  zh: (url, dir) =>
    `DSH live dashboard（只读）\n  打开: ${url}\n  live 目录: ${dir}\n  链接里带一次性 token，只在本机 127.0.0.1 可访问；Ctrl+C 退出。\n`,
  en: (url, dir) =>
    `DSH live dashboard (read-only)\n  open: ${url}\n  live dir: ${dir}\n  The link carries a one-time token and only works on 127.0.0.1; Ctrl+C to quit.\n`,
};

/**
 * 用系统默认浏览器打开地址。失败不抛错（打印的地址照样能手动打开）。
 * Windows start takes a quoted window title before the quoted URL.
 */
export function openInBrowser(url, { platform = process.platform, spawnFn = undefined } = {}) {
  try {
    if (/[\r\n"%]/.test(url) || !['http:', 'https:'].includes(new URL(url).protocol)) return Promise.resolve(false);
  } catch { return Promise.resolve(false); }
  const { dirs, env } = hostPath(process.env, platform);
  const [cmd, args] =
    platform === 'win32'
      ? [windowsSystemExecutable('cmd.exe'), ['/d', '/v:off', '/c', 'start', '""', `"${url}"`]]
      : platform === 'darwin'
        ? ['/usr/bin/open', [url]]
        : [findPosixExecutable('xdg-open', dirs), [url]];
  if (!cmd) return Promise.resolve(false);
  return import('node:child_process')
    .then(({ spawn }) => {
      const child = (spawnFn ?? spawn)(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: platform === 'win32', env });
      child.on?.('error', () => {});
      child.unref?.();
      return true;
    })
    .catch(() => false);
}

function dashboardUrl(url, lang, flags) {
  const target = new URLSearchParams();
  for (const key of ['conv', 'run', 'step']) if (flags[key]) target.set(key, flags[key]);
  if (flags.run || flags.step) target.set('view', 'task');
  return `${url}&lang=${lang}${target.size ? '#' + target : ''}`;
}

async function exportDashboard(flags, lang, tail, out) {
  const { exportSnapshotHtml, snapshotFilename } = await import('./live-dashboard.mjs');
  const msg = (zh, en) => lang === 'en' ? en : zh;
  tail.poll();
  const view = tail.view();
  const ids = view.groups.flatMap((group) => group.conversations.map((c) => c.id));
  const prefix = flags.export;
  const matches = ids.includes(prefix) ? [prefix] : ids.filter((id) => id.startsWith(prefix));
  if (matches.length !== 1) throw new Error(matches.length
    ? msg(`会话前缀不唯一：${prefix}`, `Ambiguous conversation prefix: ${prefix}`)
    : msg(`未找到会话：${prefix}`, `Conversation not found: ${prefix}`));
  const [conv] = matches;
  const snapshot = exportSnapshotHtml(view, { conv, run: flags.run, step: flags.step, lang });
  if (snapshot === null) throw new Error(msg(`未找到回合：${flags.run}`, `Run not found: ${flags.run}`));
  if (flags.out === '-') {
    // Flush the full document before the bin entry point calls process.exit().
    if (out === process.stdout) await new Promise((done) => process.stdout.write(snapshot, done));
    else out.write(snapshot);
  } else {
    const file = resolve(flags.out ?? snapshotFilename(flags.run ?? conv));
    writeFileAtomic(file, snapshot, { mode: 0o600 });
    out.write(msg(`已导出 ${file}\n`, `Exported ${file}\n`));
  }
  return 0;
}

function readDashboardState(file) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let data;
  try { data = JSON.parse(raw); } catch { /* Treat malformed records as stale. */ }
  const valid = Number.isSafeInteger(data?.pid) && data.pid > 0 && Number.isFinite(data.start_time) && data.start_time > 0 &&
    Number.isInteger(data.port) && data.port > 0 && data.port <= 65535 && /^[\w-]{24}$/.test(data.token) &&
    typeof data.dir === 'string' && data.dir && Number.isFinite(Date.parse(data.started_at));
  return { raw, data: valid ? data : null };
}

async function dashboardIdentity(data) {
  if (!data || !isPidAlive(data.pid)) return 'stale';
  const started = await readProcessStartTime(data.pid);
  if (started === data.start_time) return 'running';
  return started === null && isPidAlive(data.pid) ? 'unverified' : 'stale';
}

const localDashboardUrl = (data) => `http://127.0.0.1:${data.port}/?t=${data.token}`;
const comparablePath = (dir) => process.platform === 'win32' ? dir.toLowerCase() : dir;

async function dashboardHealthy(data) {
  try {
    const url = new URL('/api/view', localDashboardUrl(data));
    url.searchParams.set('t', data.token);
    const res = await fetch(url, { signal: AbortSignal.timeout(750), redirect: 'error' });
    await res.body?.cancel();
    return res.status === 200;
  } catch { return false; }
}

// Compare under the same lock used to publish a detached instance. Another
// command can replace the record while process identity or HTTP is checked.
function removeDashboardState(file, record, terminate = false) {
  return withRegistryLockSync(file, () => {
    if (readDashboardState(file)?.raw !== record.raw) return false;
    if (terminate) {
      const result = terminateVerifiedProcess(record.data.pid, record.data.start_time);
      if (!result.killed && isPidAlive(record.data.pid)) throw new Error(result.reason);
    }
    retryWinTransientSync(() => unlinkSync(file), 250);
    return true;
  });
}

async function manageDashboard(action, file, lang, out, err) {
  const msg = (zh, en) => lang === 'en' ? en : zh;
  for (;;) {
    const record = readDashboardState(file);
    if (!record) break;
    const identity = await dashboardIdentity(record.data);
    if (identity === 'unverified') {
      err.write(msg('无法核实后台看板进程。\n', 'Could not verify the detached dashboard process.\n'));
      return 0;
    }
    if (identity === 'running' && action === 'status') {
      const { pid, dir, started_at } = record.data;
      const url = dashboardUrl(localDashboardUrl(record.data), lang, {});
      out.write(msg(`看板运行中 · PID ${pid}\n  打开: ${url}\n  live 目录: ${dir}\n  启动时间: ${started_at}\n`,
        `Dashboard running · PID ${pid}\n  open: ${url}\n  live dir: ${dir}\n  started at: ${started_at}\n`));
      return 0;
    }
    if (removeDashboardState(file, record, identity === 'running')) break;
  }
  out.write(msg('后台看板已停止。\n', 'Detached dashboard stopped.\n'));
  return 0;
}

async function detachDashboard(file, stateFile, dir, port, pollMs) {
  const matches = (data) => comparablePath(data.dir) === comparablePath(dir);
  for (;;) {
    const record = readDashboardState(file);
    if (!record) break;
    const identity = await dashboardIdentity(record.data);
    if (identity === 'unverified') return null;
    if (identity === 'running' && matches(record.data) && await dashboardHealthy(record.data)) return record.data;
    if (removeDashboardState(file, record, identity === 'running')) break;
  }
  const child = spawn(process.execPath, [join(PKG_ROOT, 'bin', 'dsh-any-agent.mjs'), 'dashboard', '--serve-detached',
    '--dir', dir, '--port', String(port), '--interval', String(pollMs)], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: stateFile === STATE_FILE ? process.env : { ...process.env, DSH_MCP_STATE: stateFile },
  });
  let spawnError;
  let readyPid;
  child.on('error', (error) => { spawnError = error; });
  child.unref();
  try {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      const data = readDashboardState(file)?.data;
      if (data && matches(data) && await dashboardIdentity(data) === 'running' && await dashboardHealthy(data)) {
        readyPid = data.pid;
        return data;
      }
      await delay(100);
    }
    return null;
  } finally {
    if (child.pid && readyPid !== child.pid) child.kill();
  }
}

async function serveDashboard(tail, port, pollMs, { file = null, onReady = undefined } = {}) {
  const { startDashboard } = await import('./live-dashboard.mjs');
  const dash = await startDashboard({ tail, port, pollMs });
  let stopping = false;
  let stop;
  const stopped = new Promise((done) => { stop = () => { stopping = true; done(undefined); }; });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let record;
  try {
    if (file) {
      const start_time = await readProcessStartTime(process.pid);
      if (stopping) return 0;
      if (start_time === null) return 1;
      const data = { pid: process.pid, start_time, port: dash.port, token: dash.token, dir: tail.dir, started_at: new Date(start_time).toISOString() };
      mkdirSync(dirname(file), { recursive: true });
      const claimed = withRegistryLockSync(file, () => {
        if (readDashboardState(file)) return false;
        writeJsonAtomic(file, data, { mode: 0o600, exclusive: true });
        return true;
      });
      if (!claimed) return 0;
      record = { raw: JSON.stringify(data, null, 2), data };
    } else {
      await onReady(dash.url);
    }
    await stopped;
    return 0;
  } finally {
    await dash.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (record) removeDashboardState(file, record);
  }
}

async function findRunningDetached(file, dir) {
  const record = readDashboardState(file);
  if (!record?.data) return null;
  if (comparablePath(record.data.dir) !== comparablePath(dir)) return null;
  if (await dashboardIdentity(record.data) !== 'running') return null;
  return (await dashboardHealthy(record.data)) ? record.data : null;
}

/** Dashboard entry point. Foreground mode never writes dashboard.json; --open reuses a healthy detached instance for the same dir unless --port is explicit. */
export async function runDashboard(args, { out = process.stdout, err = process.stderr, stateFile = STATE_FILE, openUrl = openInBrowser } = {}) {
  const { flags, positional } = parseFlags(args);
  const lang = detectLang(typeof flags.lang === 'string' ? flags.lang : null);
  if (flags.help || flags.h || args.includes('-h')) {
    out.write(DASHBOARD_USAGE[lang]);
    return 0;
  }
  const msg = (zh, en) => lang === 'en' ? en : zh;
  const [action] = positional;
  if (positional.length > 1 || (action && !['status', 'stop'].includes(action)) ||
      [action, flags.export, flags.detach, flags['serve-detached']].filter(Boolean).length > 1) {
    err.write(DASHBOARD_USAGE[lang]);
    return 1;
  }
  try {
    for (const key of ['conv', 'run', 'step', 'export', 'out', 'dir']) {
      if (Object.hasOwn(flags, key) && (typeof flags[key] !== 'string' || !flags[key].trim())) {
        throw new Error(msg(`--${key} 需要参数`, `--${key} requires a value`));
      }
    }
    if (flags.step && (!/^\d+$/.test(flags.step) || !Number.isSafeInteger(Number(flags.step)) || Number(flags.step) < 1)) {
      throw new Error(msg('--step 需要正整数', '--step requires a positive integer'));
    }
    const file = join(dirname(stateFile), 'dashboard.json');
    if (action) return await manageDashboard(action, file, lang, out, err);
    const dir = resolve(flags.dir ?? LIVE_DIR);
    const tail = makeTail(dir, stateFile);
    if (flags.export) return await exportDashboard(flags, lang, tail, out);
    const port = intFlag(flags.port, 0, 0, 65535);
    const pollMs = intFlag(flags.interval, 500, 100, 10_000);
    if (flags.detach) {
      const data = await detachDashboard(file, stateFile, dir, port, pollMs);
      if (!data) throw new Error(msg('无法启动或核实后台看板。', 'Could not start or verify the detached dashboard.'));
      const url = dashboardUrl(localDashboardUrl(data), lang, flags);
      out.write(msg(`后台看板 · PID ${data.pid}\n  打开: ${url}\n`, `Detached dashboard · PID ${data.pid}\n  open: ${url}\n`));
      if (flags.open) await openUrl(url);
      return 0;
    }
    if (flags['serve-detached']) return await serveDashboard(tail, port, pollMs, { file });
    if (flags.open && !Object.hasOwn(flags, 'port')) {
      const running = await findRunningDetached(file, dir);
      if (running) {
        const url = dashboardUrl(localDashboardUrl(running), lang, flags);
        out.write(msg(`复用后台看板 · PID ${running.pid}\n  打开: ${url}\n`, `Reusing detached dashboard · PID ${running.pid}\n  open: ${url}\n`));
        await openUrl(url);
        return 0;
      }
    }
    return await serveDashboard(tail, port, pollMs, { onReady: async (baseUrl) => {
      const url = dashboardUrl(baseUrl, lang, flags);
      out.write(DASHBOARD_BANNER[lang](url, tail.dir));
      if (flags.open) await openUrl(url);
    } });
  } catch (error) {
    err.write(msg(`看板：${error.message}\n`, `Dashboard: ${error.message}\n`));
    return 1;
  }
}
