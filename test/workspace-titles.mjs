/**
 * 工作区与标题的两个真实行为回归。
 *
 * 两个问题都是在 Claude Code 里实跑 dsh-any-agent 时发现的，不是猜出来的：
 *
 *   1. cwd 选成用户家目录本身时，DSH 自己的 ACL 沙箱起不来，因为 Windows 的
 *      %TEMP% 就在家目录里面，而沙箱要求临时目录在工作区之外。报错出现在
 *      第一次起 shell 的时候，看起来像这个服务坏了。现在在建会话时就拦下，
 *      并把原因和两条出路说清楚。
 *
 *   2. dsh_get 里的 title 是「这是一次连通性冒烟测试，请」这种被截断的 prompt
 *      前缀 —— 那是 DSH 自己的标题行为（首条消息截断），不是 title_hint 被覆盖。
 *      但调用方给了 title_hint 却完全看不到，所以现在两者分开返回。
 *
 * 都只加载模块、不拉起 DSH，可以进 CI。
 */

import './live-sandbox.mjs'; // 必须是第一条 import：live 事件别写进真实 ~/.dsh
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse, sep } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ★ 隔离 DSH_HOME：标题快照会读投影缓存，绝不能碰用户真实 ~/.dsh。
// 必须在加载 src/ 之前设置（config.mjs 在 import 时读取环境变量），所以这里用动态 import。
const DSH_HOME_SANDBOX = mkdtempSync(join(tmpdir(), 'dsh-any-agent-dsh-home-'));
process.env.DSH_HOME = DSH_HOME_SANDBOX;
process.on('exit', () => {
  try { rmSync(DSH_HOME_SANDBOX, { recursive: true, force: true }); } catch {}
});

const { Conversation, Hub, homeWorkspaceProblem, fsCaseInsensitive } = await import('../src/hub.mjs');
const { DSH_PROJCACHE_REL, DSH_PROJCACHE_ROWS } = await import('../src/dsh-contract.mjs');

const HERE = dirname(fileURLToPath(import.meta.url));
void HERE;

let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) { console.log('  \u2713 ' + name); passed++; }
  else { console.log('  \u2717 ' + name + (detail ? '  ' + detail : '')); failed++; }
};

const home = homedir();
const temp = tmpdir();

// ── 1. 家目录当选工作区 ─────────────────────────────────────────────

console.log('\n[1] cwd = 家目录：建会话前就拦住，并说清楚原因');

check('workspace-write 下拒绝', Boolean(homeWorkspaceProblem(home, 'workspace-write')));
check('danger-full-access 下拒绝', Boolean(homeWorkspaceProblem(home, 'danger-full-access')));
check('read-only 下放行（不写盘，不需要 ACL 沙箱）',
  homeWorkspaceProblem(home, 'read-only') === null);
check('普通项目目录放行',
  homeWorkspaceProblem(join(home, 'some-project'), 'workspace-write') === null);
// 大小写是否等价取决于**文件系统**，不能按平台猜：
//   - Windows 一定不区分；
//   - Linux 一般区分；
//   - macOS 普通卷不区分，但 GitHub 的 macos-latest runner 是**区分**的。
// 所以用一个临时文件探针判断，只在真正不区分时才断言。
{
  const caseInsensitiveFs = fsCaseInsensitive();
  // 下面那条断言只在不区分大小写的文件系统上才有，报告里要记下是哪一种。
  console.log('[report] fs-case=' + (caseInsensitiveFs ? 'insensitive' : 'sensitive'));
  if (caseInsensitiveFs) {
    check('不区分大小写的平台上，改大小写也认得出',
      Boolean(homeWorkspaceProblem(home.toUpperCase(), 'workspace-write')));
  } else {
    console.log('  ---  ' + process.platform + ' 区分大小写，改大小写后并不是家目录，相关断言跳过');
  }
}
check('带尾部分隔符也认得出', Boolean(homeWorkspaceProblem(home + sep, 'workspace-write')));

// 文件系统根目录 = 整个磁盘；workspace-write 的沙箱根会跟着 cwd 走。
{
  const fsRoot = parse(home).root;
  check('workspace-write 下拒绝文件系统根目录',
    Boolean(homeWorkspaceProblem(fsRoot, 'workspace-write')));
  check('read-only 下根目录放行（不写盘，不需要 ACL 沙箱）',
    homeWorkspaceProblem(fsRoot, 'read-only') === null);
  check('根目录文案说明了沙箱后果',
    /整个磁盘|沙箱根/.test(homeWorkspaceProblem(fsRoot, 'workspace-write') || ''));
  // ★ 跨盘 junction：C: 上指向 `D:\` 的目录，按传入路径的盘符比较会放行（审计 A04）。
  //   Windows 有第二个盘时指向它；否则（或非 Windows）指向本盘根目录 —— 检查数在各环境一致。
  const otherRoot = process.platform === 'win32'
    ? 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`).find((r) => r.toLowerCase() !== fsRoot.toLowerCase() && existsSync(r))
    : null;
  const target = otherRoot ?? fsRoot;
  const jdir = mkdtempSync(join(temp, 'dsh-any-agent-junction-'));
  const link = join(jdir, 'to-root');
  try {
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    check(`★ 指向 ${target} 的链接（junction/symlink）同样拒绝`, Boolean(homeWorkspaceProblem(link, 'workspace-write')));
  } finally {
    try { unlinkSync(link); } catch {}
    rmSync(jdir, { recursive: true, force: true });
  }
}

{
  const msg = homeWorkspaceProblem(home, 'workspace-write') || '';
  check('文案点名了 DSH 真正会报的那句',
    msg.includes('temp root must be outside the workspace'), msg);
  check('文案给出了两条出路',
    msg.includes('read-only') && msg.includes('danger-full-access'), msg);
  check('文案没有把家目录路径写错', msg.includes(home), msg);
  const tempInHome = temp.toLowerCase().startsWith(home.toLowerCase());
  // 这条断言只在 temp 落在家目录内时才有（Windows 默认如此，Linux/macOS 默认不是），报告里要记下。
  console.log('[report] temp-in-home=' + (tempInHome ? 1 : 0));
  if (tempInHome) {
    check('文案指出 temp 就在工作区里（本机确实如此）', msg.includes(temp), msg);
  } else {
    console.log('  ---  本机 temp 不在家目录内，相关断言跳过');
  }
}

// ── 2. title_hint 不被 DSH 自动标题吞掉 ─────────────────────────────

console.log('\n[2] title_hint 与 DSH 自动标题分成两个字段返回');

check('Hub 与 Conversation 都可以导入',
  typeof Hub === 'function' && typeof Conversation === 'function');

// 用一个最小替身走 snapshot 的标题决策，避免拉起 DSH。
// snapshot 属于 Conversation，不属于 Hub —— 这里曾经写错，被断言抓到了。
const snapshotOf = (id, titleHint) => {
  const conv = Object.create(Conversation.prototype);
  conv.id = id;
  conv.titleHint = titleHint;
  // snapshot 会读几个宿主字段，补齐它们但**不拉起 DSH**。
  conv.turnCount = 0;
  conv.createdAt = Date.now();
  conv.lastUsedAt = Date.now();
  conv.cfg = {};
  conv.workspace = null;
  conv.pendingApprovals = new Map();
  return conv.snapshot();
};

// snapshot() 依赖磁盘投影缓存；这里直接验证字段约定：两个字段都存在且互不覆盖。
{
  let snap = null;
  try {
    snap = snapshotOf('nonexistent-session-for-test', '可读标签');
  } catch (e) {
    console.log('         snapshot threw: ' + e.message);
    snap = null;
  }
  check('snapshot 可以被调用（会话不存在也不抛）', snap !== null);
  if (snap) {
    check('title 字段存在', 'title' in snap);
    check('title_hint 字段单独存在并保留原值',
      snap.title_hint === '可读标签', JSON.stringify(snap.title_hint));
    check('会话不存在时 title 退回 title_hint',
      snap.title === '可读标签', JSON.stringify(snap.title));
    check('会话不存在时 title_source = title_hint',
      snap.title_source === 'title_hint', JSON.stringify(snap.title_source));
    check('没有原生标题时 native_title = null',
      snap.native_title === null, JSON.stringify(snap.native_title));
  }
}

// 两者同时存在：title 优先 title_hint，原生标题仍完整保留在 native_title。
{
  const id = '11111111-1111-1111-1111-111111111111';
  const cacheDir = join(DSH_HOME_SANDBOX, ...DSH_PROJCACHE_REL);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(
    join(cacheDir, `${id}.json`),
    JSON.stringify({ record: { rows: { [DSH_PROJCACHE_ROWS.title]: { val: 'DSH 原生标题' } } } }),
  );

  const both = snapshotOf(id, '可读标签');
  check('两者都存在时 title 优先 title_hint',
    both.title === '可读标签', JSON.stringify(both.title));
  check('两者都存在时 title_source = title_hint',
    both.title_source === 'title_hint', JSON.stringify(both.title_source));
  check('两者都存在时 title_hint 原样返回',
    both.title_hint === '可读标签', JSON.stringify(both.title_hint));
  check('★ 两者都存在时 native_title 仍保留 DSH 原生标题',
    both.native_title === 'DSH 原生标题', JSON.stringify(both.native_title));

  const nativeOnly = snapshotOf(id, null);
  check('title_hint 为 null 时 title 退回 native_title',
    nativeOnly.title === 'DSH 原生标题', JSON.stringify(nativeOnly.title));
  check('title_hint 为 null 时 title_source = native',
    nativeOnly.title_source === 'native', JSON.stringify(nativeOnly.title_source));
  check('title_hint 为 null 时 title_hint 字段仍为 null',
    nativeOnly.title_hint === null, JSON.stringify(nativeOnly.title_hint));
  check('title_hint 为 null 时 native_title 保留',
    nativeOnly.native_title === 'DSH 原生标题', JSON.stringify(nativeOnly.native_title));
}

console.log('\n===== workspace & titles: passed ' + passed + ', failed ' + failed + ' =====');
process.exit(failed ? 1 : 0);
