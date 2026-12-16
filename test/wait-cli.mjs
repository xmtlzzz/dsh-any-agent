/**
 * `dsh-any-agent wait` 子命令回归。
 *
 * 覆盖：参数解析（含 `--flag=value`、非法值、help）、目标解析（直接路径 / Windows 盘符 /
 * `<conv>:<run>` 简写）、事件驱动的立即检查、延迟原子写入、`--mode all|any`、`--approval`
 * 唤醒、超时，以及 CLI 的退出码与 JSON 输出（成功 / 超时 / 用法错误 / help）。
 *
 * 纯文件系统 + 子进程：不启动 Hub、不连 DSH、不碰写锁，不花 token。
 */

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-wait-'));
const home = join(root, 'home');
const runsDir = join(root, 'runs');
mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;
process.env.DSH_MCP_STATE = join(home, 'conversations.json');
process.env.DSH_MCP_RUNS_DIR = runsDir;
process.env.DSH_MCP_LANG = 'zh';

const BIN = fileURLToPath(new URL('../bin/dsh-any-agent.mjs', import.meta.url));
const { parseWaitArgs, resolveWaitTarget, waitForTargets } = await import('../src/wait-cli.mjs');
const { SENTINEL_WAIT_SEC, TURN_MAX_MS } = await import('../src/config.mjs');
const { writeJsonAtomic } = await import('../src/fs-atomic.mjs');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond === true) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}

const throws = (fn) => {
  try {
    fn();
    return null;
  } catch (error) {
    return error;
  }
};

const settle = async (promise) => {
  try {
    return await promise;
  } catch (error) {
    return { reason: 'error', targets: [], elapsed_ms: 0, error };
  }
};

const writeSentinel = (file, payload = {}) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ schema: 1, status: 'done', ...payload }));
};

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const CLI_ENV = {
  ...process.env,
  DSH_HOME: home,
  DSH_MCP_STATE: join(home, 'conversations.json'),
  DSH_MCP_RUNS_DIR: runsDir,
  DSH_MCP_LANG: 'zh',
};

/** 同步跑 CLI（不涉及等待的路径）。 */
const cli = (args) =>
  spawnSync(process.execPath, [BIN, 'wait', ...args], { cwd: root, encoding: 'utf8', timeout: 30_000, env: CLI_ENV });
const cliEn = (args) =>
  spawnSync(process.execPath, [BIN, 'wait', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...CLI_ENV, DSH_MCP_LANG: 'en' },
  });

/** 异步跑 CLI：等待期间还能写文件（审批标记 / 延迟哨兵）。 */
function spawnCli(args, onStart) {
  const child = spawn(process.execPath, [BIN, 'wait', ...args], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: CLI_ENV,
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve) => {
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  onStart?.(child);
  return { child, done };
}

try {
  console.log('\n[1] 参数解析与目标解析');
  {
    const defaults = parseWaitArgs(['some-sentinel.json']);
    check('默认 mode=all、timeout 跟随回合上限、approval/json 关',
      defaults.mode === 'all' && defaults.timeoutSec === SENTINEL_WAIT_SEC && defaults.approval === false && defaults.json === false,
      JSON.stringify(defaults));
    check('默认超时 = 回合总时长上限 + 300 秒（关掉上限时 2100 秒兜底）',
      SENTINEL_WAIT_SEC === (TURN_MAX_MS > 0 ? Math.ceil(TURN_MAX_MS / 1000) + 300 : 2100),
      `SENTINEL_WAIT_SEC=${SENTINEL_WAIT_SEC} TURN_MAX_MS=${TURN_MAX_MS}`);

    const flags = parseWaitArgs(['a.json', 'b.json', '--mode=any', '--timeout', '0.25', '--approval', '--json']);
    check('长参数与 --flag=value 都支持',
      flags.targets.length === 2 && flags.mode === 'any' && flags.timeoutSec === 0.25 && flags.approval === true && flags.json === true,
      JSON.stringify(flags));
    const eq = parseWaitArgs(['a.json', '--timeout=0', '--mode', 'all']);
    check('--timeout=0 表示一直等，--mode 空格取值',
      eq.timeoutSec === 0 && eq.mode === 'all', JSON.stringify(eq));
    check('--help / -h 不要求目标',
      parseWaitArgs(['--help']).help === true && parseWaitArgs(['-h']).help === true);

    check('缺少目标 → 用法错误', throws(() => parseWaitArgs([])) !== null);
    check('未知选项 → 用法错误', throws(() => parseWaitArgs(['a.json', '--bogus'])) !== null);
    check('非法 --mode → 用法错误', throws(() => parseWaitArgs(['a.json', '--mode', 'both'])) !== null);
    check('非法 --timeout（负数 / NaN / 空串）→ 用法错误',
      ['-1', 'abc', ''].every((value) => throws(() => parseWaitArgs(['a.json', '--timeout', value])) !== null));

    const shorthand = resolveWaitTarget('conv-a:run-1', runsDir);
    check('简写按 DSH_MCP_RUNS_DIR 解析',
      shorthand.shorthand === true &&
        shorthand.file === join(runsDir, 'conv-a', 'run-1.json') &&
        shorthand.conversation_id === 'conv-a' &&
        shorthand.run_id === 'run-1',
      JSON.stringify(shorthand));
    const drive = resolveWaitTarget('C:\\runs\\conv-a\\run-1.json', runsDir);
    check('Windows 盘符路径不按简写拆', drive.shorthand === false && drive.file.toLowerCase().endsWith('run-1.json'), JSON.stringify(drive));
    const direct = resolveWaitTarget(join(runsDir, 'conv-a', 'run-1.json'), runsDir);
    check('直接文件路径原样解析',
      direct.shorthand === false && direct.file === join(runsDir, 'conv-a', 'run-1.json'), JSON.stringify(direct));
  }

  console.log('\n[2] waitForTargets：立即检查 / 事件 / all / any / 审批 / 超时');
  {
    const already = join(runsDir, 'conv-already', 'run-1.json');
    writeSentinel(already, { conversation_id: 'conv-already', run_id: 'run-1', status: 'done' });
    const started = Date.now();
    const ready = await settle(waitForTargets([resolveWaitTarget(already, runsDir)], { timeoutSec: 2, pollMs: 20 }));
    check('已存在的哨兵立即返回 completed（不装 watcher、不空等）',
      ready.reason === 'completed' && ready.targets[0]?.done === true && ready.targets[0]?.status === 'done' &&
        ready.targets[0]?.run_id === 'run-1' && ready.targets[0]?.conversation_id === 'conv-already' && Date.now() - started < 1000,
      JSON.stringify(ready));

    const delayed = join(runsDir, 'conv-delayed', 'run-1.json');
    const delayedWait = settle(waitForTargets([resolveWaitTarget(delayed, runsDir)], { timeoutSec: 5, pollMs: 1000 }));
    setTimeout(() => {
      writeJsonAtomic(delayed, { schema: 1, status: 'done', conversation_id: 'conv-delayed', run_id: 'run-1' });
    }, 120);
    const woke = await delayedWait;
    check('延迟原子写出的哨兵被事件/兜底轮询唤醒',
      woke.reason === 'completed' && woke.targets[0]?.done === true && woke.targets[0]?.status === 'done',
      JSON.stringify(woke));

    const half = join(runsDir, 'conv-half', 'run-1.json');
    mkdirSync(dirname(half), { recursive: true });
    writeFileSync(half, '{');
    const halfWait = settle(waitForTargets([resolveWaitTarget(half, runsDir)], { timeoutSec: 5, pollMs: 1000 }));
    setTimeout(() => {
      writeJsonAtomic(half, { schema: 1, status: 'done', conversation_id: 'conv-half', run_id: 'run-1' });
    }, 160);
    const repaired = await halfWait;
    check('写了一半的哨兵不被误判为完成，补全后正常返回',
      repaired.reason === 'completed' && repaired.targets[0]?.done === true && repaired.targets[0]?.error === null,
      JSON.stringify(repaired));

    const allA = join(runsDir, 'conv-all', 'run-a.json');
    const allB = join(runsDir, 'conv-all', 'run-b.json');
    const allWait = settle(waitForTargets(
      [resolveWaitTarget(allA, runsDir), resolveWaitTarget(allB, runsDir)],
      { mode: 'all', timeoutSec: 5, pollMs: 1000 },
    ));
    setTimeout(() => writeJsonAtomic(allA, { schema: 1, status: 'done', conversation_id: 'conv-all', run_id: 'run-a' }), 80);
    setTimeout(() => writeJsonAtomic(allB, { schema: 1, status: 'error', conversation_id: 'conv-all', run_id: 'run-b', error: 'boom' }), 260);
    const allResult = await allWait;
    check('--mode all 等到两个都落定，并带出各自 status/error',
      allResult.reason === 'completed' && allResult.targets.every((t) => t.done) &&
        allResult.targets[0]?.status === 'done' && allResult.targets[1]?.status === 'error' && allResult.targets[1]?.error === 'boom',
      JSON.stringify(allResult));

    const anyA = join(runsDir, 'conv-any', 'run-a.json');
    const anyB = join(runsDir, 'conv-any', 'run-b.json');
    const anyWait = settle(waitForTargets(
      [resolveWaitTarget(anyA, runsDir), resolveWaitTarget(anyB, runsDir)],
      { mode: 'any', timeoutSec: 5, pollMs: 1000 },
    ));
    setTimeout(() => writeJsonAtomic(anyA, { schema: 1, status: 'done', conversation_id: 'conv-any', run_id: 'run-a' }), 80);
    const lateWrite = setTimeout(() => {
      writeJsonAtomic(anyB, { schema: 1, status: 'done', conversation_id: 'conv-any', run_id: 'run-b' });
    }, 3000);
    const anyResult = await anyWait;
    clearTimeout(lateWrite);
    check('--mode any 第一个落定就返回，另一个仍报未完成',
      anyResult.reason === 'completed' && anyResult.targets[0]?.done === true && anyResult.targets[1]?.done === false,
      JSON.stringify(anyResult));

    const approvalFile = join(runsDir, 'conv-approval', 'run-1.json');
    const approvalWait = settle(waitForTargets(
      [resolveWaitTarget(approvalFile, runsDir)],
      { timeoutSec: 5, pollMs: 1000, approval: true },
    ));
    setTimeout(() => {
      mkdirSync(dirname(approvalFile), { recursive: true });
      writeFileSync(approvalFile + '.approval', '');
    }, 120);
    const approval = await approvalWait;
    check('--approval 被 .approval 标记唤醒（不写哨兵也算落定）',
      approval.reason === 'approval_pending' && approval.targets[0]?.approval_pending === true && approval.targets[0]?.done === false,
      JSON.stringify(approval));

    const missing = join(runsDir, 'conv-timeout', 'run-1.json');
    const timeout = await settle(waitForTargets([resolveWaitTarget(missing, runsDir)], { timeoutSec: 0.15, pollMs: 30 }));
    check('哨兵一直不出现 → reason=timeout 且未完成',
      timeout.reason === 'timeout' && timeout.targets[0]?.done === false, JSON.stringify(timeout));
  }

  console.log('\n[3] CLI 退出码与 --json 输出');
  {
    const okFile = join(runsDir, 'conv-cli', 'run-1.json');
    writeSentinel(okFile, { conversation_id: 'conv-cli', run_id: 'run-1', status: 'done' });
    const ok = cli([okFile, '--json']);
    const okJson = parseJson(ok.stdout);
    check('成功：退出 0 + 单个 JSON 对象（ok/reason/targets 齐全）',
      ok.status === 0 && okJson?.ok === true && okJson.reason === 'completed' && okJson.targets?.[0]?.done === true &&
        okJson.targets[0].sentinel_file === okFile && okJson.targets[0].run_id === 'run-1',
      `status=${ok.status} stdout=${ok.stdout} stderr=${ok.stderr}`);

    const shortFile = join(runsDir, 'conv-short', 'run-2.json');
    writeSentinel(shortFile, { conversation_id: 'conv-short', run_id: 'run-2', status: 'done' });
    const short = cli(['conv-short:run-2', '--json']);
    const shortJson = parseJson(short.stdout);
    check('简写目标经 DSH_MCP_RUNS_DIR 解析并完成',
      short.status === 0 && shortJson?.reason === 'completed' && shortJson.targets?.[0]?.sentinel_file === shortFile,
      `status=${short.status} stdout=${short.stdout} stderr=${short.stderr}`);

    const timeout = cli([join(runsDir, 'conv-cli-timeout', 'run-1.json'), '--timeout', '0.2', '--json']);
    const timeoutJson = parseJson(timeout.stdout);
    check('超时：退出 1 + reason=timeout + ok=false',
      timeout.status === 1 && timeoutJson?.ok === false && timeoutJson.reason === 'timeout' && timeoutJson.targets?.[0]?.done === false,
      `status=${timeout.status} stdout=${timeout.stdout} stderr=${timeout.stderr}`);

    const usageJson = cli(['--mode', 'bogus', '--json']);
    const usageJsonOut = parseJson(usageJson.stdout);
    check('用法错误：退出 2 + stdout 仍是单个 JSON 对象',
      usageJson.status === 2 && usageJsonOut?.ok === false && usageJsonOut.reason === 'usage' && typeof usageJsonOut.error === 'string' &&
        usageJsonOut.targets?.length === 0,
      `status=${usageJson.status} stdout=${usageJson.stdout} stderr=${usageJson.stderr}`);

    const noTarget = cli([]);
    check('无目标：退出 2 + 用法写 stderr',
      noTarget.status === 2 && noTarget.stdout === '' && noTarget.stderr.includes('用法: dsh-any-agent wait'),
      `status=${noTarget.status} stdout=${noTarget.stdout} stderr=${noTarget.stderr}`);
    const unknown = cli([okFile, '--bogus']);
    check('未知选项：退出 2', unknown.status === 2 && unknown.stderr.includes('未知选项'), `stderr=${unknown.stderr}`);

    const help = cli(['--help']);
    check('--help：退出 0 + 中文用法',
      help.status === 0 && help.stdout.includes('用法: dsh-any-agent wait'),
      `status=${help.status} stdout=${help.stdout}`);
    const helpEn = cliEn(['--help']);
    check('--help 英文模式：退出 0 + 英文用法且无中文',
      helpEn.status === 0 && helpEn.stdout.includes('usage: dsh-any-agent wait') && !/[\u3400-\u9fff]/.test(helpEn.stdout),
      `status=${helpEn.status} stdout=${helpEn.stdout}`);

    const lateFile = join(runsDir, 'conv-cli-late', 'run-1.json');
    const lateRun = spawnCli([lateFile, '--timeout', '5', '--json']);
    setTimeout(() => {
      writeJsonAtomic(lateFile, { schema: 1, status: 'done', conversation_id: 'conv-cli-late', run_id: 'run-1' });
    }, 120);
    const late = await lateRun.done;
    const lateJson = parseJson(late.stdout);
    check('CLI 事件驱动：延迟原子写入的哨兵被唤醒，退出 0',
      late.status === 0 && lateJson?.reason === 'completed' && lateJson.targets?.[0]?.done === true,
      `status=${late.status} stdout=${late.stdout} stderr=${late.stderr}`);

    const approvalFile = join(runsDir, 'conv-cli-approval', 'run-1.json');
    const approvalRun = spawnCli([approvalFile, '--approval', '--timeout', '5', '--json']);
    setTimeout(() => {
      mkdirSync(dirname(approvalFile), { recursive: true });
      writeFileSync(approvalFile + '.approval', '');
    }, 150);
    const approval = await approvalRun.done;
    const approvalJson = parseJson(approval.stdout);
    check('CLI --approval：待决审批唤醒并退出 0',
      approval.status === 0 && approvalJson?.reason === 'approval_pending' && approvalJson.targets?.[0]?.approval_pending === true,
      `status=${approval.status} stdout=${approval.stdout} stderr=${approval.stderr}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}

// 标准汇总行：test/run.mjs 与 scripts/sync-test-counts.mjs 靠它取检查数（别改格式）。
console.log(`\n===== wait-cli: passed ${passed}, failed ${failed} =====`);
console.log(`\n总结果: ${failed === 0 ? '通过 ✅' : `${failed} 项失败 ❌`}`);
process.exit(failed === 0 ? 0 : 1);
