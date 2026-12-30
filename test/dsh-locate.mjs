/**
 * DSH 自动发现（src/dsh-locate.mjs）的离线回归：不拉 DSH、不花 token、不读注册表。
 *
 * 背景：旧实现只会在 npx 缓存 / npm 全局里找 `bin.js`，认不出桌面版（CLI 在 app.asar 里，
 * 普通 Node 读不了）。结果是用户 GUI 已经是 0.2.2-rc.1，本服务却悄悄用着 npx 缓存里的
 * 0.2.1-rc.5，全量测试也就验证错了版本。这里用一个合成的 asar 把整条链路钉住。
 */

import assert from 'node:assert/strict';
import { withBuiltinMock } from './mock-builtin.mjs';
import { spawnSync } from 'node:child_process';
import fs, { readFileSync, truncateSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyRuntimeOverride,
  applyRuntimeOverrideAsync,
  cmpVersion,
  collectDesktopCandidates,
  desktopCandidate,
  desktopExeForAsar,
  discoverDshAsync,
  existsMaybeAsar,
  parseRegExport,
  probeRuntimeNodeAsync,
  rankCandidates,
  readDshPackage,
  readMaybeAsar,
  resolveDsh,
  resolveDshAsync,
  satisfiesNodeRange,
  splitAsarPath,
} from '../src/dsh-locate.mjs';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
};
const checkAsync = async (name, fn) => {
  try {
    await fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
};

/** 按 @electron/asar 的格式写一个最小 asar：[u32 4][u32 size] + pickle([u32 payload][u32 len][json 对齐 4]) + 数据。 */
function writeAsar(file, tree) {
  const blobs = [];
  let offset = 0;
  const build = (node) => {
    if (typeof node === 'string') {
      const buf = Buffer.from(node, 'utf8');
      const entry = { size: buf.length, offset: String(offset) };
      offset += buf.length;
      blobs.push(buf);
      return entry;
    }
    const files = {};
    for (const [k, v] of Object.entries(node)) files[k] = build(v);
    return { files };
  };
  const json = Buffer.from(JSON.stringify(build(tree)), 'utf8');
  const padded = Math.ceil(json.length / 4) * 4;
  const pickle = Buffer.alloc(8 + padded);
  pickle.writeUInt32LE(4 + padded, 0);
  pickle.writeUInt32LE(json.length, 4);
  json.copy(pickle, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(pickle.length, 4);
  writeFileSync(file, Buffer.concat([size, pickle, ...blobs]));
}

const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-locate-'));
const savedBin = process.env.DSH_BIN;
const savedRuntime = process.env.DSH_RUNTIME;

try {
  // 一个“桌面版安装目录”：<root>/app/resources/app.asar + 可执行文件
  const appDir = join(root, 'app');
  mkdirSync(join(appDir, 'resources'), { recursive: true });
  const asar = join(appDir, 'resources', 'app.asar');
  writeAsar(asar, {
    dsh: {
      node_modules: {
        '@deepseek-ai': {
          dsh: {
            'package.json': JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.1', engines: { node: '>=24.9.0' } }),
            lib: { 'bin.js': '#!/usr/bin/env node\nconsole.log("dsh")\n' },
          },
        },
      },
    },
  });
  // 各平台的可执行文件名都放一份，推导逻辑在哪个平台跑都能命中
  for (const n of ['DeepSeek Harness.exe', 'DeepSeek Harness']) writeFileSync(join(appDir, n), '');
  const asarBin = join(asar, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');

  console.log('\n[1] 版本比较与 engines 判定');
  check('rc < 正式版、数字段按数值比较', () => {
    assert.ok(cmpVersion('0.2.2-rc.1', '0.2.2') < 0);
    assert.ok(cmpVersion('0.2.2-rc.10', '0.2.2-rc.9') > 0);
    assert.ok(cmpVersion('0.2.2-rc.1', '0.2.1-rc.5') > 0);
  });
  check('★ Node 22 不满足 >=24.9.0；Node 24.21 满足', () => {
    assert.equal(satisfiesNodeRange('>=24.9.0', '22.19.0'), false);
    assert.equal(satisfiesNodeRange('>=24.9.0', 'v24.21.0'), true);
  });
  check('|| 与区间组合', () => {
    assert.equal(satisfiesNodeRange('^20.10.0 || >=22.15', '22.19.0'), true);
    assert.equal(satisfiesNodeRange('>=18 <20', '22.0.0'), false);
    assert.equal(satisfiesNodeRange('^20.10.0', '21.0.0'), false);
  });
  check('看不懂的写法 → null（未知，不当作不满足）', () => {
    assert.equal(satisfiesNodeRange('lts/*', '22.0.0'), null);
    assert.equal(satisfiesNodeRange(null, '22.0.0'), null);
  });

  check('Empty range branches, unsupported groups and major-only tilde', () => {
    for (const range of ['   ', '>=20 ||', ' || >=20', '20.0.0 - 24.0.0']) {
      assert.equal(satisfiesNodeRange(range, '22.1.0'), null, range);
    }
    assert.equal(satisfiesNodeRange('~24', '24.12.0'), true);
    assert.equal(satisfiesNodeRange('~24', '25.0.0'), false);
    assert.equal(satisfiesNodeRange('~24.2', '24.3.0'), false);
  });

  console.log('\n[2] asar 只读访问（纯 Node）');
  check('splitAsarPath 拆出 asar 文件与内部路径', () => {
    const s = splitAsarPath(asarBin);
    assert.equal(s.asar, asar);
    assert.deepEqual(s.inner, ['dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js']);
    assert.equal(splitAsarPath(join(root, 'x', 'bin.js')), null);
  });
  check('★ asar 内文件“存在”、不存在的路径为 false', () => {
    assert.ok(existsMaybeAsar(asarBin));
    assert.ok(!existsMaybeAsar(join(asar, 'dsh', 'nope.js')));
  });
  check('★ 能读出 asar 内 package.json 的 version 与 engines', () => {
    assert.deepEqual(readDshPackage(asarBin), { version: '0.2.2-rc.1', enginesNode: '>=24.9.0' });
  });
  check('读 asar 内文件正文', () => assert.match(readMaybeAsar(asarBin), /console\.log\("dsh"\)/));
  check('坏 asar 不崩、返回 null', () => {
    const bad = join(root, 'bad.asar');
    writeFileSync(bad, 'not an asar');
    assert.equal(readMaybeAsar(join(bad, 'a.js')), null);
    assert.ok(!existsMaybeAsar(join(bad, 'a.js')));
  });

  check('Rejects inconsistent ASAR lengths, truncated payloads and oversized headers', () => {
    const bad = join(root, 'bounds.asar');
    const entry = join(bad, 'item');
    const bytes = () => { writeAsar(bad, { item: 'hello' }); return readFileSync(bad); };
    const large = bytes();
    large.writeUInt32LE(64 * 1024 * 1024 + 1, 4);
    writeFileSync(bad, large);
    truncateSync(bad, 8 + large.readUInt32LE(4));
    const read = fs.readSync;
    const sizes = [];
    withBuiltinMock(fs, 'readSync', (fd, buf, off, size, pos) => {
      sizes.push(size);
      return read(fd, buf, off, size, pos);
    }, () => assert.equal(readMaybeAsar(entry), null));
    assert.deepEqual(sizes, [8]);
    const overFile = bytes();
    overFile.writeUInt32LE(overFile.length, 4);
    writeFileSync(bad, overFile);
    assert.equal(existsMaybeAsar(entry), false);
    const overHeader = bytes();
    overHeader.writeUInt32LE(overHeader.readUInt32LE(4), 12);
    writeFileSync(bad, overHeader);
    assert.equal(existsMaybeAsar(entry), false);
    writeFileSync(bad, bytes().subarray(0, -1));
    assert.equal(readMaybeAsar(entry), null);
    for (const at of [0, 8, 'payload']) {
      const file = join(root, 'short-' + at + '.asar');
      writeAsar(file, { item: 'text' });
      withBuiltinMock(fs, 'readSync', (fd, buf, off, size, pos) => {
        const count = read(fd, buf, off, size, pos);
        return count - Number(pos === at || (at === 'payload' && pos > 8));
      }, () => assert.equal(readMaybeAsar(join(file, 'item')), null));
    }
  });

  console.log('\n[3] 桌面版目录识别');
  check('★ 桌面版目录 → electron 运行时 + ELECTRON_RUN_AS_NODE', () => {
    const c = desktopCandidate({ dir: appDir, via: 'test' });
    assert.ok(c, 'should detect');
    assert.equal(c.source, 'desktop');
    assert.equal(c.version, '0.2.2-rc.1');
    assert.equal(c.runtime, 'electron');
    assert.equal(c.env.ELECTRON_RUN_AS_NODE, '1');
    assert.deepEqual(c.args, [asarBin]);
    assert.equal(c.command, desktopExeForAsar(asar));
  });
  check('不是桌面版的目录 → null', () => assert.equal(desktopCandidate({ dir: join(root, 'empty'), via: 'test' }), null));

  check('Desktop paths deduplicate equivalent directories and require regular executables', () => {
    assert.notEqual(desktopExeForAsar(asar, appDir), appDir);
    const dirs = [appDir, appDir + '/.', appDir + '/resources/..'];
    const alternate = join(root, 'APP');
    if (process.platform !== 'win32') {
      // Use a genuinely distinct inode on case-sensitive filesystems.
      if (!fs.existsSync(alternate)) {
        fs.cpSync(appDir, alternate, { recursive: true });
        dirs.push(alternate);
      }
    } else dirs.push(alternate);
    const list = collectDesktopCandidates(dirs.map((dir) => ({ dir, via: 'fixture' })), []);
    assert.equal(list.length,
      dirs.includes(alternate) && process.platform !== 'win32' ? 2 : 1);
    const fakeDir = join(root, 'directories-only');
    mkdirSync(join(fakeDir, process.platform === 'win32' ? 'Fake.exe' : 'DeepSeek Harness'), { recursive: true });
    assert.equal(desktopExeForAsar(join(fakeDir, 'resources', 'app.asar')), null);
    if (process.platform === 'darwin') {
      const mac = join(fakeDir, 'Contents', 'MacOS');
      mkdirSync(join(mac, 'A-directory'), { recursive: true });
      writeFileSync(join(mac, '.DS_Store'), '');
      writeFileSync(join(mac, 'launcher'), '');
      assert.equal(desktopExeForAsar(join(fakeDir, 'Contents', 'Resources', 'app.asar'), join(mac, '.DS_Store')), join(mac, 'launcher'));
    }
  });

  console.log('\n[4] 候选排序');
  const mk = (source, version, runtimeOk) => ({ source, version, runtimeOk });
  check('★ 同版本：桌面版 > npm 全局 > npx', () => {
    const r = rankCandidates([mk('npx', '0.2.2-rc.1', null), mk('global', '0.2.2-rc.1', null), mk('desktop', '0.2.2-rc.1', null)]);
    assert.deepEqual(r.map((c) => c.source), ['desktop', 'global', 'npx']);
  });
  check('★ 版本高者优先（旧桌面版不压过新的全局安装）', () => {
    const r = rankCandidates([mk('desktop', '0.2.1', null), mk('global', '0.2.2', true)]);
    assert.equal(r[0].source, 'global');
  });
  check('★ 已知跑不起来的（engines 不满足）垫底，即使版本更高', () => {
    const r = rankCandidates([mk('npx', '0.2.3', false), mk('desktop', '0.2.2-rc.1', null)]);
    assert.equal(r[0].source, 'desktop');
  });

  console.log('\n[5] 显式 DSH_BIN / DSH_RUNTIME');
  check('★ DSH_BIN 指进 asar → 自动配上桌面版运行时', () => {
    process.env.DSH_BIN = asarBin;
    delete process.env.DSH_RUNTIME;
    const d = resolveDsh();
    assert.equal(d.source, 'env');
    assert.equal(d.runtime, 'electron');
    assert.equal(d.command, desktopExeForAsar(asar));
    assert.equal(d.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(d.version, '0.2.2-rc.1');
  });
  check('DSH_RUNTIME 覆盖运行时', () => {
    const rt = join(root, 'node24');
    writeFileSync(rt, '');
    process.env.DSH_RUNTIME = rt;
    const d = resolveDsh();
    assert.equal(d.command, rt);
    assert.equal(d.runtime, 'custom');
  });
  check('相对覆盖和安装提示按服务目录处理，派活工作区不会重新解析路径', () => {
    const cwd = process.cwd();
    try {
      process.chdir(root);
      writeFileSync(join(root, 'runtime'), '');
      writeFileSync(join(root, 'bin.js'), '');
      process.env.DSH_BIN = 'bin.js';
      process.env.DSH_RUNTIME = 'runtime';
      const d = resolveDsh();
      // The OS can canonicalize the temporary path during chdir (for example /var on macOS).
      assert.deepEqual(d.args, [join(process.cwd(), 'bin.js')]);
      assert.equal(d.command, join(process.cwd(), 'runtime'));
      assert.equal(desktopExeForAsar(asar, 'runtime'), desktopExeForAsar(asar));
    } finally {
      process.chdir(cwd);
    }
  });
  check('普通路径的 DSH_BIN 使用本进程 Node，体检也显示显式选择', () => {
    const pkgDir = join(root, 'npm', 'node_modules', '@deepseek-ai', 'dsh');
    mkdirSync(join(pkgDir, 'lib'), { recursive: true });
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ version: '0.2.1-rc.5', engines: { node: '>=1' } }));
    writeFileSync(join(pkgDir, 'lib', 'bin.js'), '');
    process.env.DSH_BIN = join(pkgDir, 'lib', 'bin.js');
    delete process.env.DSH_RUNTIME;
    const d = resolveDsh();
    assert.equal(d.command, process.execPath);
    assert.equal(d.runtime, 'node');
    assert.equal(d.runtimeOk, true);
    assert.deepEqual(d.env, {});

    // The same install is also discoverable via APPDATA. Only the explicit path was selected.
    const report = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { runDoctor } from './src/doctor.mjs';
      const report = await runDoctor({ conversations: new Map() });
      console.log(JSON.stringify(report));
    `], {
      encoding: 'utf8', timeout: 15_000, cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: {
        ...process.env, APPDATA: root, DSH_HOME: join(root, 'doctor-home'),
        DSH_MCP_STATE: join(root, 'doctor-state.json'), DSH_MCP_LANG: 'en', DSH_MCP_UPDATE_CHECK: '0',
      },
    });
    assert.equal(report.status, 0, report.stderr);
    const { text, structured } = JSON.parse(report.stdout);
    const candidates = structured.checks.find((c) => c.id === 'dsh_candidates');
    assert.ok(candidates.detail.includes('using DSH_BIN=' + d.bin));
    assert.doesNotMatch(candidates.detail, /\(picked\)/);
    assert.equal(structured.ok, true);
    assert.equal(structured.verdict, 'ok');
    assert.equal(text.split('\n')[0], 'Checks passed with warnings');
  });
  check('Doctor warns when desktop and selected CLI both lack a version', () => {
    const user = join(root, 'versionless');
    const desktop = process.platform === 'win32' ? join(user, 'Programs', 'DeepSeek Harness')
      : process.platform === 'darwin' ? join(user, 'Applications', 'DeepSeek Harness.app')
      : join(user, '.local', 'share', 'deepseek-harness');
    const resources = process.platform === 'darwin' ? join(desktop, 'Contents', 'Resources') : join(desktop, 'resources');
    const launcher = process.platform === 'darwin' ? join(desktop, 'Contents', 'MacOS', 'DeepSeek Harness')
      : join(desktop, process.platform === 'win32' ? 'DeepSeek Harness.exe' : 'DeepSeek Harness');
    mkdirSync(resources, { recursive: true });
    mkdirSync(dirname(launcher), { recursive: true });
    writeFileSync(launcher, '');
    writeAsar(join(resources, 'app.asar'), { dsh: { node_modules: { '@deepseek-ai': { dsh: { lib: { 'bin.js': '' } } } } } });
    const entry = join(user, 'lib', 'bin.js');
    mkdirSync(dirname(entry));
    writeFileSync(entry, '');
    const doctor = new URL('../src/doctor.mjs', import.meta.url).href;
    const report = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { runDoctor } from ${JSON.stringify(doctor)};
      if (process.platform === 'win32') process.env.SystemRoot = process.env.USERPROFILE;
      const result = await runDoctor({ conversations: new Map() });
      console.log(JSON.stringify(result.structured.checks.find(c => c.id === 'dsh_desktop')));
    `], { encoding: 'utf8', timeout: 20000, env: { ...process.env, DSH_BIN: entry, DSH_RUNTIME: '',
      DSH_HOME: join(user, '.dsh'), USERPROFILE: user, HOME: user, LOCALAPPDATA: user,
      ProgramFiles: user, 'ProgramFiles(x86)': user, DSH_MCP_UPDATE_CHECK: '0' } });
    assert.equal(report.status, 0, report.stderr);
    assert.equal(JSON.parse(report.stdout).status, 'warn');
  });

  check('DSH_BIN 指向不存在的路径或目录（含 asar）→ 清晰报错', () => {
    for (const path of [join(root, 'missing', 'bin.js'), root, dirname(asarBin)]) {
      process.env.DSH_BIN = path;
      assert.throws(() => resolveDsh(), /DSH_BIN 指向的文件不存在.*不是文件.*恢复自动探测/);
    }
  });

  console.log('\n[5b] ★ 只设 DSH_RUNTIME（不设 DSH_BIN）也作用于自动发现的候选（PR #11 评审）');
  const nodeCand = (enginesNode) => ({
    source: 'global',
    bin: '/x/node_modules/@deepseek-ai/dsh/lib/bin.js',
    version: '0.2.2-rc.1',
    enginesNode,
    command: process.execPath,
    args: ['/x/node_modules/@deepseek-ai/dsh/lib/bin.js'],
    env: {},
    runtime: 'node',
    runtimeOk: false,
  });
  const deskCand = { source: 'desktop', runtime: 'electron', command: 'C:/app/DeepSeek Harness.exe', env: { ELECTRON_RUN_AS_NODE: '1' }, runtimeOk: null, version: '0.2.2-rc.1' };
  check('★ npm/npx 候选换成 DSH_RUNTIME，并按它实测的 Node 版本重新判定 engines', () => {
    // 用本进程的 node 当“自定义运行时”：版本已知，判定结果可预期
    const [ok, desk] = applyRuntimeOverride([nodeCand('>=1'), deskCand], process.execPath);
    assert.equal(ok.command, process.execPath);
    assert.equal(ok.runtime, 'custom');
    assert.equal(ok.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(ok.runtimeOk, true, '>=1 必然满足');
    assert.deepEqual(desk, deskCand, '桌面版候选保持自带运行时不变');
    const [tooNew] = applyRuntimeOverride([nodeCand('>=999')], process.execPath);
    assert.equal(tooNew.runtimeOk, false, '>=999 必然不满足');
  });
  check('★ 只设 DSH_RUNTIME 且文件不存在 → 自动发现时清晰报错（不再被静默忽略）', () => {
    delete process.env.DSH_BIN;
    process.env.DSH_RUNTIME = join(root, 'missing-runtime.exe');
    assert.throws(() => resolveDsh({ fresh: true }), /DSH_RUNTIME 指向的文件不存在/);
    delete process.env.DSH_RUNTIME;
  });
  check('自动发现缓存中的安装被原地更新后立即读取新版本', () => {
    const savedAppData = process.env.APPDATA;
    process.env.APPDATA = join(root, 'roaming');
    try {
      const pkg = join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh');
      mkdirSync(join(pkg, 'lib'), { recursive: true });
      const bin = join(pkg, 'lib', 'bin.js');
      const manifest = join(pkg, 'package.json');
      writeFileSync(bin, '');
      writeFileSync(manifest, JSON.stringify({ version: '999.0.0-rc.1' }));
      assert.equal(resolveDsh({ fresh: true }).bin, bin);
      writeFileSync(manifest, JSON.stringify({ version: '999.0.0-rc.3' }));
      assert.equal(resolveDsh().version, '999.0.0-rc.3');
    } finally {
      if (savedAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = savedAppData;
    }
  });

  console.log('\n[6] ACP 启动前检查运行时和工作区');
  const launchRoot = join(root, 'launch-preflight');
  const entryDir = join(launchRoot, 'lib');
  const entry = join(entryDir, 'bin.js');
  const dshHome = join(launchRoot, 'dsh-home');
  mkdirSync(entryDir, { recursive: true });
  writeFileSync(join(launchRoot, 'package.json'), JSON.stringify({ engines: { node: '>=999.0.0' } }));
  writeFileSync(entry, 'process.exit(98);');
  const acpUrl = new URL('../src/acp.mjs', import.meta.url);
  const spawnAcp = 'import { AcpProcess } from ' + JSON.stringify(acpUrl.href) + ';' +
    'const acp = new AcpProcess({ cwd: process.argv[1] }); acp.start();';
  const runLaunchScript = (script, cwd, runtime = '') => spawnSync(process.execPath, [
    '--input-type=module', '-e', script, cwd,
  ], {
    env: {
      ...process.env, DSH_BIN: entry, DSH_RUNTIME: runtime, DSH_HOME: dshHome,
      DSH_MCP_LANG: 'en', DSH_MCP_UPDATE_CHECK: '0',
    },
    encoding: 'utf8', timeout: 10_000, cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  check('节点版本明确不兼容时，在拉起 DSH 前报出要求和 DSH_RUNTIME', () => {
    const result = runLaunchScript(spawnAcp, launchRoot);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /DSH runtime Node .* does not satisfy >=999\.0\.0.*DSH_RUNTIME/);
    assert.equal(existsMaybeAsar(dshHome), false, 'profile bootstrap must not run');
  });
  check('旧会话目录不存在时说明如何恢复工作区', () => {
    const result = runLaunchScript(spawnAcp, join(launchRoot, 'old-workspace'));
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Workspace directory is missing .*old-workspace.*dsh_start/);
  });
  check('目录形式的 DSH_RUNTIME 在 ACP 启动和体检中均明确失败', () => {
    const result = runLaunchScript(spawnAcp, launchRoot, launchRoot);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /DSH_RUNTIME_INVALID/);
    const doctorUrl = new URL('../src/doctor.mjs', import.meta.url);
    const doctor = runLaunchScript(
      'import { runDoctor } from ' + JSON.stringify(doctorUrl.href) + ';' +
      'const { structured } = await runDoctor({ conversations: new Map() });' +
      'console.log(JSON.stringify(structured.checks.find(c => c.id === "dsh_runtime")));',
      launchRoot, launchRoot,
    );
    assert.equal(doctor.status, 0, doctor.stderr);
    const runtime = JSON.parse(doctor.stdout);
    assert.equal(runtime.status, 'fail');
    assert.match(runtime.detail, /DSH_RUNTIME/);
  });
  check('不可执行的 DSH_RUNTIME 返回启动失败而不是 ACP 超时', () => {
    const invalid = join(launchRoot, 'not-an-executable.txt');
    writeFileSync(invalid, 'This file is not an executable.');
    const result = runLaunchScript(spawnAcp + 'await acp.request("initialize", {}, 500);', launchRoot, invalid);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Unable to launch DSH runtime .*not-an-executable\.txt/);
  });

  console.log('\n[7] 注册表导出解析');
  check('★ 解析 .reg：转义的反斜杠/引号还原、按 section 分组', () => {
    const reg =
      '\uFEFFWindows Registry Editor Version 5.00\r\n\r\n' +
      '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\abc]\r\n' +
      '"DisplayName"="DeepSeek Harness"\r\n' +
      '"DisplayVersion"="0.2.2-rc.1"\r\n' +
      '"InstallLocation"="D:\\\\Tools\\\\dsh"\r\n' +
      '"DisplayIcon"="D:\\\\Tools\\\\dsh\\\\DeepSeek Harness.exe,0"\r\n' +
      '"EstimatedSize"=dword:00000400\r\n' +
      '"Quoted"="say \\"hi\\""\r\n';
    const [sec] = parseRegExport(reg);
    assert.equal(sec.values.DisplayName, 'DeepSeek Harness');
    assert.equal(sec.values.InstallLocation, 'D:\\Tools\\dsh');
    assert.equal(sec.values.DisplayIcon, 'D:\\Tools\\dsh\\DeepSeek Harness.exe,0');
    assert.equal(sec.values.Quoted, 'say "hi"');
    assert.equal(sec.values.EstimatedSize, undefined);
    if (process.platform === 'win32') {
      const system = join(root, 'registry-fixture');
      mkdirSync(join(system, 'System32'), { recursive: true });
      writeFileSync(join(system, 'System32', 'reg.exe'), '');
      const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import cp from 'node:child_process';
        import { syncBuiltinESMExports } from 'node:module';
        const files = [];
        cp.execFileSync = (_cmd, args) => { files.push(args[2]); };
        cp.execFile = (_cmd, args, _opts, callback) => { files.push(args[2]); callback(null, ''); };
        syncBuiltinESMExports();
        process.env.SystemRoot = process.argv[1];
        Date.now = () => 1000;
        const { discoverDsh, discoverDshAsync } = await import(${JSON.stringify(new URL('../src/dsh-locate.mjs', import.meta.url).href)});
        discoverDsh({ fresh: true });
        discoverDsh({ fresh: true });
        await Promise.all([discoverDshAsync({ fresh: true }), discoverDshAsync({ fresh: true })]);
        console.log(JSON.stringify(files));
      `, system], { env: { ...process.env, DSH_RUNTIME: '' }, encoding: 'utf8' });
      assert.equal(probe.status, 0, probe.stderr);
      const files = JSON.parse(probe.stdout);
      assert.equal(files.length, 12);
      assert.equal(new Set(files).size, files.length);
    }
  });

  console.log('\n[8] 异步发现与运行时探测');
  await checkAsync('probeRuntimeNodeAsync 识别本机 Node 且缺失路径返回 null', async () => {
    assert.equal(await probeRuntimeNodeAsync({ command: process.execPath, env: {} }), process.versions.node);
    assert.equal(await probeRuntimeNodeAsync({ command: join(root, 'missing-node'), env: {} }), null);
  });
  await checkAsync('applyRuntimeOverrideAsync 与同步版本行为一致', async () => {
    const [ok, desk] = await applyRuntimeOverrideAsync([nodeCand('>=1'), deskCand], process.execPath);
    assert.equal(ok.command, process.execPath);
    assert.equal(ok.runtime, 'custom');
    assert.equal(ok.runtimeOk, true);
    assert.deepEqual(desk, deskCand);
    const [tooNew] = await applyRuntimeOverrideAsync([nodeCand('>=999')], process.execPath);
    assert.equal(tooNew.runtimeOk, false);
  });
  await checkAsync('resolveDshAsync 显式 DSH_BIN 与同步版本一致', async () => {
    process.env.DSH_BIN = asarBin;
    delete process.env.DSH_RUNTIME;
    assert.deepEqual(await resolveDshAsync(), resolveDsh());
    delete process.env.DSH_BIN;
  });
  await checkAsync('discoverDshAsync 与同步 resolveDsh 共用缓存并发现新安装', async () => {
    const savedAppData = process.env.APPDATA;
    process.env.APPDATA = join(root, 'roaming');
    try {
      const list = await discoverDshAsync({ fresh: true });
      assert.ok(list.length > 0);
      assert.equal(list[0].version, '999.0.0-rc.3');
      assert.equal((await resolveDshAsync()).bin, list[0].bin);
      assert.equal(resolveDsh().bin, list[0].bin);
    } finally {
      if (savedAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = savedAppData;
    }
  });

  console.log('\n[9] 空探测结果不写入发现缓存（同步与异步）');
  const locateUrl = new URL('../src/dsh-locate.mjs', import.meta.url).href;
  const EMPTY_CACHE_PROBE = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    if (process.platform === 'win32') {
      process.env.SystemRoot = process.argv[4];
      process.env.windir = process.argv[4];
    }
    const { discoverDsh, discoverDshAsync } = await import(process.argv[1]);
    const appdata = process.argv[2];
    const mode = process.argv[3];
    const before = mode === 'sync' ? discoverDsh().length : (await discoverDshAsync()).length;
    const pkg = join(appdata, 'npm', 'node_modules', '@deepseek-ai', 'dsh');
    mkdirSync(join(pkg, 'lib'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.4.0-rc.2' }));
    writeFileSync(join(pkg, 'lib', 'bin.js'), '');
    const after = mode === 'sync' ? discoverDsh() : await discoverDshAsync();
    console.log(JSON.stringify({
      before,
      after: after.map((c) => ({ bin: c.bin, version: c.version })),
    }));
  `;
  const STALE_CACHE_PROBE = `
    import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    if (process.platform === 'win32') {
      process.env.SystemRoot = process.argv[4];
      process.env.windir = process.argv[4];
    }
    const { discoverDsh, discoverDshAsync } = await import(process.argv[1]);
    const appdata = process.argv[2];
    const pkg = join(appdata, 'npm', 'node_modules', '@deepseek-ai', 'dsh');
    const install = (version) => {
      mkdirSync(join(pkg, 'lib'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }));
      writeFileSync(join(pkg, 'lib', 'bin.js'), '');
    };
    const uninstall = () => rmSync(join(appdata, 'npm'), { recursive: true, force: true });
    const versions = (list) => list.map((c) => c.version);
    install('0.4.0-rc.1');
    const syncSeen = versions(discoverDsh({ fresh: true }));
    uninstall();
    const syncAfterFreshEmpty = discoverDsh({ fresh: true }).length;
    const syncAfterEmpty = discoverDsh().length;
    install('0.4.0-rc.2');
    const syncReinstalled = versions(discoverDsh());
    const asyncSeen = versions(await discoverDshAsync({ fresh: true }));
    uninstall();
    const asyncAfterFreshEmpty = (await discoverDshAsync({ fresh: true })).length;
    const asyncAfterEmpty = (await discoverDshAsync()).length;
    install('0.4.0-rc.2');
    const asyncReinstalled = versions(await discoverDshAsync());
    console.log(JSON.stringify({
      syncSeen, syncAfterFreshEmpty, syncAfterEmpty, syncReinstalled,
      asyncSeen, asyncAfterFreshEmpty, asyncAfterEmpty, asyncReinstalled,
    }));
  `;
  const makeIsolatedEnv = (base) => {
    const home = join(base, 'home');
    const appdata = join(base, 'appdata');
    const system = join(base, 'system');
    for (const dir of [home, appdata, system]) mkdirSync(dir, { recursive: true });
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      APPDATA: appdata,
      ProgramFiles: home,
      'ProgramFiles(x86)': home,
    };
    delete env.DSH_BIN;
    delete env.DSH_RUNTIME;
    return env;
  };
  const runLocateProbe = (script, base, mode) => {
    const appdata = join(base, 'appdata');
    const system = join(base, 'system');
    const result = spawnSync(process.execPath, [
      '--input-type=module', '-e', script, locateUrl, appdata, mode ?? '', system,
    ], {
      encoding: 'utf8',
      timeout: 20_000,
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: makeIsolatedEnv(base),
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout.trim());
  };
  const expectedBin = (base) =>
    join(base, 'appdata', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  check('★ 同步路径：空结果不缓存，安装后不传 fresh 立即发现', () => {
    const base = join(root, 'no-negative-cache-sync');
    const probe = runLocateProbe(EMPTY_CACHE_PROBE, base, 'sync');
    assert.equal(probe.before, 0);
    assert.deepEqual(probe.after, [{ bin: expectedBin(base), version: '0.4.0-rc.2' }]);
  });
  check('★ 异步路径独立子进程：空结果不缓存，安装后不传 fresh 立即发现', () => {
    const base = join(root, 'no-negative-cache-async');
    const probe = runLocateProbe(EMPTY_CACHE_PROBE, base, 'async');
    assert.equal(probe.before, 0);
    assert.deepEqual(probe.after, [{ bin: expectedBin(base), version: '0.4.0-rc.2' }]);
  });
  check('★ 已缓存候选随后消失：fresh 得到 [] 后不保留旧缓存，也不负缓存空结果', () => {
    const base = join(root, 'no-negative-cache-stale');
    const probe = runLocateProbe(STALE_CACHE_PROBE, base);
    assert.deepEqual(probe.syncSeen, ['0.4.0-rc.1']);
    assert.equal(probe.syncAfterFreshEmpty, 0);
    assert.equal(probe.syncAfterEmpty, 0);
    assert.deepEqual(probe.syncReinstalled, ['0.4.0-rc.2']);
    assert.deepEqual(probe.asyncSeen, ['0.4.0-rc.2']);
    assert.equal(probe.asyncAfterFreshEmpty, 0);
    assert.equal(probe.asyncAfterEmpty, 0);
    assert.deepEqual(probe.asyncReinstalled, ['0.4.0-rc.2']);
  });
} finally {
  if (savedBin === undefined) delete process.env.DSH_BIN;
  else process.env.DSH_BIN = savedBin;
  if (savedRuntime === undefined) delete process.env.DSH_RUNTIME;
  else process.env.DSH_RUNTIME = savedRuntime;
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n===== DSH 自动发现：通过 ${pass}，失败 ${fail} =====`);
process.exit(fail ? 1 : 0);
