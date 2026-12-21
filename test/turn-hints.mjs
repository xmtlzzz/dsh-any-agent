/**
 * P2 回归（离线，不调用模型、不拉起 DSH）：
 *   A) HTTP 401/402 鉴权/余额快速失败时，挂载可用路由切换提示并出现在审核单/渲染/dsh_get；
 *   B) 对本轮改动的 BOM 敏感文件（.iss/.isl/.ps1/.psm1/.psd1）检测 UTF-8 BOM 变更并提醒复核。
 */

import './live-sandbox.mjs'; // 必须是第一条 import：live 事件别写进真实 ~/.dsh
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertSafeSandbox, removeSandbox } from './sandbox-home.mjs';

const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-turn-hints-'));
assertSafeSandbox(root);

const home = join(root, 'home');
process.env.DSH_MCP_LANG = 'zh';
process.env.DSH_HOME = home;
process.env.DSH_MCP_STATE = join(root, 'state.json');
process.env.DSH_MCP_RUNS_DIR = join(root, 'runs');
process.env.DSH_MCP_REVIEWS_DIR = join(root, 'reviews');
process.env.DSH_MCP_LOCKS_DIR = join(root, 'locks');
process.env.DSH_MCP_AUDIT_FILE = join(root, 'audit.jsonl');
process.env.DSH_MCP_GIT_STATUS = '0';
process.env.DSH_MCP_APPROVAL = 'auto-deny';
process.env.DSH_MCP_SHARED_PROCESS = '0';
process.env.GIT_CEILING_DIRECTORIES = root;

let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

const TURN_HINTS = new URL('../src/turn-hints.mjs', import.meta.url).href;
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
const GIT_TIMEOUT_MS = 120_000;
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, timeout: GIT_TIMEOUT_MS });
  if (r.status !== 0) {
    const stderr = String(r.stderr ?? '').trim().split(/\r?\n/).slice(-5).join('\n');
    throw new Error(`git ${args.join(' ')} 失败（退出码 ${r.status}）: ${stderr || r.error?.message || ''}`);
  }
  return String(r.stdout ?? '');
}
function makeRepo(name) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'turn hints test');
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'core.safecrlf', 'false');
  return dir;
}
function commitAll(dir, message = 'init') {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
}
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const writeBom = (file, text) => writeFileSync(file, Buffer.concat([BOM, Buffer.from(text, 'utf8')]));
const writeNoBom = (file, text) => writeFileSync(file, Buffer.from(text, 'utf8'));

/** 给假 profile 写入路由；只写声明，不放任何密钥字面量。 */
function seedProfile(profile, routes, defaultProvider) {
  const dir = join(home, 'profiles', profile);
  mkdirSync(dir, { recursive: true });
  const providers = routes.map((route) => `      ${route}:\n        apiKeyEnv: ${route.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_KEY\n        baseURL: https://api.example.invalid/v1\n        models:\n          - id: ${route}-model\n`).join('');
  const text =
    '# dsh-mcp:managed\n' +
    '- id: llm-pi-ai\n' +
    '  name: "@deepseek-ai/dsh-llm-pi-ai"\n' +
    '  config:\n' +
    '    providers:\n' +
    providers +
    '- id: agent-default-model\n' +
    '  name: "@deepseek-ai/dsh-agent-default-model"\n' +
    '  config:\n' +
    `    provider: ${defaultProvider}\n` +
    `    model: ${defaultProvider}-model\n`;
  writeFileSync(join(dir, 'cordis.patch.yml'), text, 'utf8');
}

try {
  const { isRouteAuthOrBillingError, buildRouteFailureHint } = await import('../src/turn-hints.mjs');
  const { renderSendResult, renderReviewSection } = await import('../src/tool-render.mjs');
  const { buildReviewChecklist, buildReviewTicket } = await import('../src/review.mjs');
  const {
    BOM_SENSITIVE_EXTS,
    isBomSensitivePath,
    hasUtf8Bom,
    gitStatus,
    detectBomChanges,
    diffWorkspaceSnapshots,
  } = await import('../src/git-snapshot.mjs');
  const { Conversation } = await import('../src/hub.mjs');
  const { createHandlers } = await import('../src/tools.mjs');

  console.log('\n[1] isRouteAuthOrBillingError：命中鉴权/余额错误，不误报普通数字');
  for (const [text, expected] of [
    ['HTTP 401 Unauthorized', true],
    ['request failed: HTTP 402 Payment Required', true],
    ['status=401', true],
    ['status code: 402', true],
    ['response code 401', true],
    ['401 Unauthorized', true],
    ['402 payment required', true],
    ['unauthorized', true],
    ['invalid_api_key', true],
    ['invalid api key', true],
    ['insufficient_quota', true],
    ['insufficient balance', true],
    ['Insufficient credits', true],
    ['余额不足', true],
    ['配额不足', true],
    ['line 401: syntax error', false],
    ['at src/foo.mjs:402:7', false],
    ['processed 401 files in 402ms', false],
    ['HTTP 500 Internal Server Error', false],
    ['exit code 402', false],
    ['model returned invalid JSON', false],
    ['', false],
    ['normal success', false],
  ]) {
    check(`${JSON.stringify(text)} → ${expected}`, isRouteAuthOrBillingError(text) === expected, String(isRouteAuthOrBillingError(text)));
  }

  console.log('\n[2] buildRouteFailureHint：路由筛选、双语与不泄露凭据');
  {
    let seenProfile = null;
    const stub = (profile) => {
      seenProfile = profile;
      return {
        routes: ['primary-route', 'backup-route', 'third-route'],
        agent_default_model: { provider: 'primary-route', model: 'm' },
        apiKeyEnv: 'SHOULD_NOT_LEAK',
        baseURL: 'https://user:pass@secret.example.invalid/v1',
      };
    };
    const hint = buildRouteFailureHint({
      error: 'HTTP 402 Payment Required token=LEAK123',
      profile: 'my-profile',
      failedProvider: 'primary-route',
      inspectProfileFn: stub,
    });
    check('调用 inspectProfileFn 并传入 profile', seenProfile === 'my-profile', String(seenProfile));
    check('提示非空且为字符串', typeof hint === 'string' && hint.length > 0, String(hint));
    check('列出其他可用路由', hint.includes('backup-route') && hint.includes('third-route'), String(hint));
    check('不把失败路由列为可切换路由', !hint.includes('primary-route'), String(hint));
    check('说明命中鉴权/余额错误', /鉴权|余额/.test(hint), String(hint));
    check('提示 dsh_start 与 cordis.patch.yml', hint.includes('dsh_start(provider=') && hint.includes('cordis.patch.yml'), String(hint));
    check('不泄露密钥/token/URL', !/SHOULD_NOT_LEAK|LEAK123|https?:\/\/|user:pass/.test(hint), String(hint));

    const fallbackDefault = buildRouteFailureHint({
      profile: 'p',
      failedProvider: null,
      inspectProfileFn: stub,
    });
    check('failedProvider 缺省时用 agent_default_model.provider 作为当前路由',
      fallbackDefault?.includes('backup-route') && !fallbackDefault.includes('primary-route'), String(fallbackDefault));

    const unknownCurrent = buildRouteFailureHint({
      profile: 'p',
      failedProvider: null,
      inspectProfileFn: () => ({ routes: ['alpha', 'beta'], agent_default_model: null }),
    });
    check('当前路由未知时列出全部已配置路由',
      unknownCurrent?.includes('alpha') && unknownCurrent.includes('beta'), String(unknownCurrent));

    const empty = buildRouteFailureHint({
      profile: 'p',
      inspectProfileFn: () => ({ routes: [] }),
    });
    check('routes 为空返回 null', empty === null, String(empty));

    const unsafe = buildRouteFailureHint({
      profile: 'p',
      inspectProfileFn: () => ({
        routes: ['good-route', 'https://evil.invalid/key?token=abc', 'sk-secret1234567890', 'api_key=LEAK'],
        agent_default_model: { provider: 'good-route' },
      }),
    });
    check('危险路由名被过滤/不泄露凭据与 URL',
      unsafe !== null && unsafe.includes('good-route') && !/evil\.invalid|sk-secret|token=abc|api_key=LEAK/.test(unsafe),
      String(unsafe));
    const tokenNamed = buildRouteFailureHint({
      profile: 'p',
      failedProvider: 'primary-route',
      inspectProfileFn: () => ({
        routes: ['primary-route', 'tokenplus'],
        agent_default_model: { provider: 'primary-route' },
      }),
    });
    check('合法路由名包含 token 子串时不被误过滤',
      tokenNamed?.includes('tokenplus') && !tokenNamed.includes('primary-route'), String(tokenNamed));

    for (const [lang, expected, forbidden] of [
      ['zh', ['鉴权', 'dsh_start', 'backup-route'], ['primary-route', 'SHOULD_NOT_LEAK']],
      ['en', ['authentication', 'billing', 'backup-route'], ['primary-route', 'SHOULD_NOT_LEAK']],
    ]) {
      const script =
        `import { buildRouteFailureHint } from ${JSON.stringify(TURN_HINTS)};\n` +
        'const hint = buildRouteFailureHint({ profile: "p", failedProvider: "primary-route", ' +
        'inspectProfileFn: () => ({ routes: ["primary-route", "backup-route"], agent_default_model: { provider: "primary-route" }, apiKeyEnv: "SHOULD_NOT_LEAK" }) });\n' +
        'console.log(JSON.stringify({ hint }));';
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: root,
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, DSH_MCP_LANG: lang, DSH_HOME: home },
      });
      let parsed = null;
      try { parsed = JSON.parse(String(r.stdout ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1)); } catch {}
      const out = String(parsed?.hint ?? '');
      check(`${lang}: 双语提示可用`,
        r.status === 0 && expected.every((part) => out.includes(part)) && forbidden.every((part) => !out.includes(part)),
        `status=${r.status} out=${out} err=${String(r.stderr ?? '').slice(0, 300)}`);
    }

    for (const [lang, expected, forbidden] of [
      ['zh', ['仅配置了当前路由 [solo-route]', '检查该路由的凭据或余额', 'cordis.patch.yml'], ['可用的其他路由', 'dsh_start']],
      ['en', ['Only the current route [solo-route] is configured in the profile', 'check its credentials or balance', 'add another route in cordis.patch.yml'], ['Other routes available', 'dsh_start']],
    ]) {
      const script =
        `import { buildRouteFailureHint } from ${JSON.stringify(TURN_HINTS)};\n` +
        'const hint = buildRouteFailureHint({ profile: "p", failedProvider: "solo-route", ' +
        'inspectProfileFn: () => ({ routes: ["solo-route"], agent_default_model: { provider: "solo-route" }, apiKeyEnv: "SHOULD_NOT_LEAK" }) });\n' +
        'console.log(JSON.stringify({ hint }));';
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: root,
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, DSH_MCP_LANG: lang, DSH_HOME: home },
      });
      let parsed = null;
      try { parsed = JSON.parse(String(r.stdout ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1)); } catch {}
      const out = String(parsed?.hint ?? '');
      check(`${lang}: 单路由失败时给出准确的双语提示`,
        r.status === 0 && expected.every((part) => out.includes(part)) && forbidden.every((part) => !out.includes(part)) && !out.includes('SHOULD_NOT_LEAK'),
        `status=${r.status} out=${out} err=${String(r.stderr ?? '').slice(0, 300)}`);
    }
  }

  console.log('\n[3] 回合 401/402 快速失败挂载 route_hint；有工具步/成功回合不挂载');
  const sentinels = [];
  const hub = {
    log: { info() {}, debug() {}, dshStderr() {} },
    approvalTimeoutMs: 300_000,
    conversations: new Map(),
    shuttingDown: false,
    save() {},
    clearRunSentinel() {},
    writeRunSentinel(id, run) {
      sentinels.push({ id, run });
      return join(root, 'sentinel-stub.json');
    },
    runSentinelPath(id, runId) {
      return join(root, 'sentinel-stub.json');
    },
    async get(id) {
      return this.conversations.get(id);
    },
  };
  const handlers = createHandlers(hub, {});
  seedProfile('test-profile', ['failed-route', 'backup-route', 'alt-route'], 'failed-route');
  seedProfile('dsh-mcp', ['failed-route', 'backup-route', 'alt-route'], 'failed-route');

  function newConv(id, state = {}) {
    const conv = new Conversation({
      id,
      cwd: root,
      permission: 'workspace-write',
      review: 'advisory',
      provider: 'failed-route',
      ...state,
    }, hub);
    hub.conversations.set(conv.id, conv);
    return conv;
  }
  function fakeProc(conv, handler) {
    conv.proc = {
      alive: true,
      teamProfile: { profile: 'test-profile', backend: null },
      request: async (method, params) => handler(method, params),
    };
    return conv;
  }

  for (const [label, errorText] of [
    ['HTTP 402', 'HTTP 402 Payment Required: insufficient_quota'],
    ['HTTP 401', '401 Unauthorized: invalid_api_key'],
  ]) {
    const conv = newConv(`route-fail-${label.replace(/\s+/g, '-')}`);
    fakeProc(conv, async () => { throw new Error(errorText); });
    const result = await conv.prompt('run task', { wait: true, timeoutMs: 0 });
    check(`${label}: 0 步快速失败挂载 result.route_hint`,
      typeof result.route_hint === 'string' && result.route_hint.includes('backup-route') && result.route_hint.includes('alt-route'),
      JSON.stringify(result.route_hint));
    check(`${label}: 不把失败路由列为可切换路由`, !result.route_hint.includes('failed-route'), String(result.route_hint));
    check(`${label}: 审核单 checklist 含路由切换项`,
      Array.isArray(result.review?.checklist) && result.review.checklist.some((x) => x.includes('backup-route') && /鉴权|余额/.test(x)),
      JSON.stringify(result.review?.checklist));
    const rendered = renderSendResult(result);
    const failedAt = rendered.indexOf('回合失败');
    check(`${label}: renderSendResult 在失败行下方渲染提示`,
      failedAt >= 0 && rendered.slice(failedAt).includes('路由切换提示') && rendered.slice(failedAt).includes(result.route_hint),
      rendered);
    const got = await handlers.dsh_get({ conversation_id: conv.id, run_id: result.run_id });
    check(`${label}: dsh_get 文本渲染提示`, got.text.includes(result.route_hint), got.text.slice(-500));
    check(`${label}: dsh_get structured 保留 route_hint`, got.structured.run?.result?.route_hint === result.route_hint);
  }

  {
    const conv = newConv('route-with-tool');
    fakeProc(conv, async () => {
      conv.onUpdate({
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-1',
          title: 'pwsh',
          name: 'pwsh',
          status: 'failed',
          error: 'HTTP 402 Payment Required',
        },
      });
      throw new Error('HTTP 402 Payment Required: insufficient_quota');
    });
    const result = await conv.prompt('run tool', { wait: true, timeoutMs: 0 });
    check('有工具步的失败不挂载 route_hint',
      !('route_hint' in result) && result.tools_used.length === 1 && /402/.test(String(result.error)),
      JSON.stringify({ route_hint: result.route_hint, tools: result.tools_used.length, error: result.error }));
  }
  {
    const conv = newConv('route-normal');
    fakeProc(conv, async () => ({ stopReason: 'end_turn' }));
    const result = await conv.prompt('normal task', { wait: true, timeoutMs: 0 });
    check('正常成功回合不挂载 route_hint',
      !('route_hint' in result) && result.stop_reason === 'end_turn',
      JSON.stringify({ route_hint: result.route_hint, stop_reason: result.stop_reason }));
  }
  {
    const conv = newConv('route-settle-failed');
    conv.ensureAlive = async () => { throw new Error('HTTP 402 Payment Required: insufficient_quota'); };
    const beforeCount = sentinels.length;
    let thrown = null;
    try {
      await conv.prompt('never dispatched', { wait: true, timeoutMs: 0 });
    } catch (e) {
      thrown = e;
    }
    const settled = sentinels.slice(beforeCount).at(-1)?.run;
    check('settleFailedRun：启动失败命中 401/402 时挂载 route_hint',
      thrown && typeof settled?.result?.route_hint === 'string' && settled.result.route_hint.includes('backup-route'),
      JSON.stringify({ error: thrown?.message, hint: settled?.result?.route_hint }));
  }

  console.log('\n[4] detectBomChanges：临时 git 仓库端到端');
  delete process.env.DSH_MCP_GIT_STATUS;
  check('BOM_SENSITIVE_EXTS 覆盖目标扩展名',
    ['.iss', '.isl', '.ps1', '.psm1', '.psd1'].every((ext) => BOM_SENSITIVE_EXTS.has(ext)) && BOM_SENSITIVE_EXTS.size === 5);
  check('isBomSensitivePath 大小写不敏感且不误报 .mjs',
    isBomSensitivePath('installer.iss') &&
      isBomSensitivePath('scripts/Setup.PS1') &&
      isBomSensitivePath('a/b.isl') &&
      !isBomSensitivePath('src/a.mjs') &&
      !isBomSensitivePath('README.md') &&
      !isBomSensitivePath(''));
  check('hasUtf8Bom 文件不存在返回 null', hasUtf8Bom(join(root, 'no-such-file.iss')) === null);

  // (a) 干净已跟踪 .iss（含 BOM）被剥离 BOM
  {
    const repo = makeRepo('bom-clean-iss');
    writeBom(join(repo, 'installer.iss'), '[Setup]\nAppName=Demo\n');
    commitAll(repo);
    check('hasUtf8Bom(含 BOM)=true', hasUtf8Bom(join(repo, 'installer.iss')) === true);
    const before = await gitStatus(repo);
    check('干净仓库快照挂空 _bomStates 且不可枚举',
      before?._bomStates instanceof Map && before._bomStates.size === 0 &&
        Object.getOwnPropertyDescriptor(before, '_bomStates')?.enumerable === false &&
        !JSON.stringify(before).includes('_bomStates') && !JSON.stringify(before).includes('_root'));
    writeNoBom(join(repo, 'installer.iss'), '[Setup]\nAppName=Demo\n');
    check('hasUtf8Bom(无 BOM)=false', hasUtf8Bom(join(repo, 'installer.iss')) === false);
    const after = await gitStatus(repo);
    const delta = diffWorkspaceSnapshots(before, after);
    check('diff 结果挂非枚举 _allEntries 且不进入 JSON',
      Object.getOwnPropertyDescriptor(delta, '_allEntries')?.enumerable === false &&
        Array.isArray(delta?._allEntries) && !JSON.stringify(delta).includes('_allEntries'),
      JSON.stringify(delta));
    const changes = await detectBomChanges(repo, before, after, delta?.entries ?? []);
    check('干净 .iss 剥离 BOM → 检出 {before:true, after:false}',
      changes.length === 1 && changes[0].path === 'installer.iss' && changes[0].before === true && changes[0].after === false,
      JSON.stringify({ delta: delta?.entries, changes }));
  }

  // (b) 回合前已脏 .isl（含 BOM）被剥离 BOM
  {
    const repo = makeRepo('bom-dirty-isl');
    writeNoBom(join(repo, 'setup.isl'), 'isl v1\n');
    commitAll(repo);
    writeBom(join(repo, 'setup.isl'), 'isl v2 dirty\n');
    const before = await gitStatus(repo);
    check('回合前已脏 .isl 记录 BOM 状态', before?._bomStates?.get('setup.isl') === true, JSON.stringify(before?._bomStates?.get('setup.isl')));
    writeNoBom(join(repo, 'setup.isl'), 'isl v3 dirty\n');
    const after = await gitStatus(repo);
    const delta = diffWorkspaceSnapshots(before, after);
    const changes = await detectBomChanges(repo, before, after, delta?.entries ?? []);
    check('已脏 .isl 剥离 BOM → 检出 {before:true, after:false}',
      changes.length === 1 && changes[0].path === 'setup.isl' && changes[0].before === true && changes[0].after === false,
      JSON.stringify({ delta: delta?.entries, changes }));
  }

  // (c) .ps1 从无 BOM 变为有 BOM
  {
    const repo = makeRepo('bom-ps1-add');
    writeNoBom(join(repo, 'run.ps1'), 'Write-Host hi\n');
    commitAll(repo);
    const before = await gitStatus(repo);
    writeBom(join(repo, 'run.ps1'), 'Write-Host hi\n');
    const after = await gitStatus(repo);
    const delta = diffWorkspaceSnapshots(before, after);
    const changes = await detectBomChanges(repo, before, after, delta?.entries ?? []);
    check('.ps1 无 BOM → 有 BOM 检出 {before:false, after:true}',
      changes.length === 1 && changes[0].path === 'run.ps1' && changes[0].before === false && changes[0].after === true,
      JSON.stringify({ delta: delta?.entries, changes }));
  }

  // (d) .iss 改内容但保留 BOM
  {
    const repo = makeRepo('bom-iss-keep');
    writeBom(join(repo, 'keep.iss'), 'v1\n');
    commitAll(repo);
    const before = await gitStatus(repo);
    writeBom(join(repo, 'keep.iss'), 'v2 changed content\n');
    const after = await gitStatus(repo);
    const delta = diffWorkspaceSnapshots(before, after);
    const changes = await detectBomChanges(repo, before, after, delta?.entries ?? []);
    check('.iss 改内容但保留 BOM → 返回 []',
      changes.length === 0 && (delta?.entries ?? []).includes(' M keep.iss'),
      JSON.stringify({ delta: delta?.entries, changes }));
  }

  // (e) .mjs 剥离 BOM 不误报；cleaned / 删除条目跳过
  {
    const repo = makeRepo('bom-mjs-ignore');
    writeBom(join(repo, 'mod.mjs'), 'export const v = 1;\n');
    commitAll(repo);
    const before = await gitStatus(repo);
    writeNoBom(join(repo, 'mod.mjs'), 'export const v = 1;\n');
    const after = await gitStatus(repo);
    const delta = diffWorkspaceSnapshots(before, after);
    const changes = await detectBomChanges(repo, before, after, delta?.entries ?? []);
    check('.mjs 剥离 BOM 不误报，返回 []',
      changes.length === 0 && (delta?.entries ?? []).includes(' M mod.mjs'),
      JSON.stringify({ delta: delta?.entries, changes }));
    check('cleaned 条目直接跳过',
      (await detectBomChanges(repo, before, after, ['cleaned installer.iss'])).length === 0);
    check('删除状态（含 D）条目直接跳过',
      (await detectBomChanges(repo, before, after, [' D installer.iss'])).length === 0);
  }

  // (f) 单轮改动 >40 个文件，第 45 位的 .iss 剥离 BOM 仍能检出
  {
    const repo = makeRepo('bom-many-files');
    const txtNames = [];
    for (let i = 1; i <= 44; i++) {
      const name = `a${String(i).padStart(2, '0')}.txt`;
      txtNames.push(name);
      writeFileSync(join(repo, name), `v1-${i}\n`, 'utf8');
    }
    writeBom(join(repo, 'zzz-installer.iss'), '[Setup]\nAppName=Many\n');
    commitAll(repo);
    const conv = newConv('bom-many-files-conv', { cwd: repo });
    fakeProc(conv, async (method) => {
      if (method === 'session/prompt') {
        for (const name of txtNames) writeFileSync(join(repo, name), `v2-${name}\n`, 'utf8');
        writeNoBom(join(repo, 'zzz-installer.iss'), '[Setup]\nAppName=Many\n');
      }
      return { stopReason: 'end_turn' };
    });
    const result = await conv.prompt('touch many files', { wait: true, timeoutMs: 0 });
    check('单轮改动 >40 个文件：turn_changed_files=45 但展示条目截断为 40',
      result.diff_stat?.turn_changed_files === 45 && result.diff_stat?.turn_changed_entries?.length === 40 &&
        !result.diff_stat.turn_changed_entries.includes(' M zzz-installer.iss'),
      JSON.stringify({ changed: result.diff_stat?.turn_changed_files, shown: result.diff_stat?.turn_changed_entries?.length }));
    check('★ 第 45 位的 .iss 剥离 BOM 仍能检出',
      Array.isArray(result.bom_changes) && result.bom_changes.length === 1 &&
        result.bom_changes[0].path === 'zzz-installer.iss' &&
        result.bom_changes[0].before === true && result.bom_changes[0].after === false,
      JSON.stringify(result.bom_changes));
  }

  // (g) R  old.iss -> new.iss 重命名并剥离 BOM 仍能检出
  {
    const repo = makeRepo('bom-rename');
    writeBom(join(repo, 'old.iss'), '[Setup]\nAppName=Rename\n');
    commitAll(repo);
    const before = await gitStatus(repo);
    renameSync(join(repo, 'old.iss'), join(repo, 'new.iss'));
    writeNoBom(join(repo, 'new.iss'), '[Setup]\nAppName=Rename\n');
    git(repo, 'add', '-A');
    const after = await gitStatus(repo);
    const delta = diffWorkspaceSnapshots(before, after);
    const allEntries = delta?._allEntries ?? delta?.entries ?? [];
    check('重命名条目展示为 old.iss -> new.iss',
      allEntries.some((x) => x.includes('old.iss -> new.iss')), JSON.stringify(allEntries));
    const changes = await detectBomChanges(repo, before, after, allEntries);
    check('★ R  old.iss -> new.iss 重命名并剥离 BOM 仍能检出',
      changes.length === 1 && changes[0].path === 'new.iss' &&
        changes[0].before === true && changes[0].after === false,
      JSON.stringify({ delta: allEntries, changes }));
  }

  // 完整回合：finalizeTurnBody 挂载 result.bom_changes，并进入审核单/渲染
  {
    const repo = makeRepo('bom-turn');
    writeBom(join(repo, 'installer-turns.iss'), '[Setup]\nAppName=TurnDemo\n');
    commitAll(repo);
    const conv = newConv('bom-turn-conv', { cwd: repo });
    fakeProc(conv, async (method) => {
      if (method === 'session/prompt') {
        writeNoBom(join(repo, 'installer-turns.iss'), '[Setup]\nAppName=TurnDemo\n');
      }
      return { stopReason: 'end_turn' };
    });
    const result = await conv.prompt('strip bom', { wait: true, timeoutMs: 0 });
    check('回合收尾挂载 result.bom_changes',
      Array.isArray(result.bom_changes) && result.bom_changes.length === 1 &&
        result.bom_changes[0].path === 'installer-turns.iss' &&
        result.bom_changes[0].before === true && result.bom_changes[0].after === false,
      JSON.stringify(result.bom_changes));
    check('bom_changes 进入审核单 checklist',
      result.review?.checklist?.some((x) => x.includes('installer-turns.iss') && x.includes('BOM 已丢失') && x.includes('apply_patch')),
      JSON.stringify(result.review?.checklist));
    check('bom_changes 进入审核单 evidence',
      JSON.stringify(result.review?.evidence?.bom_changes) === JSON.stringify(result.bom_changes),
      JSON.stringify(result.review?.evidence));
    const rendered = renderSendResult(result);
    check('renderSendResult 渲染 BOM 变更摘要',
      rendered.includes('BOM变更') && rendered.includes('installer-turns.iss(丢失)'), rendered);

    const cleanConv = newConv('bom-turn-no-change', { cwd: repo });
    fakeProc(cleanConv, async () => ({ stopReason: 'end_turn' }));
    const cleanResult = await cleanConv.prompt('do nothing', { wait: true, timeoutMs: 0 });
    check('无 BOM 变化的回合不挂载 bom_changes，evidence 不含该字段',
      !('bom_changes' in cleanResult) && !('bom_changes' in (cleanResult.review?.evidence ?? {})),
      JSON.stringify({ result: cleanResult.bom_changes, evidence: cleanResult.review?.evidence }));
    process.env.DSH_MCP_GIT_STATUS = '0';
  }

  console.log('\n[5] 审核单/渲染在有/无 bom_changes 时的字段契约');
  {
    const baseResult = {
      stop_reason: 'end_turn',
      error: null,
      workspace_changed: true,
      diff_stat: { changed_files: 1, turn_changed_files: 1, turn_changed_entries: [' M installer.iss'] },
      tools_used: [{ name: 'pwsh' }],
    };
    const without = buildReviewTicket({
      conversationId: 'c-bom',
      runId: 'run-no-bom',
      result: baseResult,
      mode: 'advisory',
      permission: 'workspace-write',
    });
    check('无 bom_changes 时 evidence 不含 bom_changes',
      !('bom_changes' in without.evidence), JSON.stringify(without.evidence));
    check('无 bom_changes 时清单不含 BOM 提醒',
      !without.checklist.some((x) => /BOM|apply_patch/.test(x)), JSON.stringify(without.checklist));
    check('空 bom_changes 数组也不设置字段',
      !('bom_changes' in buildReviewTicket({
        conversationId: 'c-bom',
        runId: 'run-empty-bom',
        result: { ...baseResult, bom_changes: [] },
      }).evidence));
    check('空数组清单也不追加 BOM 项',
      !buildReviewChecklist({ result: { ...baseResult, bom_changes: [] } }).some((x) => /BOM|apply_patch/.test(x)));

    const changes = [
      { path: 'installer.iss', before: true, after: false },
      { path: 'scripts/setup.ps1', before: false, after: true },
    ];
    const withBom = buildReviewTicket({
      conversationId: 'c-bom',
      runId: 'run-bom',
      result: { ...baseResult, bom_changes: changes },
      mode: 'advisory',
      permission: 'workspace-write',
    });
    check('有 bom_changes 时 evidence 原样携带',
      JSON.stringify(withBom.evidence.bom_changes) === JSON.stringify(changes),
      JSON.stringify(withBom.evidence));
    const bomItem = withBom.checklist.find((x) => x.includes('installer.iss') && x.includes('BOM'));
    check('清单列出路径与丢失/新增方向，并提示 apply_patch',
      Boolean(bomItem) &&
        bomItem.includes('BOM 已丢失') && bomItem.includes('新增 BOM') &&
        bomItem.includes('scripts/setup.ps1') && bomItem.includes('apply_patch'),
      String(bomItem));
    const rendered = renderReviewSection(withBom);
    check('renderReviewSection 证据行追加 BOM 摘要',
      rendered.includes('BOM变更') &&
        rendered.includes('installer.iss(丢失)') &&
        rendered.includes('scripts/setup.ps1(新增)'),
      rendered);
    check('无 bom_changes 的渲染不含 BOM 摘要',
      !renderReviewSection(without).includes('BOM'), renderReviewSection(without));

    const routeResult = {
      stop_reason: 'error',
      error: 'HTTP 402 Payment Required',
      route_hint: '本轮命中鉴权或余额错误（HTTP 401/402）。profile 中可用的其他路由: [backup-route]；可通过 dsh_start(provider="<路由名>", model="<模型名>") 切换，或修改 cordis.patch.yml 后重试。',
    };
    const routeChecklist = buildReviewChecklist({ result: routeResult });
    check('route_hint 出现在审核清单并引导切换重试',
      routeChecklist.some((x) => x.includes('backup-route') && /dsh_start/.test(x) && /重试/.test(x)),
      JSON.stringify(routeChecklist));
    check('无 route_hint 时清单不追加路由项',
      !buildReviewChecklist({ result: { stop_reason: 'end_turn', error: null } }).some((x) => /可用路由|available route/.test(x)));
  }
} catch (e) {
  failed++;
  console.log(`\n✗ 异常中断: ${e.message}\n${e.stack}`);
} finally {
  try {
    removeSandbox(root);
  } catch {
    /* 清理失败不掩盖断言结果 */
  }
}

console.log(`\n===== turn hints（P2-A/B）测试：通过 ${passed}，失败 ${failed} =====`);
process.exit(failed ? 1 : 0);
