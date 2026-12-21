/**
 * Windows `workspace-write` 沙箱 ACL 预检与精确修复提示（P1-B）。
 *
 * 背景：非提权 UAC 会话的令牌里 `BUILTIN\Administrators` 只用于拒绝（deny-only），
 * 所以 `icacls` 里看似存在的 `BUILTIN\Administrators:(F)` 并不会给当前进程 `WRITE_DAC`；
 * DSH 的 workspace-write 沙箱在收紧目录 ACL 时调用 `SetNamedSecurityInfoW` 会报
 * error 5（Access is denied）。本模块只做只读探测与纯函数解析，绝不修改 ACL。
 *
 * 零外部依赖、无循环依赖；`inspectWindowsWorkspaceAcl` 支持注入 `platform` / `exec`
 * 以便跨平台离线单测。
 */

import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { posix, win32 } from 'node:path';
import { L } from './lang.mjs';

const HIGH_INTEGRITY_SID = 'S-1-16-12288';
const SYSTEM_INTEGRITY_SID = 'S-1-16-16384';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
const USERS_SID = 'S-1-5-32-545';
const AUTHENTICATED_USERS_SID = 'S-1-5-11';
const EVERYONE_SID = 'S-1-1-0';

/** `icacls` / `whoami` 单次探测超时（毫秒）。 */
const EXEC_TIMEOUT_MS = 5000;

/**
 * 已知组的名称 → SID 映射（大小写不敏感）。icacls 输出里的内置组名在
 * Windows 各语言版本上通常保持这些 ASCII 名称；同时兼容直接输出 SID 的情况。
 */
const KNOWN_GROUP_SIDS = {
  'builtin\\administrators': ADMINISTRATORS_SID,
  administrators: ADMINISTRATORS_SID,
  'builtin\\users': USERS_SID,
  users: USERS_SID,
  'nt authority\\authenticated users': AUTHENTICATED_USERS_SID,
  'authenticated users': AUTHENTICATED_USERS_SID,
  everyone: EVERYONE_SID,
};

const SID_RE = /^S-\d+(?:-\d+)+$/i;

/**
 * 解析一行 `whoami /fo csv` 输出（带引号、逗号与双引号转义）。
 * @param {string} line
 * @returns {string[]}
 */
function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields.map((field) => field.trim());
}

/**
 * `whoami /user /fo csv /nh` → `{ account, sid }`；无法解析时返回 null。
 * @param {unknown} csvText
 * @returns {{ account: string, sid: string } | null}
 */
export function parseWhoamiUser(csvText) {
  if (typeof csvText !== 'string') return null;
  for (const rawLine of csvText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = parseCsvLine(line);
    if (fields.length < 2) continue;
    const account = fields[0];
    const sid = fields[1];
    if (!account || !SID_RE.test(sid)) continue;
    return { account, sid: sid.toUpperCase() };
  }
  return null;
}

/**
 * `whoami /groups /fo csv /nh` → `{ elevated, sids, adminDenyOnly }`。
 *
 * 提权与否只看完整性级别 SID（S-1-16-12288 高 / S-1-16-16384 System），
 * Administrators 组只看 S-1-5-32-544；不依赖中文/英文的属性文案。
 * 非提权（Medium）且令牌里带 Administrators SID 就是 UAC 拆分令牌下的 deny-only。
 * @param {unknown} csvText
 * @returns {{ elevated: boolean, sids: Set<string>, adminDenyOnly: boolean }}
 */
export function parseWhoamiGroups(csvText) {
  /** @type {Set<string>} */
  const sids = new Set();
  let elevated = false;
  let hasAdmin = false;
  if (typeof csvText === 'string') {
    for (const rawLine of csvText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const fields = parseCsvLine(line);
      const sidField = fields.find((field) => SID_RE.test(field));
      if (!sidField) continue;
      const sid = sidField.toUpperCase();
      sids.add(sid);
      if (sid === HIGH_INTEGRITY_SID || sid === SYSTEM_INTEGRITY_SID) elevated = true;
      if (sid === ADMINISTRATORS_SID) hasAdmin = true;
    }
  }
  return { elevated, sids, adminDenyOnly: hasAdmin && !elevated };
}

/**
 * 把 `icacls` 输出里某行的 principal 前缀去掉（首行可能是 `<targetPath> <第一个 ACE>`）。
 * @param {string} line
 * @param {string} targetPath
 * @returns {string | null} 剩余部分；不匹配时返回 null
 */
function stripTargetPrefix(line, targetPath) {
  if (!targetPath) return null;
  const candidates = [targetPath, `"${targetPath}"`];
  if (targetPath.length > 1) {
    const trimmed = targetPath.replace(/[\\/]+$/, '');
    if (trimmed && trimmed !== targetPath && !/^[A-Za-z]:$/.test(trimmed)) {
      candidates.push(trimmed, `"${trimmed}"`);
    }
  }
  const lowerLine = line.toLowerCase();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const lowerCandidate = candidate.toLowerCase();
    if (!lowerLine.startsWith(lowerCandidate)) continue;
    const rest = line.slice(candidate.length);
    if (rest === '' || /^\s/.test(rest)) return rest;
    if (/^[\\/]\s/.test(rest)) return rest.slice(1);
  }
  return null;
}

/**
 * 解析 `icacls <dir>` 输出。
 *
 * 兼容首行是含空格路径（路径可能与第一个 ACE 同行），后续 ACE 可能缩进/续行；
 * 末尾的中英文汇总行自然被忽略。权限缩写一律是 ASCII，`(D)` 是 Delete 权限，
 * 不是 Deny；`(DENY)` 与 `(N)` 才是拒绝；`(F)` 与 `(WDAC)` 才含 WRITE_DAC。
 * @param {unknown} text
 * @param {string} [targetPath]
 * @returns {Array<{ principal: string, permissions: string, deny: boolean, inherited: boolean, inheritOnly: boolean, grantsWriteDac: boolean }>}
 */
export function parseIcaclsOutput(text, targetPath = '') {
  if (typeof text !== 'string') return [];
  /** @type {Array<{ principal: string, permissions: string, deny: boolean, inherited: boolean, inheritOnly: boolean, grantsWriteDac: boolean }>} */
  const aces = [];
  const aceRe = /^(.+?):((?:\([^()]*\))+)\s*$/;
  let first = true;
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (first) {
      first = false;
      const stripped = stripTargetPrefix(line, String(targetPath ?? ''));
      if (stripped !== null) {
        line = stripped.trim();
        if (!line) continue;
      } else if (!aceRe.test(line)) {
        // 不认识的路径首行（例如目标路径带尾斜杠/大小写差异）：跳过。
        continue;
      }
    }
    const match = aceRe.exec(line);
    if (!match) continue;
    const principal = match[1].trim();
    const permissions = match[2];
    /** @type {Set<string>} */
    const flags = new Set();
    for (const tokenMatch of permissions.matchAll(/\(([^()]*)\)/g)) {
      for (const piece of tokenMatch[1].split(',')) {
        const flag = piece.trim().toUpperCase();
        if (flag) flags.add(flag);
      }
    }
    const deny = flags.has('DENY') || flags.has('N');
    const inherited = flags.has('I');
    const inheritOnly = flags.has('IO');
    const grantsWriteDac = flags.has('F') || flags.has('WDAC');
    aces.push({ principal, permissions, deny, inherited, inheritOnly, grantsWriteDac });
  }
  return aces;
}

/**
 * @param {any} sids
 * @param {string} sid
 */
function hasSid(sids, sid) {
  if (!sids) return false;
  if (typeof sids.has === 'function') {
    return Boolean(sids.has(sid)) || Boolean(sids.has(sid.toLowerCase()));
  }
  if (Array.isArray(sids)) {
    return sids.some((value) => String(value).toUpperCase() === sid);
  }
  return false;
}

/** @param {unknown} principal */
function normalizePrincipal(principal) {
  return String(principal ?? '').trim().toLowerCase();
}

/** @param {unknown} principal */
function principalSid(principal) {
  const p = normalizePrincipal(principal);
  if (!p) return null;
  if (SID_RE.test(p)) return p.toUpperCase();
  return KNOWN_GROUP_SIDS[/** @type {keyof typeof KNOWN_GROUP_SIDS} */ (p)] ?? null;
}

/**
 * @param {unknown} principal
 * @param {{ account?: string, sid?: string } | null | undefined} user
 */
function principalMatchesUser(principal, user) {
  if (!user) return false;
  const p = normalizePrincipal(principal);
  if (!p) return false;
  if (user.sid && p === String(user.sid).toLowerCase()) return true;
  const account = normalizePrincipal(user.account);
  if (!account) return false;
  if (p === account) return true;
  const slash = account.lastIndexOf('\\');
  const bare = slash >= 0 ? account.slice(slash + 1) : account;
  return p === bare;
}

/** @param {unknown} principal */
function isAdministratorsPrincipal(principal) {
  return principalSid(principal) === ADMINISTRATORS_SID;
}

/** @param {unknown} principal */
function isGenericUserPrincipal(principal) {
  const sid = principalSid(principal);
  return sid === AUTHENTICATED_USERS_SID || sid === USERS_SID || sid === EVERYONE_SID;
}

/**
 * 某个 ACE 的 principal 是否匹配当前用户或其所属组（用于拒绝 ACE 判定）。
 * @param {unknown} principal
 * @param {any} user
 * @param {any} groups
 */
function principalMatchesUserOrGroups(principal, user, groups) {
  if (principalMatchesUser(principal, user)) return true;
  const sid = principalSid(principal);
  if (!sid) return false;
  if (isGenericUserPrincipal(principal)) return true;
  if (hasSid(groups?.sids, sid)) return true;
  if (sid === ADMINISTRATORS_SID && groups?.adminDenyOnly) return true;
  return false;
}

/**
 * 判定当前账户对工作区是否有足够权限让 workspace-write 沙箱获得 WRITE_DAC。
 * @param {{ user?: any, groups?: any, aces?: any[] }} [opts]
 * @returns {{ ok: boolean, reason: 'elevated' | 'explicit_user_ace' | 'group_ace' | 'missing_write_dac' | 'denied_write_dac' | 'unknown', hasAdminOnlyAcl: boolean }}
 */
export function evaluateWorkspaceWriteAcl({ user, groups, aces } = {}) {
  if (!user || (!user.account && !user.sid) || !groups) {
    return { ok: false, reason: 'unknown', hasAdminOnlyAcl: false };
  }
  // (IO) 仅继承 ACE 只作用于未来子对象，不作用于目标目录本身，因此不能据此
  // 判定目录有/无 WRITE_DAC，也不能据此认定目录本身被拒绝。
  const list = Array.isArray(aces) ? aces.filter((ace) => ace?.inheritOnly !== true) : [];
  const allowed = list.filter((ace) => !ace.deny && ace.grantsWriteDac);
  const userAllow = allowed.some((ace) => principalMatchesUser(ace.principal, user));
  const genericAllow = allowed.some((ace) => isGenericUserPrincipal(ace.principal));
  const adminAllow = allowed.some((ace) => isAdministratorsPrincipal(ace.principal));

  if (list.some((ace) => ace.deny && ace.grantsWriteDac && principalMatchesUserOrGroups(ace.principal, user, groups))) {
    return { ok: false, reason: 'denied_write_dac', hasAdminOnlyAcl: false };
  }

  if (groups.elevated) {
    if (userAllow || genericAllow || adminAllow) {
      return { ok: true, reason: 'elevated', hasAdminOnlyAcl: false };
    }
  } else {
    // 非提权：UAC 拆分令牌过滤掉 Administrators 的允许 ACE，必须由当前用户或通用组授予。
    if (userAllow) return { ok: true, reason: 'explicit_user_ace', hasAdminOnlyAcl: false };
    if (genericAllow) return { ok: true, reason: 'group_ace', hasAdminOnlyAcl: false };
  }

  return {
    ok: false,
    reason: 'missing_write_dac',
    hasAdminOnlyAcl: adminAllow && !userAllow && !genericAllow,
  };
}

/** @param {unknown} value */
function quoteArg(value) {
  return `"${String(value ?? '').replace(/"/g, '')}"`;
}

/**
 * 目录的父目录；卷根目录返回 null。
 * @param {string} dir
 * @returns {string | null}
 */
function parentDirectoryOf(dir) {
  if (!dir) return null;
  const windowsPath = /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith('\\\\') || process.platform === 'win32';
  const pathApi = windowsPath ? win32 : posix;
  const normalized = pathApi.normalize(dir);
  const root = pathApi.parse(normalized).root;
  if (!normalized || normalized === root) return null;
  const parent = pathApi.dirname(normalized);
  if (!parent || parent === normalized) return null;
  return parent;
}

/**
 * 生成清晰、可复制、可回滚的中英文修复命令提示。
 * @param {string} dir 工作区目录
 * @param {string} [account] 当前 Windows 账户（如 `COMPUTER\\User`）
 * @returns {string}
 */
export function buildAclFixHint(dir, account = '') {
  const target = String(dir ?? '');
  const acct = String(account ?? '').trim() || L('<你的账户>', '<your account>');
  const backup = `${target}.acl.bak`;
  const targetQ = quoteArg(target);
  const backupQ = quoteArg(backup);
  const grantQ = quoteArg(`${acct}:(OI)(CI)F`);
  const parent = parentDirectoryOf(target);
  const restoreBaseQ = parent ? quoteArg(parent) : targetQ;
  const lines = [
    L(
      '⚠️ Windows workspace-write 沙箱 ACL 修复提示（UAC 未提权时 Administrators 组仅用于拒绝，必须显式授予当前账户 WRITE_DAC）：',
      '⚠️ Windows workspace-write sandbox ACL fix hint (under UAC, the Administrators group is deny-only, so grant WRITE_DAC explicitly to your account):',
    ),
    L('1) 先备份 ACL（可用 /restore 回滚）：', '1) Back up the ACL first (reversible with /restore):'),
    `   icacls ${targetQ} /save ${backupQ}`,
    L('2) 再授予当前账户完全控制（含 WRITE_DAC）：', '2) Then grant your account full control (includes WRITE_DAC):'),
    `   icacls ${targetQ} /grant ${grantQ}`,
    L('回滚命令：', 'Roll back with:') + ` icacls ${restoreBaseQ} /restore ${backupQ}`,
  ];
  if (parent) {
    const parentQ = quoteArg(parent);
    const parentBackupQ = quoteArg(`${parent}.acl.bak`);
    lines.push(L(
      '3) 若需连同父目录批量修复（目录不是卷根目录，可对父目录做同样的备份+授权）：',
      '3) To repair the parent directory and its children as well (this directory is not a volume root; back up and grant on the parent the same way):',
    ));
    lines.push(`   icacls ${parentQ} /save ${parentBackupQ}`);
    lines.push(`   icacls ${parentQ} /grant ${grantQ}`);
  } else {
    lines.push(L('3) 当前目录是卷根目录，没有父目录可批量修复。', '3) This directory is a volume root, so there is no parent directory to repair in bulk.'));
  }
  lines.push(L(
    '修复后重试；也可运行 dsh_doctor(cwd=...) 预检（cwd 填工作区目录）。',
    'Retry after fixing; you can also preflight with dsh_doctor(cwd=...) (pass the workspace directory as cwd).',
  ));
  return lines.join('\n');
}

/**
 * 是否是 Windows 沙箱收紧 ACL 时的 `SetNamedSecurityInfoW` 权限拒绝错误。
 * @param {unknown} text
 * @returns {boolean}
 */
export function isSandboxAclError(text) {
  if (typeof text !== 'string' || !text) return false;
  if (!/SetNamedSecurityInfoW/i.test(text)) return false;
  return /(?:\berror(?:\s+code)?\s*[:=]?\s*5\b|Access is denied|拒绝访问|ERROR_ACCESS_DENIED|\bEACCES\b|\bEPERM\b|permission denied)/i.test(text);
}

/**
 * 当前 Windows 账户（`DOMAIN\\User`）；拿不到时返回空串。
 * @returns {string}
 */
export function currentWindowsAccount() {
  let fromOs = '';
  try {
    fromOs = userInfo().username || '';
  } catch {
    fromOs = '';
  }
  const username = process.env.USERNAME || process.env.USER || fromOs;
  if (!username) return '';
  if (username.includes('\\')) return username;
  const domain = process.env.USERDOMAIN || process.env.USERDOMAIN_ROAMINGPROFILE || '';
  return domain ? `${domain}\\${username}` : username;
}

/**
 * 解析 Windows 系统目录下的绝对可执行文件路径，避免从 PATH / 当前工作目录
 * 命中同名恶意程序（例如工作区里放置伪造的 `whoami.exe` / `icacls.exe`）。
 * 系统目录中不存在该文件时回落到裸命令名。
 * @param {string} name
 * @param {{ env?: Record<string, string | undefined>, exists?: (path: string) => boolean }} [opts]
 * @returns {string}
 */
export function resolveSystemExecutable(name, opts = {}) {
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? existsSync;
  const systemRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
  const base = String(name ?? '').replace(/^.*[\\/]/, '');
  const exeName = /\.exe$/i.test(base) ? base : `${base}.exe`;
  const candidate = win32.join(systemRoot, 'System32', exeName);
  try {
    if (base && exists(candidate)) return candidate;
  } catch {
    /* 存在性检查失败时回落裸名 */
  }
  return name;
}

/**
 * 异步执行一次命令并收集结果；兼容 `execFile` 回调式注入与返回 Promise 的测试桩。
 * @param {any} exec
 * @param {string} file
 * @param {string[]} args
 * @param {Record<string, unknown>} options
 * @returns {Promise<{ ok: boolean, error: string | null, stdout: string, stderr: string }>}
 */
function runCommand(exec, file, args, options) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (error, stdout, stderr) => {
      if (settled) return;
      settled = true;
      const message = error ? (error.message ?? String(error)) : null;
      resolve({
        ok: !error,
        error: message,
        stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
        stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
      });
    };
    try {
      const result = exec(file, args, options, (error, stdout, stderr) => finish(error, stdout, stderr));
      if (result && typeof result.then === 'function') {
        result.then(
          (value) => {
            if (typeof value === 'string') finish(null, value, '');
            else if (value && typeof value === 'object') {
              const record = /** @type {Record<string, any>} */ (value);
              finish(record.error ?? null, record.stdout ?? record.output ?? '', record.stderr ?? '');
            } else {
              finish(null, String(value ?? ''), '');
            }
          },
          (error) => finish(error, '', ''),
        );
      }
    } catch (error) {
      finish(error, '', '');
    }
  });
}

/**
 * 只读探测工作区目录的 Windows workspace-write ACL 预检。
 *
 * 非 win32：只校验目录存在。win32：校验目录存在 → `realpathSync` 解析 Junction →
 * 并发执行 `whoami`（用户与组）与 `icacls`，判定缺/拒 WRITE_DAC 时返回 `warn`
 * 与修复提示。`exec` 通过 `execFile` 调用，绝不使用 `shell: true`。
 * @param {string} cwd
 * @param {{ platform?: NodeJS.Platform | string, exec?: any }} [opts]
 * @returns {Promise<{
 *   applicable: boolean,
 *   status: 'ok' | 'warn' | 'fail',
 *   cwd: string,
 *   resolvedCwd: string | null,
 *   reason: 'elevated' | 'explicit_user_ace' | 'group_ace' | 'missing_write_dac' | 'denied_write_dac' | 'unknown' | null,
 *   hasAdminOnlyAcl: boolean,
 *   user: { account: string, sid: string } | null,
 *   detail: string,
 *   fix: string | null,
 *   hint?: string,
 * }>}
 */
export async function inspectWindowsWorkspaceAcl(cwd, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const exec = opts.exec ?? execFile;
  const usingDefaultExec = opts.exec === undefined || opts.exec === null;
  const raw = typeof cwd === 'string' ? cwd.trim() : '';
  const fail = (detail, fix = null) => ({
    applicable: platform === 'win32',
    status: /** @type {const} */ ('fail'),
    cwd: raw,
    resolvedCwd: null,
    reason: null,
    hasAdminOnlyAcl: false,
    user: null,
    detail,
    fix,
  });
  if (!raw) {
    return fail(
      L('工作区路径为空，无法做 ACL 预检', 'Workspace path is empty; cannot run the ACL precheck'),
      L('传入已存在的工作区目录路径', 'Pass the path of an existing workspace directory'),
    );
  }
  let stat;
  try {
    stat = statSync(raw);
  } catch (error) {
    return fail(
      L(`工作区不存在或无法访问：${raw}（${error.message}）`, `Workspace does not exist or is not accessible: ${raw} (${error.message})`),
      L('检查路径是否存在，并传入正确的工作区目录', 'Check that the path exists and pass a valid workspace directory'),
    );
  }
  if (!stat.isDirectory()) {
    return fail(
      L(`工作区路径不是目录：${raw}`, `Workspace path is not a directory: ${raw}`),
      L('传入一个目录作为工作区 cwd', 'Pass a directory as the workspace cwd'),
    );
  }
  if (platform !== 'win32') {
    return {
      applicable: false,
      status: 'ok',
      cwd: raw,
      resolvedCwd: raw,
      reason: null,
      hasAdminOnlyAcl: false,
      user: null,
      detail: L(
        `非 Windows 平台（${platform}），无需 NTFS ACL 预检：${raw}`,
        `Not Windows (${platform}); no NTFS ACL precheck needed: ${raw}`,
      ),
      fix: null,
    };
  }

  let resolvedCwd = raw;
  try {
    resolvedCwd = realpathSync(raw);
  } catch {
    resolvedCwd = raw;
  }
  const execOptions = {
    encoding: 'utf8',
    windowsHide: true,
    timeout: EXEC_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  };
  // 默认 execFile 在 Windows 上使用系统目录绝对路径，防止 cwd / PATH 同名文件劫持；
  // 注入测试桩时保留裸命令名，兼容既有 mock 断言。
  const resolveCommand = (name) => (usingDefaultExec && platform === 'win32'
    ? resolveSystemExecutable(name)
    : name);
  const whoamiCommand = resolveCommand('whoami');
  const icaclsCommand = resolveCommand('icacls');
  const [whoUser, whoGroups, acl] = await Promise.all([
    runCommand(exec, whoamiCommand, ['/user', '/fo', 'csv', '/nh'], execOptions),
    runCommand(exec, whoamiCommand, ['/groups', '/fo', 'csv', '/nh'], execOptions),
    runCommand(exec, icaclsCommand, [resolvedCwd], execOptions),
  ]);
  const user = parseWhoamiUser(whoUser.stdout);
  const groups = parseWhoamiGroups(whoGroups.stdout);
  const aces = parseIcaclsOutput(acl.stdout, resolvedCwd);
  if (!user || !groups || !acl.ok) {
    const problem = !acl.ok
      ? (acl.error || acl.stderr.trim())
      : L('whoami 输出无法解析', 'could not parse whoami output');
    return {
      applicable: true,
      status: 'warn',
      cwd: raw,
      resolvedCwd,
      reason: 'unknown',
      hasAdminOnlyAcl: false,
      user,
      detail: L(
        `无法完成工作区 ACL 预检（${resolvedCwd}）：${problem}`,
        `Could not complete the workspace ACL precheck (${resolvedCwd}): ${problem}`,
      ),
      fix: L(
        '确认 whoami 与 icacls 可用，或手动运行 icacls 检查目录权限；稍后重试 dsh_doctor(cwd=...)',
        'Check that whoami and icacls are available, or inspect the directory permissions with icacls manually; retry dsh_doctor(cwd=...) later',
      ),
    };
  }

  const evaluation = evaluateWorkspaceWriteAcl({ user, groups, aces });
  if (evaluation.ok) {
    /** @type {Record<string, string>} */
    const reasonTexts = {
      elevated: L('当前会话已提权，ACL 中的允许 ACE 生效', 'the session is elevated, so the allow ACEs apply'),
      explicit_user_ace: L('当前账户有显式允许的 WRITE_DAC ACE', 'the current account has an explicit allow WRITE_DAC ACE'),
      group_ace: L('通用用户组有允许的 WRITE_DAC ACE', 'a general user group has an allow WRITE_DAC ACE'),
    };
    const reasonText = reasonTexts[evaluation.reason]
      ?? L('ACL 允许当前账户获得 WRITE_DAC', 'the ACL lets the current account obtain WRITE_DAC');
    return {
      applicable: true,
      status: 'ok',
      cwd: raw,
      resolvedCwd,
      reason: evaluation.reason,
      hasAdminOnlyAcl: false,
      user,
      detail: L(
        `工作区 ${resolvedCwd} 的 ACL 预检通过：${reasonText}（账户 ${user.account}）`,
        `Workspace ACL precheck passed for ${resolvedCwd}: ${reasonText} (account ${user.account})`,
      ),
      fix: null,
    };
  }

  const account = user?.account || currentWindowsAccount();
  const hint = buildAclFixHint(resolvedCwd, account);
  const reasonText = evaluation.reason === 'denied_write_dac'
    ? L('ACL 中存在拒绝当前账户的 WRITE_DAC ACE', 'an ACL deny ACE blocks WRITE_DAC for the current account')
    : L(
        'ACL 没有给当前账户或通用用户组授予 WRITE_DAC' +
          (evaluation.hasAdminOnlyAcl ? '（只有 BUILTIN\\Administrators 被授予完全控制；当前未提权，UAC 拆分令牌会过滤掉它）' : ''),
        'the ACL does not grant WRITE_DAC to the current account or a general user group' +
          (evaluation.hasAdminOnlyAcl ? ' (only BUILTIN\\Administrators is granted full control; this session is not elevated, so the UAC split token filters it out)' : ''),
      );
  const detail = L(
    `工作区 ${resolvedCwd} 的 ACL 预检未通过：${reasonText}。` +
      'DSH workspace-write 沙箱调用 SetNamedSecurityInfoW 收紧目录 ACL 时会报 error 5（Access is denied）；请按修复提示备份并授权后重试。',
    `Workspace ACL precheck failed for ${resolvedCwd}: ${reasonText}. ` +
      'The DSH workspace-write sandbox calls SetNamedSecurityInfoW to tighten directory ACLs and fails with error 5 (Access is denied); follow the fix hint to back up and grant access, then retry.',
  );
  return {
    applicable: true,
    status: 'warn',
    cwd: raw,
    resolvedCwd,
    reason: evaluation.reason,
    hasAdminOnlyAcl: evaluation.hasAdminOnlyAcl,
    user,
    detail,
    fix: hint,
    hint,
  };
}
