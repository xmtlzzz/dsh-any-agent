/**
 * 工作区 git 快照：回合前后各取一次，用来回答"这一轮有没有改工作区"（workspace_changed）。
 *
 * 从 hub.mjs 拆出来：这部分只有纯函数与异步 git 子进程调用，不依赖任何会话/注册表状态，
 * 所以能单独加载与测试（test/workspace-snapshot.mjs）。hub.mjs 仍然重新导出
 * `gitStatus` / `sameWorkspaceSnapshot`，外部的导入路径不变。
 */

import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { execGit } from './git-executable.mjs';

/** 对 UTF-8 BOM 敏感的文件类型（安装脚本 / PowerShell）。 */
export const BOM_SENSITIVE_EXTS = new Set(['.iss', '.isl', '.ps1', '.psm1', '.psd1']);

/** 扩展名大小写不敏感地判断路径是否属于 BOM 敏感类型。 */
export function isBomSensitivePath(relPath) {
  if (typeof relPath !== 'string' || !relPath) return false;
  return BOM_SENSITIVE_EXTS.has(extname(relPath).toLowerCase());
}

/** 字节流前 3 字节是否为 UTF-8 BOM（EF BB BF）。 */
function isUtf8BomBytes(value) {
  if (typeof value === 'string') return value.charCodeAt(0) === 0xfeff;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return value.length >= 3 && value[0] === 0xef && value[1] === 0xbb && value[2] === 0xbf;
  }
  return false;
}

/**
 * 只读文件前 3 字节判断是否有 UTF-8 BOM。
 * 文件不存在/不可读/不足 3 字节时返回 null（不足 3 字节视为无 BOM 也可，但读失败统一 null）。
 * @param {string} filePath
 * @returns {boolean | null}
 */
export function hasUtf8Bom(filePath) {
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(3);
    const n = readSync(fd, buf, 0, 3, 0);
    if (n < 3) return false;
    return buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

/**
 * 两次 workspace 快照是否表示同一组工作区变更。
 *
 * 优先比较 `fingerprint`（覆盖**全量**条目：状态行 + 每个路径的 size/mtime，
 * 未跟踪目录递归展开）。只比较前 40 条 entries 会把"同一状态行但内容变了"
 * 和第 41 条之后的改动都漏掉（workspace_changed 假阴性）。
 */
export function sameWorkspaceSnapshot(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (typeof a.fingerprint === 'string' && typeof b.fingerprint === 'string') {
    return a.fingerprint === b.fingerprint;
  }
  // 兼容旧快照/测试里手写的 { changed_files, entries }。
  return JSON.stringify(a.entries ?? []) === JSON.stringify(b.entries ?? []);
}

/** 从展示行里还原路径（`XY path` 或重命名的 `XY old -> new`）。 */
function displayPathOf(display) {
  const text = String(display ?? '');
  const rest = text.length > 3 ? text.slice(3) : text;
  const arrow = rest.lastIndexOf(' -> ');
  return arrow >= 0 ? rest.slice(arrow + 4) : rest;
}

/** `_pathDigests` 可能是 Map（当前实现），也可能是手写快照里的普通对象。 */
function toDigestMap(value) {
  if (value instanceof Map) return value;
  if (value && typeof value === 'object') return new Map(Object.entries(value));
  return null;
}

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 比较回合前后的两份快照，返回**本轮**真正变化的路径（纯函数）。
 *
 * 与 `sameWorkspaceSnapshot` 不同：后者只回答“变没变”，这里回答“变了哪些”。
 * 优先使用每次 `gitStatus` 附带的非枚举 `_pathDigests`（全量条目，含逐路径
 * size/mtime），所以回合前已脏、回合内又被改的文件也能识别；手写快照没有
 * `_pathDigests` 时退化为比较 entries 集合。
 *
 * @param {{ changed_files?: number, entries?: string[], _pathDigests?: any } | null | undefined} before
 * @param {{ changed_files?: number, entries?: string[], _pathDigests?: any } | null | undefined} after
 * @returns {{ changed_files: number, entries: string[], _allEntries?: string[] } | null}
 */
export function diffWorkspaceSnapshots(before, after) {
  if (!after) return null;
  if (!before) {
    const raw = Array.isArray(after.entries) ? after.entries : [];
    const out = { changed_files: after.changed_files ?? 0, entries: raw.slice(0, 40) };
    Object.defineProperty(out, '_allEntries', { value: raw, enumerable: false });
    return out;
  }
  if (sameWorkspaceSnapshot(before, after)) {
    const out = { changed_files: 0, entries: [] };
    Object.defineProperty(out, '_allEntries', { value: [], enumerable: false });
    return out;
  }

  const beforeDigests = toDigestMap(before._pathDigests);
  const afterDigests = toDigestMap(after._pathDigests);
  /** @type {string[]} */
  const diff = [];

  if (beforeDigests && afterDigests) {
    const afterPaths = new Set([...afterDigests.keys()].map(displayPathOf));
    for (const [display, digest] of afterDigests) {
      if (beforeDigests.get(display) !== digest) diff.push(display);
    }
    for (const display of beforeDigests.keys()) {
      if (afterDigests.has(display)) continue;
      const path = displayPathOf(display);
      // 同一路径在 after 里换了状态行时，after 的展示行已经代表它了。
      if (afterPaths.has(path)) continue;
      diff.push(`cleaned ${path}`);
    }
  } else {
    const beforeEntries = before.entries ?? [];
    const afterEntries = after.entries ?? [];
    const beforeSet = new Set(beforeEntries);
    const afterSet = new Set(afterEntries);
    const afterPaths = new Set(afterEntries.map(displayPathOf));
    for (const display of afterEntries) if (!beforeSet.has(display)) diff.push(display);
    for (const display of beforeEntries) {
      if (afterSet.has(display)) continue;
      const path = displayPathOf(display);
      if (afterPaths.has(path)) continue;
      diff.push(`cleaned ${path}`);
    }
  }

  const entries = [...new Set(diff)].sort(byString);
  const out = { changed_files: entries.length, entries: entries.slice(0, 40) };
  // 非枚举保留未截断的全量差异条目，供 BOM 检测等内部消费；JSON 序列化与展示不变。
  Object.defineProperty(out, '_allEntries', { value: entries, enumerable: false });
  return out;
}

const GIT_TIMEOUT_MS = 8000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const MAX_UNTRACKED_DIR_ENTRIES = 2000;

/**
 * 安全 git 参数（放 subcommand 之前）。
 *
 * `--no-optional-locks` 是 **git 全局选项**，放在 `status` 之后会被 git 当成
 * 未知参数直接退出 129 —— 那样快照永远是 null，workspace_changed 恒为 false。
 */
const GIT_SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];

function gitEnv() {
  return { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
}

/** 异步跑一次 git 并取 stdout；非 git 目录/超时/输出过大都抛给调用方。 */
async function gitOutput(cwd, args) {
  const { stdout } = await execGit(args, {
    cwd,
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
    env: gitEnv(),
  });
  return stdout;
}

/**
 * 把仓库配置里出现的所有 filter 驱动都置空的 `-c` 参数。
 *
 * ★ `git status` 在文件 stat 变了时会对它跑 clean filter（`.gitattributes` 选驱动名，
 *   `.git/config` 定义命令）。快照在宿主机上、DSH 沙箱与审批层之外执行，不可信仓库的
 *   本地配置就能借此执行任意命令（审计 A01）。命令行 `-c` 优先级最高，空值即不跑，
 *   `required=false` 让 git 不因“没有 filter”而报错。
 *   驱动名含 `=` 时 `-c` 无法无歧义地表达，直接拒绝快照（fail closed）。
 *   worktree.mjs 的 git 调用同样用它（`worktree add` 检出时跑 smudge）。
 */
export async function filterOverrides(cwd) {
  let out;
  try {
    out = await gitOutput(cwd, [...GIT_SAFE, 'config', '-z', '--get-regexp', '^filter\\.']);
  } catch (e) {
    if (e?.code === 1) return []; // 没有任何 filter 配置
    throw e;
  }
  const names = new Set();
  for (const entry of String(out ?? '').split('\0')) {
    const key = entry.split('\n', 1)[0];
    const dot = key.lastIndexOf('.');
    if (dot > 'filter.'.length) names.add(key.slice('filter.'.length, dot));
  }
  const args = [];
  for (const name of names) {
    if (name.includes('=')) throw new Error(`refusing filter driver name with '=': ${name}`);
    for (const k of ['clean', 'smudge', 'process']) args.push('-c', `filter.${name}.${k}=`);
    args.push('-c', `filter.${name}.required=false`);
  }
  return args;
}

/** HEAD 的提交号；未出生分支（还没有提交）返回空串。 */
async function headOid(cwd) {
  try {
    return String(await gitOutput(cwd, [...GIT_SAFE, 'rev-parse', '-q', '--verify', 'HEAD'])).trim();
  } catch (e) {
    if (e?.code === 1) return '';
    throw e;
  }
}

/** 解析 porcelain v1 -z 状态行；rename/copy 的“原路径”是下一个 NUL 段。 */
function parsePorcelainZ(stdout) {
  const tokens = String(stdout ?? '').split('\0');
  const rows = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    // 形如 "XY path"；posix 允许路径里有空格，所以只切前三个字符。
    if (token.length < 4 || token[2] !== ' ') continue;
    const status = token.slice(0, 2);
    const path = token.slice(3);
    let orig = null;
    if (/[RC]/.test(status)) orig = tokens[++i] || null;
    rows.push({ status, path, orig });
  }
  return rows;
}

/**
 * 把一个路径的当前状态（类型 + size + mtimeMs）混进指纹。
 *
 * - 普通文件：size + mtimeMs 足以识别"状态行没变、内容变了"；
 * - 未跟踪目录（`?? dir/`）：目录 mtime 只在直接子项增删时变，光看它不够，
 *   所以递归展开（只用 lstat，不跟随符号链接/不钻 .git，且有预算上限）；
 * - 已跟踪的目录条目（子模块）：只看它自己的 lstat，避免把子模块整个走一遍。
 *
 * `also` 可选：同一次遍历里把完全相同的字节流也喂给“单条目摘要”，
 * 这样既不用为每个路径重复 lstat/递归，也不会让未跟踪目录的预算被扣两次。
 */
function hashPathStat(hash, full, label, budget, also = null) {
  const update = (chunk) => {
    hash.update(chunk);
    also?.update(chunk);
  };
  let st;
  try {
    st = lstatSync(full);
  } catch {
    update(`${label}\0missing\0`);
    return;
  }
  if (st.isDirectory() && budget) {
    update(`${label}\0dir\0${st.mtimeMs}\0`);
    let entries;
    try {
      entries = readdirSync(full, { withFileTypes: true });
    } catch {
      update('unreadable\0');
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (ent.name === '.git') continue;
      if (budget.left <= 0) {
        update(`${label}\0truncated\0`);
        return;
      }
      budget.left -= 1;
      hashPathStat(hash, join(full, ent.name), `${label}/${ent.name}`, budget, also);
    }
    return;
  }
  const kind = st.isSymbolicLink() ? 'link' : st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other';
  update(`${label}\0${kind}\0${st.size}\0${st.mtimeMs}\0`);
}

/**
 * 收集当前工作区的 git 变更摘要（非 git 目录返回 null）。
 *
 * 异步实现：`execFile` 不占用事件循环 —— 一个 MCP 服务进程承载多个会话，
 * 同步 `spawnSync` 最长 8s 会把所有会话的 ACP 消息/审批一起卡住。
 *
 * 返回对象向后兼容：`changed_files` = 全量状态条目数，`entries` = 前 40 条
 * 展示用状态行；新增 `fingerprint` 覆盖**全量**条目（含逐路径 size/mtime），
 * 供 `sameWorkspaceSnapshot` 判断"内容是否真的变了"。
 */
export async function gitStatus(cwd) {
  if (process.env.DSH_MCP_GIT_STATUS === '0') return null;
  try {
    // ★ 在不可信仓库里 `git status` 可能触发仓库配置的 fsmonitor/filter；这些
    //   命令发生在 DSH 沙箱与审批层之外。禁用可选锁与 fsmonitor，并允许用
    //   DSH_MCP_GIT_STATUS=0 完全关掉。
    // porcelain 的路径相对 **仓库根**（cwd 是子目录时也是），所以同时取 top-level。
    // ★ 先置空仓库配置的 filter 驱动；`--ignore-submodules=dirty` 让 git 不再钻进子模块
    //   跑它们自己的 status（子模块的配置同样不可信，且不受上面那组 `-c` 的驱动名覆盖）。
    const noFilters = await filterOverrides(cwd);
    const [statusOut, rootOut, head] = await Promise.all([
      gitOutput(cwd, [...GIT_SAFE, ...noFilters, 'status', '--porcelain', '-z', '--ignore-submodules=dirty']),
      gitOutput(cwd, [...GIT_SAFE, 'rev-parse', '--show-toplevel']),
      headOid(cwd),
    ]);
    const rows = parsePorcelainZ(statusOut);
    // git 输出的是 `C:/...` 风格，统一成原生分隔符，后面 startsWith 才不会误判越界。
    const root = resolve(String(rootOut ?? '').trim() || cwd);
    // ★ HEAD 参与指纹：回合内“改完就提交”前后都是干净状态，只看状态行会判成没变（审计 A05）。
    // ★ 干净的仓库返回“0 个改动”的快照，而不是 null：null 专指“拿不到快照”（非 git 目录、
    //   git 不可用、总开关关闭）。以前两者混用，一轮把唯一的改动删干净时就会出现
    //   workspace_changed=true 却 diff_stat=null —— 看不出是“现在干净了”还是“没查成”。
    if (!rows.length) {
      // 干净工作区的指纹只由 HEAD 决定（非空状态的指纹至少多一条状态行，不会与它相同）。
      const fingerprint = createHash('sha256').update(`clean\0${head}\0`).digest('hex');
      const snap = { changed_files: 0, entries: [], fingerprint };
      // 非枚举：JSON 序列化（哨兵 / contract 快照）与现有断言完全看不到它。
      Object.defineProperty(snap, '_pathDigests', { value: new Map(), enumerable: false });
      Object.defineProperty(snap, '_bomStates', { value: new Map(), enumerable: false });
      Object.defineProperty(snap, '_root', { value: root, enumerable: false });
      return snap;
    }

    // 状态行按路径排序后参与指纹，避免依赖 git 的输出顺序。
    const sorted = rows
      .slice()
      .sort((a, b) =>
        a.path === b.path
          ? a.status < b.status
            ? -1
            : a.status > b.status
              ? 1
              : 0
          : a.path < b.path
            ? -1
            : 1,
      );

    const hash = createHash('sha256');
    hash.update(`head\0${head}\0`);
    const budget = { left: MAX_UNTRACKED_DIR_ENTRIES };
    const entries = [];
    /** @type {Map<string, string>} */
    const pathDigests = new Map();
    /** @type {Map<string, boolean | null>} */
    const bomStates = new Map();
    const rootPrefix = root.endsWith(sep) ? root : root + sep;
    for (const row of sorted) {
      const display = row.orig ? `${row.status} ${row.orig} -> ${row.path}` : `${row.status} ${row.path}`;
      if (entries.length < 40) entries.push(display);
      hash.update(display);
      hash.update('\0');
      // 单条目摘要：状态 + 路径身份 + 该路径自己的 size/mtime（未跟踪目录递归）。
      const entryHash = createHash('sha256');
      entryHash.update(`${row.status}\0${row.path}\0${row.orig ?? ''}\0`);

      const cleanPath = row.path.endsWith('/') ? row.path.slice(0, -1) : row.path;
      const full = resolve(root, cleanPath);
      if (full !== root && !full.startsWith(rootPrefix)) {
        hash.update('outside-worktree\0');
        entryHash.update('outside-worktree\0');
        pathDigests.set(display, `${row.status}\0${entryHash.digest('hex')}`);
        continue;
      }
      // 只有未跟踪目录需要递归；已跟踪条目（含子模块）看 lstat 即可。
      hashPathStat(hash, full, cleanPath, row.status === '??' ? budget : null, entryHash);
      pathDigests.set(display, `${row.status}\0${entryHash.digest('hex')}`);
      if (isBomSensitivePath(cleanPath)) bomStates.set(cleanPath, hasUtf8Bom(full));
    }

    const snap = {
      changed_files: rows.length,
      entries,
      fingerprint: hash.digest('hex'),
    };
    Object.defineProperty(snap, '_pathDigests', { value: pathDigests, enumerable: false });
    Object.defineProperty(snap, '_bomStates', { value: bomStates, enumerable: false });
    Object.defineProperty(snap, '_root', { value: root, enumerable: false });
    return snap;
  } catch {
    return null;
  }
}

/**
 * 从本轮增量展示行里取出需要检测 BOM 的路径与状态。
 * 跳过 cleaned（已删/清理）与删除状态（含 D），并只保留扩展名命中的路径。
 * @param {unknown} entry
 * @returns {{ status: string, path: string, orig: string | null } | null}
 */
function parseTurnChangedEntry(entry) {
  if (typeof entry !== 'string' || !entry) return null;
  if (entry.startsWith('cleaned ')) return null;
  // 格式形如 ` M a/b.iss` / `?? a/b.iss` / `R  old -> new.iss`：XY + 空格 + 路径。
  if (entry.length < 4 || entry[2] !== ' ') return null;
  const status = entry.slice(0, 2);
  if (status.includes('D')) return null;
  const rest = entry.slice(3);
  if (!rest) return null;
  const arrow = rest.lastIndexOf(' -> ');
  const path = arrow >= 0 ? rest.slice(arrow + 4) : rest;
  const orig = arrow >= 0 ? rest.slice(0, arrow) : null;
  if (!path) return null;
  return { status, path, orig };
}

/** HEAD 里某个路径的 blob 是否以 UTF-8 BOM 开头；任何异常静默视为 null。 */
async function headHasUtf8Bom(cwd, relPath) {
  try {
    /** @type {any} */
    const result = await execGit([...GIT_SAFE, 'cat-file', 'blob', `HEAD:${relPath}`], {
      cwd,
      encoding: 'buffer',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      env: gitEnv(),
    });
    return isUtf8BomBytes(result?.stdout);
  } catch {
    return null;
  }
}

/**
 * 检测本轮对 BOM 敏感文件（.iss/.isl/.ps1/.psm1/.psd1）是否改变了 UTF-8 BOM。
 *
 * 没有命中任何敏感路径时直接返回 []，不启动任何额外 git 子进程。
 * @param {string} cwd
 * @param {any} before
 * @param {any} after
 * @param {string[] | null | undefined} turnChangedEntries
 * @returns {Promise<Array<{ path: string, before: boolean, after: boolean }>>}
 */
export async function detectBomChanges(cwd, before, after, turnChangedEntries) {
  if (!after || !Array.isArray(turnChangedEntries) || !turnChangedEntries.length) return [];
  /** @type {Map<string, { status: string, path: string, orig: string | null }>} */
  const targets = new Map();
  for (const raw of turnChangedEntries) {
    const parsed = parseTurnChangedEntry(raw);
    if (!parsed || (!isBomSensitivePath(parsed.path) && !(parsed.orig && isBomSensitivePath(parsed.orig)))) continue;
    if (!targets.has(parsed.path)) targets.set(parsed.path, parsed);
  }
  if (!targets.size) return [];

  const root = typeof after._root === 'string' && after._root ? after._root : cwd;
  const afterStates = after._bomStates instanceof Map ? after._bomStates : null;
  const beforeStates = before && before._bomStates instanceof Map ? before._bomStates : null;
  /** @type {Array<{ path: string, before: boolean, after: boolean }>} */
  const changes = [];

  for (const { status, path: relPath, orig } of targets.values()) {
    const full = resolve(root, relPath);
    const afterBom = afterStates?.has(relPath) ? afterStates.get(relPath) : hasUtf8Bom(full);
    if (afterBom === null || afterBom === undefined) continue;

    const headPath = orig ?? relPath;
    let beforeBom;
    if (beforeStates?.has(headPath)) {
      beforeBom = beforeStates.get(headPath);
    } else if (beforeStates?.has(relPath)) {
      beforeBom = beforeStates.get(relPath);
    } else if (status !== '??' && !status.includes('A')) {
      // 回合前是干净的已跟踪文件：读 HEAD blob 的前 3 字节。
      beforeBom = await headHasUtf8Bom(cwd, headPath);
    } else {
      beforeBom = null;
    }
    if (beforeBom === null || beforeBom === undefined) continue;
    if (beforeBom !== afterBom) {
      changes.push({
        path: relPath,
        before: beforeBom === true,
        after: afterBom === true,
      });
    }
  }

  changes.sort((a, b) => byString(a.path, b.path));
  return changes;
}
