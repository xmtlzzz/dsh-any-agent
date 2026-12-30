/**
 * 派发面工具（离线，不拉起 DSH）。
 *
 * 覆盖：dsh_inbox 全局待决审批、client_run_id 幂等、会话级队列的增删改提升、
 * dsh_get 的正文预算。所有对象都是本地 Conversation，不调用模型。
 */

import './live-sandbox.mjs'; // 必须是第一条 import：live 事件别写进真实 ~/.dsh
import assert from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const auditDir = mkdtempSync(join(tmpdir(), 'dsh-any-agent-audit-'));
process.env.DSH_MCP_AUDIT_FILE = join(auditDir, 'audit.jsonl');
process.env.DSH_HOME = join(auditDir, 'home');
process.env.DSH_MCP_APPROVAL = 'auto-allow';
process.env.DSH_MCP_GIT_STATUS = '0';
const { Conversation, Hub } = await import('../src/hub.mjs');
const { createHandlers } = await import('../src/tools.mjs');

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

const log = { info() {}, debug() {}, dshStderr() {} };
const sentinels = [];
const hub = {
  log,
  approvalTimeoutMs: 300_000,
  conversations: new Map(),
  save() {},
  clearRunSentinel() {},
  writeRunSentinel(id, run) {
    sentinels.push({ id, run_id: run.run_id, status: run.status });
    return `/tmp/${run.run_id}.json`;
  },
  runSentinelPath(id, runId) {
    return `/tmp/${runId}.json`;
  },
  async get(id) {
    return this.conversations.get(id);
  },
};

const conv = new Conversation({
  id: 'dispatch-tools-1',
  cwd: process.cwd(),
  permission: 'workspace-write',
  onApproval: 'ask',
}, hub);
hub.conversations.set(conv.id, conv);
const handlers = createHandlers(hub, {});

console.log('\n[1] dsh_inbox 跨会话汇总待决审批');

const options = [
  { optionId: 'allow-once', kind: 'allow_once', name: 'Allow' },
  { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' },
];
const pa = conv.onPermissionRequest({
  toolCall: { toolCallId: 'call-a', title: 'Run probe A' },
  options,
});
const pb = conv.onPermissionRequest({
  toolCall: { toolCallId: 'call-b', title: 'Run probe B' },
  options,
});

const inbox = await handlers.dsh_inbox({});
check('汇总到 2 个待决审批', () => assert.equal(inbox.structured.count, 2));
check('每一项都带 conversation_id', () =>
  assert.ok(inbox.structured.approvals.every((x) => x.conversation_id === conv.id)));
check('每一项都带 approval_id', () =>
  assert.ok(inbox.structured.approvals.every((x) => typeof x.approval_id === 'string')));
check('文本里给出裁决入口', () => assert.match(inbox.text, /dsh_approval_decide/));

for (const id of conv.snapshot().pending_approvals) {
  await handlers.dsh_approval_decide({
    conversation_id: conv.id,
    approval_id: id,
    decision: 'deny',
  });
}
await Promise.all([pa, pb]);
check('裁决后收件箱清空', () => assert.equal(conv.snapshot().pending_approvals.length, 0));
const empty = await handlers.dsh_inbox({});
check('没有待决审批时返回空列表', () => assert.equal(empty.structured.count, 0));

console.log('\n[2] client_run_id 幂等');

const r1 = conv.createRun('任务一', { clientRunId: 'idem-1' });
check('按键能取回同一个 run', () => assert.equal(conv.getRunByClientId('idem-1'), r1));
// ★ 还没结束的 run（及其幂等键）不会被挤掉（审计 C04：长任务期间取消 20 条队列记录曾挤掉它）。
for (let i = 0; i < 20; i++) conv.createRun(`填充 ${i}`).status = 'cancelled';
check('★ 未结束的 run 被 20 条已结束记录包围时仍在，幂等键仍有效', () => assert.equal(conv.getRunByClientId('idem-1'), r1));
r1.status = 'done';
for (let i = 0; i < 20; i++) conv.createRun(`填充 ${i}`).status = 'done';
check('已结束的 run 被挤出后，幂等键同步失效', () => assert.equal(conv.getRunByClientId('idem-1'), null));
check('run 记录总数仍有上限', () => assert.ok(conv.runs.length <= 20, String(conv.runs.length)));

console.log('\n[3] 会话级队列');

conv.busy = true; // 阻止自动 drain
const q1 = conv.enqueue('排队一', { clientRunId: 'q-1' });
const q2 = conv.enqueue('排队二');
check('第一条位置 = 1', () => assert.equal(q1.position, 1));
check('第二条位置 = 2', () => assert.equal(q2.position, 2));
check('队列列出两条', () => assert.equal(conv.queueList().length, 2));

conv.queueUpdate(q1.run.run_id, '排队一（改）');
check('update 改写了预览', () => assert.equal(conv.queueList()[0].preview, '排队一（改）'));

conv.queuePromote(q2.run.run_id);
check('promote 提到队首', () => assert.equal(conv.queueList()[0].run_id, q2.run.run_id));

const before = sentinels.length;
await handlers.dsh_queue({ conversation_id: conv.id, action: 'remove', run_id: q1.run.run_id });
check('remove 后 run 标记为 cancelled', () => assert.equal(q1.run.status, 'cancelled'));
check('remove 写了 cancelled 哨兵', () => assert.equal(sentinels.length, before + 1));
check('remove 后队列只剩一条', () => assert.equal(conv.queueList().length, 1));

conv.busy = false;
conv.queue.length = 0;

console.log('\n[3b] 派发竞态（假 ACP 进程，不拉 DSH）');

/** 假 ACP 进程：session/prompt 挂起，直到 end() 或 session/cancel。 */
function fakeProc() {
  const pending = [];
  const proc = {
    alive: true,
    prompts: 0,
    log: [],
    promptTexts: [],
    request(method, params) {
      proc.log.push(method);
      if (method !== 'session/prompt') return Promise.resolve({});
      proc.prompts += 1;
      proc.promptTexts.push(params.prompt[0].text);
      return new Promise((resolve) => pending.push(resolve));
    },
    notify(method) {
      proc.log.push(`notify:${method}`);
      if (method === 'session/cancel') for (const r of pending.splice(0)) r({ stopReason: 'cancelled' });
    },
    end() {
      for (const r of pending.splice(0)) r({ stopReason: 'end_turn' });
    },
  };
  return proc;
}
function raceConv(id, coldMs = 0, owner = hub) {
  const c = new Conversation({ id, cwd: auditDir, permission: 'workspace-write', onApproval: 'auto-allow' }, owner);
  const proc = fakeProc();
  c.ensureAlive = async () => {
    c.proc = proc;
    if (coldMs) await new Promise((r) => setTimeout(r, coldMs));
    return proc;
  };
  return { c, proc };
}
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
for (const policy of ['auto-allow', 'auto-deny']) {
  const { c, proc } = raceConv('interject-' + policy);
  c.onApproval = policy;
  hub.conversations.set(c.id, c);
  if (policy === 'auto-deny') await c.prompt('previous turn', { wait: false });
  const receipt = await handlers.dsh_interject({ conversation_id: c.id, message: 'continue', timeout_ms: 10 });
  check('Timed-out ' + policy + ' interjection returns the turn wait and background commands', () => {
    assert.equal(receipt.structured.interjected, policy === 'auto-deny' ? 'interject' : 'idle');
    assert.ok(receipt.structured.waited_ms >= 0);
    assert.equal(receipt.structured.turn_waited_ms, 10);
    assert.equal(receipt.structured.still_running, true);
    assert.match(receipt.text, /Bash\(run_in_background\)/);
    assert.ok(receipt.text.includes(receipt.structured.sentinel_file_posix));
  });
  proc.end();
  await c.waitIdle();
}
{
  // 审计 C02：冷启动（拉进程 + resume）期间 dsh_interrupt 成功，原任务就不能再发出去。
  const { c, proc } = raceConv('race-cold-interrupt', 200);
  const pending = c.prompt('任务', { wait: false });
  await tick();
  const ir = await c.interrupt();
  const res = await pending;
  await tick(300);
  check('★ 冷启动期间中断：报告 interrupted 且标明 before_dispatch', () => assert.deepEqual(ir, { interrupted: true, before_dispatch: true }));
  check('★ 冷启动期间中断：session/prompt 从未发出', () => assert.equal(proc.prompts, 0, JSON.stringify(proc.log)));
  check('冷启动期间中断：回合以 cancelled 收尾并写哨兵', () => {
    assert.equal(c.getRun(res.run_id).status, 'cancelled');
    assert.ok(sentinels.some((s) => s.run_id === res.run_id && s.status === 'cancelled'));
  });
  check('冷启动期间中断后会话空闲、可再派活', () => assert.equal(c.busy, false));
}
{
  // 审计 C04：两条并发 dsh_interject(mode='queue') 都必须执行，不能一条撞上“正在跑另一个回合”。
  const { c, proc } = raceConv('race-double-queue');
  await c.prompt('长任务', { wait: false });
  for (let i = 0; i < 300 && proc.prompts < 1; i++) await tick(10);
  const settle = (p) => p.then((r) => ({ ok: true, r }), (e) => ({ ok: false, e }));
  const a = settle(c.interject('A', { mode: 'queue', clientRunId: 'race-qa' }));
  const b = settle(c.interject('B', { mode: 'queue', clientRunId: 'race-qb' }));
  await tick();
  // 每一轮都等 session/prompt 真的发出再结束它。
  for (let n = 1; n <= 3; n++) {
    for (let i = 0; i < 300 && proc.prompts < n; i++) await tick(10);
    proc.end();
  }
  const [ra, rb] = await Promise.all([a, b]);
  check('★ 两条排队插话都成功', () => assert.ok(ra.ok && rb.ok, `${ra.e?.message ?? ''} ${rb.e?.message ?? ''}`));
  check('★ 一共发出 3 次 session/prompt', () => assert.equal(proc.prompts, 3));
  check('两条插话的 run 都已完成', () =>
    assert.deepEqual([c.getRunByClientId('race-qa')?.status, c.getRunByClientId('race-qb')?.status], ['done', 'done']));
}
{
  // 审计 C04：长任务期间取消 20 条队列记录，原任务的 run 与 client_run_id 仍然有效。
  const { c, proc } = raceConv('race-evict');
  const first = await c.prompt('长任务', { wait: false, run: c.createRun('长任务', { clientRunId: 'race-long' }) });
  for (let i = 0; i < 300 && proc.prompts < 1; i++) await tick(10);
  for (let i = 0; i < 20; i++) c.queueRemove(c.enqueue(`q${i}`).run.run_id);
  check('★ 原任务的幂等键仍指向在跑的 run', () => assert.equal(c.getRunByClientId('race-long')?.run_id, first.run_id));
  proc.end();
  await tick();
}
{
  // "最近回合"必须是正在跑的那个：排队的回合记录建得更晚，排队后被取消也一样，都不能顶替它
  // （真机测试时 dsh_status 显示 state=running，run 却是一个刚取消的排队回合）。
  const { c, proc } = raceConv('race-latest-run');
  hub.conversations.set(c.id, c);
  const running = await c.prompt('长任务', { wait: false });
  for (let i = 0; i < 300 && proc.prompts < 1; i++) await tick(10);
  const queued = c.enqueue('排队的').run;
  const st1 = await handlers.dsh_status({ conversation_id: c.id });
  check('★ 有回合在排队时，dsh_status 的 run 是正在跑的那个', () => assert.equal(st1.structured.run?.run_id, running.run_id));
  c.queueRemove(queued.run_id);
  const st2 = await handlers.dsh_status({ conversation_id: c.id });
  check('★ 排队的回合被取消后，dsh_status 的 run 仍是正在跑的那个', () =>
    assert.deepEqual([st2.structured.run?.run_id, st2.structured.run?.status], [running.run_id, 'running']));
  const got = await handlers.dsh_get({ conversation_id: c.id });
  check('不带 run_id 的 dsh_get 取的也是正在跑的那个', () => assert.equal(got.structured.run?.run_id, running.run_id));
  proc.end();
  for (let i = 0; i < 500 && c.busy; i++) await tick(10);
  const st3 = await handlers.dsh_status({ conversation_id: c.id });
  check('跑完以后：run 是刚跑完的那个，不是更晚建、没开跑就取消的排队回合', () =>
    assert.deepEqual([st3.structured.run?.run_id, st3.structured.run?.status], [running.run_id, 'done']));
  check('按 run_id 仍能取到被取消的排队回合', () => assert.equal(c.getRun(queued.run_id).status, 'cancelled'));
  await c.prompt('block the queue', { wait: false });
  const a = c.enqueue('A').run;
  const b = c.enqueue('B').run;
  c.queuePromote(b.run_id);
  for (const text of ['block the queue', 'B', 'A']) {
    for (let i = 0; i < 300 && proc.promptTexts.at(-1) !== text; i++) await tick(10);
    assert.equal(proc.promptTexts.at(-1), text);
    proc.end();
  }
  for (let i = 0; i < 300 && a.status !== 'done'; i++) await tick(10);
  // Reordering must also work for backends that finish multiple turns in one clock tick.
  b.started_at = a.started_at;
  b.ended_at = a.ended_at;
  const latestGet = await handlers.dsh_get({ conversation_id: c.id });
  const latestStatus = await handlers.dsh_status({ conversation_id: c.id });
  check('队列提升后，get 和 status 都返回最后开跑的回合', () => {
    assert.ok(a.start_order > b.start_order);
    assert.equal(latestGet.structured.run.run_id, a.run_id);
    assert.equal(latestStatus.structured.run.run_id, a.run_id);
  });
  hub.conversations.delete(c.id);
}
{
  // 真实 DSH 的 tool_call 不带 name，工具名在 title 里（"pwsh" / "read"）。结果与哨兵里的
  // tools_used[].name 曾一律是 null；title 像标识符时补成名字，带空格的描述性 title 不当名字。
  const { c, proc } = raceConv('tool-names');
  const pending = c.prompt('用几个工具', { wait: true, timeoutMs: 0 });
  for (let i = 0; i < 300 && proc.prompts < 1; i++) await tick(10);
  const up = (u) => c.onUpdate({ sessionId: c.id, update: u });
  up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'pwsh', kind: 'other', status: 'pending', rawInput: { command: 'ls' } });
  up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
  up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'read src/a.ts', kind: 'read', status: 'completed' });
  up({ sessionUpdate: 'tool_call', toolCallId: 't3', name: 'grep', title: 'search', status: 'completed' });
  proc.end();
  const res = await pending;
  const byId = Object.fromEntries((res.tools_used ?? []).map((t) => [t.id, t]));
  check('★ 只有 title "pwsh"：name 补成 pwsh（之前是 null）', () => assert.equal(byId.t1?.name, 'pwsh', JSON.stringify(byId.t1)));
  check('title 是带空格的描述：不当名字', () => assert.equal(byId.t2?.name ?? null, null, JSON.stringify(byId.t2)));
  check('DSH 给了 name 就用它，不被 title 覆盖', () => assert.equal(byId.t3?.name, 'grep', JSON.stringify(byId.t3)));
  check('title 原样保留', () => assert.deepEqual([byId.t1?.title, byId.t2?.title], ['pwsh', 'read src/a.ts']));
}

console.log('\n[4] dsh_get 正文预算');

const long = conv.createRun('长输出');
long.status = 'done';
long.ended_at = Date.now();
long.elapsed_ms = 10;
long.result = {
  conversation_id: conv.id,
  run_id: long.run_id,
  stop_reason: 'end_turn',
  error: null,
  answer: '0123456789',
  thinking_stats: { hidden: true, chars: 0, chunks: 0, ms: 0 },
  tools_used: [
    { id: 't1', title: 'edit', status: 'completed', input: { path: 'a.js', new_string: 'x'.repeat(50_000) } },
    { id: 't2', title: 'pwsh', status: 'completed', input: { command: 'npm test' } },
    { id: 't3', title: 'read', status: 'completed' },
  ],
  workspace_changed: false,
  elapsed_ms: 10,
};
const got = await handlers.dsh_get({
  conversation_id: conv.id,
  run_id: long.run_id,
  max_chars: 5,
});
check('text 只显示前 5 个字符', () => assert.match(got.text, /01234/));
check('text 不显示后半段', () => assert.ok(!got.text.includes('56789')));
check('structured 标记已截断', () => assert.equal(got.structured.run.answer_truncated, true));
check('structured 给出 next_offset', () => assert.equal(got.structured.run.next_offset, 5));
check('★ structured 正文也按预算截断', () => assert.equal(got.structured.run.result.answer, '01234'));
check('★ structured 去掉工具输入，只留 input_chars', () => {
  const tools = got.structured.run.result.tools_used;
  assert.equal(tools.length, 3);
  assert.ok(tools.every((t) => !('input' in t)));
  assert.ok(tools[0].input_chars > 50_000);
  assert.equal(tools[0].title, 'edit');
  assert.ok(!('input_chars' in tools[2]), '本来没有 input 的工具不凭空加字段');
});
check('★ 压缩后整个 structured 远小于工具输入体积', () =>
  assert.ok(JSON.stringify(got.structured).length < 10_000, String(JSON.stringify(got.structured).length)));
check('structured 标记 result_compacted', () => assert.equal(got.structured.run.result_compacted, true));
check('压缩不改动内存里的原始结果', () => {
  assert.equal(long.result.answer, '0123456789');
  assert.equal(long.result.tools_used[0].input.path, 'a.js');
});
const gotFull = await handlers.dsh_get({ conversation_id: conv.id, run_id: long.run_id });
check('max_chars=0 时仍返回完整结果（向后兼容）', () => {
  assert.equal(gotFull.structured.run.result.answer, '0123456789');
  assert.equal(gotFull.structured.run.result.tools_used[0].input.path, 'a.js');
  assert.ok(!('result_compacted' in gotFull.structured.run));
});

console.log('\n[4b] dsh_get waiting, turn numbers and attention cues');
{
  const owner = new Hub({ log });
  const reader = new Hub({ log });
  const { c, proc } = raceConv('run-wait', 0, owner);
  c.onApproval = 'ask';
  owner.conversations.set(c.id, c);
  reader.conversations.set(c.id, new Conversation(c.toState(), reader));
  const local = createHandlers(owner);
  const remote = createHandlers(reader);
  const receipt = await c.prompt('Wait for fake ACP', { wait: false });
  const args = { conversation_id: c.id, run_id: receipt.run_id };
  const waitArgs = { ...args, wait_ms: 5000 };

  for (const invalid of [-1, 120001, NaN, Infinity]) {
    const error = await local.dsh_get({ ...args, wait_ms: invalid }).catch((e) => e);
    check(`wait_ms rejects ${invalid}`, () => assert.match(error.message, /wait_ms.*120000/));
  }
  for (const wait_ms of [undefined, null, 0]) {
    const { structured, text } = await local.dsh_get({ ...args, wait_ms });
    check(`wait_ms=${wait_ms} keeps the immediate result shape and exposes turn 1`, () => {
      assert.equal(structured.run.turn, 1);
      assert.ok(!('wait_reason' in structured) && !('waited_ms' in structured));
      assert.match(text, /第 1 轮|turn 1/);
    });
  }

  const pending = local.dsh_get(waitArgs);
  const diskPending = remote.dsh_get(waitArgs);
  await Promise.resolve(); // Hub.get resolves before the approval arrives.
  check('dsh_get subscribes while the run is active', () => assert.equal(c.runWaiters.size, 1));
  const permission = c.onPermissionRequest({ toolCall: { toolCallId: 'approve', title: 'Run probe' }, options });
  const awakened = await pending;
  const alreadyPending = await local.dsh_get(waitArgs);
  const diskApproval = await remote.dsh_get(waitArgs);
  const diskAwakened = await diskPending;
  check('dsh_get wakes on a new approval and returns its details', () => {
    assert.equal(awakened.structured.wait_reason, 'approval_pending');
    assert.ok(awakened.structured.waited_ms >= 0 && awakened.structured.waited_ms < waitArgs.wait_ms);
    assert.equal(awakened.structured.pending_approvals.length, 1);
    assert.equal(awakened.structured.pending_approval_details[0].approval_id, awakened.structured.pending_approvals[0]);
    assert.match(awakened.text, /等待审批|waiting for approval/);
  });
  check('an already pending approval returns immediately in memory and via the disk marker', () => {
    assert.equal(alreadyPending.structured.wait_reason, 'approval_pending');
    assert.equal(diskApproval.structured.wait_reason, 'approval_pending');
    assert.equal(diskApproval.structured.run.source, 'receipt');
    assert.equal(diskApproval.structured.run.turn, 1);
    assert.equal(diskAwakened.structured.wait_reason, 'approval_pending');
    assert.equal(c.runWaiters.size, 0);
  });

  const update = (id, status) => c.onUpdate({ update: { sessionUpdate: 'tool_call_update', toolCallId: id, name: id, status } });
  update('old-tool', 'in_progress');
  update('current-tool', 'in_progress');
  const startedAt = c.currentToolStartedAt = Date.now() - 61_000;
  update('old-tool', 'completed');
  update('current-tool', 'in_progress');
  check('unrelated tool completion and repeated updates preserve the active tool timer', () => {
    assert.equal(c.currentToolId, 'current-tool');
    assert.equal(c.currentToolStartedAt, startedAt);
  });

  async function checkAttention(kind, pattern, validate) {
    const status = await local.dsh_status(args);
    const list = await local.dsh_list({ include_closed: false });
    check(`dsh_list and dsh_status show ${kind}`, () => {
      assert.equal(status.structured.run.turn, 1);
      for (const data of [status.structured, list.structured.conversations.find((item) => item.conversation_id === c.id)]) {
        assert.equal(data.attention.kind, kind);
        validate(data);
      }
      assert.match(status.text, pattern);
      assert.match(list.text, pattern);
    });
  }

  await checkAttention('approval_pending', /⚠️(?:待决审批|pending approvals)=1/, (data) => {
    assert.equal(data.pending_approval_count, 1);
    assert.equal(data.attention.count, 1);
    assert.ok(data.attention.wait_ms >= 0 && data.tool_elapsed_ms >= 60_000);
  });
  c.decideApproval(awakened.structured.pending_approvals[0], 'deny');
  await permission;
  await checkAttention('slow_tool', /⚠️(?:慢工具|slow tool)=current-tool/, (data) => {
    assert.equal(data.pending_approval_count, 0);
    assert.equal(data.attention.tool, 'current-tool');
    assert.equal(data.attention.elapsed_ms, data.tool_elapsed_ms);
  });
  update('current-tool', 'completed');
  c.lastProgressAt = Date.now() - 62_000;
  await checkAttention('stalled', /⚠️(?:无进展|no progress)=/, (data) => {
    assert.equal(data.pending_approval_count, 0);
    assert.equal(data.tool_elapsed_ms, null);
    assert.ok(data.attention.since_progress_ms >= 60_000);
  });

  const queued = c.enqueue('Cancel before dispatch').run;
  const queuedWait = local.dsh_get({ ...waitArgs, run_id: queued.run_id });
  await Promise.resolve();
  c.queueRemove(queued.run_id);
  const cancelled = await queuedWait;
  check('a queued run wakes on cancellation without a turn number', () => {
    assert.equal(cancelled.structured.wait_reason, 'completed');
    assert.equal(cancelled.structured.run.status, 'cancelled');
    assert.equal(cancelled.structured.run.turn, null);
    assert.equal(c.currentRun?.run_id, receipt.run_id);
  });

  const timeout = await local.dsh_get({ ...args, wait_ms: 20 });
  check('wait timeout leaves the run running and unsubscribes', () => {
    assert.equal(timeout.structured.wait_reason, 'timeout');
    assert.equal(timeout.structured.run.status, 'running');
    assert.match(timeout.text, /等待超时|wait timed out/);
    assert.equal(c.runWaiters.size, 0);
  });
  const controller = new AbortController();
  const aborted = local.dsh_get(waitArgs, { signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  const abortResult = await aborted;
  check('aborting an active wait leaves the run running and unsubscribes', () => {
    assert.equal(abortResult.structured.wait_reason, 'aborted');
    assert.equal(abortResult.structured.run.status, 'running');
    assert.equal(c.runWaiters.size, 0);
  });

  const finished = local.dsh_get(waitArgs);
  const diskFinished = remote.dsh_get(waitArgs);
  await Promise.resolve();
  update('bad-tool', 'failed');
  proc.end();
  for (const response of await Promise.all([finished, diskFinished])) {
    check(`dsh_get returns the terminal turn early from ${response.structured.run.source}`, () => {
      assert.equal(response.structured.wait_reason, 'completed');
      assert.ok(response.structured.waited_ms >= 0 && response.structured.waited_ms < waitArgs.wait_ms);
      assert.equal(response.structured.run.status, 'done');
      assert.equal(response.structured.run.turn, 1);
      assert.equal(response.structured.run.step_count, 4);
      assert.deepEqual(response.structured.run.tool_steps, { 'old-tool': 2, 'current-tool': 3, 'bad-tool': 4 });
      assert.match(response.text, /#4 bad-tool/);
      assert.equal(response.structured.busy, false);
    });
  }
  const compactedSteps = await local.dsh_get({ ...args, max_chars: 100 });
  check('dsh_get(max_chars) preserves tool step indices', () => {
    assert.deepEqual(compactedSteps.structured.run.tool_steps, { 'old-tool': 2, 'current-tool': 3, 'bad-tool': 4 });
  });
  const reloaded = await remote.dsh_status(args);
  check('dsh_status recovers the turn number and step count from disk', () => {
    assert.equal(reloaded.structured.run.turn, 1);
    assert.equal(reloaded.structured.run.step_count, 4);
    assert.equal(reloaded.structured.attention, null);
    assert.equal(c.runWaiters.size, 0);
  });
}

console.log('\n[4c] 思考期活跃心跳观测（phase / thinking_chars / last_thinking_ago_s）');
{
  const beatHub = {
    log,
    approvalTimeoutMs: 300_000,
    conversations: new Map(),
    save() {},
    clearRunSentinel() {},
    writeRunSentinel(id, run) {
      return `/tmp/${run.run_id}.json`;
    },
    runSentinelPath(id, runId) {
      return `/tmp/${runId}.json`;
    },
    async get(id) {
      return this.conversations.get(id);
    },
    async list() {
      return [...this.conversations.values()].map((item) => item.snapshot());
    },
  };
  const { c, proc } = raceConv('thinking-heartbeat', 0, beatHub);
  c.onApproval = 'ask';
  beatHub.conversations.set(c.id, c);
  const beatHandlers = createHandlers(beatHub, {});
  const { schemaIssue } = await import('../src/tool-schema.mjs');
  const { TOOL_DEFS } = await import('../src/tool-defs.mjs');
  const statusDef = TOOL_DEFS.find((t) => t.name === 'dsh_status');
  const up = (update) => c.onUpdate({ sessionId: c.id, update });

  await c.prompt('思考期心跳测试', { wait: false });
  for (let i = 0; i < 300 && proc.prompts < 1; i++) await tick(10);

  const initial = c.snapshot();
  check('running 且尚无更新时 phase=thinking，thinking_chars=0，last_thinking_ago_s=null', () => {
    assert.equal(initial.phase, 'thinking');
    assert.equal(initial.thinking_chars, 0);
    assert.equal(initial.last_thinking_ago_s, null);
  });

  const secretOne = 'SECRET_THOUGHT_4C_ALPHA';
  const secretTwo = 'SECRET_THOUGHT_4C_BETA';
  up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: secretOne } });
  const snapThinking = c.snapshot();
  check('agent_thought_chunk 更新 thinking_chars 与 last_thinking_ago_s，phase=thinking', () => {
    assert.equal(snapThinking.phase, 'thinking');
    assert.equal(snapThinking.thinking_chars, secretOne.length);
    assert.ok(Number.isInteger(snapThinking.last_thinking_ago_s) && snapThinking.last_thinking_ago_s >= 0);
    assert.equal(c.lastActivityKind, 'thinking');
  });
  up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: secretTwo } });
  const snapMoreThinking = c.snapshot();
  check('thinking_chars 随后续 agent_thought_chunk 递增', () => {
    assert.equal(snapMoreThinking.thinking_chars, secretOne.length + secretTwo.length);
    assert.ok(snapMoreThinking.thinking_chars > snapThinking.thinking_chars);
  });

  const statusThinking = await beatHandlers.dsh_status({ conversation_id: c.id });
  const listThinking = await beatHandlers.dsh_list({ only_running: true });
  const listed = listThinking.structured.conversations.find((item) => item.conversation_id === c.id);
  check('dsh_status structured 与 text 暴露思考心跳，且不含思考正文', () => {
    assert.equal(statusThinking.structured.phase, 'thinking');
    assert.equal(statusThinking.structured.thinking_chars, snapMoreThinking.thinking_chars);
    assert.ok(Number.isInteger(statusThinking.structured.last_thinking_ago_s)
      && statusThinking.structured.last_thinking_ago_s >= 0);
    assert.match(statusThinking.text, /(?:阶段|phase)=thinking/);
    assert.match(statusThinking.text, /(?:思考|thinking)=\d+(?:字| chars)/);
    assert.ok(!statusThinking.text.includes(secretOne) && !statusThinking.text.includes(secretTwo));
    assert.ok(!JSON.stringify(statusThinking.structured).includes(secretOne));
    assert.ok(!JSON.stringify(statusThinking.structured).includes(secretTwo));
  });
  check('dsh_list(only_running=true) structured 与 text 暴露思考心跳，且不含思考正文', () => {
    assert.equal(listThinking.structured.running, 1);
    assert.ok(listed);
    assert.equal(listed.phase, 'thinking');
    assert.equal(listed.thinking_chars, snapMoreThinking.thinking_chars);
    assert.ok(Number.isInteger(listed.last_thinking_ago_s) && listed.last_thinking_ago_s >= 0);
    assert.match(listThinking.text, /(?:阶段|phase)=thinking/);
    assert.match(listThinking.text, /(?:思考|thinking)=\d+(?:字| chars)/);
    assert.ok(!listThinking.text.includes(secretOne) && !listThinking.text.includes(secretTwo));
    assert.ok(!JSON.stringify(listThinking.structured).includes(secretOne));
    assert.ok(!JSON.stringify(listThinking.structured).includes(secretTwo));
  });
  check('dsh_status outputSchema 校验通过（phase 为字符串）', () => {
    assert.equal(schemaIssue(statusDef.outputSchema, statusThinking.structured, 'structuredContent'), null);
  });
  const getRunning = await beatHandlers.dsh_get({ conversation_id: c.id });
  check('dsh_get 剥离运行期心跳观测字段', () => {
    for (const key of ['phase', 'thinking_chars', 'last_thinking_ago_s']) {
      assert.ok(!(key in getRunning.structured), key);
    }
  });

  up({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc-heartbeat',
    name: 'pwsh',
    title: 'pwsh',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: 'echo hi' },
  });
  check('活跃工具时 phase=tool', () => {
    const snap = c.snapshot();
    assert.equal(snap.phase, 'tool');
    assert.equal(snap.current_tool, 'pwsh');
    assert.equal(c.lastActivityKind, 'tool');
  });
  up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'tool-time thought' } });
  check('工具活跃时收到思考块不改变 phase=tool', () => assert.equal(c.snapshot().phase, 'tool'));
  up({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-heartbeat', status: 'completed' });
  check('工具结束后 phase 回到 thinking', () => {
    const snap = c.snapshot();
    assert.equal(snap.phase, 'thinking');
    assert.equal(snap.current_tool, null);
    assert.equal(c.lastActivityKind, null);
  });

  up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '正在整理答复' } });
  check('收到正文块后 phase=answer', () => {
    assert.equal(c.snapshot().phase, 'answer');
    assert.equal(c.lastActivityKind, 'answer');
  });

  const permission = c.onPermissionRequest({
    toolCall: { toolCallId: 'tc-approval', title: 'Run probe' },
    options,
  });
  const approvalId = [...c.pendingApprovals.keys()][0];
  check('待决审批优先：phase=waiting_approval', () => {
    assert.equal(c.snapshot().phase, 'waiting_approval');
    assert.ok(approvalId);
  });
  up({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc-approval',
    name: 'read',
    title: 'read',
    status: 'in_progress',
  });
  check('待决审批优先于活跃工具：phase 仍为 waiting_approval', () => {
    assert.equal(c.snapshot().phase, 'waiting_approval');
  });
  await beatHandlers.dsh_approval_decide({
    conversation_id: c.id,
    approval_id: approvalId,
    decision: 'deny',
  });
  await permission;
  check('审批裁决后 phase 回到 tool', () => assert.equal(c.snapshot().phase, 'tool'));
  up({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-approval', status: 'completed' });
  up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '最终答复' } });
  check('工具结束后收到正文：phase=answer', () => assert.equal(c.snapshot().phase, 'answer'));

  proc.end();
  for (let i = 0; i < 500 && c.busy; i++) await tick(10);
  const after = c.snapshot();
  check('回合结束后心跳状态重置为 0 / 0 / null', () => {
    assert.equal(c.busy, false);
    assert.equal(after.phase, null);
    assert.equal(after.thinking_chars, 0);
    assert.equal(after.last_thinking_ago_s, null);
    assert.equal(c.turnThinkingChars, 0);
    assert.equal(c.lastThinkingAt, 0);
    assert.equal(c.lastActivityKind, null);
  });
  const statusAfter = await beatHandlers.dsh_status({ conversation_id: c.id });
  check('dsh_status outputSchema 校验通过（phase 为 null）', () => {
    assert.equal(statusAfter.structured.phase, null);
    assert.equal(statusAfter.structured.thinking_chars, 0);
    assert.equal(statusAfter.structured.last_thinking_ago_s, null);
    assert.equal(schemaIssue(statusDef.outputSchema, statusAfter.structured, 'structuredContent'), null);
  });
  check('非 running 时 dsh_status text 不再显示阶段与思考心跳', () => {
    assert.ok(!/(?:阶段|phase)=/.test(statusAfter.text));
    assert.ok(!/(?:思考|thinking)=/.test(statusAfter.text));
  });
  const listAfter = await beatHandlers.dsh_list({ only_running: true });
  check('回合结束后 only_running=true 列表为空', () => {
    assert.equal(listAfter.structured.running, 0);
    assert.equal(listAfter.structured.conversations.length, 0);
  });
}

console.log('\n[5] 审计日志（只记元数据）');

const auditRaw = readFileSync(process.env.DSH_MCP_AUDIT_FILE, 'utf8');
check('记录了 approval_decide', () => assert.match(auditRaw, /"event":"approval_decide"/));
check('记录了 queue_remove', () => assert.match(auditRaw, /"event":"queue_remove"/));
check('不记录工具标题/命令/正文', () => assert.ok(!auditRaw.includes('Run probe A')));

console.log('\n[6] dsh_doctor');

process.env.DSH_MCP_UPDATE_CHECK = '0'; // 测试离线：新版本检查不去 npm
const doc = await handlers.dsh_doctor();
const ids = doc.structured.checks.map((c) => c.id);
check('返回 checks 数组', () => assert.ok(Array.isArray(doc.structured.checks)));
check('包含关键检查项', () => {
  for (const id of ['dsh_bin', 'profile', 'state', 'runs_dir', 'locks_dir', 'sessions', 'config', 'daemon', 'workspace_sync']) {
    assert.ok(ids.includes(id), `缺少 ${id}`);
  }
});
check('daemon 降级时会报 warn 并附带原因', async () => {
  hub.runtime = { mode: 'direct', fallbackReason: 'pipe blocked', logFile: '/tmp/daemon-test.log' };
  try {
    const fallbackDoc = await handlers.dsh_doctor();
    const d = fallbackDoc.structured.checks.find((c) => c.id === 'daemon');
    assert.ok(d && d.status === 'warn' && /pipe blocked/.test(d.detail), JSON.stringify(d));
  } finally {
    delete hub.runtime;
  }
});
check('verdict 是 ok 或 fail', () => assert.ok(['ok', 'fail'].includes(doc.structured.verdict)));
check('update 检查在、关掉时如实说没查', () => {
  const u = doc.structured.checks.find((c) => c.id === 'update');
  assert.ok(u && u.status === 'ok' && /DSH_MCP_UPDATE_CHECK=0/.test(u.detail), JSON.stringify(u));
});
check('text 逐项列出结果', () => assert.match(doc.text, /dsh_bin/));
check('找到 DSH 时才附带 dsh_version 检查', () => {
  const dshFound = doc.structured.checks.find((c) => c.id === 'dsh_bin')?.status !== 'fail';
  assert.equal(ids.includes('dsh_version'), dshFound);
});

console.log('\n[6a] 磁盘会话探测与失效工作区');
{
  const missing = join(auditDir, 'old-workspace');
  const probeHub = new Hub();
  const stale = new Conversation({ id: 'old-first', cwd: missing, permission: 'workspace-write' }, probeHub);
  probeHub.conversations.set(stale.id, stale);
  const fixtureEnv = {
    DSH_BIN: fileURLToPath(new URL('./fake-acp.mjs', import.meta.url)),
    DSH_RUNTIME: process.execPath,
    FAKE_ACP_DIR: auditDir,
    FAKE_ACP_SESSIONS: JSON.stringify([{ sessionId: 'other-disk-session', cwd: auditDir }]),
  };
  const before = Object.entries(fixtureEnv).map(([key]) => [key, process.env[key]]);
  try {
    Object.assign(process.env, fixtureEnv);
    const all = await probeHub.list({});
    check('首个已登记会话目录丢失时，全局列表仍能发现其它磁盘会话', () => {
      assert.equal(probeHub.lastProbe.ok, true);
      const detached = all.find((session) => session.conversation_id === 'other-disk-session');
      assert.equal(detached?.tool_elapsed_ms, null);
      assert.deepEqual(detached.pending_approvals, []);
      assert.equal(detached.pending_approval_count, 0);
      assert.equal(detached.attention, null);
    });
    const filtered = await probeHub.list({ cwd: missing });
    check('显式指定失效 cwd 时仍返回对应的探测错误', () => {
      assert.equal(probeHub.lastProbe.ok, false);
      assert.ok(probeHub.lastProbe.error.includes(missing));
      assert.ok(filtered.every((session) => session.cwd === missing));
    });
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

console.log('\n[6b] DSH 版本档位与 npx 缓存识别');
{
  const { dshVersionStatus, isNpxCachePath } = await import('../src/config.mjs');
  const lvl = (v) => dshVersionStatus(v).level;
  check('null → unknown/warn', () => assert.equal(dshVersionStatus(null).status, 'warn'));
  check('0.1.4 → unsupported', () => assert.equal(lvl('0.1.4'), 'unsupported'));
  check('0.1.5-rc.1 → partial', () => assert.equal(lvl('0.1.5-rc.1'), 'partial'));
  check('0.1.7-rc.1 → verified/ok', () => {
    assert.equal(lvl('0.1.7-rc.1'), 'verified');
    assert.equal(dshVersionStatus('0.1.7-rc.1').status, 'ok');
  });
  check('0.1.9 → verified', () => assert.equal(lvl('0.1.9'), 'verified'));
  check('★ 0.2.1-rc.5 / 0.2.2-rc.1（全量实测过）→ verified/ok', () => {
    assert.equal(lvl('0.2.1-rc.5'), 'verified');
    assert.equal(lvl('0.2.2-rc.1'), 'verified');
    assert.equal(dshVersionStatus('0.2.2-rc.1').status, 'ok');
  });
  check('★ DSH 0.3.0-rc.2 / 0.3.0-rc.3 / 0.3.0-rc.5（全量实测过）→ verified/ok', () => {
    for (const v of ['0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.5']) {
      assert.equal(lvl(v), 'verified');
      assert.equal(dshVersionStatus(v).status, 'ok');
    }
    assert.equal(lvl('0.3.0'), 'verified');
  });
  check('★ DSH 0.4.0-rc.2 / 0.4.0（并入已验证区间）→ verified/ok', () => {
    const rc = dshVersionStatus('0.4.0-rc.2');
    assert.equal(lvl('0.4.0-rc.2'), 'verified');
    assert.equal(rc.status, 'ok');
    assert.equal(rc.rerun, true);
    assert.ok(rc.note.includes('0.8.9'));
    assert.ok(rc.noteEn.includes('0.8.9'));
    assert.equal(lvl('0.4.0'), 'verified');
    assert.equal(dshVersionStatus('0.4.0').status, 'ok');
  });
  check('★ 有全量实测记录的版本报告对应的 MCP 发布版本', () => {
    for (const [version, release] of [
      ['0.2.1-rc.5', '0.7.1'],
      ['0.2.2-rc.1', '0.5.x'],
      ['0.2.2-rc.3', '0.8.1'],
      ['0.3.0-rc.2', '0.8.7'],
      ['0.3.0-rc.3', '0.8.7'],
      ['0.3.0-rc.5', '0.8.9'],
      ['0.4.0-rc.2', '0.8.9'],
    ]) {
      const s = dshVersionStatus(version);
      assert.equal(s.rerun, true);
      assert.ok(s.note.includes(`已用 ${release} 跑过全量套件`));
      assert.ok(s.noteEn.includes(`was tested with the full suite on ${release}`));
    }
    assert.equal(dshVersionStatus('0.2.1-rc.4').rerun, false);
  });
  check('★ 区间内没有精确全量记录的版本指向兼容性矩阵，仍是 ok', () => {
    for (const v of ['0.1.7-rc.1', '0.2.2-rc.2']) {
      const s = dshVersionStatus(v);
      assert.equal(s.status, 'ok');
      assert.equal(s.rerun, false);
      assert.match(s.note, /具体实测版本见兼容性矩阵/);
      assert.match(s.noteEn, /compatibility matrix for exact test records/);
    }
  });
  check('每个档位都带英文说明', () => {
    for (const v of [null, '0.1.4', '0.1.5-rc.1', '0.2.1-rc.5', '0.3.0']) {
      assert.ok(dshVersionStatus(v).noteEn, String(v));
    }
  });
  check('★ 0.4.1-rc.1 / 0.4.1 → unverified/warn（0.4.1 仍为未验证）', () => {
    for (const v of ['0.4.1-rc.1', '0.4.1']) {
      assert.equal(lvl(v), 'unverified');
      assert.equal(dshVersionStatus(v).status, 'warn');
    }
  });
  check('★ 0.4.1-alpha.1 → unverified/warn（预览版不在已验证区间）', () => {
    for (const v of ['0.4.1-alpha.1']) {
      assert.equal(lvl(v), 'unverified');
      assert.equal(dshVersionStatus(v).status, 'warn');
    }
  });
  check('unverified 的说明里写明已验证区间（0.1.7 ~ 0.4.0）', () =>
    assert.match(dshVersionStatus('0.4.1').note, /0\.1\.7 ~ 0\.4\.0/));
  check('Windows npx 缓存路径被识别', () =>
    assert.ok(isNpxCachePath('C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\abc\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js')));
  check('POSIX npx 缓存路径被识别', () =>
    assert.ok(isNpxCachePath('/home/a/.npm/_npx/abc/node_modules/@deepseek-ai/dsh/lib/bin.js')));
  check('全局安装路径不算 npx 缓存', () =>
    assert.ok(!isNpxCachePath('/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js')));
  check('名字里含 _npx 但不是目录段时不误判', () =>
    assert.ok(!isNpxCachePath('/opt/my_npx_tools/dsh/lib/bin.js')));
}

console.log('\n[6c] PowerShell 哨兵等待命令');
{
  const { psWaitCommand, psReadCommand } = await import('../src/tools.mjs');
  const cmd = psWaitCommand("C:\\Users\\o'neil\\runs\\a $b `c.json", 30);
  check('单引号转义成两个单引号', () => assert.match(cmd, /o''neil/));
  check('路径放在单引号字面量里（$ 与反引号不展开）', () =>
    assert.match(cmd, /^\$f='C:\\Users\\o''neil\\runs\\a \$b `c\.json';/));
  check('用 -LiteralPath，不按通配符解释路径', () => assert.match(cmd, /Test-Path -LiteralPath \$f/));
  check('超时秒数写进命令', () => assert.match(cmd, /AddSeconds\(30\)/));
  {
    // 默认等待上限跟着回合总时长上限走：上限 + 5 分钟（看门狗到点取消回合也会写哨兵，哨兵一定先到）。
    const { SENTINEL_WAIT_SEC } = await import('../src/tool-render.mjs');
    const { TURN_MAX_MS, PKG_ROOT } = await import('../src/config.mjs');
    check('★ 默认等待上限 = 回合总时长上限 + 300 秒', () => {
      assert.equal(SENTINEL_WAIT_SEC, Math.ceil(TURN_MAX_MS / 1000) + 300);
      assert.match(psWaitCommand('x.json'), new RegExp(`AddSeconds\\(${SENTINEL_WAIT_SEC}\\)`));
    });
    const { spawnSync } = await import('node:child_process');
    const probe = (max) =>
      spawnSync(process.execPath, ['--input-type=module', '-e', "import('./src/tool-render.mjs').then((m) => console.log(m.SENTINEL_WAIT_SEC))"], {
        cwd: PKG_ROOT,
        encoding: 'utf8',
        env: { ...process.env, DSH_MCP_TURN_MAX_MS: max },
      }).stdout.trim();
    check('上限设成 1 小时 → 3900 秒；关掉（0）→ 35 分钟兜底', () => {
      assert.equal(probe('3600000'), '3900');
      assert.equal(probe('0'), '2100');
    });
  }

  // 真跑一遍：只在 Windows 且有 powershell.exe 时执行（CI 的 windows-latest 会覆盖到）。
  if (process.platform === 'win32') {
    const { spawnSync } = await import('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), "dsh-any-agent-ps'wait-"));
    try {
      mkdirSync(join(dir, 'a $b [c]'), { recursive: true });
      const present = join(dir, 'a $b [c]', 'run-1.json');
      writeFileSync(present, '{}');
      const ps = (c) =>
        spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', c], { encoding: 'utf8', timeout: 30_000 });
      const ok = ps(psWaitCommand(present, 5));
      check('★ 文件已存在（路径含单引号/$/方括号）→ DONE、退出 0', () => {
        assert.equal(ok.status, 0, ok.stderr);
        assert.match(ok.stdout, /DONE/);
        const pending = join(dir, 'a $b [c]', 'pending.json');
        writeFileSync(pending + '.approval', '');
        const wake = ps(psWaitCommand(pending, 5, true));
        assert.equal(wake.status, 0, wake.stderr);
        assert.equal(wake.stdout.trim(), 'CHECK_INBOX');
        writeFileSync(pending, '{}');
        assert.equal(ps(psWaitCommand(pending, 5, true)).stdout.trim(), 'DONE');
      });
      const missing = ps(psWaitCommand(join(dir, 'never.json'), 1));
      check('★ 文件一直不出现 → TIMEOUT、退出 1', () => {
        assert.equal(missing.status, 1, missing.stderr);
        assert.match(missing.stdout, /TIMEOUT/);
      });
      // ★ 读取命令：哨兵是无 BOM 的 UTF-8，PS 5.1 不带 -Encoding UTF8 会把中文读坏、JSON 解析失败。
      const zh = join(dir, 'a $b [c]', 'run-zh.json');
      writeFileSync(zh, JSON.stringify({ status: 'done', result: { answer: '三项冒烟测试全部通过' } }));
      const rd = ps(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; (${psReadCommand(zh)}).result.answer`);
      check('★ 读取命令能正确解析含中文的哨兵（路径含单引号/$/方括号）', () => {
        assert.equal(rd.status, 0, rd.stderr);
        assert.equal(rd.stdout.trim(), '三项冒烟测试全部通过');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else {
    console.log('  skipped: 非 Windows，不执行 PowerShell');
  }
  check('读取命令带 -Encoding UTF8 且用 -LiteralPath', () => {
    const c = psReadCommand("C:\\x\\o'neil.json");
    assert.match(c, /-Encoding UTF8/);
    assert.match(c, /-LiteralPath 'C:\\x\\o''neil\.json'/);
  });
}

console.log('\n[7] 团队提示注入');

{
  const { c, proc } = raceConv('team-prompts');
  hub.conversations.set(c.id, c);
  proc.teamProfile = { profile: 'dsh-team', backend: 'experimental' };
  const first = await handlers.dsh_send({ conversation_id: c.id, prompt: 'do it' });
  check('实验版 ACP 收到团队提示和原任务', () => assert.match(proc.promptTexts[0], /spawn_teammate[\s\S]*do it$/));
  const second = await handlers.dsh_send({ conversation_id: c.id, prompt: 'skip hint', team: false, queue: true });
  const third = await handlers.dsh_send({ conversation_id: c.id, prompt: 'queued before upgrade', queue: true });
  const waitUntil = async (condition) => {
    for (let i = 0; i < 300 && !condition(); i++) await tick(10);
  };
  proc.end();
  await waitUntil(() => proc.prompts >= 2);
  check('排队的 team=false 关闭本次提示', () => assert.equal(proc.promptTexts[1], 'skip hint'));
  proc.teamProfile = { profile: 'dsh-team', backend: 'native' };
  proc.end();
  await waitUntil(() => proc.prompts >= 3);
  check('实验版入队、原生宿主出队的任务不带实验版提示', () => assert.equal(proc.promptTexts[2], 'queued before upgrade'));
  proc.end();
  const runs = [first, second, third].map((receipt) => c.getRun(receipt.structured.run_id));
  await waitUntil(() => runs.every((run) => run.status === 'done'));
  check('三次派发都完成并保留原文预览', () => {
    assert.deepEqual(runs.map((run) => [run.status, run.prompt_preview]), [
      ['done', 'do it'], ['done', 'skip hint'], ['done', 'queued before upgrade'],
    ]);
  });
}

console.log('\n[8] danger-full-access 需要机器侧显式放行');

if (!process.env.DSH_MCP_ALLOW_FULL_ACCESS) {
  const guardHub = new Hub({ log });
  let guardErr = null;
  try {
    await guardHub.create({ cwd: process.cwd(), permission: 'danger-full-access' });
  } catch (e) {
    guardErr = e;
  }
  check('默认拒绝 danger-full-access', () =>
    assert.match(String(guardErr?.message), /DSH_MCP_ALLOW_FULL_ACCESS/));
} else {
  console.log('  skipped: 当前进程已放行 danger-full-access');
}

rmSync(auditDir, { recursive: true, force: true, maxRetries: 4 });

// 标准汇总行：test/run.mjs 与 scripts/sync-test-counts.mjs 靠它取检查数（别改格式）。
console.log(`\n===== dispatch tools: passed ${passed}, failed ${failed} =====`);
console.log(`\n总结果: ${failed === 0 ? '通过 ✅' : `${failed} 项失败 ❌`}`);
process.exit(failed === 0 ? 0 : 1);
