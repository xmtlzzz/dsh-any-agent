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

  for (const invalid of [{ unit: { version: 4 } }, { global: [] }, { global: null },
    { tables: false }, { tables: [] }, { tables: { workspaces: [] } }, { tables: { workspaces: null } },
    { unit: { name: 'workspace', version: 3 }, tables: { workspaces: {}, environments: [] } },
    { unit: { name: 'workspace', version: 3 }, tables: { workspaces: {}, environments: null } }]) {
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

  console.log('\n[6] v3 工作区：environments 映射的读写/回填/清理与防误删');

  // emptyDoc（删除后重新创建）不写入 defaultWorkspaceId: null。
  rmSync(workspaceFile, { force: true });
  const fresh = ws.registerWorkspace(join(root, 'fresh-v3-empty'), 'fresh-session');
  const freshDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('★ 新建 workspace.json 的 emptyDoc 省略 defaultWorkspaceId（不是 null）',
    fresh.registered === true && !('defaultWorkspaceId' in freshDoc.global), JSON.stringify(freshDoc.global));

  // readDoc 只清理历史 null，不影响字符串值。
  const v3EmptyBase = {
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: { workspaces: {}, environments: {} },
  };
  writeWorkspace({
    unit: { name: 'workspace', version: 3 },
    global: { ...v3EmptyBase.global, defaultWorkspaceId: null },
    tables: v3EmptyBase.tables,
  });
  const nullClean = ws.registerWorkspace(join(root, 'v3-null-clean'), 'v3-null-session');
  const nullDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('★ readDoc 清理历史 defaultWorkspaceId: null',
    nullClean.registered === true && !('defaultWorkspaceId' in nullDoc.global));

  writeWorkspace({
    unit: { name: 'workspace', version: 3 },
    global: { ...v3EmptyBase.global, workspaceIds: ['ws-keep-default'], defaultWorkspaceId: 'ws-keep-default' },
    tables: {
      workspaces: {
        'ws-keep-default': { title: 'keep', defaultEnvironmentId: 'env-keep', sessionIds: ['keep-session'], createdAt: '', updatedAt: '' },
      },
      environments: {
        'env-keep': { resources: [{ kind: 'dir', path: ws.canonicalPath(join(root, 'v3-keep-default')) }], createdAt: '', updatedAt: '' },
      },
    },
  });
  ws.registerWorkspace(join(root, 'v3-string-default'), 'v3-string-session');
  const stringDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('readDoc 保留字符串 defaultWorkspaceId', stringDoc.global.defaultWorkspaceId === 'ws-keep-default');

  // v3 新建：写入独占 environment，工作区记录不含 path。
  writeWorkspace(v3EmptyBase);
  const v3Project = join(root, 'v3-project');
  mkdirSync(v3Project, { recursive: true });
  const v3Reg = ws.registerWorkspace(v3Project, 'v3-session-1');
  const v3Doc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  const v3WsId = v3Reg.workspace_id;
  const v3Ws = v3Doc.tables.workspaces[v3WsId];
  const v3EnvId = v3Ws?.defaultEnvironmentId;
  const v3Env = v3Doc.tables.environments?.[v3EnvId];
  check('★ v3 新建工作区写入独占 environment，工作区记录不含 path',
    v3Reg.registered === true && v3Reg.workspace_created === true &&
    !('path' in (v3Ws ?? {})) && typeof v3EnvId === 'string' &&
    v3Env?.resources?.length === 1 && v3Env.resources[0].kind === 'dir' &&
    v3Env.resources[0].path === ws.canonicalPath(v3Project),
    JSON.stringify({ v3Ws, v3Env }));
  check('v3 新建工作区不产生 defaultWorkspaceId 键',
    !('defaultWorkspaceId' in v3Doc.global));
  const v3Listed = ws.listWorkspaces().find((w) => w.id === v3WsId);
  check('v3 listWorkspaces 从 environment 解析目录',
    v3Listed?.path === ws.canonicalPath(v3Project) && v3Listed?.is_temp === true,
    JSON.stringify(v3Listed));
  const missing = ws.missingRegisteredSessions([
    { id: 'v3-session-1', cwd: v3Project },
    { id: 'v3-session-missing', cwd: v3Project },
  ]);
  check('v3 missingRegisteredSessions 正常识别已登记会话',
    missing.checked === 2 && missing.missing.length === 1 && missing.missing[0] === 'v3-session-missing',
    JSON.stringify(missing));

  // 删除默认工作区：键省略，且连带删除独占 environment。
  v3Doc.global.defaultWorkspaceId = v3WsId;
  writeWorkspace(v3Doc);
  const dropped = ws.unregisterSessions(['v3-session-1']);
  const afterDrop = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('★ v3 删除默认工作区后省略 defaultWorkspaceId（不是 null）',
    dropped.workspaces_dropped.some((w) => w.id === v3WsId) &&
    !('defaultWorkspaceId' in afterDrop.global), JSON.stringify(afterDrop.global));
  check('★ v3 删除工作区连带删除其独占 environment',
    !afterDrop.tables.workspaces[v3WsId] && !afterDrop.tables.environments[v3EnvId],
    JSON.stringify(afterDrop.tables));

  // 回填：v3 下为磁盘会话新建工作区 + environment，并复用同一目录。
  const v3BackfillProject = join(root, 'v3-backfill-project');
  mkdirSync(v3BackfillProject, { recursive: true });
  seedSession('v3-backfill-session-1', v3BackfillProject);
  const bf = ws.backfillWorkspaces({ includeTemp: true });
  const bfDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  const bfWsEntry = Object.entries(bfDoc.tables.workspaces).find(([, w]) => {
    const env = bfDoc.tables.environments?.[w.defaultEnvironmentId];
    return env?.resources?.[0]?.kind === 'dir' && env.resources[0].path === ws.canonicalPath(v3BackfillProject);
  });
  check('★ v3 回填为磁盘会话新建工作区并写入 environment',
    bf.error === null && bf.workspaces_created >= 1 && Boolean(bfWsEntry) &&
    !('path' in bfWsEntry[1]) && bfWsEntry[1].sessionIds.includes('v3-backfill-session-1'),
    JSON.stringify(bf));
  const bfEnvId = bfWsEntry?.[1]?.defaultEnvironmentId;
  const reuse = ws.registerWorkspace(v3BackfillProject, 'v3-backfill-session-2');
  const reuseDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('v3 ensureWorkspace 通过 environment 路径匹配已有工作区，不重复建 environment',
    reuse.registered === true && reuse.workspace_created === false &&
    reuse.workspace_id === bfWsEntry?.[0] && reuseDoc.tables.workspaces[bfWsEntry?.[0]]?.defaultEnvironmentId === bfEnvId &&
    reuseDoc.tables.workspaces[bfWsEntry?.[0]]?.sessionIds.includes('v3-backfill-session-2') &&
    Object.keys(reuseDoc.tables.environments).filter((id) => id === bfEnvId).length === 1,
    JSON.stringify({ reuse, envId: bfEnvId }));

  // 清理路径同样按 environment 解析。
  const pruneTarget = ws.pruneTestWorkspaces();
  const prunedDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('★ v3 pruneTestWorkspaces 清理测试工作区并连带清理其独占 environment',
    pruneTarget.removed.some((r) => r.id === bfWsEntry?.[0] && r.path === ws.canonicalPath(v3BackfillProject)) &&
    !prunedDoc.tables.workspaces[bfWsEntry?.[0]] && !prunedDoc.tables.environments[bfEnvId],
    JSON.stringify(pruneTarget.removed));
  const pruneList = ws.pruneTempWorkspaces();
  check('v3 pruneTempWorkspaces 正常返回', Array.isArray(pruneList.removed));

  // 防误删：共享 environment 不随单个工作区删除而删掉；
  // 非测试工作区即使会话被摘掉也保留工作区与 environment。
  writeWorkspace({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, workspaceIds: ['ws-shared-a', 'ws-shared-b'], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: {
        'ws-shared-a': { title: 'a', defaultEnvironmentId: 'env-shared', sessionIds: ['shared-session-a'], createdAt: '', updatedAt: '' },
        'ws-shared-b': { title: 'b', defaultEnvironmentId: 'env-shared', sessionIds: ['shared-session-b'], createdAt: '', updatedAt: '' },
      },
      environments: {
        'env-shared': { resources: [{ kind: 'dir', path: ws.canonicalPath(join(root, 'v3-shared')) }], createdAt: '', updatedAt: '' },
      },
    },
  });
  ws.unregisterSessions(['shared-session-a']);
  const sharedDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('★ v3 删除工作区时保留仍被其它工作区引用的共享 environment',
    !sharedDoc.tables.workspaces['ws-shared-a'] && Boolean(sharedDoc.tables.workspaces['ws-shared-b']) &&
    Boolean(sharedDoc.tables.environments['env-shared']), JSON.stringify(sharedDoc.tables));
  ws.unregisterSessions(['shared-session-b']);
  const sharedGone = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('v3 最后一个引用者删除后清理该 environment',
    !sharedGone.tables.workspaces['ws-shared-b'] && !sharedGone.tables.environments['env-shared'],
    JSON.stringify(sharedGone.tables));

  const realProject = join(homedir(), 'v3-real-project');
  writeWorkspace({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, workspaceIds: ['ws-real-v3'], archivedSessionIds: [], pinnedSessionIds: [], defaultWorkspaceId: 'ws-real-v3' },
    tables: {
      workspaces: {
        'ws-real-v3': { title: 'real', defaultEnvironmentId: 'env-real', sessionIds: ['real-v3-session'], createdAt: '', updatedAt: '' },
      },
      environments: {
        'env-real': { resources: [{ kind: 'dir', path: ws.canonicalPath(realProject) }], createdAt: '', updatedAt: '' },
      },
    },
  });
  ws.unregisterSessions(['real-v3-session']);
  const realDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('★ v3 非测试工作区在会话被摘掉后保留工作区、environment 与默认标记',
    realDoc.tables.workspaces['ws-real-v3']?.sessionIds.length === 0 &&
    Boolean(realDoc.tables.environments['env-real']) && realDoc.global.defaultWorkspaceId === 'ws-real-v3',
    JSON.stringify(realDoc));

  // pruneEmptyWorkspaces：缺失目录的无会话 dir 工作区可删；路径无法解析时 fail-closed 保留。
  const missingDir = join(root, 'v3-empty-missing-dir');
  writeWorkspace({
    unit: { name: 'workspace', version: 3 },
    global: {
      initialized: true,
      workspaceIds: ['ws-empty-dir', 'ws-remote', 'ws-no-env'],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    },
    tables: {
      workspaces: {
        'ws-empty-dir': { title: 'empty-dir', defaultEnvironmentId: 'env-empty-dir', sessionIds: [], createdAt: '', updatedAt: '' },
        'ws-remote': { title: 'remote', defaultEnvironmentId: 'env-remote', sessionIds: [], createdAt: '', updatedAt: '' },
        'ws-no-env': { title: 'no-env', defaultEnvironmentId: 'env-missing', sessionIds: [], createdAt: '', updatedAt: '' },
      },
      environments: {
        'env-empty-dir': { resources: [{ kind: 'dir', path: ws.canonicalPath(missingDir) }], createdAt: '', updatedAt: '' },
        'env-remote': { resources: [{ kind: 'remote', path: 'remote://example' }], createdAt: '', updatedAt: '' },
      },
    },
  });
  const emptyPruned = ws.pruneEmptyWorkspaces();
  const emptyPrunedDoc = JSON.parse(readFileSync(workspaceFile, 'utf8'));
  check('★ v3 pruneEmptyWorkspaces 删除路径不存在且无会话的 dir 工作区及其独占 environment',
    !emptyPruned.error && emptyPruned.removed.some((r) => r.id === 'ws-empty-dir') &&
    !emptyPrunedDoc.tables.workspaces['ws-empty-dir'] && !emptyPrunedDoc.tables.environments['env-empty-dir'],
    JSON.stringify({ emptyPruned, tables: emptyPrunedDoc.tables }));
  check('★ v3 pruneEmptyWorkspaces 保留无法解析路径的无会话工作区（非 dir 资源 / 缺失 environment）',
    Boolean(emptyPrunedDoc.tables.workspaces['ws-remote']) && Boolean(emptyPrunedDoc.tables.environments['env-remote']) &&
    Boolean(emptyPrunedDoc.tables.workspaces['ws-no-env']),
    JSON.stringify(emptyPrunedDoc.tables));
} catch (e) {
  failed++;
  console.log(`\n✗ 异常中断: ${e.message}\n${e.stack}`);
} finally {
  try { rmSync(root, { recursive: true, force: true }); } catch {}
}

console.log(`\n===== workspace safety 测试：通过 ${passed}，失败 ${failed} =====`);
process.exit(failed ? 1 : 0);
