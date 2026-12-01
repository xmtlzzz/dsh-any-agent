/**
 * live 查看端回归：归并器、增量 tail、终端渲染、dashboard 安全边界。离线，不拉 DSH。
 */
import fs, { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { mock } from 'node:test';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { request } from 'node:http';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-live-view-'));
const liveDir = join(root, 'live=a=b');
process.env.DSH_HOME = join(root, 'home');
process.env.DSH_MCP_STATE = join(root, 'state.json');
process.env.DSH_MCP_LIVE_DIR = liveDir;

const { LiveState, LiveTail, splitLines, parseEvent, renderText, relToCwd, writerPid, displayWidth, clipLine, layoutFrame, diffFrame, fmtTokens, cacheHitRate, detectLang, TEXT } = await import(
  '../src/live-view.mjs'
);
const { startDashboard } = await import('../src/live-dashboard.mjs');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    const ok = fn();
    if (ok === false) throw new Error('断言为 false');
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

const ALIVE_W = `${process.pid}:aaaa`;
const DEAD_W = '999999999:dead';
let n = 0;
const ev = (conv, type, extra = {}) => ({ v: 1, ts: new Date(Date.now() + n).toISOString(), conv, w: ALIVE_W, n: ++n, type, ...extra });
const line = (e) => JSON.stringify(e) + '\n';
const writeEvents = (conv, list) => {
  mkdirSync(join(liveDir, conv), { recursive: true });
  appendFileSync(join(liveDir, conv, 'events.jsonl'), list.map(line).join(''));
};

function httpGet(port, path, { host = `127.0.0.1:${port}`, method = 'GET', sse = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        body += d;
        if (sse && body.includes('\n\ndata: ')) {
          const end = body.indexOf('\n\n', body.indexOf('data: '));
          if (end > 0) {
            req.destroy();
            resolve({ status: res.statusCode, headers: res.headers, body });
          }
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', (e) => (sse ? resolve({ status: 0, body: '' }) : reject(e)));
    req.end();
  });
}

try {
  console.log('\n[1] 行切分与解析');
  {
    const zh = Buffer.from('{"a":"中文"}\n{"b":1}\n{"c":"半', 'utf8');
    const cut = zh.subarray(0, zh.length - 2); // 把最后一个汉字切成半个
    const { lines, rest } = splitLines(cut);
    check('完整行原样解出，含中文', () => lines.length === 2 && JSON.parse(lines[0]).a === '中文');
    check('半行（含被切开的多字节字符）留在 rest', () => rest.length > 0 && !rest.includes(0x0a));
    check('坏行返回 null', () => parseEvent('{oops') === null && parseEvent('{"type":"x"}') === null);
    check('writerPid 解析', () => writerPid('123:ab') === 123 && writerPid('nope') === null);
  }

  console.log('\n[2] 归并：客户端 → 会话 → 回合 → 工具/审批');
  {
    const s = new LiveState();
    s.apply(ev('c1', 'conv.open', { cwd: 'D:/p', permission: 'workspace-write', client: 'claude-code', title_hint: '修登录' }));
    s.apply(ev('c1', 'run.start', { run: 'r1', turn: 1, via: 'send', client: 'claude-code', prompt_preview: '修登录' }));
    s.apply(ev('c1', 'tool', { run: 'r1', tool_call_id: 't1', name: 'read', status: 'in_progress', input_preview: 'src/a.ts' }));
    s.apply(ev('c1', 'tool', { run: 'r1', tool_call_id: 't1', status: 'completed', elapsed_ms: 12 }));
    s.apply(ev('c1', 'tool', { run: 'r1', tool_call_id: 't2', name: 'pwsh', status: 'in_progress' }));
    s.apply(ev('c1', 'approval', { run: 'r1', tool_call_id: 't2', mode: 'ask', approval_id: 'ap-1', escalation: 'danger-full-access' }));
    let v = s.view({ alive: () => true });
    const c = v.groups[0].conversations[0];
    const r = c.runs[0];
    check('第一层按客户端分组', () => v.groups.length === 1 && v.groups[0].client === 'claude-code' && v.groups[0].pid === process.pid);
    check('会话状态 running、标题取 title_hint', () => c.state === 'running' && c.title === '修登录');
    check('工具原地合并（同一 tool_call_id 一行）', () => r.items.filter((x) => x.kind === 'tool').length === 2 && r.items[0].status === 'completed' && r.items[0].input_preview === 'src/a.ts');
    check('当前工具 = 最后一个未结束的', () => r.current_tool === 'pwsh');
    check('待审批与提权计数', () => r.pending_approvals === 1 && r.escalations === 1 && v.totals.pending_approvals === 1 && v.totals.escalations === 1);
    s.apply(ev('c1', 'approval.decided', { approval_id: 'ap-1', by: 'caller', decision: 'allow', effective: 'selected' }));
    s.apply(ev('c1', 'run.end', { run: 'r1', status: 'done', duration_ms: 1234, tool_count: 2 }));
    v = s.view({ alive: () => true });
    const r2 = v.groups[0].conversations[0].runs[0];
    check('裁决挂回原审批', () => r2.items.find((x) => x.kind === 'approval').decided.decision === 'allow');
    check('回合结束：未结束的工具标为 unfinished，会话回到 idle', () => r2.items.find((x) => x.id === 't2').status === 'unfinished' && v.groups[0].conversations[0].state === 'idle');
    // 写者已退出、回合仍 running → interrupted
    const d = new LiveState();
    d.apply({ ...ev('c2', 'run.start', { run: 'r9' }), w: DEAD_W });
    const dv = d.view();
    check('写者进程已退出的回合显示为 interrupted', () => dv.groups[0].conversations[0].runs[0].status === 'interrupted' && dv.totals.running === 0);
    const q = new LiveState();
    q.apply(ev('c3', 'run.start', { run: 'r1' }));
    q.apply(ev('c3', 'run.queued', { run: 'r2', position: 1 }));
    check('有运行中的回合时会话是 running，即使后面还有排队', () => q.view({ alive: () => true }).groups[0].conversations[0].state === 'running');
    // token：回合增量挂到回合上；会话累计与上下文挂到会话上；总数汇总所有会话
    const u = new LiveState();
    u.apply(ev('c4', 'run.start', { run: 'r1' }));
    u.apply(ev('c4', 'usage', { run: 'r1', tokens: { input: 600, output: 60, cache_read: 4000, cache_write: 10 }, session_tokens: { input: 1600, output: 260, cache_read: 9000, cache_write: 10 }, context: { used: 7000, window: 1000000 } }));
    u.apply(ev('c4', 'run.end', { run: 'r1', status: 'done' }));
    u.apply(ev('c4', 'usage', { run: 'r1', final: true, tokens: { input: 800, output: 100, cache_read: 7000, cache_write: 10 }, session_tokens: { input: 1800, output: 300, cache_read: 12000, cache_write: 10 }, context: { used: 7400, window: 1000000 } }));
    u.apply(ev('c5', 'usage', { run: 'r9', tokens: { input: 5, output: 5, cache_read: 0, cache_write: 0 }, session_tokens: { input: 5, output: 5, cache_read: 0, cache_write: 0 } }));
    const uv = u.view({ alive: () => true });
    const c4 = uv.groups.flatMap((g) => g.conversations).find((x) => x.id === 'c4');
    check('最终 usage 覆盖回合内的中间值', () => c4.runs[0].tokens.input === 800 && c4.runs[0].tokens.output === 100);
    check('会话 token = DSH 累计，上下文取最新', () => c4.tokens.input === 1800 && c4.tokens.cache_read === 12000 && c4.context.used === 7400);
    check('顶部总数汇总所有会话', () => uv.totals.tokens.input === 1805 && uv.totals.tokens.output === 305);
    check('坏的 token 字段不报错、记为 0', () => {
      u.apply(ev('c4', 'usage', { run: 'r1', tokens: { input: 'x', output: -3 } }));
      const t = u.view({ alive: () => true }).groups.flatMap((g) => g.conversations).find((x) => x.id === 'c4').runs[0].tokens;
      return t.input === 0 && t.output === 0;
    });
    u.apply(ev('c4', 'usage', { run: 'r1', context: { used: 'bad', window: 200 } }));
    u.apply(ev('c4', 'usage', { run: 'r1', context: { used: 3, window: -1 } }));
    const ctx = u.convs.get('c4').context;
    check('invalid context windows are ignored and invalid usage becomes zero', () =>
      ctx.window === 200 && ctx.used === 0 && u.convs.get('c4').runs[0].context.used === 0);
    check('fmtTokens / 缓存命中率', () => fmtTokens(950) === '950' && fmtTokens(7256) === '7.3k' && fmtTokens(133451) === '133k' && fmtTokens(2835200) === '2.84M' && Math.abs(cacheHitRate({ input: 100, cache_read: 300, cache_write: 0, output: 1 }) - 0.75) < 1e-9);
    check('未知事件类型不报错', () => {
      d.apply(ev('c2', 'from.the.future', { run: 'r9' }));
      return true;
    });
    check('缺少 run 的事件不会创建回合，也不会阻断后续事件', () => {
      const state = new LiveState();
      for (const type of ['run.queued', 'run.start', 'run.end']) state.apply(ev('c', type));
      state.apply(ev('c', 'run.start', { run: 'valid' }));
      const runs = state.convs.get('c').runs;
      return runs.length === 1 && runs[0].run === 'valid';
    });
  }

  console.log('\n[3] 增量 tail：半行、滚动、删除');
  {
    writeEvents('c-tail', [ev('c-tail', 'run.start', { run: 'r1', client: 'codex' })]);
    const half = line(ev('c-tail', 'tool', { run: 'r1', tool_call_id: 't1', name: 'read', status: 'in_progress' }));
    appendFileSync(join(liveDir, 'c-tail', 'events.jsonl'), half.slice(0, 20));
    const tail = new LiveTail(liveDir);
    check('首次 poll 有变化', () => tail.poll() === true);
    check('半行不被当成事件', () => tail.view({ alive: () => true }).groups[0].conversations[0].runs[0].items.length === 0);
    appendFileSync(join(liveDir, 'c-tail', 'events.jsonl'), half.slice(20));
    check('补齐后读到这条工具', () => tail.poll() && tail.view({ alive: () => true }).groups[0].conversations[0].runs[0].items.length === 1);
    check('没有新内容时 poll 返回 false', () => tail.poll() === false);
    // 滚动：旧文件改名为 .1，新文件从头写
    const f = join(liveDir, 'c-tail', 'events.jsonl');
    const before = line(ev('c-tail', 'approval', { run: 'r1', approval_id: 'before' }));
    appendFileSync(f, before.slice(0, 20));
    tail.poll();
    appendFileSync(f, before.slice(20));
    renameSync(f, `${f}.1`);
    writeFileSync(f, line(ev('c-tail', 'approval', { run: 'r1', approval_id: 'after' })));
    tail.poll();
    check('轮转前后的审批各读一次，顺序不变', () =>
      tail.state.convs.get('c-tail').runs[0].items.filter((item) => item.kind === 'approval')
        .map((item) => item.approval_id).join(',') === 'before,after' && !tail.poll());
    appendFileSync(f, line(ev('c-tail', 'run.end', { run: 'r1', status: 'done' })));
    tail.poll();
    check('滚动后继续读新文件', () => tail.view({ alive: () => true }).groups[0].conversations[0].runs[0].status === 'done');
    const fresh = new LiveTail(liveDir);
    const readOld = fs.readSync;
    const partial = mock.method(fs, 'readSync', (fd, buf, off, len, pos) => readOld(fd, buf, off, Math.min(23, len), pos));
    syncBuiltinESMExports();
    try { fresh.poll(); } finally { partial.mock.restore(); syncBuiltinESMExports(); }
    fresh.poll();
    const fr = fresh.view({ alive: () => true }).groups[0].conversations[0].runs[0];
    check('新查看器先读 .1 旧档再读新文件，时间线完整', () => fr.items.length === 3 && fr.status === 'done');
    rmSync(join(liveDir, 'c-tail'), { recursive: true, force: true });
    check('会话目录被删（forget）后从视图移除', () => tail.poll() === true && tail.view().totals.conversations === 0);
    mkdirSync(join(liveDir, 'empty'));
    tail.poll();
    rmSync(join(liveDir, 'empty'), { recursive: true });
    tail.poll();
    check('deleted empty directories release their cursors', () => tail.files.size === 0);
    const none = new LiveTail(join(root, 'missing'));
    check('目录不存在时安静为空', () => none.poll() === false && none.view().totals.conversations === 0);

    writeEvents('c-1', [ev('c-1', 'conv.open', { title_hint: 'first' })]);
    writeEvents('c-10', [ev('c-10', 'approval', { run: 'r', approval_id: 'a' })]);
    const siblings = new LiveTail(liveDir);
    siblings.poll();
    rmSync(join(liveDir, 'c-1'), { recursive: true });
    siblings.poll();
    check('忘记 c-1 后清掉它的标题，且不会重放 c-10 的审批事件', () =>
      !siblings.titles.has('c-1') && siblings.state.convs.get('c-10').runs[0].items.length === 1);

    const short = new LiveTail(liveDir);
    const read = fs.readSync;
    const readLimits = [0, 7];
    const limited = mock.method(fs, 'readSync', (fd, buf, offset, length, pos) =>
      read(fd, buf, offset, Math.min(length, readLimits.shift() ?? length), pos));
    syncBuiltinESMExports();
    try {
      check('零字节与短读后仍能从实际偏移量读出完整事件', () =>
        !short.poll() && !short.poll() && short.poll() && short.state.convs.get('c-10').runs[0].items.length === 1);
    } finally {
      limited.mock.restore();
      syncBuiltinESMExports();
    }
  }

  console.log('\n[4] 终端渲染');
  {
    const s = new LiveState();
    s.apply(ev('abcdef123456', 'run.start', { run: 'run-x', via: 'queue', client: 'claude-code', cwd: 'D:/proj', prompt_preview: '跑测试' }));
    s.apply(ev('abcdef123456', 'tool', { run: 'run-x', tool_call_id: 't', name: 'pwsh', status: 'in_progress', input_preview: 'npm test' }));
    s.apply(ev('abcdef123456', 'approval', { run: 'run-x', mode: 'auto-allow', escalation: 'danger-full-access', command_preview: 'git push' }));
    const txt = renderText(s.view({ alive: () => true }));
    check('树里有客户端、会话、回合、工具、审批', () => ['claude-code', 'abcdef12', 'run-x', '[queue]', 'npm test', '⚠ danger-full-access', 'git push'].every((k) => txt.includes(k)));
    check('无颜色时不含 ANSI', () => !txt.includes('\x1b['));
    check('按会话前缀过滤', () => renderText(s.view({ alive: () => true }), { conv: 'zzz' }).includes('没有匹配'));
  }

  console.log('\n[4b] 原地刷新：列宽、截断、逐行 diff、标题优先级');
  {
    check('中文按 2 列、ASCII 按 1 列、颜色序列不占宽', () => displayWidth('ab中文') === 6 && displayWidth('\x1b[32m✓\x1b[0m ok') === 4);
    check('root and similarly named sibling paths stay intact', () => relToCwd('/etc/hosts', '/') === '/etc/hosts' &&
      relToCwd('/home/u/app-docs/a /home/u/app /home/u/app/a', '/home/u/app') === '/home/u/app-docs/a . a');
    const times = new LiveState();
    times.apply(ev('clock', 'run.end', { run: 'r', status: 'done', duration_ms: 119600 }));
    check('duration rounding carries into minutes', () => renderText(times.view()).includes('2m0s'));
    const clipped = clipLine('\x1b[2m在当前目录做一个简易的页面 index.html\x1b[0m', 12);
    check('截断后可见宽度不超过列数，结尾是 … 且复位颜色', () => displayWidth(clipped) <= 12 && clipped.endsWith('…\x1b[0m') && clipped.startsWith('\x1b[2m'));
    check('短行原样返回', () => clipLine('abc', 10) === 'abc');
    const tall = layoutFrame(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'), { cols: 80, rows: 10 });
    check('超过终端高度：保留 rows-1 行 + 一行说明', () => tall.length === 10 && tall[9].includes('还有 21 行'));
    const a = ['h', 'x', 'y'];
    check('第一帧整屏重画', () => diffFrame(null, a).startsWith('\x1b[H\x1b[2J') && diffFrame(null, a).includes('x'));
    check('无变化时不写任何东西', () => diffFrame(a, ['h', 'x', 'y']) === '');
    const d = diffFrame(a, ['h', 'X', 'y']);
    check('只重写变化的那一行（定位到第 2 行）', () => d === '\x1b[2;1HX\x1b[0m\x1b[K');
    check('新帧更短时清掉多余的旧行', () => diffFrame(a, ['h']).endsWith('\x1b[2;1H\x1b[J'));

    // 标题：调用方的 title_hint 优先于 DSH 原生标题（首条 prompt 的截断前缀）
    const tdir = join(root, 'live-titles');
    mkdirSync(join(tdir, 'c-t'), { recursive: true });
    appendFileSync(join(tdir, 'c-t', 'events.jsonl'), line(ev('c-t', 'conv.open', { title_hint: '简易交互式单页 HTML' })));
    mkdirSync(join(tdir, 'c-u'), { recursive: true });
    appendFileSync(join(tdir, 'c-u', 'events.jsonl'), line(ev('c-u', 'run.start', { run: 'r' })));
    const stateFile = join(root, 'hint-registry.json');
    writeFileSync(stateFile, JSON.stringify({ conversations: [{ id: 'c-t', cwd: root, titleHint: '' }] }));
    const tt = new LiveTail(tdir, { stateFile, readTitle: () => '在当前目录做一个简易的、可' });
    tt.poll();
    const byId = Object.fromEntries(tt.view({ alive: () => true }).groups.flatMap((g) => g.conversations).map((c) => [c.id, c.title]));
    check('有 title_hint 时用它，不用 DSH 截断标题', () => byId['c-t'] === '简易交互式单页 HTML');
    check('没有 title_hint 时退回 DSH 原生标题', () => byId['c-u'] === '在当前目录做一个简易的、可');
  }

  console.log('\n[4c] 界面语言');
  {
    check('--lang 优先，其次 DSH_MCP_LANG', () => detectLang('en', { DSH_MCP_LANG: 'zh' }) === 'en' && detectLang(null, { DSH_MCP_LANG: 'zh' }) === 'zh');
    check('LANG=zh_CN.UTF-8 → zh；LANG=en_US.UTF-8 → en', () => detectLang(null, { LANG: 'zh_CN.UTF-8' }) === 'zh' && detectLang(null, { LANG: 'en_US.UTF-8' }) === 'en');
    check('LC_ALL 优先于 LANG', () => detectLang(null, { LC_ALL: 'en_US', LANG: 'zh_CN' }) === 'en');
    check('LANG=C / POSIX 不算数，退回系统区域设置', () => detectLang(null, { LANG: 'C' }, 'zh-CN') === 'zh' && detectLang(null, { LANG: 'POSIX' }, 'en-US') === 'en');
    check('什么都没有时按系统区域设置', () => detectLang(null, {}, 'zh-Hans-CN') === 'zh' && detectLang(null, {}, 'fr-FR') === 'en');
    const s = new LiveState();
    s.apply(ev('c-en', 'run.start', { run: 'r1', client: 'codex' }));
    s.apply(ev('c-en', 'approval', { run: 'r1', mode: 'ask', approval_id: 'ap', command_preview: 'pip install x' }));
    const v = s.view({ alive: () => true });
    const en = renderText(v, { lang: 'en' });
    const zh = renderText(v, { lang: 'zh' });
    check('英文渲染没有中文字符', () => !/[一-鿿]/.test(en) && en.includes('1 conversation · 1 running') && en.includes('approval ask → awaiting decision'));
    check('中文渲染保持原样（默认 zh）', () => zh.includes('1 会话 · 1 运行中') && renderText(v) === zh);
    check('英文空状态与截高提示', () =>
      renderText({ totals: { conversations: 0, running: 0 }, groups: [] }, { lang: 'en' }).includes('No events yet') &&
      layoutFrame(Array.from({ length: 30 }, () => 'x').join('\n'), { cols: 200, rows: 10, lang: 'en' })[9].includes('more lines hidden'));
    check('两份文案的键完全一致', () => JSON.stringify(Object.keys(TEXT.zh).sort()) === JSON.stringify(Object.keys(TEXT.en).sort()));
  }

  console.log('\n[4d] ★ 会话内容里的终端控制序列不会原样输出（审计 A06）');
  {
    const s = new LiveState();
    s.apply(ev('c-ctl', 'conv.open', { cwd: 'D:/p', permission: 'workspace-write', client: 'cli\x1b[2J', title_hint: '\x1b]52;c;SGVsbG8=\x07evil' }));
    s.apply(ev('c-ctl', 'run.start', { run: 'r1', client: 'cli\x1b[2J', prompt_preview: 'p\x9b2J' }));
    s.apply(ev('c-ctl', 'approval', { run: 'r1', mode: 'ask', approval_id: 'ap', command_preview: 'rm\x1b]0;t\x07 -rf' }));
    const plain = renderText(s.view({ alive: () => true }), { color: false });
    check('无颜色输出里没有任何 C0/C1 控制字符', () => !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(plain), JSON.stringify(plain));
    check('可见文字保留', () => plain.includes('evil') && plain.includes('rm') && plain.includes('-rf'), plain);
    const colored = renderText(s.view({ alive: () => true }), { color: true });
    check('彩色输出只剩 SGR 颜色序列', () => !/\x1b(?!\[[0-9;]*m)/.test(colored) && !/[\x07\x9b]/.test(colored), JSON.stringify(colored));
  }

  console.log('\n[5] watch --once（真正走 bin 入口，不启动 Hub）');
  {
    writeEvents('c-watch', [ev('c-watch', 'run.start', { run: 'r-watch', client: 'cursor', prompt_preview: 'hello-watch' })]);
    const bin = fileURLToPath(new URL('../bin/dsh-any-agent.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [bin, 'watch', '--once', '--dir=' + liveDir], {
      env: { ...process.env, DSH_MCP_LIVE_DIR: join(root, 'unused') }, encoding: 'utf8', timeout: 30_000,
    });
    check('watch --once 退出码 0', () => r.status === 0, r.stderr);
    check('watch --once 输出调用链', () => r.stdout.includes('cursor') && r.stdout.includes('r-watch') && r.stdout.includes('hello-watch'), r.stdout);
    for (const command of ['watch', 'dashboard', 'daemon', 'team']) {
      for (const [lang, flag] of [['zh', '--help'], ['en', '-h']]) {
        const help = spawnSync(process.execPath, [bin, command, flag], {
          env: { ...process.env, DSH_MCP_LANG: lang }, encoding: 'utf8', timeout: 5000,
        });
        check(`${command} ${flag} (${lang})`, () => help.status === 0 && help.stderr === '' &&
          help.stdout.toLowerCase().startsWith((lang === 'zh' ? '用法' : 'usage') + ': dsh-any-agent ' + command + ' '));
      }
    }
    const { runWatch, runDashboard } = await import('../src/live-cli.mjs');
    for (const flags of [['--once', 'c-watch'], ['--once', '--no-color', 'c-watch']]) {
      let filtered = '';
      await runWatch(flags, { out: { write(text) { filtered += text; } } });
      check('watch preserves the conversation after ' + flags.join(' '), () =>
        filtered.includes('r-watch') && !filtered.includes('c-10'));
    }
    const settingsFile = join(root, 'settings.json');
    for (const value of ['null', '[]']) {
      writeFileSync(settingsFile, value);
      const team = spawnSync(process.execPath, [bin, 'team', 'on'], { env: { ...process.env, DSH_MCP_SETTINGS: settingsFile } });
      check('team saves an object over ' + value, () => team.status === 0 && JSON.parse(fs.readFileSync(settingsFile, 'utf8')).team === true);
    }
    for (const run of [runWatch, runDashboard]) {
      const signals = ['SIGINT', 'SIGTERM'];
      const before = signals.map((signal) => process.listenerCount(signal));
      const out = { write() { setImmediate(() => process.emit('SIGINT')); } };
      await run([], { out });
      check(run.name + ' 退出时移除两个信号监听器', () =>
        signals.every((signal, i) => process.listenerCount(signal) === before[i]));
    }
  }

  console.log('\n[5b] dashboard --open 的浏览器启动命令');
  {
    const { openInBrowser } = await import('../src/live-cli.mjs');
    const calls = [];
    const fake = (cmd, args, options) => {
      calls.push([cmd, args, options]);
      return { on() {}, unref() {} };
    };
    const url = 'http://127.0.0.1:1234/?t=abc_DEF-123&lang=zh';
    await openInBrowser(url, { platform: 'win32', spawnFn: fake });
    await openInBrowser(url, { platform: 'darwin', spawnFn: fake });
    check('Windows quotes the complete dashboard URL and disables delayed expansion', () =>
      win32.isAbsolute(calls[0][0]) && /\\System32\\cmd\.exe$/i.test(calls[0][0]) &&
      JSON.stringify(calls[0][1]) === JSON.stringify(['/d', '/v:off', '/c', 'start', '""', '"' + url + '"']) && calls[0][2].windowsVerbatimArguments);
    for (const invalid of ['file:///example', url + '"', url + '%', url + '\r', url + '\n']) {
      const started = await openInBrowser(invalid, { platform: 'win32', spawnFn: fake });
      check('reject unsafe browser URL ' + JSON.stringify(invalid), () => !started && calls.length === 2);
    }
    const savedPath = process.env.PATH;
    let launchedLinux;
    try {
      process.env.PATH = '.';
      launchedLinux = await openInBrowser(url, { platform: 'linux', spawnFn: fake });
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
    check('macOS 用系统 open，Linux 忽略相对 PATH', () => calls[1][0] === '/usr/bin/open' && !launchedLinux && calls.length === 2);
    const failing = await openInBrowser(url, { platform: 'darwin', spawnFn: () => { throw new Error('ENOENT'); } });
    check('启动失败不抛错（打印的地址仍可手动打开）', () => failing === false);
  }

  console.log('\n[6] dashboard：只读、token、Host 校验');
  {
    const tail = new LiveTail(liveDir);
    const polls = mock.method(tail, 'poll');
    const scripts = ['console.log(1);', '\nconsole.log(2);\n'];
    const html = '<title>t</title>' + scripts.map(body => '<script>' + body + '</script>').join('');
    const dash = await startDashboard({ tail, token: 'test-token-123', pollMs: 40, html });
    try {
      const p = dash.port;
      check('只监听 127.0.0.1', () => dash.server.address().address === '127.0.0.1');
      check('URL 带 token', () => dash.url === `http://127.0.0.1:${p}/?t=test-token-123`);
      const okPage = await httpGet(p, '/?t=test-token-123');
      check('带 token 能打开页面', () => okPage.status === 200 && okPage.body.includes('<title>t</title>'));
      check('安全响应头齐全', () => okPage.headers['content-security-policy']?.includes("default-src 'none'") && okPage.headers['referrer-policy'] === 'no-referrer' && okPage.headers['x-frame-options'] === 'DENY');
      const csp = okPage.headers['content-security-policy'].split('; ').find(d => d.startsWith('script-src'));
      check('CSP permits only the two inline script hashes', () => csp === 'script-src ' + scripts.map(body =>
        "'sha256-" + createHash('sha256').update(body).digest('base64') + "'").join(' '));
      await new Promise(r => setTimeout(r, 120));
      check('idle dashboard does not poll', () => polls.mock.callCount() === 0);
      const noTok = await httpGet(p, '/');
      check('不带 token 的状态码是 403', () => noTok.status === 403);
      const wrongTok = await httpGet(p, '/api/view?t=test-token-124');
      check('错误 token → 403', () => wrongTok.status === 403);
      const rebinding = await httpGet(p, '/?t=test-token-123', { host: `evil.example:${p}` });
      check('外部 Host 头（DNS rebinding）→ 421', () => rebinding.status === 421);
      const post = await httpGet(p, '/api/view?t=test-token-123', { method: 'POST' });
      check('非 GET → 405（没有控制面）', () => post.status === 405);
      const nf = await httpGet(p, '/nope?t=test-token-123');
      check('未知路径 → 404', () => nf.status === 404);
      const api = await httpGet(p, '/api/view?t=test-token-123');
      const view = JSON.parse(api.body);
      check('/api/view 返回调用链快照', () => api.status === 200 && view.groups.some((g) => g.client === 'cursor'));
      writeEvents('c-sse', [ev('c-sse', 'run.start', { run: 'r-sse', client: 'zed' })]);
      await new Promise((r) => setTimeout(r, 300));
      check('requesting a snapshot polls once without starting idle polling', () => polls.mock.callCount() === 1);
      let sseClosed;
      dash.server.once('request', (_req, res) => { sseClosed = once(res, 'close', { signal: AbortSignal.timeout(5000) }); });
      const sse = await httpGet(p, '/events?t=test-token-123', { sse: true });
      await sseClosed;
      check('SSE 推送包含新会话', () => sse.status === 200 && sse.headers['content-type'].startsWith('text/event-stream') && sse.body.includes('r-sse'));
      const streams = [];
      let firstResponse;
      dash.server.once('request', (_req, res) => { firstResponse = res; });
      try {
        for (let i = 0; i < 32; i++) {
          const stream = await new Promise((resolve, reject) => {
            const req = request({ hostname: '127.0.0.1', port: p, path: '/events?t=test-token-123' }, resolve);
            req.on('error', reject);
            req.end();
          });
          streams.push(stream);
        }
        const busy = await httpGet(p, '/events?t=test-token-123', { sse: true });
        check('32 concurrent SSE clients are accepted and the next receives 503', () =>
          streams.every(stream => stream.statusCode === 200) && busy.status === 503);
        const closed = once(firstResponse, 'close', { signal: AbortSignal.timeout(5000) });
        Object.defineProperty(firstResponse, 'writableLength', { value: 2 * 1024 * 1024 + 1 });
        writeEvents('c-sse', [ev('c-sse', 'run.end', { run: 'r-sse', status: 'done' })]);
        await closed;
        const freed = await httpGet(p, '/events?t=test-token-123', { sse: true });
        check('a stalled stream is dropped and frees a slot', () => freed.status === 200);
      } finally { for (const stream of streams) stream.destroy(); }
    } finally {
      await dash.close();
    }
    check('close 之后端口释放', () => !dash.server.listening);
  }
} catch (e) {
  failed += 1;
  console.log(`  ✗ 未捕获异常: ${e.stack ?? e.message}`);
} finally {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
}

console.log(`\n===== live 查看端：通过 ${passed}，失败 ${failed} =====`);
process.exit(failed ? 1 : 0);
