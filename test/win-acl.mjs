/**
 * Windows workspace-write 沙箱 ACL 预检与运行期拦截（离线，不拉起 DSH、不调用模型）。
 *
 * 全程只做纯函数解析、依赖注入的模拟探测，以及本地会话对象测试；不依赖子进程或真实 ACL。
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-any-agent-win-acl-'));
const WORKSPACE = join(ROOT, 'workspace dir');
mkdirSync(WORKSPACE, { recursive: true });
const REAL_WORKSPACE = realpathSync(WORKSPACE);
const FAKE_DSH_DIR = join(ROOT, 'fake-dsh', 'lib');
mkdirSync(FAKE_DSH_DIR, { recursive: true });
writeFileSync(join(FAKE_DSH_DIR, 'bin.js'), '');
writeFileSync(join(ROOT, 'fake-dsh', 'package.json'), JSON.stringify({
  name: '@deepseek-ai/dsh',
  version: '0.8.7',
  engines: { node: '>=22.15' },
}));

process.env.DSH_MCP_LANG = 'zh';
process.env.DSH_MCP_STATE = join(ROOT, 'state.json');
process.env.DSH_MCP_RUNS_DIR = join(ROOT, 'runs');
process.env.DSH_MCP_REVIEWS_DIR = join(ROOT, 'reviews');
process.env.DSH_MCP_LOCKS_DIR = join(ROOT, 'locks');
process.env.DSH_MCP_LIVE_DIR = join(ROOT, 'live');
process.env.DSH_MCP_LIVE = 'off';
process.env.DSH_MCP_FORGOTTEN_DIR = join(ROOT, 'forgotten');
process.env.DSH_HOME = join(ROOT, 'dsh-home');
process.env.DSH_MCP_GIT_STATUS = '0';
process.env.DSH_MCP_UPDATE_CHECK = '0';
process.env.DSH_MCP_DAEMON = '0';
process.env.DSH_MCP_REGISTER_WORKSPACE = 'off';
process.env.DSH_BIN = join(FAKE_DSH_DIR, 'bin.js');
delete process.env.DSH_RUNTIME;

const {
  buildAclFixHint,
  evaluateWorkspaceWriteAcl,
  inspectWindowsWorkspaceAcl,
  isSandboxAclError,
  parseIcaclsOutput,
  parseWhoamiGroups,
  parseWhoamiUser,
  resolveSystemExecutable,
} = await import('../src/win-acl.mjs');
const { runDoctor } = await import('../src/doctor.mjs');
const { createHandlers } = await import('../src/tools.mjs');
const { Conversation } = await import('../src/hub.mjs');
const { renderSendResult } = await import('../src/tool-render.mjs');

let pass = 0;
let failCount = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    failCount++;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

const ADMIN_SID = 'S-1-5-32-544';
const USERS_SID = 'S-1-5-32-545';
const AUTH_USERS_SID = 'S-1-5-11';
const EVERYONE_SID = 'S-1-1-0';
const MEDIUM_SID = 'S-1-16-8192';
const HIGH_SID = 'S-1-16-12288';
const SYSTEM_SID = 'S-1-16-16384';

const USER_CSV = '"computer\\administrator","S-1-5-21-596149762-235065625-1534717679-500"\r\n';
const GROUPS_MEDIUM_ZH = [
  '"Everyone","Well-known group","S-1-1-0","强制组，默认启用，已启用组"',
  '"NT AUTHORITY\\Authenticated Users","Well-known group","S-1-5-11","Mandatory group, Enabled by default, Enabled group"',
  '"BUILTIN\\Administrators","别名","S-1-5-32-544","只用于拒绝的组"',
  '"BUILTIN\\Users","别名","S-1-5-32-545","强制组，默认启用，已启用组"',
  '"Mandatory Label\\Medium Mandatory Level","标签","S-1-16-8192",""',
].join('\r\n');
const GROUPS_HIGH_EN = [
  '"BUILTIN\\Administrators","Alias","S-1-5-32-544","Mandatory group, Enabled by default, Enabled group"',
  '"BUILTIN\\Users","Alias","S-1-5-32-545","Mandatory group, Enabled by default, Enabled group"',
  '"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""',
].join('\r\n');
const GROUPS_SYSTEM_EN = '"Mandatory Label\\System Mandatory Level","Label","S-1-16-16384",""\r\n';

const ace = (principal, permissions) => parseIcaclsOutput(`${principal}:${permissions}`)[0];
const mediumGroups = {
  elevated: false,
  sids: new Set([ADMIN_SID, USERS_SID, AUTH_USERS_SID, EVERYONE_SID, MEDIUM_SID]),
  adminDenyOnly: true,
};
const elevatedGroups = {
  elevated: true,
  sids: new Set([ADMIN_SID, USERS_SID, AUTH_USERS_SID, EVERYONE_SID, HIGH_SID]),
  adminDenyOnly: false,
};
const user = { account: 'computer\\administrator', sid: 'S-1-5-21-596149762-235065625-1534717679-500' };

/** 模拟 execFile：按命令返回 whoami / icacls 输出，同时记录调用参数。 */
function mockExec({ userCsv = USER_CSV, groupsCsv = GROUPS_MEDIUM_ZH, aclLines = [], failIcacls = false } = {}) {
  const calls = [];
  const exec = (file, args, options, callback) => {
    calls.push({ file, args: [...args], options });
    if (file === 'whoami') {
      const out = args.includes('/groups') ? groupsCsv : userCsv;
      callback(null, out, '');
      return undefined;
    }
    if (file === 'icacls') {
      if (failIcacls) {
        callback(new Error('icacls failed'), '', 'icacls failed');
        return undefined;
      }
      const target = args[0];
      const out = `${target}\n${aclLines.map((line) => `    ${line}`).join('\n')}\n\nSuccessfully processed 1 files; Failed processing 0 files\n`;
      callback(null, out, '');
      return undefined;
    }
    callback(new Error(`unexpected command: ${file}`), '', '');
    return undefined;
  };
  return { exec, calls };
}

try {
  console.log('\n[1] parseWhoamiUser');
  {
    const parsed = parseWhoamiUser(USER_CSV);
    check('解析 DOMAIN\\User 与 SID', parsed?.account === 'computer\\administrator' && parsed?.sid === 'S-1-5-21-596149762-235065625-1534717679-500', JSON.stringify(parsed));
    const comma = parseWhoamiUser('"DOMAIN\\Doe, John","S-1-5-21-1-2-3-1001"');
    check('带逗号的引号账户名也能解析', comma?.account === 'DOMAIN\\Doe, John' && comma?.sid === 'S-1-5-21-1-2-3-1001', JSON.stringify(comma));
    check('空输出/垃圾输出返回 null', parseWhoamiUser('') === null && parseWhoamiUser('not a csv') === null && parseWhoamiUser(null) === null);
  }

  console.log('\n[2] parseWhoamiGroups');
  {
    const zh = parseWhoamiGroups(GROUPS_MEDIUM_ZH);
    check('中文输出：Medium 非提权且 Administrators 是 deny-only', zh.elevated === false && zh.adminDenyOnly === true, JSON.stringify({ elevated: zh.elevated, adminDenyOnly: zh.adminDenyOnly }));
    check('中文输出：SID 集合包含各关键 SID', zh.sids.has(ADMIN_SID) && zh.sids.has(AUTH_USERS_SID) && zh.sids.has(USERS_SID) && zh.sids.has(EVERYONE_SID) && zh.sids.has(MEDIUM_SID));
    const high = parseWhoamiGroups(GROUPS_HIGH_EN);
    check('英文输出：S-1-16-12288 判定为提权，Administrators 不再是 deny-only', high.elevated === true && high.adminDenyOnly === false);
    const system = parseWhoamiGroups(GROUPS_SYSTEM_EN);
    check('S-1-16-16384（System）也判定为提权', system.elevated === true);
    const noAdmin = parseWhoamiGroups('"Everyone","Well-known group","S-1-1-0",""\r\n"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""');
    check('没有 Administrators SID 时 adminDenyOnly=false', noAdmin.elevated === false && noAdmin.adminDenyOnly === false && noAdmin.sids.has(EVERYONE_SID));
    check('空/非字符串输入返回安全默认值', parseWhoamiGroups('').elevated === false && parseWhoamiGroups(null).sids.size === 0);
  }

  console.log('\n[3] parseIcaclsOutput');
  {
    const pathWithSpaces = 'C:\\Users\\Test User\\My Project';
    const text = [
      pathWithSpaces,
      '    BUILTIN\\Administrators:(I)(OI)(CI)(F)',
      '    NT AUTHORITY\\SYSTEM:(I)(OI)(CI)(F)',
      '    COMPUTER\\alice:(OI)(CI)(M)',
      '    Everyone:(DENY)(F)',
      '    COMPUTER\\bob:(WDAC)',
      '    COMPUTER\\carol:(D)',
      '    COMPUTER\\dave:(N)',
      '    BUILTIN\\Users:(I)(RX)',
      '    Mandatory Label\\Low Mandatory Level:(OI)(CI)(NW)',
      '',
      'Successfully processed 1 files; Failed processing 0 files',
    ].join('\r\n');
    const aces = parseIcaclsOutput(text, pathWithSpaces);
    check('带空格路径首行不作为 ACE 解析', aces.length === 9 && !aces.some((a) => a.principal.includes('Test User')), JSON.stringify(aces.map((a) => a.principal)));
    const byPrincipal = (name) => aces.find((a) => a.principal === name);
    const admin = byPrincipal('BUILTIN\\Administrators');
    check('(I)(OI)(CI)(F)：继承、含 WRITE_DAC、非拒绝', admin?.inherited === true && admin?.grantsWriteDac === true && admin?.deny === false && admin?.permissions === '(I)(OI)(CI)(F)', JSON.stringify(admin));
    const system = byPrincipal('NT AUTHORITY\\SYSTEM');
    check('SYSTEM 的 (F) 也含 WRITE_DAC', system?.grantsWriteDac === true);
    const alice = byPrincipal('COMPUTER\\alice');
    check('(M) 不含 WRITE_DAC', alice?.deny === false && alice?.inherited === false && alice?.grantsWriteDac === false, JSON.stringify(alice));
    const everyoneDeny = byPrincipal('Everyone');
    check('(DENY)(F) 是拒绝且 grantsWriteDac=true', everyoneDeny?.deny === true && everyoneDeny?.grantsWriteDac === true, JSON.stringify(everyoneDeny));
    const bob = byPrincipal('COMPUTER\\bob');
    check('(WDAC) 显式授予 WRITE_DAC', bob?.grantsWriteDac === true && bob?.deny === false, JSON.stringify(bob));
    const carol = byPrincipal('COMPUTER\\carol');
    check('(D) 是 Delete，不是 Deny', carol?.deny === false && carol?.grantsWriteDac === false, JSON.stringify(carol));
    const dave = byPrincipal('COMPUTER\\dave');
    check('(N) 视为拒绝，不授予 WRITE_DAC', dave?.deny === true && dave?.grantsWriteDac === false, JSON.stringify(dave));
    const users = byPrincipal('BUILTIN\\Users');
    check('(I)(RX) 继承但不含 WRITE_DAC', users?.inherited === true && users?.grantsWriteDac === false && users?.deny === false, JSON.stringify(users));
    const label = byPrincipal('Mandatory Label\\Low Mandatory Level');
    check('含空格 principal 正确解析', label?.principal === 'Mandatory Label\\Low Mandatory Level' && label?.grantsWriteDac === false, JSON.stringify(label));
    const inheritOnly = parseIcaclsOutput('COMPUTER\\alice:(OI)(CI)(IO)(F)')[0];
    check('(IO) 解析为 inheritOnly=true', inheritOnly?.inheritOnly === true && inheritOnly?.grantsWriteDac === true && inheritOnly?.deny === false, JSON.stringify(inheritOnly));
    const notInheritOnly = parseIcaclsOutput('COMPUTER\\alice:(OI)(CI)(F)')[0];
    check('非 (IO) 的 ACE inheritOnly=false', notInheritOnly?.inheritOnly === false, JSON.stringify(notInheritOnly));

    const sameLine = [
      `${pathWithSpaces} Everyone:(I)(CI)(DENY)(DC)`,
      '                                                                  NT AUTHORITY\\SYSTEM:(I)(OI)(CI)(F)',
      '',
      '已成功处理 1 个文件; 处理失败 0 个文件',
    ].join('\r\n');
    const sameLineAces = parseIcaclsOutput(sameLine, pathWithSpaces);
    check('首行路径与第一个 ACE 同行且含空格也能解析', sameLineAces.length === 2 && sameLineAces[0].principal === 'Everyone' && sameLineAces[0].deny === true && sameLineAces[0].grantsWriteDac === false && sameLineAces[1].principal === 'NT AUTHORITY\\SYSTEM' && sameLineAces[1].grantsWriteDac === true, JSON.stringify(sameLineAces));
    check('中文汇总行被忽略', !sameLineAces.some((a) => a.principal.includes('处理')));
    check('多行折叠空白/非字符串安全', parseIcaclsOutput('not icacls').length === 0 && parseIcaclsOutput(null).length === 0);
  }

  console.log('\n[4] evaluateWorkspaceWriteAcl 全分支');
  {
    check('提权 + Administrators (F) → elevated/ok', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: elevatedGroups, aces: [ace('BUILTIN\\Administrators', '(I)(OI)(CI)(F)')] });
      return r.ok === true && r.reason === 'elevated' && r.hasAdminOnlyAcl === false;
    })());
    check('提权 + 当前用户 WDAC → elevated/ok', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: elevatedGroups, aces: [ace('computer\\administrator', '(WDAC)')] });
      return r.ok === true && r.reason === 'elevated';
    })());
    check('提权 + 通用组 Users (F) → elevated/ok', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: elevatedGroups, aces: [ace('BUILTIN\\Users', '(F)')] });
      return r.ok === true && r.reason === 'elevated';
    })());
    check('拒绝 ACE 优先于允许：Everyone (DENY)(F) → denied_write_dac', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('Everyone', '(DENY)(F)'), ace('computer\\administrator', '(F)')] });
      return r.ok === false && r.reason === 'denied_write_dac';
    })());
    check('提权也会被匹配的拒绝 ACE 拦截', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: elevatedGroups, aces: [ace('BUILTIN\\Administrators', '(DENY)(F)'), ace('BUILTIN\\Users', '(F)')] });
      return r.ok === false && r.reason === 'denied_write_dac';
    })());
    check('当前用户拒绝 (EACCES)（F）匹配 → denied_write_dac', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('computer\\administrator', '(DENY)(WDAC)')] });
      return r.ok === false && r.reason === 'denied_write_dac';
    })());
    check('只有拒绝 (M)（不含 WRITE_DAC）不算 denied_write_dac', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('computer\\administrator', '(DENY)(M)'), ace('computer\\administrator', '(F)')] });
      return r.ok === true && r.reason === 'explicit_user_ace';
    })());
    check('未提权 + 只有 Administrators (F) → missing_write_dac + hasAdminOnlyAcl', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('BUILTIN\\Administrators', '(I)(OI)(CI)(F)')] });
      return r.ok === false && r.reason === 'missing_write_dac' && r.hasAdminOnlyAcl === true;
    })());
    check('未提权 + 只有 Administrators (WDAC) → hasAdminOnlyAcl', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('BUILTIN\\Administrators', '(WDAC)')] });
      return r.ok === false && r.reason === 'missing_write_dac' && r.hasAdminOnlyAcl === true;
    })());
    check('未提权 + Administrators (F) + 当前用户 (M) → 仍 missing 且 hasAdminOnlyAcl', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('BUILTIN\\Administrators', '(F)'), ace('computer\\administrator', '(M)')] });
      return r.ok === false && r.reason === 'missing_write_dac' && r.hasAdminOnlyAcl === true;
    })());
    check('未提权 + 当前用户 DOMAIN\\User (F) → explicit_user_ace', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('computer\\administrator', '(I)(OI)(CI)(F)')] });
      return r.ok === true && r.reason === 'explicit_user_ace' && r.hasAdminOnlyAcl === false;
    })());
    check('未提权 + 纯 User（大小写不敏感）(WDAC) → explicit_user_ace', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('ADMINISTRATOR', '(WDAC)')] });
      return r.ok === true && r.reason === 'explicit_user_ace';
    })());
    check('未提权 + 用户 SID (F) → explicit_user_ace', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace(user.sid, '(F)')] });
      return r.ok === true && r.reason === 'explicit_user_ace';
    })());
    for (const principal of ['NT AUTHORITY\\Authenticated Users', 'BUILTIN\\Users', 'Everyone']) {
      check(`未提权 + 通用组 ${principal} (F) → group_ace`, (() => {
        const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace(principal, '(F)')] });
        return r.ok === true && r.reason === 'group_ace';
      })());
      check(`未提权 + 通用组 ${principal} (WDAC) → group_ace`, (() => {
        const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace(principal, '(WDAC)')] });
        return r.ok === true && r.reason === 'group_ace';
      })());
    }
    check('未提权 + 无 ACE → missing_write_dac 且 hasAdminOnlyAcl=false', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [] });
      return r.ok === false && r.reason === 'missing_write_dac' && r.hasAdminOnlyAcl === false;
    })());
    check('未提权 + 仅存在 (IO) 允许 ACE → missing_write_dac', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('computer\\administrator', '(OI)(CI)(IO)(F)')] });
      return r.ok === false && r.reason === 'missing_write_dac';
    })());
    check('(IO)(DENY)(F) 不误判目录本身被拒绝，允许 ACE 仍生效', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('computer\\administrator', '(IO)(DENY)(F)'), ace('computer\\administrator', '(F)')] });
      return r.ok === true && r.reason === 'explicit_user_ace';
    })());
    check('仅 (IO)(DENY)(F) → missing_write_dac 而非 denied_write_dac', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: mediumGroups, aces: [ace('computer\\administrator', '(IO)(DENY)(F)')] });
      return r.ok === false && r.reason === 'missing_write_dac';
    })());
    check('提权但没有任何允许 ACE → missing_write_dac', (() => {
      const r = evaluateWorkspaceWriteAcl({ user, groups: elevatedGroups, aces: [ace('BUILTIN\\Users', '(M)')] });
      return r.ok === false && r.reason === 'missing_write_dac' && r.hasAdminOnlyAcl === false;
    })());
    check('user/groups 缺失 → unknown', (() => {
      const a = evaluateWorkspaceWriteAcl({ user: null, groups: mediumGroups, aces: [] });
      const b = evaluateWorkspaceWriteAcl({ user, groups: null, aces: [] });
      return a.ok === false && a.reason === 'unknown' && b.ok === false && b.reason === 'unknown';
    })());
  }

  console.log('\n[5] buildAclFixHint（中文）');
  {
    const dir = 'C:\\Users\\Test User\\project';
    const hint = buildAclFixHint(dir, 'COMPUTER\\alice');
    check('包含先备份命令', hint.includes(`icacls "${dir}" /save "${dir}.acl.bak"`), hint);
    check('包含再授权命令（含 WRITE_DAC 的完全控制）', hint.includes(`icacls "${dir}" /grant "COMPUTER\\alice:(OI)(CI)F"`), hint);
    check('包含对父目录执行的可回滚 /restore 提示', hint.includes('icacls "C:\\Users\\Test User" /restore "C:\\Users\\Test User\\project.acl.bak"') && hint.includes('回滚'), hint);
    check('包含父目录批量修复提示', hint.includes('icacls "C:\\Users\\Test User" /save "C:\\Users\\Test User.acl.bak"') && hint.includes('icacls "C:\\Users\\Test User" /grant "COMPUTER\\alice:(OI)(CI)F"'), hint);
    check('提示里有 dsh_doctor(cwd=...) 预检建议', hint.includes('dsh_doctor(cwd='), hint);
    const rootHint = buildAclFixHint('C:\\', 'COMPUTER\\alice');
    check('卷根目录不生成父目录批量修复', rootHint.includes('卷根目录') && (rootHint.match(/\/grant/g) ?? []).length === 1, rootHint);
    check('卷根目录的回滚命令仍对目标自身执行', rootHint.includes('icacls "C:\\" /restore "C:\\.acl.bak"'), rootHint);
  }

  console.log('\n[6] isSandboxAclError');
  {
    const yes = [
      'SetNamedSecurityInfoW failed: error 5',
      'Error: SetNamedSecurityInfoW returned os error 5',
      'SetNamedSecurityInfoW: Access is denied',
      'SetNamedSecurityInfoW 失败：拒绝访问',
      'SetNamedSecurityInfoW: ERROR_ACCESS_DENIED',
      'Error in tool\nSetNamedSecurityInfoW on C:\\work\nOS error 5 (Access is denied)',
    ];
    for (const sample of yes) check(`识别 ACL 拒绝错误：${sample.slice(0, 42)}`, isSandboxAclError(sample) === true, sample);
    const no = [
      'SetNamedSecurityInfoW failed: error 50',
      'SetNamedSecurityInfoW: invalid parameter',
      'Access is denied',
      'os error 5',
      '',
    ];
    for (const sample of no) check(`不误报：${sample || '(empty)'}`, isSandboxAclError(sample) === false, sample);
    check('非字符串输入不误报', isSandboxAclError(null) === false && isSandboxAclError({ error: 'SetNamedSecurityInfoW error 5' }) === false);
  }

  console.log('\n[6b] resolveSystemExecutable（whoami / icacls 绝对路径防劫持）');
  {
    check('优先使用 SystemRoot\\System32 绝对路径',
      resolveSystemExecutable('whoami', {
        env: { SystemRoot: 'D:\\Win' },
        exists: (p) => p === 'D:\\Win\\System32\\whoami.exe',
      }) === 'D:\\Win\\System32\\whoami.exe');
    check('SystemRoot 缺失时使用 WINDIR',
      resolveSystemExecutable('icacls', {
        env: { WINDIR: 'E:\\Windows' },
        exists: (p) => p === 'E:\\Windows\\System32\\icacls.exe',
      }) === 'E:\\Windows\\System32\\icacls.exe');
    check('两者都缺失时默认 C:\\Windows',
      resolveSystemExecutable('whoami.exe', {
        env: {},
        exists: (p) => p === 'C:\\Windows\\System32\\whoami.exe',
      }) === 'C:\\Windows\\System32\\whoami.exe');
    check('系统目录不存在文件时回落裸名',
      resolveSystemExecutable('whoami', { env: { SystemRoot: 'D:\\Win' }, exists: () => false }) === 'whoami');
    check('exists 抛异常时回落裸名',
      resolveSystemExecutable('icacls', {
        env: { SystemRoot: 'D:\\Win' },
        exists: () => { throw new Error('unavailable'); },
      }) === 'icacls');
  }

  console.log('\n[7] inspectWindowsWorkspaceAcl（跨平台 + mock Windows）');
  {
    const missing = join(ROOT, 'does-not-exist');
    let unexpectedExec = 0;
    const nonWinMissing = await inspectWindowsWorkspaceAcl(missing, { platform: 'linux', exec: () => { unexpectedExec++; } });
    check('非 Windows：缺失目录 → fail 且不调用 exec', nonWinMissing.status === 'fail' && nonWinMissing.applicable === false && unexpectedExec === 0, JSON.stringify(nonWinMissing));
    const nonWinOk = await inspectWindowsWorkspaceAcl(WORKSPACE, { platform: 'linux', exec: () => { unexpectedExec++; } });
    check('非 Windows：存在目录 → applicable=false / status=ok 并说明无需预检', nonWinOk.applicable === false && nonWinOk.status === 'ok' && /非 Windows/.test(nonWinOk.detail) && unexpectedExec === 0, JSON.stringify(nonWinOk));
    const filePath = join(ROOT, 'not-a-dir.txt');
    writeFileSync(filePath, 'x');
    const nonWinFile = await inspectWindowsWorkspaceAcl(filePath, { platform: 'linux' });
    check('非 Windows：路径是文件 → fail', nonWinFile.status === 'fail' && /不是目录/.test(nonWinFile.detail), JSON.stringify(nonWinFile));

    let winMissingExec = 0;
    const winMissing = await inspectWindowsWorkspaceAcl(missing, { platform: 'win32', exec: () => { winMissingExec++; } });
    check('Windows：缺失目录 → fail 且不调用 exec', winMissing.status === 'fail' && winMissing.applicable === true && winMissingExec === 0, JSON.stringify(winMissing));

    const warnMock = mockExec({ aclLines: ['BUILTIN\\Administrators:(I)(OI)(CI)(F)', 'NT AUTHORITY\\SYSTEM:(I)(OI)(CI)(F)'] });
    const warn = await inspectWindowsWorkspaceAcl(WORKSPACE, { platform: 'win32', exec: warnMock.exec });
    check('Windows mock：只有 Administrators (F)（未提权）→ warn', warn.status === 'warn' && warn.applicable === true && warn.reason === 'missing_write_dac' && warn.hasAdminOnlyAcl === true, JSON.stringify(warn));
    check('warn 解释 SetNamedSecurityInfoW error 5 与 UAC 拆分令牌', /SetNamedSecurityInfoW/.test(warn.detail) && /error 5/.test(warn.detail) && /UAC/.test(warn.detail) && /Administrators/.test(warn.detail), warn.detail);
    check('warn 附带 buildAclFixHint（fix 与 hint 一致）', typeof warn.fix === 'string' && warn.fix === warn.hint && warn.fix.includes('/save') && warn.fix.includes('/grant') && warn.fix.includes(':(OI)(CI)F'), String(warn.fix));
    check('并发调用 whoami（用户/组）与 icacls 共 3 次', warnMock.calls.length === 3
      && warnMock.calls.filter((c) => c.file === 'whoami').length === 2
      && warnMock.calls.some((c) => c.file === 'whoami' && c.args.join(' ') === '/user /fo csv /nh')
      && warnMock.calls.some((c) => c.file === 'whoami' && c.args.join(' ') === '/groups /fo csv /nh')
      && warnMock.calls.some((c) => c.file === 'icacls' && c.args.length === 1 && c.args[0] === REAL_WORKSPACE),
    JSON.stringify(warnMock.calls));
    check('execFile 选项：windowsHide=true、5000ms 超时、无 shell', warnMock.calls.every((c) => c.options?.windowsHide === true && c.options?.timeout === 5000 && !('shell' in c.options)), JSON.stringify(warnMock.calls.map((c) => c.options)));

    const okUserMock = mockExec({
      userCsv: '"COMPUTER\\alice","S-1-5-21-1-2-3-1001"\r\n',
      groupsCsv: '"Everyone","Well-known group","S-1-1-0",""\r\n"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""',
      aclLines: ['COMPUTER\\alice:(I)(OI)(CI)(F)', 'Everyone:(RX)'],
    });
    const okUser = await inspectWindowsWorkspaceAcl(WORKSPACE, { platform: 'win32', exec: okUserMock.exec });
    check('Windows mock：当前用户显式 (F) → ok', okUser.status === 'ok' && okUser.reason === 'explicit_user_ace' && okUser.fix === null && okUser.user?.account === 'COMPUTER\\alice', JSON.stringify(okUser));

    const okElevatedMock = mockExec({
      groupsCsv: GROUPS_HIGH_EN,
      aclLines: ['BUILTIN\\Administrators:(I)(OI)(CI)(F)'],
    });
    const okElevated = await inspectWindowsWorkspaceAcl(WORKSPACE, { platform: 'win32', exec: okElevatedMock.exec });
    check('Windows mock：提权 + Administrators (F) → ok/elevated', okElevated.status === 'ok' && okElevated.reason === 'elevated', JSON.stringify(okElevated));

    const deniedMock = mockExec({
      userCsv: '"COMPUTER\\alice","S-1-5-21-1-2-3-1001"\r\n',
      aclLines: ['Everyone:(DENY)(F)', 'BUILTIN\\Users:(F)'],
    });
    const denied = await inspectWindowsWorkspaceAcl(WORKSPACE, { platform: 'win32', exec: deniedMock.exec });
    check('Windows mock：拒绝 WRITE_DAC → warn/denied_write_dac', denied.status === 'warn' && denied.reason === 'denied_write_dac' && /拒绝|deny/i.test(denied.detail) && typeof denied.fix === 'string', JSON.stringify(denied));

    const failMock = mockExec({ failIcacls: true });
    const icaclsFailed = await inspectWindowsWorkspaceAcl(WORKSPACE, { platform: 'win32', exec: failMock.exec });
    check('Windows mock：icacls 执行失败 → warn/unknown', icaclsFailed.status === 'warn' && icaclsFailed.reason === 'unknown' && /icacls failed/.test(icaclsFailed.detail), JSON.stringify(icaclsFailed));

    // async exec 测试桩（返回 { stdout }）也支持。
    const asyncExec = async (file, args) => {
      if (file === 'whoami') return { stdout: args.includes('/groups') ? GROUPS_MEDIUM_ZH : USER_CSV };
      if (file === 'icacls') return { stdout: `${args[0]}\n    computer\\administrator:(F)\n` };
      throw new Error('unexpected');
    };
    const asyncResult = await inspectWindowsWorkspaceAcl(WORKSPACE, { platform: 'win32', exec: asyncExec });
    check('支持注入返回 Promise 的 exec（异步桩）', asyncResult.status === 'ok' && asyncResult.reason === 'explicit_user_ace', JSON.stringify(asyncResult));
  }

  console.log('\n[8] runDoctor(cwd) 接入');
  {
    const hub = { conversations: new Map(), hosts: new Map(), runtime: { mode: 'cli' } };
    const base = await runDoctor(hub);
    check('不传 cwd 时体检项完全不含 workspace_acl', !base.structured.checks.some((c) => c.id === 'workspace_acl'));
    const withLinux = await runDoctor(hub, { cwd: WORKSPACE, platform: 'linux' });
    const linuxCheck = withLinux.structured.checks.find((c) => c.id === 'workspace_acl');
    check('传 cwd（非 Windows）追加 workspace_acl=ok 并说明非 Windows', linuxCheck?.status === 'ok' && /非 Windows/.test(linuxCheck.detail), JSON.stringify(linuxCheck));
    const warnMock = mockExec({ aclLines: ['BUILTIN\\Administrators:(I)(OI)(CI)(F)'] });
    const withWin = await runDoctor(hub, { cwd: WORKSPACE, platform: 'win32', exec: warnMock.exec });
    const winCheck = withWin.structured.checks.find((c) => c.id === 'workspace_acl');
    check('传 cwd（Windows mock 缺 WRITE_DAC）追加 workspace_acl=warn 与修复命令', winCheck?.status === 'warn' && /icacls/.test(winCheck.fix) && /\/grant/.test(winCheck.fix), JSON.stringify(winCheck));
    check('workspace_acl 出现在 text 汇总里', /workspace_acl:/.test(withWin.text));
    const missingDoc = await runDoctor(hub, { cwd: join(ROOT, 'missing-cwd') });
    const missingCheck = missingDoc.structured.checks.find((c) => c.id === 'workspace_acl');
    check('传不存在的 cwd 时 workspace_acl=fail', missingCheck?.status === 'fail', JSON.stringify(missingCheck));
    // dsh_doctor handler 透传 cwd。
    const handlers = createHandlers({ ...hub, get: async () => { throw new Error('unused'); } });
    const viaHandler = await handlers.dsh_doctor({ cwd: WORKSPACE });
    check('dsh_doctor handler 接受 cwd 并追加 workspace_acl', viaHandler.structured.checks.some((c) => c.id === 'workspace_acl'), JSON.stringify(viaHandler.structured.checks.map((c) => c.id)));
  }

  console.log('\n[9] 回合内的 ACL 错误拦截与渲染');
  {
    /** @type {any[]} */
    const sentinelResults = [];
    const makeHub = () => ({
      log: { info() {}, debug() {}, dshStderr() {} },
      shuttingDown: false,
      approvalTimeoutMs: 300_000,
      save() {},
      reserveRun() {},
      writeRunSentinel(id, run) {
        sentinelResults.push(run.result);
        return join(ROOT, 'runs', id, `${run.run_id}.json`);
      },
      runSentinelPath(id, runId) {
        return join(ROOT, 'runs', id, `${runId}.json`);
      },
    });
    const hub = makeHub();
    const conv = new Conversation({
      id: 'win-acl-turn-1',
      cwd: WORKSPACE,
      permission: 'workspace-write',
      onApproval: 'auto-deny',
      review: 'advisory',
    }, hub);
    const proc = {
      alive: true,
      request(method) {
        if (method !== 'session/prompt') return Promise.resolve({});
        conv.onUpdate({
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-acl-1',
            title: 'pwsh',
            status: 'failed',
            error: 'SetNamedSecurityInfoW failed: os error 5 (Access is denied)',
          },
        });
        return Promise.resolve({ stopReason: 'end_turn' });
      },
      notify() {},
    };
    conv.proc = proc;
    conv.ensureAlive = async () => proc;
    const result = await conv.prompt('修改工作区文件', { wait: true });
    const sentinelResult = sentinelResults.at(-1);
    check('命中 SetNamedSecurityInfoW error 5：result.sandbox_acl_hint 存在且含修复命令',
      typeof result.sandbox_acl_hint === 'string' && result.sandbox_acl_hint.includes('/save') && result.sandbox_acl_hint.includes('/grant') && result.sandbox_acl_hint.includes(':(OI)(CI)F'), String(result.sandbox_acl_hint));
    check('哨兵结果同样带 sandbox_acl_hint', typeof sentinelResult?.sandbox_acl_hint === 'string' && sentinelResult.sandbox_acl_hint === result.sandbox_acl_hint);
    check('review checklist 追加沙箱 ACL 修复项（含修复命令与 dsh_doctor(cwd=...)）',
      Array.isArray(result.review?.checklist) && result.review.checklist.some((item) => item.includes(result.sandbox_acl_hint) && item.includes('dsh_doctor(cwd=...)')),
      JSON.stringify(result.review?.checklist));
    const rendered = renderSendResult(result);
    check('renderSendResult 额外渲染醒目的沙箱 ACL 修复提示', /沙箱 ACL 修复提示/.test(rendered) && rendered.includes(result.sandbox_acl_hint), rendered.slice(-500));

    // dsh_get 渲染与 structured 输出。
    const sentinelFile = join(ROOT, 'runs', conv.id, `${result.run_id}.json`);
    const runRecord = conv.getRun(result.run_id);
    const stubConv = {
      id: conv.id,
      snapshot: () => ({
        conversation_id: conv.id,
        title: null,
        title_source: null,
        title_hint: null,
        native_title: null,
        cwd: WORKSPACE,
        busy: false,
        alive: false,
        permission: 'workspace-write',
        on_approval: 'auto-deny',
        turns: 1,
        pending_approvals: [],
        pending_approval_details: [],
        queue_length: 0,
      }),
      getRun: () => runRecord,
      getRunByClientId: () => null,
    };
    const inspectHandlers = createHandlers({
      get: async () => stubConv,
      runSentinelPath: () => sentinelFile,
    }, {});
    const got = await inspectHandlers.dsh_get({ conversation_id: conv.id, run_id: result.run_id });
    check('dsh_get 文本额外渲染沙箱 ACL 修复提示', /沙箱 ACL 修复提示/.test(got.text) && got.text.includes('/grant'), got.text.slice(-500));
    check('dsh_get structured 保留 sandbox_acl_hint', typeof got.structured.run?.result?.sandbox_acl_hint === 'string');

    // rawOutput 对象里的多行错误（extractToolError 的首行预览拿不到）也能命中。
    const rawConv = new Conversation({ id: 'win-acl-turn-raw', cwd: WORKSPACE, permission: 'workspace-write', review: 'advisory' }, hub);
    const rawProc = {
      alive: true,
      request(method) {
        if (method !== 'session/prompt') return Promise.resolve({});
        rawConv.onUpdate({
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-acl-2',
            title: 'pwsh',
            status: 'failed',
            rawOutput: { stderr: 'contract failed\nSetNamedSecurityInfoW returned os error 5' },
          },
        });
        return Promise.resolve({ stopReason: 'end_turn' });
      },
      notify() {},
    };
    rawConv.proc = rawProc;
    rawConv.ensureAlive = async () => rawProc;
    const rawResult = await rawConv.prompt('raw output test', { wait: true });
    check('从 rawOutput 对象提取的错误也能标记 sandboxAclError', typeof rawResult.sandbox_acl_hint === 'string' && rawResult.sandbox_acl_hint.includes('/grant'));

    // 正常回合：绝不新增 sandbox_acl_hint。
    const normalConv = new Conversation({ id: 'win-acl-turn-normal', cwd: WORKSPACE, permission: 'workspace-write', review: 'advisory' }, hub);
    const normalProc = {
      alive: true,
      request(method) {
        if (method !== 'session/prompt') return Promise.resolve({});
        normalConv.onUpdate({
          update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-ok-1', title: 'pwsh', status: 'completed' },
        });
        return Promise.resolve({ stopReason: 'end_turn' });
      },
      notify() {},
    };
    normalConv.proc = normalProc;
    normalConv.ensureAlive = async () => normalProc;
    const normalResult = await normalConv.prompt('normal turn', { wait: true });
    check('正常回合不带 sandbox_acl_hint（哨兵契约不变）', !('sandbox_acl_hint' in normalResult) && !('sandbox_acl_hint' in (sentinelResults.at(-1) ?? {})), JSON.stringify(Object.keys(normalResult)));
    check('正常回合的 review 清单不含沙箱 ACL 修复项', !(normalResult.review?.checklist ?? []).some((item) => /沙箱 ACL|sandbox_acl_hint|dsh_doctor\(cwd=\.\.\.\)/.test(item)));
    const normalRendered = renderSendResult(normalResult);
    check('正常回合渲染不出现沙箱 ACL 提示', !/沙箱 ACL 修复提示|Sandbox ACL fix hint/.test(normalRendered));

    // 中断 / 普通失败回合也不新增。
    const cancelledConv = new Conversation({ id: 'win-acl-turn-cancelled', cwd: WORKSPACE, permission: 'workspace-write', review: 'advisory' }, hub);
    const cancelledProc = {
      alive: true,
      request(method) {
        if (method !== 'session/prompt') return Promise.resolve({});
        return Promise.resolve({ stopReason: 'cancelled' });
      },
      notify() {},
    };
    cancelledConv.proc = cancelledProc;
    cancelledConv.ensureAlive = async () => cancelledProc;
    const cancelledResult = await cancelledConv.prompt('cancelled turn', { wait: true });
    check('被取消的回合不带 sandbox_acl_hint', !('sandbox_acl_hint' in cancelledResult));

    // 失败（ACP 拒绝）里带 ACL 错误 → finalizeTurnBody 依 isSandboxAclError(failure) 挂载。
    const failedConv = new Conversation({ id: 'win-acl-turn-failed', cwd: WORKSPACE, permission: 'workspace-write', review: 'advisory' }, hub);
    const failedProc = {
      alive: true,
      request(method) {
        if (method !== 'session/prompt') return Promise.resolve({});
        return Promise.reject(new Error('SetNamedSecurityInfoW failed: error 5'));
      },
      notify() {},
    };
    failedConv.proc = failedProc;
    failedConv.ensureAlive = async () => failedProc;
    const failedResult = await failedConv.prompt('failed turn', { wait: true });
    check('ACP 失败文本命中 ACL 错误时挂载 sandbox_acl_hint', typeof failedResult.sandbox_acl_hint === 'string' && failedResult.sandbox_acl_hint.includes('/save'));

    // 启动阶段失败（ensureAlive 抛 ACL 错误）→ settleFailedRun 挂载。
    const settleConv = new Conversation({ id: 'win-acl-turn-settle', cwd: WORKSPACE, permission: 'workspace-write', review: 'advisory' }, hub);
    settleConv.ensureAlive = async () => { throw new Error('SetNamedSecurityInfoW failed: Access is denied (os error 5)'); };
    let settleError = null;
    try {
      await settleConv.prompt('settle failed turn', { wait: true });
    } catch (error) {
      settleError = error;
    }
    const settledResult = sentinelResults.at(-1);
    check('settleFailedRun 命中 ACL 错误时挂载 sandbox_acl_hint', typeof settledResult?.sandbox_acl_hint === 'string' && settledResult.sandbox_acl_hint.includes('/grant'), JSON.stringify(settleError?.message));
  }
} catch (error) {
  failCount++;
  console.log(`\n✗ 异常中断: ${error.message}\n${error.stack}`);
} finally {
  try {
    rmSync(ROOT, { recursive: true, force: true });
  } catch {}
}

console.log(`\n===== win-acl: passed ${pass}, failed ${failCount} =====`);
console.log(`\n总结果: ${failCount === 0 ? '通过 ✅' : `${failCount} 项失败 ❌`}`);
process.exit(failCount === 0 ? 0 : 1);
