/**
 * 工作区注册表 / 测试会话清理的安全边界（纯文件系统，不花 token）。
 *
 * 这些用例守的是"不可恢复的数据丢失"：
 *   [1] isTempPath 必须按路径分段，不能把 tmpdir()+'Suffix'、/tmpfoo 当临时目录
 *   [2] workspace.json 坏掉时 fail-closed：不覆盖、不返回空结构继续写
 *   [3] 自动清理只删本仓库测试造的目录，绝不碰用户在 %TEMP% 里的真实项目
 *   [4] 会话目录不可读时 backfill 不清空注册表
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withBuiltinMock } from './mock-builtin.mjs';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-workspace-safety-'));
const home = join(root, 'home');
process.env.DSH_HOME = home;
process.env.DSH_MCP_REGISTER_WORKSPACE = 'all';

process.env.DSH_MCP_FORGOTTEN_DIR = '   ';
const { normPath, FORGOTTEN_DIR } = await import('../src/workspace/paths.mjs');
const { readHeader, listSessionEntries } = await import('../src/workspace/sessions.mjs');
const ws = await import('../src/workspace.mjs');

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

const workspaceFile = join(home, 'storages', 'workspace.json');
const sessionsRoot = join(home, 'sessions');

function writeWorkspace(obj) {
  mkdirSync(dirname(workspaceFile), { recursive: true });
  writeFileSync(workspaceFile, JSON.stringify(obj, null, 2), 'utf8');
}

function seedSession(id, cwd, bucket = 'bk') {
  const dir = join(sessionsRoot, bucket, id);
  mkdirSync(dir, { recursive: true });
  const header = JSON.stringify({ type: 'session', id, cwd, createdAt: Date.now() }) + '\n';
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(header, 'utf8')));
  return dir;
}

try {
  const cli = (...args) => spawnSync(process.execPath, ['bin/dsh-any-agent-workspaces.mjs', ...args], {
    encoding: 'utf8', env: { ...process.env, DSH_MCP_STATE: join(root, 'bad-state.json') },
  });
  for (const modifier of ['--include-temp', '--ids=x']) {
    const result = cli(modifier);
    check('modifier requires its action: ' + modifier, result.status === 2 && result.stderr.includes(modifier));
  }
  writeFileSync(join(root, 'bad-state.json'), '{');
  const purge = cli('--purge-test-sessions', '--ids=missing', '--dry-run');
  check('project cleanup errors reach stderr and set the purge exit code', purge.status === 1 && purge.stderr.includes('bad-state.json'));

  console.log('\n[1] isTempPath 的路径分段');
  const sibling = join(dirname(tmpdir()), basename(tmpdir()) + 'Suffix', 'proj');
  check('真正的临时目录内为 true', ws.isTempPath(join(tmpdir(), 'dsh-any-agent-x')));
  check('★ 同前缀兄弟目录为 false', ws.isTempPath(sibling) === false, sibling);
  check('★ tmpdir()/../TempSuffix 为 false', ws.isTempPath(join(tmpdir(), '..', 'TempSuffix')) === false);
  check('普通项目目录为 false', ws.isTempPath(join(homedir(), 'dsh-any-agent-not-temp-proj')) === false);
  check('测试临时目录识别为 true', ws.isTestTempPath(join(tmpdir(), 'dsh-any-agent-foo', 'ws')));
  check('★ 用户自己的临时项目不算测试目录', ws.isTestTempPath(join(tmpdir(), 'real-project', 'ws')) === false);

  console.log('\n[2] workspace.json 坏掉时 fail-closed');
  const broken = '{ this is not json';
  mkdirSync(dirname(workspaceFile), { recursive: true });
  writeFileSync(workspaceFile, broken, 'utf8');
  const reg = ws.registerWorkspace(join(root, 'project'), 'session-1');
  check('registerWorkspace 返回失败', reg.registered === false, JSON.stringify(reg));
  check('错误信息说明无法解析', /无法解析/.test(String(reg.error)), String(reg.error));
  check('★ 坏文件字节未被覆盖', readFileSync(workspaceFile, 'utf8') === broken);
  const pr = ws.pruneEmptyWorkspaces();
  check('pruneEmptyWorkspaces 返回 error', Boolean(pr.error), JSON.stringify(pr));
  check('★ prune 之后坏文件仍然原样', readFileSync(workspaceFile, 'utf8') === broken);
  let listThrew = false;
  try { ws.listWorkspaces(); } catch { listThrew = true; }
  check('listWorkspaces 对坏文件抛错（CLI 可显示）', listThrew);

  console.log('\n[3] 会话目录不可读时 backfill 不清空注册表');
  const emptyDoc = {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['keep'], archivedSessionIds: [], pinnedSessionIds: [], defaultWorkspaceId: null },
    tables: { workspaces: { keep: { path: join(root, 'keep'), title: 'keep', sessionIds: ['s-keep'], createdAt: '', updatedAt: '' } } },
  };
  writeWorkspace(emptyDoc);
  const missingRoot = ws.backfillWorkspaces();
  check('backfill 返回 error（不是空统计）', Boolean(missingRoot.error), JSON.stringify(missingRoot));
  check('★ 注册表里的 sessionIds 没被清空', JSON.parse(readFileSync(workspaceFile, 'utf8')).tables.workspaces.keep.sessionIds.includes('s-keep'));

  console.log('\n[4] 自动清理只删测试造的会话');
  writeWorkspace({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['real'], archivedSessionIds: [], pinnedSessionIds: [], defaultWorkspaceId: null },
    tables: { workspaces: { real: { path: join(root, 'real'), title: 'real', sessionIds: [], createdAt: '', updatedAt: '' } } },
  });
  const testDir = seedSession('session-test', join(tmpdir(), 'dsh-any-agent-purge-ws', 'ws'));
  const realDir = seedSession('session-real', join(tmpdir(), 'real-project', 'ws'));
  const desktopDir = seedSession('session-desktop', join(homedir(), 'Desktop', 'dsh-any-agent-test-A'));
  const preload = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const remove = fs.rmSync;
    fs.rmSync = (path, ...args) => {
      if (path === process.env.TEST_BUSY_DIR) throw Error('busy test directory');
      return remove(path, ...args);
    };
    syncBuiltinESMExports();
  `;
  const busy = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
    'bin/dsh-any-agent-workspaces.mjs', '--purge-test-sessions', '--ids=session-test'], {
    encoding: 'utf8', env: { ...process.env, TEST_BUSY_DIR: testDir, DSH_MCP_STATE: join(root, 'state.json') },
  });
  check('individual removal failures reach stderr and set the purge exit code', busy.status === 1 &&
    busy.stderr.includes('session-test') && busy.stderr.includes('busy test directory') && existsSync(testDir));
  const dry = ws.purgeTestSessions({ testOnly: true, dryRun: true });
  check('dry-run 命中测试目录与桌面测试目录', dry.victims.some((v) => v.id === 'session-test') && dry.victims.some((v) => v.id === 'session-desktop'), JSON.stringify(dry.victims.map((v) => v.id)));
  check('dry-run 不碰真实临时项目', dry.victims.every((v) => v.id !== 'session-real'), JSON.stringify(dry.victims.map((v) => v.id)));
  check('dry-run 不删任何目录', existsSync(testDir) && existsSync(realDir));
  const purged = ws.purgeTestSessions({ testOnly: true });
  check('实际清理删掉测试会话', !existsSync(testDir), testDir);
  check('★ 用户在 %TEMP% 的真实项目会话保留', existsSync(realDir), realDir);
  check('桌面测试会话被删', !existsSync(desktopDir), desktopDir);

  console.log('\n[5] pruneTestWorkspaces 只删测试工作区');
  writeWorkspace({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['realws', 'testws'], archivedSessionIds: [], pinnedSessionIds: [], defaultWorkspaceId: null },
    tables: {
      workspaces: {
        realws: { path: join(tmpdir(), 'real-project'), title: 'real', sessionIds: [], createdAt: '', updatedAt: '' },
        testws: { path: join(tmpdir(), 'dsh-any-agent-test-ws'), title: 'test', sessionIds: [], createdAt: '', updatedAt: '' },
      },
    },
  });
  const tw = ws.pruneTestWorkspaces();
  const after = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('测试工作区登记被删', !after.tables.workspaces.testws, JSON.stringify(after.tables.workspaces));
  check('★ 用户真实临时工作区登记保留', Boolean(after.tables.workspaces.realws), JSON.stringify(after.tables.workspaces));
  check('返回值只包含测试项', tw.removed.length === 1 && tw.removed[0].id === 'testws', JSON.stringify(tw.removed));

  check('No-op pruning preserves the previous backup', ws.pruneTestWorkspaces().removed.length === 0 &&
    readFileSync(workspaceFile + '.bak-dsh', 'utf8') !== readFileSync(workspaceFile, 'utf8'));
  check('Path comparison follows host case and separator rules', process.platform === 'win32'
    ? normPath('C:\\Foo\\Bar\\') === 'c:/foo/bar' : normPath('/Foo/') !== normPath('/foo/'));
  check('Blank tombstone override uses the DSH home', FORGOTTEN_DIR === join(home, '.dsh-any-agent-forgotten'));
  const traversal = join(homedir(), 'Desktop', 'dsh-any-agent-test-A') + '/../../real-repo';
  check('Desktop traversal cannot authorize session or registry cleanup',
    !ws.isTestDesktopPath(traversal) && !ws.isTestSessionCwd(traversal));

  // A directory alias reproduces macOS /private/var and Windows short TEMP paths.
  const physical = join(root, 'physical');
  const alias = join(root, 'alias');
  const named = 'dsh-any-agent-example';
  mkdirSync(join(physical, named), { recursive: true });
  fs.symlinkSync(physical, alias, 'junction');
  const tempVar = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const originalTemp = process.env[tempVar];
  try {
    process.env[tempVar] = alias;
    check('Canonical temp root recognizes missing children under its physical path',
      ws.isTempPath(join(physical, named, 'missing')) && ws.isTestTempPath(join(physical, named, 'missing')) &&
      !ws.isTempPath(physical + 'Suffix'));
    process.env[tempVar] = physical;
    check('Canonical candidate recognizes paths through another alias',
      ws.isTempPath(join(alias, named)) && ws.isTestTempPath(join(alias, named)) &&
      ws.isTestTempPath(join(alias, named, 'missing')));
  } finally {
    if (originalTemp === undefined) delete process.env[tempVar];
    else process.env[tempVar] = originalTemp;
  }
  const { PKG_ROOT } = await import('../src/config.mjs');
  const scratchRoot = join(PKG_ROOT, '.state');
  const realpath = fs.realpathSync.native;
  const canonicalScratch = join(physical, 'scratch');
  const scratchAlias = join(alias, 'probe');
  withBuiltinMock(fs.realpathSync, 'native', (path) => {
    if (path === scratchRoot) return canonicalScratch;
    if (path === scratchAlias) return join(canonicalScratch, 'ws-probe-1');
    return realpath(path);
  }, () => {
    check('Scratch root and candidate aliases retain probe segment boundaries',
      ws.isTestScratchPath(join(canonicalScratch, 'ws-probe-1')) && ws.isTestScratchPath(scratchAlias) &&
      !ws.isTestScratchPath(join(canonicalScratch, 'ws-probe-1Suffix')));
  });

  for (const invalid of [{ unit: { version: 3 } }, { global: [] }, { global: null },
    { tables: false }, { tables: [] }, { tables: { workspaces: [] } }, { tables: { workspaces: null } }]) {
    writeWorkspace(invalid);
    const original = readFileSync(workspaceFile, 'utf8');
    assert.throws(ws.listWorkspaces, /workspace\.json/);
    assert.ok(ws.pruneEmptyWorkspaces().error);
    assert.equal(readFileSync(workspaceFile, 'utf8'), original);
  }
  check('Unsupported registry versions and malformed containers fail closed', true);
  writeWorkspace(emptyDoc);
  const bucket = join(sessionsRoot, 'bk');
  mkdirSync(join(bucket, 's-keep'));
  const listed = readdirSync;
  withBuiltinMock(fs, 'readdirSync', (path, options) => {
    if (path === bucket) throw Object.assign(new Error('bucket unavailable'), { code: 'EACCES' });
    return listed(path, options);
  }, () => {
    assert.throws(ws.scanSessions, /bucket unavailable/);
    assert.match(ws.backfillWorkspaces().error, /bucket unavailable/);
  });
  const prior = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  prior.global.pinnedSessionIds = prior.global.archivedSessionIds = ['s-keep', 's-gone'];
  prior.tables.workspaces.keep.sessionIds.push('s-gone');
  writeWorkspace(prior);
  writeFileSync(join(sessionsRoot, '.DS_Store'), '');
  const outside = join(root, 'outside-bucket');
  mkdirSync(join(outside, 'outside'), { recursive: true });
  writeFileSync(join(outside, 'outside', 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(
    JSON.stringify({ id: 'outside', cwd: root }))));
  fs.symlinkSync(outside, join(sessionsRoot, 'linked-bucket'), 'junction');
  assert.ok(!listSessionEntries().some((e) => e.id === 'outside'));
  assert.ok(![...ws.scanSessions().values()].flat().some((e) => e.id === 'outside'));
  const cache = ws.PROJCACHE_DIR;
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'outside.json'), JSON.stringify({ record: { identity: { cwd: root } } }));
  const orphans = ws.purgeOrphanProjcache({ minAgeMs: 0 });
  check('Session root metadata and symlinked buckets cannot shield an orphan cache entry',
    orphans.error === null && orphans.victims.length === 1 && orphans.victims[0].id === 'outside');
  assert.equal(ws.backfillWorkspaces().sessions_pruned, 1);
  const kept = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  for (const ids of [kept.tables.workspaces.keep.sessionIds, kept.global.pinnedSessionIds, kept.global.archivedSessionIds]) {
    assert.deepEqual(ids, ['s-keep']);
  }
  check('Backfill preserves headerless directories and ignores foreign buckets', true);

  const log = join(root, 'header.zstd');
  const line = JSON.stringify({ id: 'first', title: '中文' });
  writeFileSync(log, zstdCompressSync(Buffer.from('\r\n\n' + line + '\n' + 'x'.repeat(65536))));
  const decode = Buffer.prototype.toString;
  const header = withBuiltinMock(Buffer.prototype, 'toString', function (...args) {
    if (this.length > 1024) throw new RangeError('body exceeds string limit');
    return decode.apply(this, args);
  }, () => readHeader(log));
  check('Both readers skip blank lines and sync decodes only the header',
    header?.title === '中文' && (await ws.readHeaderAsync(log))?.id === 'first');

  const raceBucket = dirname(seedSession('race-session', root, 'race'));
  const removeEmpty = fs.rmdirSync;
  withBuiltinMock(fs, 'rmdirSync', (path, ...args) => {
    if (path === raceBucket) mkdirSync(join(raceBucket, 'new-session'));
    return removeEmpty(path, ...args);
  }, () => ws.purgeTestSessions({ ids: ['race-session'], idsOnly: true }));
  check('New session arriving during bucket removal survives', existsSync(join(raceBucket, 'new-session')));
  fs.rmdirSync(cache);
  writeFileSync(cache, 'not a directory');
  check('Unreadable projection directory reports an error', Boolean(ws.purgeOrphanProjcache().error));

  const register = new URL('../src/workspace/store.mjs', import.meta.url).href;
  const worker = [
    'const { registerWorkspace } = await import(process.argv[1]);',
    'for (let n = 0; n < 6; n++) {',
    '  const r = registerWorkspace(process.argv[2], process.argv[3] + n);',
    '  if (!r.registered) throw new Error(r.error);',
    '}',
  ].join('\n');
  const project = join(root, 'concurrent');
  // Occupy the former lock name with an unrelated file to catch even transient staging in storages.
  writeFileSync(workspaceFile + '.lock', 'keep');
  await Promise.all(['a', 'b', 'c', 'd'].map((prefix) =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', worker, register, project, prefix],
      { windowsHide: true, timeout: 30000 })));
  const saved = JSON.parse(readFileSync(workspaceFile, 'utf8')).tables.workspaces;
  const registrations = Object.values(saved).filter((w) => w.path === ws.canonicalPath(project));
  check('Concurrent writers retain every registration for the same workspace',
    registrations.length === 1 && new Set(registrations[0].sessionIds).size === 24);
  check('Workspace lock and staging directories stay out of DSH storages',
    readFileSync(workspaceFile + '.lock', 'utf8') === 'keep' &&
    !readdirSync(dirname(workspaceFile), { withFileTypes: true }).some((e) => e.isDirectory() && /\.lock(?:-|$)/.test(e.name)));
} catch (e) {
  failed++;
  console.log(`\n✗ 异常中断: ${e.message}\n${e.stack}`);
} finally {
  try { rmSync(root, { recursive: true, force: true }); } catch {}
}

console.log(`\n===== workspace safety 测试：通过 ${passed}，失败 ${failed} =====`);
process.exit(failed ? 1 : 0);
