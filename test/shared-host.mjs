/**
 * 共享 ACP 进程宿主（0.4.0 引入，0.5.0 起默认开启；离线）。
 *
 * 不需要 DSH：用一个假的 AcpProcess 验证五件事——
 *   1. 通知/审批按 sessionId 路由到正确的会话；
 *   2. 进程退出时，所有挂载会话都收到 onProcessExit；
 *   3. 最后一个会话 detach 才停进程，中途 detach 只发 session/close；
 *   4. 默认开启，且 `DSH_MCP_SHARED_PROCESS=0` 能关掉（空串仍按默认处理）；
 *   5. `takeover` 杀共享进程前的连坐检查（hostVictimsOf）。
 */

import './live-sandbox.mjs'; // 必须是第一条 import：live 事件别写进真实 ~/.dsh
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const testHome = mkdtempSync(join(tmpdir(), 'dsh-any-agent-host-home-'));
process.env.DSH_HOME = testHome;
process.env.DSH_MCP_STATE = join(testHome, 'state.json');
process.env.DSH_MCP_LOCKS_DIR = join(testHome, 'locks');
process.on('exit', () => rmSync(testHome, { recursive: true, force: true }));
const { SessionHost } = await import('../src/host.mjs');
const { Conversation, Hub } = await import('../src/hub.mjs');
const { readMarker, writeMarker } = await import('../src/locks.mjs');
const { SHARED_PROCESS } = await import('../src/config.mjs');
const { rssMb, refreshRssMap } = await import('../src/procstat.mjs');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

class FakeAcp {
  constructor(opts) {
    this.opts = opts;
    this.alive = true;
    this.pid = 4242;
    this.requests = [];
    this.stopped = false;
  }
  start() {
    return this;
  }
  async initialize() {}
  request(method, params) {
    this.requests.push({ method, params });
    return Promise.resolve({});
  }
  notify() {
    return true;
  }
  async stop() {
    this.alive = false;
    this.stopped = true;
    return true;
  }
  async abort() {
    return this.stop();
  }
}

function fakeConv(id) {
  return {
    id,
    updates: [],
    approvals: [],
    exits: [],
    onUpdate(params) {
      this.updates.push(params);
    },
    onPermissionRequest(params) {
      this.approvals.push(params);
      return { outcome: { outcome: 'selected', optionId: 'allow' } };
    },
    onProcessExit(reason) {
      this.exits.push(reason);
    },
  };
}

const log = { info() {}, debug() {}, dshStderr() {} };
const host = new SessionHost({
  cwd: process.cwd(),
  permission: 'read-only',
  log,
  hub: null,
  AcpProcessClass: FakeAcp,
});

const a = fakeConv('session-a');
const b = fakeConv('session-b');
host.attach(a);
host.attach(b);
await host.initialize();
const proc = host.proc;
proc.teamProfile = { profile: 'dsh-team', backend: 'native' };
check('共享宿主转发生效的团队 profile', () => assert.deepEqual(host.teamProfile, proc.teamProfile));
proc.teamProfile = { profile: 'dsh-team', backend: 'experimental' };
check('实验版团队模式也跟随底层进程', () => assert.equal(host.teamProfile.backend, 'experimental'));

{
  const creating = Promise.withResolvers();
  const newSession = Promise.withResolvers();
  const recording = Promise.withResolvers();
  const identity = Promise.withResolvers();
  class CreatingAcp extends FakeAcp {
    request(method, params) {
      if (method !== 'session/new') return super.request(method, params);
      creating.resolve();
      return newSession.promise;
    }
    get startTime() {
      recording.resolve();
      return identity.promise;
    }
  }
  const hub = new Hub({ log });
  const cwd = testHome;
  const permission = 'workspace-write';
  const shared = new SessionHost({ cwd, permission, log, hub, AcpProcessClass: CreatingAcp });
  hub.hosts.set(cwd + '\u0000' + permission, shared);
  const previous = new Conversation({ id: 'previous', cwd, permission, lastUsedAt: 1 }, hub);
  previous.proc = shared;
  shared.attach(previous);
  hub.conversations.set(previous.id, previous);
  const create = hub.create({ cwd, permission });
  await creating.promise;
  await hub.reapOnce({ maxRssMb: 1, refreshRss: async () => new Map([[shared.pid, 100]]) });
  check('Reaper preserves sessions on a host reserved for creation', () => assert.ok(shared.has(previous.id)));
  await previous.close();
  await shared.stop();
  check('Pending session/new keeps an otherwise empty host alive', () => {
    assert.equal(shared.pendingCreates, 1);
    assert.equal(shared.alive, true);
  });
  await hub.shutdown();
  newSession.resolve({ sessionId: 'late-create' });
  await recording.promise;
  check('New session is attached while its marker is being written', () => assert.ok(shared.has('late-create')));
  identity.resolve(null);
  await assert.rejects(create, /shutting down/);
  check('Shutdown during creation rolls back the late session, marker and host', () => {
    assert.equal(shared.pendingCreates, 0);
    assert.equal(shared.alive, false);
    assert.equal(hub.hosts.size, 0);
    assert.equal(hub.conversations.has('late-create'), false);
    assert.equal(readMarker('late-create'), null);
  });
}

console.log('\n[1] 通知与审批按 sessionId 路由');
{
  const resume = Promise.withResolvers();
  const entered = Promise.withResolvers();
  class ResumingAcp extends FakeAcp {
    request(method, params) {
      if (method !== 'session/resume') return super.request(method, params);
      entered.resolve();
      return resume.promise;
    }
    async stop() {
      resume.reject(new Error('resume interrupted by close'));
      return super.stop();
    }
  }
  const hub = new Hub({ log });
  const cwd = testHome;
  const permission = 'workspace-write';
  const shared = new SessionHost({ cwd, permission, log, hub, AcpProcessClass: ResumingAcp });
  hub.hosts.set(cwd + '\u0000' + permission, shared);
  const c = new Conversation({ id: 'interrupted-resume', cwd, permission }, hub);
  hub.conversations.set(c.id, c);
  const pending = c.ensureAlive().catch((e) => e);
  await entered.promise;
  const takeover = c.takeover();
  const closed = await c.close({ forget: true });
  const failure = await pending;
  check('Forget interrupts a pending resume and takeover waits for its actual outcome', () => {
    assert.ok(closed.forgotten && closed.closed);
    assert.match(failure.message, /interrupted by close/);
    assert.equal(c.proc, null);
    assert.equal(c.ensuring, null);
  });
  const report = await takeover;
  check('An incomplete resume cannot report successful takeover', () => assert.equal(report.ok, false));
}

proc.opts.onNotification({ sessionId: 'session-a', update: { kind: 'text' } });
check('session-a 收到自己的通知', () => assert.equal(a.updates.length, 1));
check('session-b 没收到别人的通知', () => assert.equal(b.updates.length, 0));

const decision = proc.opts.onPermissionRequest({ sessionId: 'session-b', toolCall: {} });
check('session-b 收到审批请求', () => assert.equal(b.approvals.length, 1));
check('审批结果原样返回', () => assert.equal(decision.outcome.optionId, 'allow'));

const unknown = proc.opts.onPermissionRequest({ sessionId: 'session-x' });
check('未知会话的审批一律取消', () => assert.equal(unknown.outcome.outcome, 'cancelled'));

console.log('\n[2] 进程退出通知所有挂载会话');

proc.opts.onExit('boom');
check('session-a 收到退出', () => assert.deepEqual(a.exits, ['boom']));
check('session-b 收到退出', () => assert.deepEqual(b.exits, ['boom']));
check('host 清空会话', () => assert.equal(host.size, 0));
check('host 解除进程引用', () => assert.equal(host.proc, null));

console.log('\n[3] 最后一个会话离开才停进程');

const host2 = new SessionHost({
  cwd: process.cwd(),
  permission: 'read-only',
  log,
  hub: null,
  AcpProcessClass: FakeAcp,
});
const c = fakeConv('session-c');
const d = fakeConv('session-d');
host2.attach(c);
host2.attach(d);
await host2.initialize();
const proc2 = host2.proc;

await host2.detach(c);
check('中途 detach 发了 session/close', () =>
  assert.ok(proc2.requests.some((r) => r.method === 'session/close' && r.params.sessionId === 'session-c')));
check('中途 detach 不停进程', () => assert.equal(proc2.stopped, false));
check('中途 detach 后 host 还活着', () => assert.equal(host2.size, 1));

await host2.detach(d);
check('最后一个 detach 后停进程', () => assert.equal(proc2.stopped, true));
check('停进程后 host 为空', () => assert.equal(host2.size, 0));

console.log('\n[4] 子进程 RSS 读取');
check('★ 缓存还没填时 rssMb 立刻返回 null，不等进程表', () => {
  const t0 = performance.now();
  assert.equal(rssMb(process.pid), null);
  // 同步的 tasklist 在 Windows 上约 600ms。首次调用会顺带发起一次异步刷新，光是 spawn 子进程
  // 就要十几到几十毫秒（满载跑整套测试时实测 21.8ms），所以门槛放在 200ms：
  // 足以区分"等了进程表"和"没等"，又不会因为机器忙而误报。
  assert.ok(performance.now() - t0 < 200, `${performance.now() - t0}ms`);
});
{
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 1);
  const t0 = performance.now();
  const [m1, m2] = await Promise.all([refreshRssMap({ force: true }), refreshRssMap({ force: true })]);
  const elapsed = performance.now() - t0;
  clearInterval(timer);
  check('RSS 表是 Map', () => assert.ok(m1 instanceof Map));
  check('并发刷新共用同一次读取', () => assert.equal(m1, m2));
  // 读得太快（<25ms）时不强求定时器已经触发过。
  check('★ 刷新进程表期间事件循环照常转', () => assert.ok(elapsed < 25 || ticks > 0, `elapsed=${elapsed}ms ticks=${ticks}`));
}
check('刷新后能读到本进程的 RSS', () => assert.ok(rssMb(process.pid) > 0, String(rssMb(process.pid))));
check('读不到返回 null（不是 0）', () => assert.equal(rssMb(99999999), null));

console.log('\n[5] 共享进程默认开启（0.5.0）');

check('本进程（未设环境变量）默认开启', () => assert.equal(SHARED_PROCESS, true));

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cfgUrl = pathToFileURL(join(root, 'src', 'config.mjs')).href;
/** 在子进程里读一次 config（模块加载期读环境变量，同进程改 env 不生效）。 */
const sharedWith = (value) =>
  execFileSync(
    process.execPath,
    [
      '-e',
      `import(${JSON.stringify(cfgUrl)}).then((m) => process.stdout.write(String(m.SHARED_PROCESS)))`,
    ],
    { cwd: root, env: { ...process.env, DSH_MCP_SHARED_PROCESS: value }, encoding: 'utf8' },
  ).trim();

check('DSH_MCP_SHARED_PROCESS=0 可以关掉', () => assert.equal(sharedWith('0'), 'false'));
check('DSH_MCP_SHARED_PROCESS=1 显式开启', () => assert.equal(sharedWith('1'), 'true'));
check('空串按"未设置"处理（仍默认开）', () => assert.equal(sharedWith(''), 'true'));

console.log('\n[6] 抢占前检查共享进程连坐');

const bus = new Hub({ log });
bus.hosts.set('a', {
  pid: 4242,
  conversations: new Map([
    ['session-a', {}],
    ['session-b', {}],
  ]),
});

check('列出同 PID 上的其它会话', () =>
  assert.deepEqual(bus.hostVictimsOf(4242, 'session-a'), ['session-b']));
check('换一个会话视角同样列得出', () =>
  assert.deepEqual(bus.hostVictimsOf(4242, 'session-b'), ['session-a']));
check('查不到该 PID 时返回空', () => assert.deepEqual(bus.hostVictimsOf(9999, 'session-a'), []));
check('PID 为空时返回空', () => assert.deepEqual(bus.hostVictimsOf(null, 'session-a'), []));

console.log('\n[7] ★ 并发握手：第二个调用者必须等到 initialize 回包（审计 B05）');
{
  let nextPid = 5000;
  class SlowInitAcp extends FakeAcp {
    constructor(opts) {
      super(opts);
      this.pid = nextPid++;
      this.initialized = false;
    }
    async initialize() {
      await new Promise((r) => setTimeout(r, 80));
      this.initialized = true;
    }
  }
  const h = new SessionHost({ cwd: process.cwd(), permission: 'read-only', log, hub: null, AcpProcessClass: SlowInitAcp });
  const first = h.initialize();
  await h.initialize(); // 并发的第二个调用者
  check('★ 第二个调用者返回时握手已完成', () => assert.equal(h.proc.initialized, true));
  await first;
  const pid = h.proc.pid;
  await h.initialize();
  check('握手完成后再调用不会换进程', () => assert.equal(h.proc.pid, pid));

  console.log('\n[8] ★ session/close 被拒绝时不能报告释放成功（审计 B05）');
  class CloseRejectAcp extends FakeAcp {
    request(method, params) {
      this.requests.push({ method, params });
      return method === 'session/close' ? Promise.reject(new Error('[-32603] Internal error')) : Promise.resolve({});
    }
  }
  const h2 = new SessionHost({ cwd: process.cwd(), permission: 'read-only', log, hub: null, AcpProcessClass: CloseRejectAcp });
  const x = fakeConv('session-x1');
  const y = fakeConv('session-y1');
  h2.attach(x);
  h2.attach(y);
  await h2.initialize();
  const released = await h2.detach(x);
  check('★ 仍有别的会话时，close 被拒 → detach 返回 false', () => assert.equal(released, false));
  check('进程没有被停掉（还载着别的会话）', () => assert.equal(h2.proc.stopped, false));
  const last = await h2.detach(y);
  check('最后一个会话离开时停进程，锁随进程释放 → true', () => assert.equal(last, true));

  console.log('\n[9] ★ 旧进程慢慢停完，不能把同一宿主上新拉起的进程挤出进程池（审计 C05）');
  class SlowStopAcp extends FakeAcp {
    constructor(opts) {
      super(opts);
      this.pid = nextPid++;
    }
    async stop() {
      await new Promise((r) => setTimeout(r, 80));
      return super.stop();
    }
  }
  const pool = new Hub({ log });
  const h3 = new SessionHost({ cwd: process.cwd(), permission: 'read-only', log, hub: pool, AcpProcessClass: SlowStopAcp });
  pool.hosts.set('k', h3);
  const old = fakeConv('session-old');
  h3.attach(old);
  await h3.initialize();
  const stopping = h3.detach(old); // 最后一个会话离开 → 开始停旧进程（很慢）
  await new Promise((r) => setTimeout(r, 10)); // 让 detach 走过 session/close，真正进入 stop
  check('旧进程已进入停止流程', () => assert.ok(h3.stopping && h3.proc === null));
  const n1 = fakeConv('session-n1');
  const n2 = fakeConv('session-n2');
  h3.attach(n1);
  h3.attach(n2);
  await h3.initialize(); // 同一宿主上拉起新进程
  const newPid = h3.pid;
  await stopping;
  check('★ 旧进程停完后宿主仍在进程池里', () => assert.equal(pool.hosts.get('k'), h3));
  check('★ 抢占检查仍能查到新进程上的其它会话', () => assert.deepEqual(pool.hostVictimsOf(newPid, 'session-n1'), ['session-n2']));
  check('新进程还活着', () => assert.equal(h3.alive, true));
}

console.log('\n[10] ★ 回收：选中之后会话开跑了新回合，就不能再停它（刷新 RSS 期间的竞态）');
{
  // 回收周期选好要停的会话后还会 await（读 RSS 预算前先刷新进程表，Windows 上 1–2 秒）；这期间
  // dsh_send 可能已经在这个会话上开跑。只看"进程还活着"就停，会把正在执行的回合打断。
  const reaper = new Hub({ log });
  const stopped = [];
  const idleConv = (id) => ({
    id,
    busy: false,
    keepAlive: false,
    lastUsedAt: 0, // 早就过了空闲回收线
    recycling: null,
    proc: { alive: true, pid: 999_001, stop: async () => (stopped.push(id), true) },
  });
  const started = idleConv(`reaper-race-started-${process.pid}`);
  const idle = idleConv(`reaper-race-idle-${process.pid}`);
  reaper.conversations.set(started.id, started);
  reaper.conversations.set(idle.id, idle);
  await reaper.reapOnce({
    maxRssMb: 1,
    refreshRss: async () => {
      // 刷新期间 dsh_send 到了：prompt() 同步置 busy、刷新 lastUsedAt。
      started.busy = true;
      started.lastUsedAt = Date.now();
    },
  });
  check('★ 选中之后开跑了回合的会话没有被停', () => assert.ok(!stopped.includes(started.id), JSON.stringify(stopped)));
  check('对照：一直空闲的会话照常回收', () => assert.ok(stopped.includes(idle.id), JSON.stringify(stopped)));
  const used = idleConv(`reaper-race-used-${process.pid}`);
  reaper.conversations.clear();
  reaper.conversations.set(used.id, used);
  await reaper.reapOnce({
    maxRssMb: 1,
    refreshRss: async () => {
      used.lastUsedAt = Date.now(); // 刷新期间跑完了一个很短的回合：不再是"空闲超时"
    },
  });
  check('选中之后用过（回合已经跑完）的会话也不停', () => assert.ok(!stopped.includes(used.id), JSON.stringify(stopped)));
}

console.log('\n[11] 看门狗只隔离失去响应的共享宿主');
{
  const pool = new Hub({ log });
  const broken = new SessionHost({ cwd: '/broken', permission: 'read-only', log, hub: pool, AcpProcessClass: FakeAcp });
  const healthy = new SessionHost({ cwd: '/healthy', permission: 'read-only', log, hub: pool, AcpProcessClass: FakeAcp });
  const brokenA = fakeConv('broken-a');
  const brokenB = fakeConv('broken-b');
  const healthyA = fakeConv('healthy-a');
  broken.attach(brokenA);
  broken.attach(brokenB);
  healthy.attach(healthyA);
  pool.hosts.set('broken', broken);
  pool.hosts.set('healthy', healthy);
  await Promise.all([broken.initialize(), healthy.initialize()]);
  brokenA.proc = brokenB.proc = broken;
  writeMarker(brokenA.id, { childPid: broken.pid, cwd: broken.cwd });
  writeMarker(brokenB.id, { childPid: process.pid, cwd: broken.cwd });
  await broken.abort();
  check('Confirmed host abort removes only registrations for the exited child', () => {
    assert.equal(readMarker(brokenA.id), null);
    assert.equal(readMarker(brokenB.id)?.child_pid, process.pid);
  });
  check('隔离宿主退出池并通知其所有会话', () => {
    assert.equal(pool.hosts.has('broken'), false);
    assert.match(brokenA.exits[0], /watchdog/);
    assert.match(brokenB.exits[0], /watchdog/);
  });
  check('另一个宿主和会话继续运行', () => {
    assert.equal(pool.hosts.get('healthy'), healthy);
    assert.equal(healthy.alive, true);
    assert.equal(healthyA.exits.length, 0);
  });
}

console.log('\n[12] 共享 ACP 进程退出时，失败哨兵保留已收到的输出');
{
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-any-agent-host-exit-'));
  try {
    const dispatch = Promise.withResolvers();
    const reply = Promise.withResolvers();
    class ExitingAcp extends FakeAcp {
      request(method, params) {
        if (method !== 'session/prompt') return super.request(method, params);
        dispatch.resolve();
        return reply.promise;
      }

      crash() {
        this.alive = false;
        reply.reject(new Error('ACP crashed'));
        this.opts.onExit('ACP crashed');
      }
    }
    const pool = new Hub({ log });
    pool.runSentinelPath = (id, runId) => join(workspace, id, `${runId}.json`);
    pool.runMarkerPath = (id, runId) => join(workspace, id, `${runId}.running`);
    pool.save = () => {};
    const cwd = process.cwd();
    const shared = new SessionHost({
      cwd, permission: 'read-only', log, hub: pool, AcpProcessClass: ExitingAcp,
    });
    const conv = new Conversation({ id: 'host-exit-session', cwd, permission: 'read-only' }, pool);
    await shared.initialize();
    shared.attach(conv);
    conv.proc = shared;
    const turn = conv.prompt('run before the crash');
    await dispatch.promise;
    const proc = shared.proc;
    proc.opts.onNotification({ sessionId: conv.id, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial answer' },
    } });
    proc.opts.onNotification({ sessionId: conv.id, update: {
      sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read file', status: 'completed',
    } });
    proc.crash();
    const result = await turn;
    const stored = pool.readStoredRun(conv.id, result.run_id);
    check('失败哨兵保留正文和工具记录，供重连后的调用方读取', () => {
      assert.equal(stored.source, 'sentinel');
      assert.equal(stored.status, 'error');
      assert.equal(stored.result.error, 'ACP crashed');
      assert.equal(stored.result.answer, 'partial answer');
      assert.equal(stored.result.tools_used[0].title, 'Read file');
    });
    check('失败回合收尾后，会话空闲且已解除宿主引用', () => {
      assert.equal(conv.busy, false);
      assert.equal(conv.proc, null);
    });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

{
  const hub = new Hub({ log });
  const stopped = [];
  const add = (id, pid, age, busy = false, keepAlive = false) => {
    hub.conversations.set(id, { id, busy, keepAlive, lastUsedAt: Date.now() - age,
      proc: { alive: true, pid, stop: async () => (stopped.push(id), true) } });
  };
  add('busy-sibling', 101, 9000, true);
  add('idle-sibling', 101, 8000);
  add('oldest', 102, 7000);
  add('oldest-sibling', 102, 6000);
  add('retained', 103, 9000, false, true);
  add('retained-sibling', 103, 8500);
  const refreshRss = async () => new Map([[101, 100], [102, 100], [103, 100]]);
  await hub.reapOnce({ maxLive: 0, maxRssMb: 210, refreshRss });
  check('RSS evicts an entire idle PID and protects busy and keep-alive siblings', () =>
    assert.deepEqual(stopped, ['oldest', 'oldest-sibling']));
  stopped.length = 0;
  add('idle-host', 104, 4000);
  await hub.reapOnce({ maxRssMb: 0, maxLive: 2 });
  check('Protected shared hosts count toward the process cap', () => assert.deepEqual(stopped, ['idle-host']));
  hub.conversations.clear();
  stopped.length = 0;
  const maxLive = 2;
  for (let i = 0; i < maxLive + 1; i++) add('same-' + i, 200, 9000);
  await hub.reapOnce({ maxLive, maxRssMb: 0 });
  check('MAX_LIVE counts a shared PID once', () => assert.equal(stopped.length, 0));
  for (let i = 0; i < maxLive; i++) add('new-' + i, 300 + i, 10);
  await hub.reapOnce({ maxLive, maxRssMb: 0 });
  check('MAX_LIVE evicts the complete least recently used group', () =>
    assert.deepEqual(stopped, Array.from({ length: maxLive + 1 }, (_, i) => 'same-' + i)));
}

// 标准汇总行：test/run.mjs 与 scripts/sync-test-counts.mjs 靠它取检查数（别改格式）。
console.log(`\n===== shared host: passed ${passed}, failed ${failed} =====`);
console.log(`\n总结果: ${failed === 0 ? '通过 ✅' : `${failed} 项失败 ❌`}`);
process.exit(failed === 0 ? 0 : 1);
