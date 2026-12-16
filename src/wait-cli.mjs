/**
 * `dsh-any-agent wait`：在调用方自己的终端里等一个或多个完成哨兵。
 *
 * 为什么需要它：`dsh_send(wait=false)` 的回执只给路径，调用方通常要用宿主（Claude/Codex）
 * 的后台任务去等。这个子命令把"等哨兵"变成一条可移植的命令：事件驱动（fs.watch）为主、
 * 低频轮询兜底，Windows NTFS 上的原子改名与尚未创建的父目录都不会漏；支持 all/any、
 * 待决审批、超时与 JSON 输出。它**不启动 Hub、不连 DSH、不碰写锁**。
 *
 * 所有等待都在本进程内完成：关掉 watcher、清掉定时器、还原信号处理器都在 finally 里。
 */

import { existsSync, readFileSync, statSync, watch } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { RUNS_DIR, SENTINEL_WAIT_SEC } from './config.mjs';
import { retryWinTransientSync } from './fs-atomic.mjs';
import { isSafeSessionId } from './ids.mjs';
import { L, detectLang } from './lang.mjs';

/** 目标 / 参数的用法错误（退出码 2），与运行期失败（退出码 1）区分开。 */
class WaitUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WaitUsageError';
  }
}

const DEFAULT_POLL_MS = 1000;

export const WAIT_USAGE = {
  zh:
    '用法: dsh-any-agent wait <target...> [--mode all|any] [--timeout <sec>] [--approval] [--json] [--help]\n' +
    '  target            哨兵 JSON 路径，或 <conversation_id>:<run_id> 简写（按 DSH_MCP_RUNS_DIR 解析）\n' +
    '  --mode all|any    all=等全部落定（默认）；any=任一个落定就返回\n' +
    `  --timeout 秒      等待上限，0 = 一直等；默认 ${SENTINEL_WAIT_SEC} 秒（回合总时长上限 + 5 分钟）\n` +
    '  --approval        同时监听 <哨兵>.approval；出现待决审批立即返回\n' +
    '  --json            在完成 / 审批 / 超时 / 用法错误时都只输出一个 JSON 对象\n' +
    '  -h, --help        显示本帮助\n',
  en:
    'usage: dsh-any-agent wait <target...> [--mode all|any] [--timeout <sec>] [--approval] [--json] [--help]\n' +
    '  target            sentinel JSON path, or a <conversation_id>:<run_id> shorthand (resolved under DSH_MCP_RUNS_DIR)\n' +
    '  --mode all|any    all = wait for every target (default); any = return as soon as one settles\n' +
    `  --timeout sec     wait limit, 0 = wait forever; default ${SENTINEL_WAIT_SEC} s (turn cap + 5 minutes)\n` +
    '  --approval        also watch <sentinel>.approval and return at once when an approval is pending\n' +
    '  --json            print exactly one JSON object for completion, approval, timeout and usage errors\n' +
    '  -h, --help        show this help\n',
};

/**
 * 解析 `wait` 的参数（纯函数，便于单测）。
 *
 * 支持 `--mode=any` / `--timeout=30` 两种写法；`--` 之后一律当作目标。
 * 未知选项、非法 mode/timeout、没有目标都会抛 WaitUsageError。
 *
 * @param {string[]} argv
 * @returns {{targets:string[], mode:'all'|'any', timeoutSec:number, approval:boolean, json:boolean, help:boolean}}
 */
export function parseWaitArgs(argv) {
  if (!Array.isArray(argv)) throw new WaitUsageError(L('参数必须是数组', 'argv must be an array'));
  /** @type {{targets:string[], mode:'all'|'any', timeoutSec:number, approval:boolean, json:boolean, help:boolean}} */
  const out = { targets: [], mode: 'all', timeoutSec: SENTINEL_WAIT_SEC, approval: false, json: false, help: false };
  let positionalOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (positionalOnly || !arg.startsWith('-') || arg === '-') {
      out.targets.push(arg);
      continue;
    }
    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      out.help = true;
      continue;
    }
    if (arg === '--approval') {
      out.approval = true;
      continue;
    }
    if (arg === '--json') {
      out.json = true;
      continue;
    }
    if (arg === '--mode' || arg.startsWith('--mode=')) {
      const value = arg === '--mode' ? argv[++i] : arg.slice('--mode='.length);
      if (value !== 'all' && value !== 'any') {
        throw new WaitUsageError(L(
          `--mode 必须是 all 或 any（收到 ${JSON.stringify(value ?? '')}）`,
          `--mode must be all or any (got ${JSON.stringify(value ?? '')})`,
        ));
      }
      out.mode = value;
      continue;
    }
    if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const value = arg === '--timeout' ? argv[++i] : arg.slice('--timeout='.length);
      const seconds = value === undefined ? NaN : Number(value);
      if (value === undefined || String(value).trim() === '' || !Number.isFinite(seconds) || seconds < 0) {
        throw new WaitUsageError(L(
          `--timeout 需要 >= 0 的秒数（收到 ${JSON.stringify(value ?? '')}）`,
          `--timeout requires a number of seconds >= 0 (got ${JSON.stringify(value ?? '')})`,
        ));
      }
      out.timeoutSec = seconds;
      continue;
    }
    throw new WaitUsageError(L(`未知选项: ${arg}`, `Unknown option: ${arg}`));
  }
  if (out.help) return out;
  if (out.targets.length === 0) throw new WaitUsageError(L('至少需要一个目标', 'At least one target is required'));
  return out;
}

/**
 * 把一个目标解析成哨兵文件路径（纯函数，便于单测）。
 *
 * 两种形式：
 *   1. 直接文件路径（Windows `C:\...` 与 POSIX 路径都行）；
 *   2. `<conversation_id>:<run_id>` 简写，按 `join(runsDir, cid, runId + '.json')` 解析。
 *
 * 只在"不是 Windows 盘符路径、不含路径分隔符、且两段 id 都通过安全校验"时才按简写拆。
 * 两段都用 isSafeSessionId：DSH 的 session id 与 run id 规则相同（单段、字母数字开头、
 * 只允许 `._-`），而 ids.mjs 目前只导出了这一个校验器。
 *
 * @param {string} raw
 * @param {string} [runsDir]
 * @returns {{target:string, file:string, shorthand:boolean, conversation_id:string|null, run_id:string|null}}
 */
export function resolveWaitTarget(raw, runsDir = RUNS_DIR) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new WaitUsageError(L('目标不能为空', 'target must not be empty'));
  }
  const value = raw.trim();
  const windowsDrive = /^[A-Za-z]:([\\/]|$)/.test(value);
  if (!windowsDrive && value.includes(':') && !/[\\/]/.test(value)) {
    const at = value.lastIndexOf(':');
    const conversationId = value.slice(0, at);
    const runId = value.slice(at + 1);
    if (conversationId && runId && isSafeSessionId(conversationId) && isSafeSessionId(runId)) {
      return {
        target: value,
        file: join(runsDir, conversationId, `${runId}.json`),
        shorthand: true,
        conversation_id: conversationId,
        run_id: runId,
      };
    }
  }
  return { target: value, file: resolve(value), shorthand: false, conversation_id: null, run_id: null };
}

/**
 * @typedef {object} WaitTargetSummary
 * @property {string} target
 * @property {string} sentinel_file
 * @property {boolean} done
 * @property {string|null} status
 * @property {string|null} run_id
 * @property {string|null} conversation_id
 * @property {number} elapsed_ms
 * @property {boolean} approval_pending
 * @property {string|null} error
 */

/**
 * @typedef {object} WaitResult
 * @property {'completed'|'approval_pending'|'timeout'|'aborted'} reason
 * @property {WaitTargetSummary[]} targets
 * @property {number} elapsed_ms
 */

/** 从最近的存在目录开始往上找：父目录还没建出来时也能挂上 watcher。 */
function nearestExistingDir(start) {
  let current = resolve(start);
  for (;;) {
    try {
      if (statSync(current).isDirectory()) return current;
    } catch {
      /* 继续往上找 */
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * 读一个目标的当前状态。哨兵不存在不算错误；JSON 还没写完整时按"未完成"处理，
 * 把错误放进 error 里，等下一次事件/轮询再读。
 *
 * @param {{target:string, file:string, conversation_id:string|null, run_id:string|null}} entry
 * @param {number} started
 * @param {boolean} approval
 * @returns {WaitTargetSummary}
 */
function readWaitTarget(entry, started, approval) {
  /** @type {WaitTargetSummary} */
  const summary = {
    target: entry.target,
    sentinel_file: entry.file,
    done: false,
    status: null,
    run_id: typeof entry.run_id === 'string' ? entry.run_id : null,
    conversation_id: typeof entry.conversation_id === 'string' ? entry.conversation_id : null,
    elapsed_ms: Date.now() - started,
    approval_pending: false,
    error: null,
  };
  if (approval) {
    try {
      summary.approval_pending = existsSync(entry.file + '.approval');
    } catch {
      /* 读不到审批标记就当没有；下一次事件/轮询再看 */
    }
  }
  let raw;
  try {
    // Windows 上杀毒/索引器会短暂占用文件；原子改名后也可能有一次瞬时共享冲突。
    raw = retryWinTransientSync(() => readFileSync(entry.file, 'utf8'), 500);
  } catch (error) {
    if (error?.code !== 'ENOENT') summary.error = error?.message ?? String(error);
    return summary;
  }
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(L('不是 JSON 对象', 'not a JSON object'));
    summary.done = true;
    summary.status = typeof data.status === 'string' ? data.status : null;
    if (typeof data.run_id === 'string') summary.run_id = data.run_id;
    if (typeof data.conversation_id === 'string') summary.conversation_id = data.conversation_id;
    if (data.error != null) summary.error = String(data.error);
  } catch (error) {
    // 极少数情况下会读到写了一半的内容：保持未完成，等下一次重读，而不是误报完成。
    summary.error = L(
      `哨兵 JSON 解析失败: ${error?.message ?? error}`,
      `failed to parse sentinel JSON: ${error?.message ?? error}`,
    );
  }
  return summary;
}

/**
 * 等一个或多个哨兵落定（事件驱动 + 低频轮询兜底）。
 *
 * - 先立即检查一次，已满足就直接返回，不装任何 watcher；
 * - 为每个目标的父目录（父目录不存在时用最近的存在祖先）挂 fs.watch，任何事件立刻重查；
 * - 1000ms（测试可传更小）轮询兜底：原子改名、尚未创建的目录、不支持 watch 的文件系统都不会漏；
 * - `approval=true` 时 `<哨兵>.approval` 一出现就以 approval_pending 返回；
 * - 超时（timeoutSec > 0）先做最后一次检查再报 timeout；`signal` 中断返回 aborted；
 * - 无论怎么返回，watcher 与定时器都在 finally 里关掉。
 *
 * @param {(string|{target:string, file:string, conversation_id?:string|null, run_id?:string|null})[]} entries
 * @param {{mode?:'all'|'any', timeoutSec?:number, approval?:boolean, pollMs?:number, signal?:AbortSignal}} [options]
 * @returns {Promise<WaitResult>}
 */
export async function waitForTargets(entries, options = {}) {
  const {
    mode = 'all',
    timeoutSec = SENTINEL_WAIT_SEC,
    approval = false,
    pollMs = DEFAULT_POLL_MS,
    signal,
  } = options;
  const started = Date.now();
  /** @type {{target:string, file:string, conversation_id:string|null, run_id:string|null}[]} */
  const targets = entries.map((entry) => typeof entry === 'string'
    ? resolveWaitTarget(entry)
    : {
        target: typeof entry.target === 'string' ? entry.target : String(entry.file ?? ''),
        file: String(entry.file ?? ''),
        conversation_id: typeof entry.conversation_id === 'string' ? entry.conversation_id : null,
        run_id: typeof entry.run_id === 'string' ? entry.run_id : null,
      });
  const interval = Number.isFinite(pollMs) && pollMs > 0 ? Math.max(10, Math.floor(pollMs)) : DEFAULT_POLL_MS;
  /** @type {import('node:fs').FSWatcher[]} */
  const watchers = [];
  /** @type {ReturnType<typeof setInterval>|null} */
  let pollTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timeoutTimer = null;
  /** @type {((value: WaitResult) => void)|null} */
  let resolveResult = null;
  let finished = false;
  /** @type {WaitTargetSummary[]} */
  let current = [];
  /** @type {Map<string, import('node:fs').FSWatcher>} */
  const watched = new Map();
  let scheduled = false;

  /** @type {Promise<WaitResult>} */
  const result = new Promise((done) => {
    resolveResult = done;
  });

  const finish = (/** @type {WaitResult['reason']} */ reason) => {
    if (finished) return;
    finished = true;
    resolveResult?.({ reason, targets: current, elapsed_ms: Date.now() - started });
  };

  const scheduleCheck = () => {
    if (finished || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      check();
    });
  };

  /**
   * 给每个目标的父目录挂 watcher（父目录还没建出来时挂最近的祖先）。
   * 每次检查都会补挂：目录后来才出现时，下一次事件/轮询就会把 watcher 移到新目录上。
   */
  const ensureWatchers = () => {
    if (finished) return;
    for (const entry of targets) {
      const dir = nearestExistingDir(dirname(entry.file));
      if (!dir || watched.has(dir)) continue;
      try {
        const watcher = watch(dir, { persistent: false }, scheduleCheck);
        watcher.on('error', () => {
          /* 文件系统不支持 watch 或目录被删：轮询兜底，别让错误冒成未捕获异常 */
        });
        watched.set(dir, watcher);
        watchers.push(watcher);
      } catch {
        /* watch 不可用：只靠轮询，仍然不会漏 */
      }
    }
  };

  const check = () => {
    if (finished) return;
    current = targets.map((entry) => readWaitTarget(entry, started, approval));
    const settled = mode === 'any' ? current.some((t) => t.done) : current.every((t) => t.done);
    if (settled) {
      finish('completed');
      return;
    }
    if (approval && current.some((t) => t.approval_pending)) {
      finish('approval_pending');
      return;
    }
    ensureWatchers();
  };

  // 立即检查：已经落定就不要装 watcher（也避免空转）。
  check();

  /** @type {(() => void)|null} */
  let onAbort = null;
  try {
    if (!finished && signal) {
      if (signal.aborted) finish('aborted');
      else {
        onAbort = () => finish('aborted');
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    if (!finished) {
      // 装好 watcher 后再查一次，补上"首次检查之后、watcher 生效之前"的窗口。
      check();
      if (!finished) {
        pollTimer = setInterval(check, interval);
        if (Number.isFinite(timeoutSec) && timeoutSec > 0) {
          timeoutTimer = setTimeout(() => {
            // 到期前再确认一次：刚写好的哨兵不能被误报成超时。
            check();
            if (!finished) finish('timeout');
          }, Math.max(1, timeoutSec * 1000));
        }
      }
    }
    return await result;
  } finally {
    finished = true;
    for (const watcher of watchers) {
      try { watcher.close(); } catch { /* 已关闭 */ }
    }
    if (pollTimer) clearInterval(pollTimer);
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** 把结果渲染成给人看的几行（--json 时不用）。 */
function renderWaitText(result, parsed) {
  const seconds = (result.elapsed_ms / 1000).toFixed(1);
  const lines = [];
  if (result.reason === 'completed') {
    lines.push(L(`等待完成（${parsed.mode}，${seconds}s）`, `wait completed (${parsed.mode}, ${seconds}s)`));
  } else if (result.reason === 'approval_pending') {
    lines.push(L(`出现待决审批（${seconds}s）`, `approval pending (${seconds}s)`));
  } else if (result.reason === 'aborted') {
    lines.push(L(`等待被中断（${seconds}s）`, `wait interrupted (${seconds}s)`));
  } else {
    lines.push(L(`等待超时（${parsed.timeoutSec}s）`, `wait timed out (${parsed.timeoutSec}s)`));
  }
  for (const target of result.targets) {
    const state = target.done
      ? `done${target.status ? ` status=${target.status}` : ''}`
      : target.approval_pending ? 'approval_pending' : 'waiting';
    const ids = [
      target.conversation_id && `conv=${target.conversation_id}`,
      target.run_id && `run=${target.run_id}`,
    ].filter(Boolean).join(' ');
    const mark = target.done || target.approval_pending ? '✓' : '·';
    lines.push(`  ${mark} ${target.sentinel_file}  ${state}${ids ? `  ${ids}` : ''}${target.error ? `  error=${target.error}` : ''}`);
  }
  return lines.join('\n') + '\n';
}

/** 等 stdout/stderr 的写入真正交出去，避免 bin 里的 process.exit 截断 JSON。 */
function writeStream(stream, text) {
  return new Promise((done) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      done(undefined);
    };
    try {
      // 进程的 stdout/stderr 用回调确认已交出；测试替身同步写完即可，避免回调永不触发。
      if (stream === process.stdout || stream === process.stderr) stream.write(text, finish);
      else {
        stream.write(text);
        finish();
      }
    } catch {
      finish();
    }
  });
}

/**
 * `dsh-any-agent wait` 入口。
 *
 * @param {string[]} argv       `wait` 之后的参数
 * @param {{out?:NodeJS.WritableStream, err?:NodeJS.WritableStream, pollMs?:number}} [options]
 * @returns {Promise<number>}   0=完成/待决审批，1=超时/中断，2=用法错误
 */
export async function runWait(argv, options = {}) {
  const { out = process.stdout, err = process.stderr, pollMs = DEFAULT_POLL_MS } = options;
  const wantsJson = Array.isArray(argv) && argv.includes('--json');
  const usage = WAIT_USAGE[detectLang()];

  /** @param {string} message */
  const usageError = async (message) => {
    if (wantsJson) {
      await writeStream(out, JSON.stringify({ ok: false, reason: 'usage', error: message, targets: [] }) + '\n');
    } else {
      await writeStream(err, `${L('错误', 'Error')}: ${message}\n${usage}`);
    }
    return 2;
  };

  let parsed;
  try {
    parsed = parseWaitArgs(argv);
  } catch (error) {
    return usageError(error?.message ?? String(error));
  }
  if (parsed.help) {
    await writeStream(out, usage);
    return 0;
  }

  /** @type {ReturnType<typeof resolveWaitTarget>[]} */
  let entries;
  try {
    entries = parsed.targets.map((target) => resolveWaitTarget(target));
  } catch (error) {
    return usageError(error?.message ?? String(error));
  }

  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let result;
  try {
    result = await waitForTargets(entries, {
      mode: parsed.mode,
      timeoutSec: parsed.timeoutSec,
      approval: parsed.approval,
      pollMs,
      signal: controller.signal,
    });
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }

  const ok = result.reason === 'completed' || result.reason === 'approval_pending';
  if (parsed.json) {
    await writeStream(out, JSON.stringify({
      ok,
      reason: result.reason,
      mode: parsed.mode,
      approval: parsed.approval,
      timeout_sec: parsed.timeoutSec,
      elapsed_ms: result.elapsed_ms,
      targets: result.targets,
    }) + '\n');
  } else {
    await writeStream(out, renderWaitText(result, parsed));
  }
  return ok ? 0 : 1;
}
