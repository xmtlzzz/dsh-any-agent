/**
 * dsh-any-agent-setup 的回归测试。
 *
 * setup 会改别人的客户端配置文件，所以它比服务端本身更需要测试：
 * 一个会误写、误删、或者 dry-run 却真的写了的 setup，比没有 setup 更糟。
 *
 * 手法：把 HOME / USERPROFILE 指向临时目录，在沙箱里跑真实的 CLI。
 * 不需要 DSH、不需要模型，可以进 CI。
 *
 * 除了「文件写对了」，还必须验证「写进去的东西真能启动」。曾经漏掉这一
 * 条：Windows 上 process.execPath 是 C:\Program Files\nodejs\node.exe，
 * 经 cmd 传给 claude CLI 时没加引号，被拆成 "C:\Program" + 一个多余参数，
 * 配置看上去完全正确，客户端却报 CONNECTION_CLOSED。文件断言全绿而功能
 * 全废 —— 所以第 9 组会把写进配置的那条命令真的执行一遍。
 */

import { chmodSync, copyFileSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { makeSandboxHome, removeSandbox } from './sandbox-home.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP = join(HERE, '..', 'bin', 'setup.mjs');
const NODE = process.execPath;

let passed = 0, failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) { console.log('  \u2713 ' + name); passed++; }
  else { console.log('  \u2717 ' + name + (detail ? '  ' + detail : '')); failed++; }
};

/**
 * A throwaway HOME with the client configs we want present.
 *
 * 目录的创建与销毁都走 sandbox-home.mjs：那里会拒绝真实 HOME 和临时目录
 * 之外的位置。2026-10-29 就是少了这道守卫，一段临时脚本的 "沙箱" 实际
 * 指向了 ~，收尾的递归删除吃掉了 ~/.codex 的一部分。
 */
function sandbox(configs = {}) {
  return makeSandboxHome('dsh-setup-', configs);
}

function runSetup(home, args = [], bin = '/fake/dsh/bin.js') {
  const r = spawnSync(NODE, [SETUP, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, DSH_BIN: bin },
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const backupsIn = (dir) => existsSync(dir) ? readdirSync(dir).filter((f) => f.includes('.bak-dsh-')) : [];

// ── 1. dry-run 必须真的不写 ──────────────────────────────────────────

console.log('\n[1] dry-run writes nothing');
{
  const original = '{"mcpServers":{}}';
  const home = sandbox({ '.cursor/mcp.json': original });
  const before = readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8');

  const r = runSetup(home, ['--only', 'cursor']);

  const after = readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8');
  check('file is byte-identical after a dry run', after === before, after.slice(0, 80));
  check('no backup was created', backupsIn(join(home, '.cursor')).length === 0);
  check('it reported a preview', /would/i.test(r.out), r.out.split('\n')[0]);
  check('it said nothing was written', /nothing was written/i.test(r.out));
  check('exit code is 0', r.code === 0, String(r.code));

  removeSandbox(home);
}

// ── 2. --yes 写入，且保留既有条目 ────────────────────────────────────

console.log('\n[2] --yes writes and preserves what was already there');
{
  const home = sandbox({
    '.cursor/mcp.json': JSON.stringify({ mcpServers: { keep: { command: 'x', args: [] } } }, null, 2),
  });
  const r = runSetup(home, ['--yes', '--only', 'cursor']);
  const cfg = readJson(join(home, '.cursor', 'mcp.json'));

  check('existing entry survived', cfg.mcpServers.keep?.command === 'x');
  check('our entry was added', Boolean(cfg.mcpServers['dsh-any-agent']));
  check('entry carries a permission env', cfg.mcpServers['dsh-any-agent']?.env?.DSH_MCP_PERMISSION === 'workspace-write');
  check('a backup was created', backupsIn(join(home, '.cursor')).length === 1);
  check('exit code is 0', r.code === 0, String(r.code));

  removeSandbox(home);
}

// ── 3. 幂等 ──────────────────────────────────────────────────────────

console.log('\n[3] re-running is idempotent');
{
  const home = sandbox({ '.cursor/mcp.json': '{"mcpServers":{}}' });
  runSetup(home, ['--yes', '--only', 'cursor']);
  const first = readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8');
  const backupsAfterFirst = backupsIn(join(home, '.cursor')).length;

  const r = runSetup(home, ['--yes', '--only', 'cursor']);
  const second = readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8');

  check('second run changes nothing', first === second);
  check('second run added no backup', backupsIn(join(home, '.cursor')).length === backupsAfterFirst);
  check('second run reports already up to date', /already up to date/i.test(r.out), r.out.split('\n').find((l) => /skipped/.test(l)) ?? '');
  check('exit code is 0', r.code === 0, String(r.code));

  removeSandbox(home);
}

// ── 3b. --daemon / --no-daemon ───────────────────────────────────────

console.log('\n[3b] daemon mode defaults on, --no-daemon disables it, and re-running preserves it');
{
  const home = sandbox({ '.cursor/mcp.json': '{"mcpServers":{}}' });
  const file = join(home, '.cursor', 'mcp.json');
  const envOf = () => readJson(file).mcpServers['dsh-any-agent']?.env ?? {};
  const first = runSetup(home, ['--yes', '--only', 'cursor']);
  check('default install enables DSH_MCP_DAEMON=1', first.code === 0 && envOf().DSH_MCP_DAEMON === '1' && envOf().DSH_MCP_PERMISSION === 'workspace-write', JSON.stringify(envOf()));
  check('default header shows daemon on', /daemon\s*:\s*on/i.test(first.out), first.out.split('\n').slice(0, 8).join(' | '));
  const off = runSetup(home, ['--yes', '--only', 'cursor', '--no-daemon']);
  check('--no-daemon writes DSH_MCP_DAEMON=0', off.code === 0 && envOf().DSH_MCP_DAEMON === '0', JSON.stringify(envOf()));
  const rerun = runSetup(home, ['--yes', '--only', 'cursor']);
  check('re-running without daemon flags preserves DSH_MCP_DAEMON=0', rerun.code === 0 && envOf().DSH_MCP_DAEMON === '0', JSON.stringify(envOf()));
  const backOn = runSetup(home, ['--yes', '--only', 'cursor', '--daemon']);
  check('--daemon switches back to DSH_MCP_DAEMON=1', backOn.code === 0 && envOf().DSH_MCP_DAEMON === '1', JSON.stringify(envOf()));
  const clash = runSetup(home, ['--yes', '--only', 'cursor', '--daemon', '--no-daemon']);
  check('combining --daemon and --no-daemon exits 2', clash.code === 2, String(clash.code));

  removeSandbox(home);
}
{
  const home = sandbox({ '.codex/config.toml': '[mcp_servers.other]\ncommand = "x"\n' });
  const file = join(home, '.codex', 'config.toml');
  runSetup(home, ['--yes', '--only', 'codex', '--no-daemon']);
  const afterOff = readFileSync(file, 'utf8');
  const rerun = runSetup(home, ['--yes', '--only', 'codex']);
  check('Codex TOML preserves DSH_MCP_DAEMON="0" without duplicating keys on re-run',
    rerun.code === 0 && readFileSync(file, 'utf8') === afterOff && afterOff.includes('DSH_MCP_DAEMON = "0"') &&
    afterOff.split('DSH_MCP_DAEMON').length === 2, readFileSync(file, 'utf8'));
  removeSandbox(home);
}

// ── 4. --remove 只移除自己 ───────────────────────────────────────────

console.log('\n[4] --remove takes out only our entry');
{
  const home = sandbox({
    '.cursor/mcp.json': JSON.stringify({ mcpServers: { keep: { command: 'x', args: [] } } }, null, 2),
  });
  runSetup(home, ['--yes', '--only', 'cursor']);
  check('entry exists before removal', Boolean(readJson(join(home, '.cursor', 'mcp.json')).mcpServers['dsh-any-agent']));

  const r = runSetup(home, ['--remove', '--yes', '--only', 'cursor']);
  const cfg = readJson(join(home, '.cursor', 'mcp.json'));

  check('our entry is gone', cfg.mcpServers['dsh-any-agent'] === undefined);
  check('the other one is untouched', cfg.mcpServers.keep?.command === 'x');
  check('exit code is 0', r.code === 0, String(r.code));

  removeSandbox(home);
}

// ── 5. 坏 JSON 必须拒绝，且不破坏原文件 ──────────────────────────────

console.log('\n[5] a corrupt config is refused, not rewritten');
{
  const broken = '{ "mcpServers": { this is not json }';
  const home = sandbox({ '.cursor/mcp.json': broken });
  const r = runSetup(home, ['--yes', '--only', 'cursor']);
  const after = readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8');

  check('reported a failure', /not valid JSON/i.test(r.out), r.out.split('\n').find((l) => /FAIL/.test(l)) ?? '');
  check('exit code is non-zero', r.code !== 0, String(r.code));
  check('the broken file was left untouched', after === broken);
  check('no backup of a file we never wrote', backupsIn(join(home, '.cursor')).length === 0);

  removeSandbox(home);
}

// ── 6. 未安装的客户端被跳过 ──────────────────────────────────────────

console.log('\n[6] a client that is not installed is skipped');
{
  const home = sandbox({}); // 没有任何客户端配置
  const r = runSetup(home, ['--yes']);

  check('reported skipped clients', /skipped/i.test(r.out));
  check('nothing failed', /0 failed/i.test(r.out), r.out.split('\n').find((l) => /Summary/.test(l)) ?? '');
  check('exit code is 0', r.code === 0, String(r.code));

  removeSandbox(home);
}

console.log('\n[6b] unified setup prints the doctor hint after applying');
{
  const home = sandbox({ '.cursor/mcp.json': '{"mcpServers":{}}' });
  try {
    const cli = join(HERE, '..', 'bin', 'dsh-any-agent.mjs');
    const setup = (...args) => spawnSync(NODE, [cli, 'setup', '--home', home, '--only', 'cursor', ...args], {
      encoding: 'utf8',
      env: { ...process.env, DSH_BIN: '/fake/dsh/bin.js' },
    });
    const apply = setup('--yes');
    const hint = 'Next: run "dsh-any-agent doctor" to verify DSH, profile, and routing.';
    check('unified setup applies the config', apply.status === 0 && Boolean(readJson(join(home, '.cursor/mcp.json')).mcpServers['dsh-any-agent']));
    check('human apply output includes the hint directly after the summary', apply.status === 0
      && apply.stdout.split(/\r?\n/).some((line, i, lines) => line.startsWith('Summary: ') && lines[i + 1] === hint), apply.stdout);
    const machine = setup('--yes', '--json');
    const summary = JSON.parse(machine.stdout);
    check('unified setup preserves pure JSON stdout', machine.status === 0 && machine.stderr === '' && summary.ok && summary.mode === 'apply');
    const preview = setup();
    const remove = setup('--yes', '--remove');
    check('unified setup omits the hint in preview and remove mode', preview.status === 0 && remove.status === 0
      && !preview.stdout.includes(hint) && !remove.stdout.includes(hint));
  } finally {
    removeSandbox(home);
  }
}

// ── 7. Codex 的 TOML 段 ──────────────────────────────────────────────

console.log('\n[7] Codex TOML block is written, kept idempotent, and removed');
{
  const home = sandbox({
    '.codex/config.toml': '[mcp_servers.other]\ncommand = "x"\n',
  });
  runSetup(home, ['--yes', '--only', 'codex']);
  const written = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');

  check('our block is present', written.includes('[mcp_servers.dsh-any-agent]'));
  check('the unrelated block survived', written.includes('[mcp_servers.other]'));
  check('a backup was created', backupsIn(join(home, '.codex')).length === 1);

  const r2 = runSetup(home, ['--yes', '--only', 'codex']);
  check('second run is a no-op', readFileSync(join(home, '.codex', 'config.toml'), 'utf8') === written, r2.out.split('\n').find((l) => /skipped/.test(l)) ?? '');

  runSetup(home, ['--remove', '--yes', '--only', 'codex']);
  const removed = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  check('block removed', !removed.includes('[mcp_servers.dsh-any-agent]'));
  check('unrelated block still there', removed.includes('[mcp_servers.other]'));

  removeSandbox(home);
}

// ── 8. --version / --help 无副作用 ───────────────────────────────────

console.log('\n[8] --version and --help touch nothing');
{
  const home = sandbox({ '.cursor/mcp.json': '{"mcpServers":{}}' });
  const v = runSetup(home, ['--version']);
  const h = runSetup(home, ['--help']);

  check('--version prints a semver', /^\d+\.\d+\.\d+/m.test(v.out), v.out.trim());
  check('--help mentions the flags', /--yes/.test(h.out) && /--remove/.test(h.out));
  check('neither created a backup', backupsIn(join(home, '.cursor')).length === 0);
  check('the config is unchanged', readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8') === '{"mcpServers":{}}');

  removeSandbox(home);
}

// ── 9. 写进配置的命令必须真的能启动 ──────────────────────────────────

console.log('\n[9] the command written into the config actually starts');
{
  const home = sandbox({ '.cursor/mcp.json': '{"mcpServers":{}}' });
  runSetup(home, ['--yes', '--only', 'cursor']);

  const entry = readJson(join(home, '.cursor', 'mcp.json')).mcpServers['dsh-any-agent'];
  check('entry has a command', typeof entry?.command === 'string' && entry.command.length > 0, JSON.stringify(entry?.command));
  check('entry command exists on disk', existsSync(entry.command), entry.command ?? '');
  check('entry args point at the server entry point', Array.isArray(entry.args) && entry.args.some((a) => a.endsWith('dsh-any-agent.mjs')), JSON.stringify(entry.args));

  // Spawn it exactly as a client would: the command with those args, no shell.
  // This is the check that was missing when an unquoted "C:\Program Files"
  // path produced a config that looked right and could not start.
  if (entry?.command && Array.isArray(entry.args)) {
    const child = spawnSync(entry.command, entry.args, {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'setup-test', version: '1' } } }) + '\n',
      encoding: 'utf8',
      timeout: 20000,
      // 隔离状态/墓碑目录：绝不能因为一次 setup 测试写进真实的 ~/.dsh。
      env: {
        ...process.env,
        ...entry.env,
        // Probe the written stdio entry directly without leaving a detached daemon locking the sandbox.
        DSH_MCP_DAEMON: '0',
        DSH_MCP_LOG: 'silent',
        DSH_MCP_STATE: join(home, '.state.json'),
        DSH_HOME: join(home, '.dsh-home'),
      },
    });
    const line = (child.stdout || '').split('\n').find((l) => l.includes('"serverInfo"'));
    check('it answers initialize', Boolean(line), (child.stdout || '').slice(0, 120) || (child.stderr || '').slice(0, 120));
    if (line) {
      let info = null;
      try { info = JSON.parse(line).result?.serverInfo; } catch {}
      check('serverInfo names dsh-any-agent', info?.name === 'dsh-any-agent', JSON.stringify(info));
      check('serverInfo carries a version', typeof info?.version === 'string' && /^\d+\.\d+/.test(info.version), JSON.stringify(info?.version));
    }
  }

  removeSandbox(home);
}

// ── 10. 参数校验与权限位保留 ──────────────────────────────────────

console.log('\n[10] invalid --permission is rejected; file mode is preserved');
{
  const home = sandbox({ '.cursor/mcp.json': '{"mcpServers":{}}\n' });
  const p = join(home, '.cursor', 'mcp.json');
  const before = readFileSync(p, 'utf8');
  const bad = runSetup(home, ['--yes', '--only', 'cursor', '--permission', 'read_only']);
  check('invalid permission exits non-zero', bad.code === 2, 'exit ' + bad.code + ' ' + bad.out.split('\n')[0]);
  check('invalid permission writes nothing', readFileSync(p, 'utf8') === before);
  check('invalid permission creates no backup', backupsIn(join(home, '.cursor')).length === 0);

  let modeOk = true;
  if (platform() !== 'win32') {
    chmodSync(p, 0o600);
    runSetup(home, ['--yes', '--only', 'cursor']);
    modeOk = (statSync(p).mode & 0o777) === 0o600;
  }
  check('POSIX mode is preserved by setup (Windows: n/a)', modeOk, 'expected 0600');
  removeSandbox(home);
}

console.log('\n[11] repair refreshes the launch fields without replacing existing settings');
{
  const previousNode = JSON.stringify('/old machine/node');
  const previousArgs = JSON.stringify(['/old machine/dsh-any-agent.mjs']);
  const env = '{"DSH_MCP_PERMISSION":"read-only","DSH_MCP_DAEMON":"1","DSH_RUNTIME":"/custom/runtime"}';
  const cursor = '.cursor/mcp.json';
  const codex = '.codex/config.toml';
  const opencode = '.config/opencode/opencode.json';
  const zed = platform() === 'win32'
    ? 'Zed/settings.json'
    : platform() === 'darwin'
      ? 'Library/Application Support/Zed/settings.json'
      : '.config/zed/settings.json';
  const rows = {
    [cursor]: '{"mcpServers":{"dsh-any-agent":{"command":' + previousNode + ',"args":' + previousArgs + ',"env":' + env + '}}}',
    [codex]: '\uFEFF["mcp_servers"."dsh-any-agent"]\r\ncommand = ' + previousNode + ' # retain\r\nargs = ' + previousArgs +
      '\r\ntool_timeout_sec = 240.0\n\n["mcp_servers".\'dsh-any-agent\'.env]\nDSH_MCP_DAEMON = "1"\nDSH_MCP_APPROVAL = "ask"\n',
    [opencode]: '{"mcp":{"dsh-any-agent":{"type":"local","command":[' + previousNode + ',' + previousArgs.slice(1) +
      ',"enabled":false,"environment":' + env + '}}}',
    [zed]: '{"context_servers":{"dsh-any-agent":{"command":{"path":' + previousNode + ',"env":' + env + '}}}}',
    '.gemini/settings.json': '{"mcpServers":{}}',
  };
  const home = sandbox(rows);
  try {
    const read = (file) => readFileSync(join(home, file), 'utf8');
    const selected = ['--only', 'codex,cursor,opencode,zed,gemini'];
    const preview = runSetup(home, ['--repair', ...selected]);
    check('repair preview leaves every config unchanged', preview.code === 0 &&
      Object.entries(rows).every(([file, current]) => read(file) === current), preview.out);
    const applied = runSetup(home, ['--repair', '--yes', ...selected]);
    const currentNode = JSON.stringify(NODE);
    const currentArgs = JSON.stringify([join(HERE, '..', 'bin', 'dsh-any-agent.mjs')]);
    check('repair updates paths and preserves JSON settings, including an explicitly disabled entry',
      applied.code === 0 && read(cursor) === rows[cursor].replace(previousNode, currentNode).replace(previousArgs, currentArgs) &&
      read(opencode) === rows[opencode].replace(previousNode, currentNode).replace(previousArgs.slice(1), currentArgs.slice(1)), applied.out);
    check('repair preserves TOML env, comments, BOM, timeout and line endings',
      read(codex) === rows[codex].replace(previousNode, currentNode).replace(previousArgs, currentArgs), read(codex));
    check('repair adds args to an existing nested Zed command while preserving its env',
      read(zed) === rows[zed].replace(previousNode, currentNode).replace(env + '}', env + ', "args": ' + currentArgs + '}'), read(zed));
    check('repair skips clients without an existing entry', read('.gemini/settings.json') === rows['.gemini/settings.json']);
    const backups = backupsIn(join(home, '.cursor'));
    const again = runSetup(home, ['--repair', '--yes', ...selected]);
    check('repair backs up the original and is idempotent', again.code === 0 && backups.length === 1 &&
      readFileSync(join(home, '.cursor', backups[0]), 'utf8') === rows[cursor] &&
      backupsIn(join(home, '.cursor')).length === 1, again.out);
    const conflict = runSetup(home, ['--repair', '--yes', '--daemon', ...selected]);
    check('repair rejects flags that would rewrite existing settings', conflict.code === 2 && runSetup(home, ['--repair', '--yes', '--no-daemon', ...selected]).code === 2);
    const invalid = runSetup(home, ['--repair', '--reset-env', '--json']);
    check('invalid reset combinations return the JSON error contract', invalid.code === 2 && JSON.parse(invalid.out).mode === 'error');
    const update = runSetup(home, ['--yes', '--daemon', ...selected]);
    check('regular setup preserves custom environment in JSON, nested Zed, opencode and TOML', update.code === 0 &&
      [cursor, zed, opencode].every(file => read(file).includes('/custom/runtime')) &&
      read(codex).includes('DSH_MCP_APPROVAL = "ask"'), update.out);
    const repeat = runSetup(home, ['--yes', '--daemon', ...selected]);
    check('preserving environment is idempotent', repeat.code === 0 && /Summary: 0 changed/.test(repeat.out));
    const keepBin = runSetup(home, ['--yes', '--daemon', ...selected], '');
    check('reinstall without DSH_BIN keeps the configured path in all client formats', keepBin.code === 0 &&
      [cursor, zed, opencode, codex].every(file => read(file).includes('/fake/dsh/bin.js')));
    const setBin = runSetup(home, ['--yes', '--daemon', ...selected], '/changed/entry.js');
    check('an explicit DSH_BIN replaces the configured path', setBin.code === 0 &&
      [cursor, zed, opencode, codex].every(file => read(file).includes('/changed/entry.js') && !read(file).includes('/fake/dsh/bin.js')));
    const reset = runSetup(home, ['--yes', '--reset-env', ...selected]);
    check('explicit reset clears custom settings', reset.code === 0 &&
      [cursor, zed, opencode].every(file => !read(file).includes('/custom/runtime')) &&
      !read(codex).includes('DSH_MCP_APPROVAL'), reset.out);
  } finally {
    removeSandbox(home);
  }
}

{
  const file = '.codex/config.toml';
  for (const original of [
    '[mcp_servers]\ndsh-any-agent = { command = "old", args = ["a", "b"], env = { CUSTOM = "a,b}#", DSH_MCP_LOG = "debug" } }\n',
    '[mcp_servers.dsh-any-agent]\ncommand = "old"\nenv.CUSTOM = "a,b}#"\nenv.DSH_MCP_LOG = "debug"\n',
  ]) {
    const home = sandbox({ [file]: original });
    try {
      const result = runSetup(home, ['--yes', '--only', 'codex']);
      const contents = readFileSync(join(home, file), 'utf8');
      check('inline and dotted TOML keep custom values with delimiters and refresh managed values',
        result.code === 0 && contents.includes('"a,b}#"') && !contents.includes('"debug"'), result.out);
    } finally { removeSandbox(home); }
  }
  for (const bad of ['123', '{ a = 1 }']) {
    const original = '[mcp_servers]\ndsh-any-agent = { command = "old", env = { BAD = ' + bad + ' } }\n';
    const home = sandbox({ [file]: original });
    try {
      const result = runSetup(home, ['--yes', '--only', 'codex']);
      check('setup rejects a non-string inline TOML environment value without changing the file',
        result.code !== 0 && result.out.includes('--reset-env') && readFileSync(join(home, file), 'utf8') === original, result.out);
    } finally { removeSandbox(home); }
  }
  const neighbor = '["mcp_servers.dsh-any-agent"]\nkeep = true\n';
  const quoted = '["mcp_servers"."dsh-any-agent"]\ncommand = "old"\n';
  const home = sandbox({ [file]: quoted + neighbor });
  try {
    const installed = runSetup(home, ['--yes', '--only', 'codex']);
    const contents = readFileSync(join(home, file), 'utf8');
    check('setup replaces the quoted Codex table exactly once and preserves literal dots',
      installed.code === 0 && !contents.includes(quoted) && contents.includes(neighbor) &&
      contents.split('[mcp_servers.dsh-any-agent]').length === 2);
    const removed = runSetup(home, ['--yes', '--remove', '--only', 'codex']);
    check('uninstall leaves the unrelated table intact', removed.code === 0 && readFileSync(join(home, file), 'utf8') === neighbor);
  } finally { removeSandbox(home); }
}

{
  const file = '.codex/config.toml';
  const original = '[model_providers.example]\nname = "example"\r\n';
  const home = sandbox({ [file]: original });
  try {
    const installed = runSetup(home, ['--only=codex', '--yes']);
    const result = readFileSync(join(home, file), 'utf8');
    const removed = runSetup(home, ['--only=codex', '--remove', '--yes']);
    check('Codex install and uninstall preserve mixed line endings in neighboring settings',
      installed.code === 0 && result.startsWith(original) && removed.code === 0 && readFileSync(join(home, file), 'utf8') === original);
  } finally { removeSandbox(home); }
}

for (const header of ['[projects."D:/app/[slug]"]', "[[projects.'D:/app/[slug]']]"]) {
  const neighbor = header + ' # project settings\r\ntrust_level = "trusted"\r\n';
  const file = '.codex/config.toml';
  const home = sandbox({ [file]: '[mcp_servers.dsh-any-agent]\r\ncommand = "old"\r\n' + neighbor });
  try {
    const removed = runSetup(home, ['--remove', '--yes', '--only', 'codex']);
    check('uninstall preserves the adjacent quoted table ' + header,
      removed.code === 0 && readFileSync(join(home, file), 'utf8') === neighbor);
  } finally { removeSandbox(home); }
}

{
  const file = '.cursor/mcp.json';
  const oldest = file + '.bak-dsh-2026-10-01';
  const configs = { [file]: '{"current":true}' };
  for (let day = 1; day <= 20; day++) {
    configs[file + '.bak-dsh-2026-10-' + String(day).padStart(2, '0')] = JSON.stringify({ day });
  }
  const home = sandbox(configs);
  try {
    const restore = spawnSync(NODE, [join(HERE, '../bin/restore.mjs'), '--home', home,
      '--file', join(home, oldest), '--json'], { encoding: 'utf8', env: { ...process.env, DSH_MCP_BACKUP_KEEP: '20' } });
    const safety = JSON.parse(restore.stdout).results[0].safety;
    check('restore reads the oldest selected backup before rotating a full set', restore.status === 0 &&
      readFileSync(join(home, file), 'utf8') === configs[oldest], restore.stderr);
    check('successful restore keeps a safety copy and respects the retention limit',
      readFileSync(safety, 'utf8') === configs[file] && backupsIn(dirname(safety)).length === 20);
  } finally { removeSandbox(home); }
}

{
  const oldPath = '.gemini/antigravity/mcp_config.json';
  const original = '{"mcpServers":{"dsh-any-agent":{"command":"old"}}}';
  const home = sandbox({ [oldPath]: original });
  try {
    const removed = runSetup(home, ['--home', home, '--only', 'antigravity', '--remove', '--yes', '--json']);
    const backup = JSON.parse(removed.out).clients.find(c => c.id === 'antigravity').backup;
    const restore = (...args) => spawnSync(NODE, [join(HERE, '../bin/restore.mjs'), '--home', home, '--json', ...args], { encoding: 'utf8' });
    const target = join(home, oldPath);
    check('restore discovers the legacy Antigravity backup after uninstall removes its target',
      !existsSync(target) && JSON.parse(restore('--list').stdout).backups.some(b => b.file === backup && b.target === target));
    check('--latest selects the original Antigravity path', JSON.parse(restore('--latest', '--dry-run').stdout).results[0].target === target);
    check('--file restores the legacy config in place', restore('--file', backup).status === 0 && readFileSync(target, 'utf8') === original);
  } finally { removeSandbox(home); }
}

for (const text of [
  '{"mcpServers":{"dsh-any-agent":{} /* keep comment */, "other":{"command":"ok"}}}',
  '{"mcpServers":{"other":{"command":"ok"}, // keep comment\n "dsh-any-agent":{}}}',
  '{"mcpServers":{"other":{"command":"ok"}, /* keep comment */ "dsh-any-agent":{}, "last":{}}}',
]) {
  const file = '.cursor/mcp.json';
  const home = sandbox({ [file]: text });
  try {
    const result = runSetup(home, ['--remove', '--yes', '--only', 'cursor']);
    const after = readFileSync(join(home, file), 'utf8');
    const parsed = JSON.parse(after.replace(/\/\*[^*]*\*\/|\/\/[^\n]*/g, ''));
    check('removal preserves comments and the remaining JSONC properties', result.code === 0 &&
      after.includes('keep comment') && parsed.mcpServers.other.command === 'ok' &&
      !('dsh-any-agent' in parsed.mcpServers) && ('last' in parsed.mcpServers) === text.includes('"last"'));
  } finally { removeSandbox(home); }
}

{
  const file = '.cursor/mcp.json';
  const home = sandbox({ [file]: '{}' });
  const restore = (...args) => spawnSync(NODE, [join(HERE, '../bin/restore.mjs'), '--home=' + home, ...args, '--json'], {
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  try {
    for (const args of [['--only'], ['--clients='], ['--only=,'], ['--permission', '--yes'], ['--home='], ['--remvoe'], ['--dryrun'], ['cursor']]) {
      const result = runSetup(home, ['--yes', ...args, '--json']);
      const error = JSON.parse(result.out);
      check('setup rejects ' + args.join(' '), result.code === 2 && !error.ok && error.mode === 'error' && Boolean(error.error));
    }
    check('invalid setup flags preserve every target', readFileSync(join(home, file), 'utf8') === '{}' && !backupsIn(join(home, '.cursor')).length);
    for (const args of [['--file'], ['--stamp='], ['--home', '--latest'], ['--dryrun'], ['extra']]) {
      const result = restore('--latest', ...args);
      check('restore rejects ' + args.join(' '), result.status === 2 && Boolean(JSON.parse(result.stdout).error));
    }
    const empty = restore('--latest', '--dry-run');
    check('empty restore preview emits a JSON result', empty.status === 0 &&
      JSON.stringify(JSON.parse(empty.stdout)) === '{"ok":true,"dryRun":true,"results":[]}');
    const apply = runSetup(home, ['--home=' + home, '--clients=cursor', '--permission=read-only', '--yes', '--json']);
    const backup = JSON.parse(apply.out).clients.find(c => c.id === 'cursor').backup;
    check('equals syntax applies to the selected client', apply.code === 0 &&
      readJson(join(home, file)).mcpServers['dsh-any-agent'].env.DSH_MCP_PERMISSION === 'read-only');
    chmodSync(join(home, file), 0o400);
    const path = relative(process.cwd(), backup);
    const r = restore('--file=' + (platform() === 'win32' ? path.toUpperCase() : path));
    check('relative backup restores read-only target and preserves its mode', r.status === 0 &&
      !(statSync(join(home, file)).mode & 0o200) && readFileSync(join(home, file), 'utf8') === '{}');
    const prefix = backup.split('.bak-dsh-').pop().slice(0, 4);
    copyFileSync(backup, backup + '-2');
    const ambiguous = restore('--stamp=' + prefix);
    check('ambiguous stamp refuses to restore a target twice', ambiguous.status === 1 && Boolean(JSON.parse(ambiguous.stdout).error) &&
      backupsIn(join(home, '.cursor')).filter(name => name.includes('pre-restore-')).length === 1);
  } finally { chmodSync(join(home, file), 0o600); removeSandbox(home); }
}

console.log('\n===== setup regression: passed ' + passed + ', failed ' + failed + ' =====');
process.exit(failed ? 1 : 0);
