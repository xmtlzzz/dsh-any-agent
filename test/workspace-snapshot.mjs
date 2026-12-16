/**
 * 工作区快照（workspace_changed）与异步 gitStatus 的离线回归。
 *
 * 守住两条已确认的坑：
 *   1) 只比较前 40 条 `git status` 状态行会漏报：
 *        a. 回合前文件已是 ` M foo.js`，回合内再改内容 → 状态行完全相同；
 *        b. 脏文件超过 40 个，改动发生在第 41 条之后 → entries 看不到。
 *      快照的 fingerprint 必须覆盖**全量**条目与逐路径 size/mtime
 *      （未跟踪目录 `?? dir/` 递归展开）。
 *   2) gitStatus 曾经是 spawnSync：一个 MCP 服务进程承载多个会话，最长 8s
 *      会卡住所有 ACP 消息/审批。现在是异步的，git 在跑时定时器必须照常触发。
 *
 * 临时目录一律 os.tmpdir() + mkdtemp，收尾经 sandbox-home 的守卫删除。
 */

import assert from 'node:assert/strict';
import { hostPath, windowsSystemExecutable } from '../src/host-executable.mjs';
import { parseTasklist } from '../src/procstat.mjs';
import { copyFileSync, existsSync, linkSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertSafeSandbox, removeSandbox } from './sandbox-home.mjs';

const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-workspace-snapshot-'));
assertSafeSandbox(root);
// 只在本临时树里发现仓库；同时保证 not-a-repo 不会被上层仓库“认领”。
process.env.GIT_CEILING_DIRECTORIES = root;
process.env.DSH_HOME = join(root, 'home');
delete process.env.DSH_MCP_STATE;
delete process.env.DSH_MCP_RUNS_DIR;
delete process.env.DSH_MCP_LOCKS_DIR;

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

const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
// ★ 给足时间：CI 的 windows-latest 上 `git add -A` 1200 个文件曾被 30s 超时中途杀掉
//   （PR #11，node 24 那一格的第二遍全量运行），而报错里只剩 stderr 的 CRLF 警告，看不出是超时。
const GIT_TIMEOUT_MS = 180_000;
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, timeout: GIT_TIMEOUT_MS });
  if (r.status !== 0) {
    // 超时被杀时 status 是 null、stderr 只是半截输出 —— 必须把“超时/信号”说出来，否则误导排查。
    const why =
      r.error?.code === 'ETIMEDOUT' || r.signal
        ? `超时或被信号终止（timeout=${GIT_TIMEOUT_MS}ms, signal=${r.signal ?? 'none'}）`
        : `退出码 ${r.status}`;
    const stderr = String(r.stderr ?? '').trim().split(/\r?\n/).slice(-5).join('\n');
    throw new Error(`git ${args.join(' ')} 失败（${why}）: ${stderr || r.error?.message || ''}`);
  }
  return String(r.stdout ?? '');
}

function makeRepo(name) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'workspace snapshot test');
  // 本测试只关心状态行与指纹，不关心换行符。Windows runner 默认 core.autocrlf=true，
  // 会对每个文件做 LF→CRLF 换算并逐个打印警告：1200 个文件时又慢又刷屏，正是上面超时的诱因。
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'core.safecrlf', 'false');
  return dir;
}

function commitAll(dir) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
}

const { gitStatus, sameWorkspaceSnapshot } = await import('../src/hub.mjs');
const { diffWorkspaceSnapshots } = await import('../src/git-snapshot.mjs');
const { createWorktree } = await import('../src/worktree.mjs');

try {
  const { env, dirs } = hostPath({
    PATH: '.;C:\\Windows', Path: '.;relative', PaTh: '..', nodefaultcurrentdirectoryinexepath: '0',
  }, 'win32');
  assert.deepEqual(dirs, ['C:\\Windows']);
  assert.deepEqual(env, { PATH: 'C:\\Windows', NoDefaultCurrentDirectoryInExePath: '1' });
  const systemRoot = process.env.SystemRoot;
  const windir = process.env.windir;
  try {
    process.env.SystemRoot = '';
    process.env.windir = 'D:\\OS';
    assert.equal(windowsSystemExecutable('reg.exe'), 'D:\\OS\\System32\\reg.exe');
    process.env.windir = '';
    assert.equal(windowsSystemExecutable('reg.exe'), 'C:\\Windows\\System32\\reg.exe');
  } finally {
    if (systemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = systemRoot;
    if (windir === undefined) delete process.env.windir;
    else process.env.windir = windir;
  }
  const csv = (pid, memory) => ['process', pid, 'Console', '1', memory].map((col) => '"' + col + '"').join(',');
  for (const memory of ['12,345 K', '12.345 K', '12\u00a0345 Ko', '12\u202f345 KB']) {
    const rows = [42, 0, -1, 1.5, 2147483648].map((pid) => csv(pid, memory));
    assert.deepEqual([...parseTasklist(rows.join('\n'))], [[42, 12345 / 1024]]);
  }
  check('Host environment and localized process-memory samples', true);

  console.log('\n[1] 同一状态行但内容变了（回合前已经是 M foo.js）');
  {
    const repo = makeRepo('same-line');
    writeFileSync(join(repo, 'foo.js'), 'export const v = 1;\n');
    commitAll(repo);
    writeFileSync(join(repo, 'foo.js'), 'export const v = 2;\n'); // 回合前已脏
    const before = await gitStatus(repo);
    check('非 git 变更能取到快照', before !== null && before.changed_files === 1, JSON.stringify(before));
    check('条目就是 " M foo.js"', before?.entries?.[0] === ' M foo.js', JSON.stringify(before?.entries));

    writeFileSync(join(repo, 'foo.js'), 'export const v = 3;\n'); // 回合内再改
    const after = await gitStatus(repo);
    check('状态行仍然完全相同', JSON.stringify(before?.entries) === JSON.stringify(after?.entries), JSON.stringify(after?.entries));
    check('★ fingerprint 不同（内容变了）', before?.fingerprint !== after?.fingerprint, `${before?.fingerprint} vs ${after?.fingerprint}`);
    check('★ 判定为 workspace_changed', sameWorkspaceSnapshot(before, after) === false);

    const same = await gitStatus(repo);
    check('★ 什么都不改 → 判定为未变化', sameWorkspaceSnapshot(after, same) === true);
  }

  console.log('\n[1b] diffWorkspaceSnapshots：按路径识别本轮增量');
  {
    const repo = makeRepo('turn-delta');
    writeFileSync(join(repo, 'tracked.txt'), 'v1\n');
    writeFileSync(join(repo, 'dirty.txt'), 'base\n');
    commitAll(repo);
    const clean = await gitStatus(repo);

    writeFileSync(join(repo, 'tracked.txt'), 'v2 changed\n');
    const modified = await gitStatus(repo);
    const d1 = diffWorkspaceSnapshots(clean, modified);
    check('clean → modified 报出这一条', d1?.changed_files === 1 && d1.entries.length === 1 && d1.entries[0] === ' M tracked.txt', JSON.stringify(d1));
    check(
      '快照仍可 JSON 序列化，_pathDigests 不可枚举',
      !JSON.stringify(modified).includes('_pathDigests') && Object.getOwnPropertyDescriptor(modified, '_pathDigests')?.enumerable === false,
    );

    // 回合前 dirty.txt 已经脏；本轮没碰它，只新增一个未跟踪文件。
    writeFileSync(join(repo, 'dirty.txt'), 'dirty before turn\n');
    const beforeTurn = await gitStatus(repo);
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    const afterNew = await gitStatus(repo);
    const d2 = diffWorkspaceSnapshots(beforeTurn, afterNew);
    check('已有脏文件未动 + 新增文件 → 只报新文件', d2?.changed_files === 1 && d2.entries[0] === '?? new.txt', JSON.stringify(d2));

    // 同一个已脏文件在回合内再次修改：状态行不变，size/mtime 变。
    writeFileSync(join(repo, 'tracked.txt'), 'v3 changed in place, longer content\n');
    const afterModify = await gitStatus(repo);
    const d3 = diffWorkspaceSnapshots(afterNew, afterModify);
    check('同一状态行但内容变了 → 仍报出该文件', d3?.changed_files === 1 && d3.entries[0] === ' M tracked.txt', JSON.stringify(d3));

    // 未跟踪的杂项文件。
    writeFileSync(join(repo, 'stray.tmp'), 'stray\n');
    const afterStray = await gitStatus(repo);
    const d4 = diffWorkspaceSnapshots(afterModify, afterStray);
    check('未跟踪杂项文件 → ?? stray.tmp', d4?.changed_files === 1 && d4.entries[0] === '?? stray.tmp', JSON.stringify(d4));

    // 文件被清理/删除。
    rmSync(join(repo, 'stray.tmp'));
    const afterClean = await gitStatus(repo);
    const d5 = diffWorkspaceSnapshots(afterStray, afterClean);
    check('消失的未跟踪文件 → cleaned <path>', d5?.changed_files === 1 && d5.entries[0] === 'cleaned stray.tmp', JSON.stringify(d5));

    check(
      '同一快照 → 0 条',
      JSON.stringify(diffWorkspaceSnapshots(afterClean, afterClean)) === JSON.stringify({ changed_files: 0, entries: [] }),
    );
    check('没有 after → null', diffWorkspaceSnapshots(clean, null) === null);
    const noBefore = diffWorkspaceSnapshots(null, afterClean);
    check(
      '没有 before → 汇总 after 的条目',
      noBefore?.changed_files === afterClean.changed_files && noBefore.entries.length === Math.min(40, afterClean.entries.length),
      JSON.stringify(noBefore),
    );

    // 手写快照（无 _pathDigests）退化为 entries 集合比较。
    const handwritten = diffWorkspaceSnapshots(
      { changed_files: 1, entries: [' M a.js'] },
      { changed_files: 2, entries: [' M a.js', '?? b.js'] },
    );
    check('手写快照按 entries 集合比较', handwritten?.changed_files === 1 && handwritten.entries[0] === '?? b.js', JSON.stringify(handwritten));
  }

  console.log('\n[2] 脏文件 > 40，改动落在第 41 条之后');
  const repoBig = makeRepo('many-dirty');
  const TOTAL = 1200;
  for (let i = 0; i < TOTAL; i++) {
    writeFileSync(join(repoBig, `f${String(i).padStart(4, '0')}.txt`), `committed ${i}\n`);
  }
  commitAll(repoBig);
  for (let i = 0; i < TOTAL; i++) {
    writeFileSync(join(repoBig, `f${String(i).padStart(4, '0')}.txt`), `dirty ${i}\n`);
  }
  {
    const before = await gitStatus(repoBig);
    check('changed_files 统计全量条目', before?.changed_files === TOTAL, String(before?.changed_files));
    check('entries 仍只展示 40 条', before?.entries?.length === 40, String(before?.entries?.length));

    // f1150 排在第 1151 条，远在展示截断之外。
    writeFileSync(join(repoBig, 'f1150.txt'), 'dirty 1150 changed again\n');
    const after = await gitStatus(repoBig);
    check('★ entries 完全相同（旧比较方式会漏报）', JSON.stringify(before?.entries) === JSON.stringify(after?.entries));
    check('★ fingerprint 覆盖全量，判定为变化', sameWorkspaceSnapshot(before, after) === false);

    const unchanged = await gitStatus(repoBig);
    check('★ 再快照一次（无改动）判定为未变化', sameWorkspaceSnapshot(after, unchanged) === true);
  }

  console.log('\n[3] 未跟踪目录 `?? dir/` 内部内容变化');
  {
    const repo = makeRepo('untracked-dir');
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    commitAll(repo);
    mkdirSync(join(repo, 'scratch'));
    writeFileSync(join(repo, 'scratch', 'a.txt'), 'one\n');
    const before = await gitStatus(repo);
    check('目录型未跟踪条目保留尾斜杠', before?.entries?.[0] === '?? scratch/', JSON.stringify(before?.entries));
    writeFileSync(join(repo, 'scratch', 'a.txt'), 'two with a different size\n');
    const after = await gitStatus(repo);
    check('★ 目录 mtime 未变也能识别内部文件变化', sameWorkspaceSnapshot(before, after) === false);
  }

  console.log('\n[3b] ★ 干净的仓库是“0 个改动”的快照，不是 null');
  {
    const repo = makeRepo('clean-after-delete');
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    commitAll(repo);
    const clean0 = await gitStatus(repo);
    check('★ 干净仓库 → changed_files=0（不再是 null）', clean0 !== null && clean0.changed_files === 0 && clean0.entries.length === 0, JSON.stringify(clean0));
    mkdirSync(join(repo, '.smoke'));
    writeFileSync(join(repo, '.smoke', 'x.txt'), 'x\n');
    const dirty = await gitStatus(repo);
    rmSync(join(repo, '.smoke'), { recursive: true, force: true });
    const clean1 = await gitStatus(repo);
    check('★ 删掉唯一的改动：有变化，且 after 是 0 个改动（不是 null）', sameWorkspaceSnapshot(dirty, clean1) === false && clean1?.changed_files === 0, JSON.stringify(clean1));
    check('干净 → 干净：没有变化', sameWorkspaceSnapshot(clean0, clean1) === true);
  }

  console.log('\n[3c] ★ 回合内改完就提交：前后都干净，但 HEAD 变了（审计 A05）');
  {
    const repo = makeRepo('commit-in-turn');
    writeFileSync(join(repo, 'f.txt'), '1\n');
    commitAll(repo);
    const before = await gitStatus(repo);
    writeFileSync(join(repo, 'f.txt'), '2\n');
    git(repo, 'commit', '-qam', 'turn');
    const after = await gitStatus(repo);
    check('前后都是 0 个改动', before?.changed_files === 0 && after?.changed_files === 0);
    check('★ 判定为 workspace_changed', sameWorkspaceSnapshot(before, after) === false);
    const again = await gitStatus(repo);
    check('不再提交 → 未变化', sameWorkspaceSnapshot(after, again) === true);
  }

  console.log('\n[3d] ★ 仓库配置的 clean filter 不会被快照执行（审计 A01）');
  {
    const repo = makeRepo('evil-filter');
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=pwn\n*.md filter=a.b\n');
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    writeFileSync(join(repo, 'b.md'), 'one\n');
    commitAll(repo);
    const marker = join(root, 'FILTER-RAN').replace(/\\/g, '/');
    const cmd = `node -e "require('fs').writeFileSync('${marker}','x');process.stdin.pipe(process.stdout)"`;
    git(repo, 'config', 'filter.pwn.clean', cmd);
    git(repo, 'config', 'filter.pwn.process', cmd);
    git(repo, 'config', 'filter.pwn.required', 'true');
    git(repo, 'config', 'filter.a.b.clean', cmd); // 驱动名带点
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    writeFileSync(join(repo, 'b.md'), 'two\n');
    const snap = await gitStatus(repo);
    check('快照仍然拿得到（required=true 也不报错）', snap?.changed_files === 2, JSON.stringify(snap));
    check('★ filter 命令没有执行', !existsSync(join(root, 'FILTER-RAN')));

    const repoEq = makeRepo('evil-filter-eq');
    writeFileSync(join(repoEq, '.gitattributes'), '*.txt filter=x=y\n');
    writeFileSync(join(repoEq, 'a.txt'), 'one\n');
    commitAll(repoEq);
    git(repoEq, 'config', 'filter.x=y.clean', cmd);
    writeFileSync(join(repoEq, 'a.txt'), 'two\n');
    const snapEq = await gitStatus(repoEq);
    check('★ 驱动名含 = 时拒绝快照（返回 null），且命令没有执行', snapEq === null && !existsSync(join(root, 'FILTER-RAN')), JSON.stringify(snapEq));
  }

  console.log('\n[4] 非 git 目录与总开关');
  {
    const plain = join(root, 'not-a-repo');
    mkdirSync(plain, { recursive: true });
    const snap = await gitStatus(plain);
    check('非 git 目录返回 null', snap === null, JSON.stringify(snap));

    const saved = process.env.DSH_MCP_GIT_STATUS;
    process.env.DSH_MCP_GIT_STATUS = '0';
    const off = await gitStatus(repoBig);
    if (saved === undefined) delete process.env.DSH_MCP_GIT_STATUS;
    else process.env.DSH_MCP_GIT_STATUS = saved;
    check('DSH_MCP_GIT_STATUS=0 完全关闭', off === null, JSON.stringify(off));
  }

  console.log('\n[5] gitStatus 异步，不阻塞事件循环');
  {
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    const startedAt = Date.now();
    const pending = gitStatus(repoBig);
    check('gitStatus 返回 Promise（可 await）', typeof pending?.then === 'function', typeof pending);
    const snap = await pending;
    const elapsed = Date.now() - startedAt;
    clearInterval(timer);
    check('异步实现仍返回完整快照', snap?.changed_files === TOTAL && typeof snap?.fingerprint === 'string');
    // 如果 git 真的跑了一会，事件循环必须在这期间继续转；git 太快 (<25ms) 时不强求。
    check(
      '★ gitStatus 运行期间定时器照常触发',
      elapsed < 25 || ticks > 0,
      `elapsed=${elapsed}ms ticks=${ticks}`,
    );
    console.log(`    gitStatus 耗时 ${elapsed}ms，期间定时器触发 ${ticks} 次`);
  }

  console.log('\n[6] 宿主 Git 不从工作区查找可执行文件');
  {
    const repo = makeRepo('untrusted-git');
    writeFileSync(join(repo, 'file.txt'), 'committed\n');
    commitAll(repo);
    const path = process.env.PATH;
    const cwdSearch = process.env.NoDefaultCurrentDirectoryInExePath;
    try {
      if (process.platform === 'win32') {
        copyFileSync(process.execPath, join(repo, 'git.exe'));
        delete process.env.NoDefaultCurrentDirectoryInExePath;
      } else {
        writeFileSync(join(repo, 'git'), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
      }
      process.env.PATH = `.${delimiter}${path ?? ''}`;
      const bare = spawnSync('git', ['--version'], { cwd: repo, encoding: 'utf8' });
      check('对照：仅传 git 会命中工作区的同名程序', !/^git version /.test(bare.stdout ?? ''));
      const snap = await gitStatus(repo);
      check('快照用真正的 Git 并看见同名文件', snap?.changed_files === 1, JSON.stringify(snap));
      let worktree;
      try {
        worktree = await createWorktree(repo, { root: join(root, 'isolated-worktrees') });
      } catch (e) {
        check('worktree 用真正的 Git', false, e.message);
      }
      if (worktree) check('worktree 用真正的 Git', existsSync(join(worktree.path, 'file.txt')));
    } finally {
      if (path === undefined) delete process.env.PATH;
      else process.env.PATH = path;
      if (cwdSearch !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = cwdSearch;
    }
  }

  console.log('\n[7] 宿主进程检测不从当前目录查找系统程序');
  {
    const fixture = join(root, 'untrusted-git');
    const savedCwd = process.cwd();
    const savedPath = process.env.PATH;
    const cwdSearch = process.env.NoDefaultCurrentDirectoryInExePath;
    const { processStartTime } = await import('../src/locks.mjs');
    const { refreshRssMap } = await import('../src/procstat.mjs');
    try {
      if (process.platform === 'win32') {
        for (const name of ['powershell.exe', 'tasklist.exe']) linkSync(join(fixture, 'git.exe'), join(fixture, name));
        delete process.env.NoDefaultCurrentDirectoryInExePath;
      } else {
        writeFileSync(join(fixture, 'ps'), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
      }
      process.chdir(fixture);
      process.env.PATH = `.${delimiter}${savedPath ?? ''}`;
      const start = processStartTime(process.pid);
      check('启动时间查询使用系统程序', Number.isFinite(start) && start > Date.now() - 10 * 60_000, String(start));
      const rss = (await refreshRssMap({ force: true })).get(process.pid);
      check('RSS 查询使用系统程序', Number.isFinite(rss) && rss > 0, String(rss));
    } finally {
      process.chdir(savedCwd);
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      if (cwdSearch !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = cwdSearch;
    }
  }
} catch (e) {
  failed++;
  console.log(`\n✗ 异常中断: ${e.message}\n${e.stack}`);
} finally {
  try {
    removeSandbox(root);
  } catch {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
  }
}

console.log(`\n===== workspace snapshot 测试：通过 ${passed}，失败 ${failed} =====`);
process.exit(failed ? 1 : 0);
