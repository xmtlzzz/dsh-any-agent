/**
 * 常驻进程模式回归（DSH_MCP_DAEMON=1；离线：假 ACP 进程，不调用模型、不花 token）。
 *
 * 守的不变量：
 *   1. 客户端拉起的是转发进程，MCP 握手经它转到常驻进程，照常能用；
 *   2. ★ 转发进程被强杀（客户端关掉 / 重连 / 崩溃）后，常驻进程里正在跑的回合照常跑完、写出哨兵；
 *   3. 第二个客户端连到同一个常驻进程；配置（含 API 钥匙）不同的客户端不会共用一个常驻进程；
 *   4. 没带令牌 / 令牌不对的连接被直接断开，拿不到任何应答；
 *   5. 没有客户端、没有回合时，空闲一段时间后常驻进程自己退出并删掉信息文件。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { execFile, spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const cli = join(HERE, '..', 'bin', 'dsh-any-agent.mjs');
const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-daemon-'));
const stateDir = join(root, 'state');
process.env.DSH_HOME = join(root, 'home');
const { McpClient } = await import('./mcp-client.mjs');
const { cleanupSuite } = await import('./residue.mjs');
const baseEnv = {
  DSH_MCP_DAEMON: '1',
  DSH_MCP_DAEMON_IDLE_MS: '2000',
  DSH_MCP_STATE: join(stateDir, 'conversations.json'),
  DSH_HOME: join(root, 'home'),
  DSH_MCP_LIVE_DIR: join(root, 'live'),
  DSH_MCP_GIT_STATUS: '0',
  DSH_BIN: join(HERE, 'fake-acp.mjs'),
  FAKE_ACP_DIR: join(root, 'fake-acp'),
  FAKE_ACP_PROMPT_MS: '1500',
  DSH_MCP_LOG: 'silent',
};

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    const ok = await fn();
    if (ok === false) throw new Error('断言为 false');
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
const infoFiles = () => (existsSync(stateDir) ? readdirSync(stateDir).filter((f) => /^daemon-[0-9a-f]+\.json$/.test(f)) : []);
const readInfo = (f) => JSON.parse(readFileSync(join(stateDir, f), 'utf8'));
const daemonPids = () => infoFiles().map((f) => readInfo(f).pid);

/** 不带 / 带错令牌直接连常驻进程，看能不能拿到 initialize 的应答。 */
function rawProbe(path, firstLine) {
  return new Promise((resolve) => {
    const s = net.connect(path);
    let got = '';
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.on('connect', () => {
      if (firstLine) s.write(firstLine + '\n');
      s.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }) + '\n');
    });
    s.on('data', (d) => (got += d));
    s.on('close', () => done(got));
    s.on('error', () => done(got));
    setTimeout(() => done(got), 2000);
  });
}

const clients = [];
/** 建过的全部客户端（clients 在 [5] 里会被清空；收尾清理要用它们记下的会话 id）。 */
const allClients = [];
const track = (cl) => (clients.push(cl), allClients.push(cl), cl);
try {
  await check('Daemon listing skips arrays, primitives and null', () => {
    const fixture = join(root, 'listing');
    mkdirSync(fixture);
    for (const [i, value] of [[], 1, 'text', false, null, {}].entries()) {
      writeFileSync(join(fixture, 'daemon-' + i + '.json'), JSON.stringify(value));
    }
    const file = new URL('../src/daemon-info.mjs', import.meta.url).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      'import { listDaemons } from ' + JSON.stringify(file) + '; console.log(JSON.stringify(listDaemons().map(d => d.id)))'],
    { encoding: 'utf8', env: { ...process.env, DSH_MCP_STATE: join(fixture, 'state.json') } });
    return r.status === 0 && r.stdout.trim() === '["5"]';
  });
  for (const event of ['stdin close', 'stdin EOF', 'stdout EPIPE']) {
    await check('Direct stdio server shuts down on ' + event, () => {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { PassThrough } from 'node:stream';
        import { once } from 'node:events';
        import { runStdioServer } from ${JSON.stringify(new URL('../src/boot.mjs', import.meta.url).href)};
        const input = new PassThrough();
        Object.defineProperty(process, 'stdin', { value: input });
        const event = process.argv[1];
        if (event === 'stdin EOF') {
          input.resume();
          input.end();
          await once(input, 'end');
        }
        setTimeout(() => process.exit(71), 12000);
        await runStdioServer({ info: (msg) => process.stderr.write(msg + '\\n'), debug() {} });
        if (event === 'stdin close') input.emit('close');
        if (event === 'stdout EPIPE') process.stdout.emit('error', Object.assign(new Error('pipe'), { code: 'EPIPE' }));
      `, event], { encoding: 'utf8', timeout: 15000, env: { ...process.env, DSH_BIN: '/fake/never/used.js', DSH_MCP_STATE: join(root, 'direct', 'state.json') } });
      if (r.status !== 0 || !r.stderr.includes(event)) throw new Error(r.stderr || 'exit=' + r.status);
    });
  }
  console.log('\n[1] 经转发进程握手');
  const a = track(new McpClient({ env: baseEnv }).start());
  const init = await a.initialize();
  await check('initialize 经常驻进程应答', () => init?.serverInfo?.name === 'dsh-any-agent');
  await check('工具清单完整', async () => (await a.listTools()).some((t) => t.name === 'dsh_send'));
  const [info] = infoFiles();
  const daemonPid = info ? readInfo(info).pid : null;
  await check('常驻进程已起来、写了信息文件', () => Boolean(daemonPid) && alive(daemonPid));
  await check('常驻进程不是转发进程本身', () => daemonPid !== a.pid);
  const record = readInfo(info);
  await check('Daemon discovery persists the effective permission, profile and log path', () => {
    return ['read-only', 'workspace-write', 'danger-full-access'].includes(record.permission)
      && typeof record.profile === 'string' && record.profile.length > 0
      && record.log_file === join(stateDir, info.replace(/\.json$/, '.log'))
      && (process.platform === 'win32' || (statSync(join(stateDir, info)).mode & 0o777) === 0o600);
  });
  const statusEnv = { ...process.env, ...baseEnv, DSH_MCP_LANG: 'en' };
  await check('listDaemons exposes metadata without exposing the handshake token', () => {
    const file = new URL('../src/daemon-info.mjs', import.meta.url).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      'import { listDaemons } from ' + JSON.stringify(file) + '; console.log(JSON.stringify(listDaemons()))'],
    { encoding: 'utf8', env: statusEnv });
    if (r.status !== 0) throw new Error(r.stderr);
    const [d] = JSON.parse(r.stdout);
    return d.alive && d.pid === record.pid && d.permission === record.permission
      && d.profile === record.profile && d.log_file === record.log_file && !Object.hasOwn(d, 'token');
  });
  for (const [lang, running] of [['en', 'running'], ['zh', '运行中']]) {
    await check(`daemon status shows live metadata in ${lang}`, () => {
      const r = spawnSync(process.execPath, [cli, 'daemon', 'status'], {
        encoding: 'utf8', env: { ...statusEnv, DSH_MCP_LANG: lang }, timeout: 35000,
      });
      const fields = [info.slice(7, -5), `pid=${record.pid}`, `v${record.version}`, running, 'clients=1',
        `permission=${record.permission}`, `profile=${record.profile}`, `started=${record.started_at}`, `log=${record.log_file}`];
      if (r.status !== 0 || !fields.every((field) => r.stdout.includes(field)) || !/rss=\d+MB/.test(r.stdout)) {
        throw new Error(r.stderr || r.stdout || String(r.error));
      }
    });
  }

  console.log('\n[2] ★ 转发进程被强杀，回合照常跑完、写出哨兵');
  const started = await a.callTool('dsh_start', { cwd: root });
  const convId = started?.structuredContent?.conversation_id;
  await check('dsh_start 成功', () => typeof convId === 'string', McpClient.text(started));
  const sent = await a.callTool('dsh_send', { conversation_id: convId, prompt: '跑一个 1.5 秒的回合' });
  const sentinel = sent?.structuredContent?.sentinel_file;
  await check('dsh_send 立刻返回收据', () => typeof sentinel === 'string' && sent.structuredContent.still_running === true, McpClient.text(sent));
  process.kill(a.pid, 'SIGKILL');
  for (let i = 0; i < 80 && !(sentinel && existsSync(sentinel)); i++) await sleep(100);
  await check('★ 哨兵照常写出、回合是正常结束的', () => {
    const s = JSON.parse(readFileSync(sentinel, 'utf8'));
    return s.status === 'done' && s.result?.stop_reason === 'end_turn' && /fake answer/.test(s.result?.answer ?? '');
  });
  await check('常驻进程还活着', () => alive(daemonPid));

  console.log('\n[3] 第二个客户端连到同一个常驻进程；配置不同则各用各的');
  const b = track(new McpClient({ env: baseEnv, clientInfo: { name: 'second-client', version: '1' } }).start());
  await b.initialize();
  await check('同一配置：没有起第二个常驻进程', () => daemonPids().length === 1 && daemonPids()[0] === daemonPid, JSON.stringify(daemonPids()));
  const got = await b.callTool('dsh_get', { conversation_id: convId });
  await check('新连接看得到上一个客户端派的回合结果', () => got?.structuredContent?.run?.status === 'done', McpClient.text(got).slice(0, 200));
  const gotNullWait = await b.callTool('dsh_get', { conversation_id: convId, wait_ms: null });
  await check('MCP dsh_get accepts null as the default wait duration', () =>
    gotNullWait?.structuredContent?.run?.turn === 1 && !Object.hasOwn(gotNullWait.structuredContent, 'wait_reason'));
  const c = track(new McpClient({ env: { ...baseEnv, DSH_MCP_REVIEW: 'off' } }).start());
  await c.initialize();
  await check('配置不同（DSH_MCP_REVIEW=off）：另起一个常驻进程', () => new Set(daemonPids()).size === 2, JSON.stringify(daemonPids()));
  // 同配置的第三个客户端后连上来。客户端名以前是进程级的一个值，会被它顶掉，b 派的活就记到它名下了。
  const d = track(new McpClient({ env: baseEnv, clientInfo: { name: 'third-client', version: '1' } }).start());
  await d.initialize();
  await check('daemon status reports live connected client count over authenticated control channel', () => {
    const r = spawnSync(process.execPath, [cli, 'daemon', 'status'], {
      encoding: 'utf8', env: statusEnv, timeout: 35000,
    });
    const line = r.stdout.split(/\r?\n/).find((l) => l.includes(`pid=${daemonPid}`));
    return r.status === 0 && Boolean(line && line.includes('clients=2'));
  });
  await check('unauthenticated status control query receives no response', async () => {
    const unauth = await rawProbe(record.path, JSON.stringify({ dsh_any_agent_auth: 'wrong', control: 'status' }));
    return unauth === '';
  });
  const bStarted = await b.callTool('dsh_start', { cwd: root });
  const bConv = bStarted?.structuredContent?.conversation_id;
  // 假 ACP 的会话 id 固定是 fake-session，a、b 的会话写进同一个事件文件：按先后取各自那条 conv.open。
  const openClients = (conv) => {
    try {
      const lines = readFileSync(join(baseEnv.DSH_MCP_LIVE_DIR, conv, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
      return lines.map((l) => JSON.parse(l)).filter((e) => e.type === 'conv.open').map((e) => e.client ?? null);
    } catch {
      return [];
    }
  };
  await check('b 在常驻进程里建了会话', () => typeof bConv === 'string');
  await check('★ live 事件按连接记客户端：b 建会话记在 b 名下，后连上来的 d 顶不掉', () => openClients(bConv).at(-1) === 'second-client');
  await check('a 早先建会话记在 a 名下', () => openClients(convId)[0] === 'dsh-any-agent-test');
  // `dsh-any-agent team on/off` 写的是设置文件，不是环境变量，常驻进程只在启动时读它一次：
  // 切换之后重连的客户端必须连到按新设置启动的常驻进程，不能接着用旧的。
  const teamFile = join(baseEnv.DSH_HOME, '.dsh-any-agent', 'settings.json');
  const beforeTeam = new Set(daemonPids());
  mkdirSync(dirname(teamFile), { recursive: true });
  writeFileSync(teamFile, JSON.stringify({ team: true }));
  const t = track(new McpClient({ env: baseEnv }).start());
  await t.initialize();
  await check('★ 切换 team 设置后重连：另起一个常驻进程', () => daemonPids().filter((p) => !beforeTeam.has(p)).length === 1,
    JSON.stringify({ before: [...beforeTeam], now: daemonPids() }));
  rmSync(teamFile, { force: true }); // 后面几节照旧用原来那个常驻进程
  // 常驻进程的环境原样传给 DSH 子进程：API 钥匙（profile 里 apiKeyEnv 指的变量，如 MY_API_KEY）不同的
  // 客户端不能共用一个常驻进程，否则后来的客户端用的是先来那个的钥匙；换了钥匙重连同理。
  const beforeKey = new Set(daemonPids());
  const newSince = () => daemonPids().filter((p) => !beforeKey.has(p));
  const k1 = track(new McpClient({ env: { ...baseEnv, MY_API_KEY: 'key-one' } }).start());
  await k1.initialize();
  const afterK1 = newSince();
  await check('Daemon info adds only whitelisted metadata to the discovery protocol', () => {
    const keyFile = infoFiles().find((f) => readInfo(f).pid === afterK1[0]);
    const infoWithKey = readInfo(keyFile);
    const keys = ['pid', 'token', 'path', 'version', 'started_at', 'started_at_ms', 'permission', 'profile', 'log_file'];
    return Object.keys(infoWithKey).sort().join() === keys.sort().join() && !JSON.stringify(infoWithKey).includes('key-one');
  });
  const k2 = track(new McpClient({ env: { ...baseEnv, MY_API_KEY: 'key-two' } }).start());
  await k2.initialize();
  await check('★ API 钥匙不同的客户端各用各的常驻进程', () => afterK1.length === 1 && newSince().length === 2,
    JSON.stringify({ afterK1, now: newSince() }));
  // 对照：客户端环境里每个会话都不同的变量（会话 id、管道名）不算身份，否则每次重连都另起一个常驻进程。
  const v = track(new McpClient({ env: { ...baseEnv, MY_API_KEY: 'key-two', SOME_CLIENT_SESSION_ID: randomUUID() } }).start());
  await v.initialize();
  await check('对照：只是会话级变量不同，仍连同一个常驻进程', () => newSince().length === 2, JSON.stringify(newSince()));

  console.log('\n[4] 认证');
  // 地址按 daemon.mjs 的命名规则从信息文件名推出来（测试进程自己的环境和客户端不同，不能重算）。
  // 最后一条"令牌对就能应答"是对照：保证前两条探的确实是这个常驻进程，而不是一个不存在的地址。
  const id = info.match(/^daemon-([0-9a-f]+)\.json$/)[1];
  const sock = join(stateDir, `daemon-${id}.sock`);
  const path =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\dsh-any-agent-${id}`
      : Buffer.byteLength(sock) > 100
        ? join(tmpdir(), `dsh-any-agent-${id}.sock`)
        : sock;
  await check('没带令牌：拿不到任何应答', async () => (await rawProbe(path, null)) === '');
  await check('令牌不对：拿不到任何应答', async () => (await rawProbe(path, JSON.stringify({ dsh_any_agent_auth: 'wrong' }))) === '');
  const token = readInfo(info).token;
  await check('令牌对：先确认握手，再返回 MCP 应答', async () => /^OK\n.*dsh-any-agent/.test(await rawProbe(path, JSON.stringify({ dsh_any_agent_auth: token }))));
  const { daemonEndpoint } = await import('../src/daemon.mjs');
  await check('Client session tokens and custom wildcard exclusions preserve identity', () => {
    const env = { DSH_MCP_DAEMON_IGNORE_ENV: 'FOO_TOKEN, BAR_*' };
    const ephemeral = ['VSCODE_EXAMPLE_TOKEN', 'WT_SESSION', 'TERM_SESSION_ID', 'CURSOR_HOST_TOKEN',
      'CLAUDE_CODE_SESSION_KEY', 'ANTIGRAVITY_IDE_TOKEN', 'CODEX_SESSION_SECRET', 'FOO_TOKEN', 'BAR_SERVICE_KEY'];
    return ephemeral.every((key) => daemonEndpoint({ ...env, [key]: 'changing' }).id === daemonEndpoint(env).id);
  });
  await check('credentials and platform environment casing determine the endpoint', () => {
    for (const key of ['SERVICE_TOKEN', 'SERVICE_SECRET', 'MY_API_KEY', 'DEEPSEEK_API_KEY', 'HTTP_PROXY']) {
      if (daemonEndpoint({ [key]: 'a' }).id === daemonEndpoint({ [key]: 'b' }).id) return false;
    }
    const same = daemonEndpoint({ HTTP_PROXY: 'proxy' }).id === daemonEndpoint({ http_proxy: 'proxy' }).id;
    return same === (process.platform === 'win32');
  });

  console.log('\n[5] 空闲退出');
  const pendingHandshake = net.connect(path);
  pendingHandshake.on('error', () => {});
  await new Promise(resolve => pendingHandshake.once('connect', resolve));
  for (const cl of clients.splice(0)) await cl.close();
  const pids = daemonPids();
  for (let i = 0; i < 100 && pids.some(alive); i++) await sleep(100);
  await check('没有客户端、没有回合：空闲后常驻进程退出', () => !pids.some(alive), JSON.stringify(pids.filter(alive)));
  pendingHandshake.destroy();
  await check('信息文件随之删除', () => infoFiles().length === 0, JSON.stringify(infoFiles()));

  console.log('\n[6] 日志滚动');
  await check('failed startup releases its endpoint and the proxy falls back promptly', () => {
    const state = join(root, 'startup-failure');
    const blocked = join(root, 'runs-is-a-file');
    writeFileSync(blocked, '');
    const env = { ...process.env, ...baseEnv, DSH_MCP_STATE: join(state, 'state.json'), DSH_MCP_RUNS_DIR: blocked };
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { daemonEndpoint } from ${JSON.stringify(new URL('../src/daemon.mjs', import.meta.url).href)}; console.log(JSON.stringify(daemonEndpoint()))`],
      { encoding: 'utf8', env });
    const endpoint = JSON.parse(probe.stdout);
    for (const args of [['--daemon'], []]) {
      const child = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 12_000 });
      if (child.status !== 1 || existsSync(endpoint.infoFile) || existsSync(endpoint.path)) return false;
    }
    return true;
  });
  // 常驻进程的 stderr 每次启动都追加到 daemon-<id>.log：超过 10 MB 时下次启动先滚动成 .1。
  const logFile = join(stateDir, `daemon-${id}.log`);
  writeFileSync(logFile, Buffer.alloc(10 * 1024 * 1024 + 1, 0x41));
  const f = track(new McpClient({ env: baseEnv }).start());
  await f.initialize();
  await check('超过 10 MB 的旧日志滚动成 .1，新日志从头开始', () =>
    statSync(`${logFile}.1`).size > 10 * 1024 * 1024 && (!existsSync(logFile) || statSync(logFile).size < 1024 * 1024),
  );

  console.log('\n[7] 优雅停止（dsh-any-agent daemon stop）');
  const gracefulStateDir = join(root, 'graceful-state');
  const gracefulEnv = {
    ...baseEnv,
    DSH_MCP_STATE: join(gracefulStateDir, 'conversations.json'),
    FAKE_ACP_PROMPT_MS: '15000',
  };
  const g = track(new McpClient({ env: gracefulEnv }).start());
  await g.initialize();
  const gFiles = () => (existsSync(gracefulStateDir) ? readdirSync(gracefulStateDir).filter((n) => /^daemon-[0-9a-f]+\.json$/.test(n)) : []);
  const [gInfoName] = gFiles();
  const gInfo = gInfoName ? JSON.parse(readFileSync(join(gracefulStateDir, gInfoName), 'utf8')) : null;
  await check('信息文件记录了管道/socket 路径', () => typeof gInfo?.path === 'string' && gInfo.path.length > 0);
  await check('未认证的控制指令不会关闭常驻进程', async () => {
    const res = await rawProbe(gInfo.path, JSON.stringify({ dsh_any_agent_auth: 'wrong', control: 'shutdown' }));
    await sleep(150);
    return res === '' && alive(gInfo.pid);
  });
  const gStarted = await g.callTool('dsh_start', { cwd: root });
  const gConv = gStarted?.structuredContent?.conversation_id;
  const gSent = await g.callTool('dsh_send', { conversation_id: gConv, prompt: '等待被 daemon stop 优雅中断的回合' });
  const gSentinel = gSent?.structuredContent?.sentinel_file;
  writeFileSync(join(gracefulStateDir, 'daemon-0000000000000000.json'), JSON.stringify({ pid: 99999999, token: 'stale', version: '0.0.0' }));
  const reuseDir = join(root, 'reused');
  mkdirSync(reuseDir);
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const exited = once(unrelated, 'exit');
  try {
    await once(unrelated, 'spawn');
    const stale = join(reuseDir, 'daemon-eeee.json');
    writeFileSync(stale, JSON.stringify({ pid: unrelated.pid, started_at_ms: 1 }));
    const res = spawnSync(process.execPath, [cli, 'daemon', 'stop'], {
      env: { ...process.env, ...baseEnv, DSH_MCP_STATE: join(reuseDir, 'state.json'), DSH_MCP_LANG: 'en' }, encoding: 'utf8',
    });
    await check('A reused PID survives stop and its stale discovery file is removed', () =>
      res.status === 0 && alive(unrelated.pid) && !existsSync(stale) && /cleaned 1 stale/.test(res.stdout));
    const { readProcessStartTime } = await import('../src/locks.mjs');
    const startedAt = await readProcessStartTime(unrelated.pid);
    writeFileSync(stale, JSON.stringify({ pid: unrelated.pid, started_at_ms: startedAt }));
    await check('Fallback stops the matching process and removes its discovery file', async () => {
      const { stdout } = await promisify(execFile)(process.execPath, [cli, 'daemon', 'stop'], {
        env: { ...process.env, ...baseEnv, DSH_MCP_STATE: join(reuseDir, 'state.json'), DSH_MCP_LANG: 'en' },
        timeout: 15000, windowsHide: true,
      });
      return /Stopped 1 daemon/.test(stdout) && !alive(unrelated.pid) && !existsSync(stale);
    });
  } finally {
    if (unrelated.exitCode === null && unrelated.signalCode === null) unrelated.kill();
    await exited;
  }
  const stopRes = spawnSync(process.execPath, [cli, 'daemon', 'stop'], {
    env: { ...process.env, ...gracefulEnv, DSH_MCP_LANG: 'en' },
    encoding: 'utf8',
    timeout: 15_000,
  });
  await check('★ daemon stop 走控制通道优雅关闭并清理残留文件', () =>
    stopRes.status === 0 &&
    /Stopped 1 daemon\(s\) and cleaned 1 stale info file\(s\)/.test(stopRes.stdout) &&
    !/SIGTERM/.test(stopRes.stdout),
  );
  await check('常驻进程已退出且信息文件全部清理', () => !alive(gInfo.pid) && gFiles().length === 0);
  await check('★ 优雅关闭触发 hub.shutdown：在跑回合写出 interrupted 哨兵', () => {
    if (!gSentinel || !existsSync(gSentinel)) return false;
    const s = JSON.parse(readFileSync(gSentinel, 'utf8'));
    return s.status === 'error' && s.result?.stop_reason === 'interrupted' && s.turn === 1;
  });
} catch (e) {
  failed += 1;
  console.log(`\n✗ 异常中断: ${e.message}\n${e.stack}`);
} finally {
  for (const cl of clients) await cl.close().catch(() => {});
  const extraStateDirs = [stateDir, join(root, 'graceful-state')];
  for (const dir of extraStateDirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((n) => /^daemon-[0-9a-f]+\.json$/.test(n))) {
      try {
        const { pid } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        if (pid) process.kill(pid);
      } catch {}
    }
  }
  await sleep(300);
  cleanupSuite({ clients: allClients, roots: [root] });
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

console.log(`\n===== daemon: passed ${passed}, failed ${failed} =====`);
process.exit(failed ? 1 : 0);
