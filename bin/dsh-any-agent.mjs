#!/usr/bin/env node
/**
 * dsh-any-agent 入口：以 MCP stdio 服务端方式运行，用 DSH (ACP) 作为后端。
 *
 * 环境变量：
 *   DSH_BIN                     DSH CLI 入口（默认自动识别：桌面版 → npm 全局 → npx 缓存）
 *   DSH_RUNTIME                 拉起 DSH 的可执行文件（默认：桌面版用其自带运行时，其余用本进程 node）
 *   DSH_MCP_PROFILE             驱动用的 DSH profile（默认 dsh-mcp）
 *   DSH_MCP_DAEMON              1 启用常驻进程（setup 默认开启，直接启动默认关闭）
 *   DSH_MCP_LIVE                实时事件流级别：detail（默认）| meta | off
 *   DSH_MCP_LANG                界面与工具语言：zh | en（默认跟随系统）
 *   DSH_MCP_STATE               会话注册表路径（默认 $DSH_HOME/.dsh-any-agent/conversations.json）
 *   DSH_MCP_PERMISSION          新建会话的默认权限档（默认 workspace-write）
 *   DSH_MCP_APPROVAL            本机审批上限（workspace-write 默认 auto-deny）
 *   DSH_MCP_REVIEW              调用方审核策略（默认 advisory；off 关闭自动审核单）
 *   DSH_MCP_REVIEWS_DIR         审核记录目录（默认 <状态文件同目录>/reviews）
 *   DSH_MCP_IDLE_TTL_MS         空闲多久回收会话进程（默认 600000 = 10 分钟；0 = 永不回收）
 *   DSH_MCP_MAX_LIVE            最多同时保活几个会话进程（默认 4；0 = 不限）
 *   DSH_MCP_PROMPT_TIMEOUT_MS   wait=true 时的等待上限（默认 0 = 不设超时）
 *   DSH_MCP_LOCK_STALE_MS       写锁登记多久没心跳算"持有者失联"（默认 90 秒）
 *   DSH_MCP_LOG                 silent(默认) | info | debug —— 日志级别
 *   DSH_MCP_LOG_STDERR          1 才转发 DSH 子树进程的原始 stderr（可能含思考内容）
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Dispatch CLI commands before loading the server so doctor can select its language.
 */
const argv = process.argv.slice(2);
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const standalone = new Map([
  ['setup', './setup.mjs'],
  ['restore', './restore.mjs'],
  ['workspaces', './dsh-any-agent-workspaces.mjs'],
]);
const subcommand = standalone.has(argv[0]) || ['doctor', 'watch', 'dashboard', 'daemon', 'team', 'wait'].includes(argv[0]);
const help = argv.includes('--help') || argv.includes('-h');
if (!subcommand && (argv.includes('--version') || argv.includes('-v'))) {
  process.stdout.write(version + '\n');
  process.exit(0);
}
if (!subcommand && help) {
  process.stdout.write(
    'dsh-any-agent ' + version + '\n\n' +
    'An MCP server that drives DeepSeek Harness (DSH) as a long-lived coding agent.\n' +
    'Runs as an MCP stdio server; normally launched by your MCP client, not by hand.\n\n' +
    'Usage:\n' +
    '  dsh-any-agent                 run the MCP server on stdio\n' +
    '  dsh-any-agent team on|off     enable/disable Agent Teams (writes settings.json)\n' +
    '  dsh-any-agent team status     show the effective team mode\n' +
    '  dsh-any-agent daemon status   list resident daemon processes and their status\n' +
    '  dsh-any-agent daemon stop     stop active resident daemon processes\n' +
    '  dsh-any-agent doctor [--json] [--lang zh|en] [--cwd <dir>]\n' +
    '                                               check DSH, profile, routing, and workspace ACL\n' +
    '  dsh-any-agent setup [--help]       configure MCP clients\n' +
    '  dsh-any-agent restore [--help]     restore client configuration backups\n' +
    '  dsh-any-agent workspaces [--help]  inspect or repair workspace registration\n' +
    '  dsh-any-agent watch [conv] [--running]   follow live runs in the terminal\n' +
    '  dsh-any-agent dashboard [--open] [--detach]   serve a read-only local dashboard\n' +
    '  dsh-any-agent dashboard --export <conv>      export the dashboard as HTML\n' +
    '  dsh-any-agent dashboard status|stop         manage the detached dashboard\n' +
    '  dsh-any-agent wait <target...> [--mode all|any] [--timeout <sec>] [--approval] [--json]\n' +
    '                                               wait for one or more completion sentinels\n' +
    '  dsh-any-agent --version       print the version and exit\n' +
    '  dsh-any-agent --help          this text\n\n' +
    'Register it with your client:\n' +
    '  dsh-any-agent-setup           detect clients and preview (writes nothing)\n' +
    '  dsh-any-agent-setup --yes     apply\n\n' +
    'Key environment variables (all optional):\n' +
    '  DSH_BIN                  path to @deepseek-ai/dsh/lib/bin.js; auto-detected\n' +
    '                           (desktop app -> npm global -> npx cache)\n' +
    '  DSH_RUNTIME              executable that launches DSH; auto (desktop app\'s own runtime)\n' +
    '  DSH_MCP_PROFILE          DSH profile to drive (default dsh-mcp)\n' +
    '  DSH_MCP_DAEMON           1 enables resident mode (setup default); direct launch defaults to off\n' +
    '  DSH_MCP_LANG             zh | en — interface and tool language (default: system locale)\n' +
    '  DSH_MCP_PERMISSION       danger-full-access | workspace-write | read-only\n' +
    '  DSH_MCP_APPROVAL         auto-allow | auto-deny | ask\n' +
    '  DSH_MCP_REVIEW           advisory (default) | off — caller review ticket on results\n' +
    '  DSH_MCP_LOG              silent (default) | info | debug\n' +
    '  DSH_MCP_LIVE             detail (default) | meta | off — live event stream for watch/dashboard\n\n' +
    'Docs: https://github.com/xmtlzzz/dsh-any-agent\n',
  );
  process.exit(0);
}

const script = standalone.get(argv[0]);
if (script) {
  const scriptPath = fileURLToPath(new URL(script, import.meta.url));
  const r = spawnSync(process.execPath, [scriptPath, ...argv.slice(1)], { stdio: 'inherit' });
  if (r.error) {
    process.stderr.write(`dsh-any-agent ${argv[0]}: ${r.error.message}\n`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}

async function doctor(args) {
  const json = args.includes('--json');
  let invalidLang = false;
  let invalidCwd = false;
  let cwd;
  let unknown;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--lang' || arg.startsWith('--lang=')) {
      const lang = arg === '--lang' ? args[i + 1] : arg.slice('--lang='.length);
      if (arg === '--lang' && lang && !lang.startsWith('-')) i++;
      if (lang === 'zh' || lang === 'en') process.env.DSH_MCP_LANG = lang;
      else invalidLang = true;
    } else if (arg === '--cwd' || arg.startsWith('--cwd=')) {
      let value = '';
      if (arg === '--cwd') {
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          value = next;
          i++;
        }
      } else {
        value = arg.slice('--cwd='.length);
      }
      if (!value || !value.trim()) invalidCwd = true;
      else cwd = value;
    } else if (arg !== '--json' && arg !== '--help' && arg !== '-h') {
      unknown ??= arg;
    }
  }
  const { L } = await import('../src/lang.mjs');
  const usage = L('用法', 'Usage') + ': dsh-any-agent doctor [--json] [--lang zh|en] [--cwd <dir>]\n';
  if (invalidLang || invalidCwd || unknown !== undefined) {
    const error = invalidLang
      ? L('--lang 必须指定 zh 或 en', '--lang requires zh or en')
      : invalidCwd
        ? L('--cwd 需要非空目录路径', '--cwd requires a non-empty directory path')
        : L(`未知选项: ${unknown}`, `Unknown option: ${unknown}`);
    if (json) process.stdout.write(JSON.stringify({ ok: false, verdict: 'error', error, checks: [] }) + '\n');
    else process.stderr.write(error + '\n' + usage);
    return 2;
  }
  if (help) {
    process.stdout.write(usage);
    return 0;
  }
  const { runDoctor } = await import('../src/doctor.mjs');
  const res = await runDoctor({ conversations: new Map(), hosts: new Map(), runtime: { mode: 'cli' } }, { cwd });
  process.stdout.write((json ? JSON.stringify(res.structured, null, 2) : res.text) + '\n');
  return res.structured.ok ? 0 : 1;
}

/**
 * `dsh-any-agent watch` / `dsh-any-agent dashboard`：只读查看 live 事件流（调用链）。
 * 独立进程，不启动 Hub、不碰写锁、不连 DSH —— 必须在启动 Hub 之前分派。
 */
if (argv[0] === 'watch' || argv[0] === 'dashboard') {
  const cli = await import('../src/live-cli.mjs');
  const code = argv[0] === 'watch' ? await cli.runWatch(argv.slice(1)) : await cli.runDashboard(argv.slice(1));
  process.exit(code);
}

/** `dsh-any-agent daemon status|stop`：查看或停止本机残留的常驻进程。 */
if (argv[0] === 'daemon') {
  const { L } = await import('../src/lang.mjs');
  const usage = L('用法', 'Usage') + ': dsh-any-agent daemon status|stop\n';
  if (help) {
    process.stdout.write(usage);
    process.exit(0);
  }
  const action = argv[1] ?? 'status';
  if (action === 'status') {
    const { listDaemons } = await import('../src/daemon-info.mjs');
    const { refreshRssMap, rssMb } = await import('../src/procstat.mjs');
    const list = listDaemons();
    let liveStats = list.map(() => null);
    if (list.some((d) => d.alive)) {
      const { queryDaemonStatus } = await import('../src/daemon.mjs');
      [, liveStats] = await Promise.all([
        refreshRssMap({ force: true }),
        Promise.all(list.map((d) => (d.alive ? queryDaemonStatus(d) : Promise.resolve(null)))),
      ]);
    }
    if (!list.length) {
      process.stdout.write(L('当前没有正在运行的常驻进程。\n', 'No resident daemon processes found.\n'));
    } else {
      process.stdout.write(L('常驻进程列表：\n', 'Resident daemon processes:\n'));
      for (const [i, d] of list.entries()) {
        const st = d.alive ? L('运行中', 'running') : L('已退出(残留信息文件)', 'stopped (stale info file)');
        const rss = d.alive ? rssMb(d.pid) : null;
        const live = liveStats[i];
        const fields = [
          d.id, `pid=${d.pid ?? '?'}`, `v${d.version ?? '?'}`, st,
          live != null && `clients=${live.clients}`,
          live != null && live.running > 0 && `running=${live.running}`,
          d.permission && `permission=${d.permission}`,
          d.profile && `profile=${d.profile}`,
          rss != null && `rss=${rss}MB`,
          d.started_at && `started=${d.started_at}`,
          d.log_file && `log=${d.log_file}`,
        ];
        process.stdout.write(`  ${fields.filter(Boolean).join('  ')}\n`);
      }
    }
    process.exit(0);
  }
  if (action === 'stop') {
    const { stopDaemons } = await import('../src/daemon.mjs');
    const { stopped, cleaned } = await stopDaemons();
    const forced = stopped.filter((d) => !d.graceful).length;
    const fallback = process.platform === 'win32' ? 'Process.Kill()' : 'SIGTERM';
    const suffix = forced
      ? L(`（其中 ${forced} 个未响应优雅关闭，已回退 ${fallback}）`, ` (${forced} did not respond to graceful shutdown; fell back to ${fallback})`)
      : '';
    process.stdout.write(L(
      `已停止 ${stopped.length} 个常驻进程${suffix}，清理 ${cleaned.length} 个残留信息文件。\n`,
      `Stopped ${stopped.length} daemon(s)${suffix} and cleaned ${cleaned.length} stale info file(s).\n`,
    ));
    process.exit(0);
  }
  process.stderr.write(usage);
  process.exit(2);
}

/**
 * `dsh-any-agent team on|off|status`
 *
 * 团队开关写 `<DSH_HOME>/.dsh-any-agent/settings.json`，不改客户端配置。
 * 优先级：环境变量 DSH_MCP_TEAM > 该文件 > 默认关。
 */
if (argv[0] === 'team') {
  const { L } = await import('../src/lang.mjs');
  const usage = L('用法', 'Usage') + ': dsh-any-agent team on|off|status\n';
  if (help) {
    process.stdout.write(usage);
    process.exit(0);
  }
  const { writeFileAtomic } = await import('../src/fs-atomic.mjs');
  const cfg = await import('../src/config.mjs');
  const readSettings = () => {
    try {
      const parsed = JSON.parse(readFileSync(cfg.TEAM_SETTINGS_FILE, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const writeSettings = (obj) => {
    writeFileAtomic(cfg.TEAM_SETTINGS_FILE, JSON.stringify(obj, null, 2) + '\n');
  };

  const action = argv[1] ?? 'status';
  if (action === 'on' || action === 'off') {
    const cur = readSettings();
    cur.team = action === 'on';
    writeSettings(cur);
    const version = cfg.resolveDshVersion() ?? L('未检测到', 'not detected');
    process.stdout.write(L(
      `团队模式已${action === 'on' ? '开启' : '关闭'}（${cfg.TEAM_SETTINGS_FILE}）。\nDSH 版本: ${version}（团队需要 >= 0.1.7-0）。\n`,
      `Team mode set to ${action} (${cfg.TEAM_SETTINGS_FILE}).\nDSH version: ${version} (team mode requires >= 0.1.7-0).\n`,
    ));
    if (cfg.TEAM_MODE_SOURCE === 'env') {
      process.stdout.write(
        L('⚠️ 环境变量 DSH_MCP_TEAM 优先级更高；请同时删除它，否则本次设置不会生效。\n',
          'DSH_MCP_TEAM overrides this setting. Unset it to use the saved setting.\n'),
      );
    }
    process.stdout.write(L('重新连接 MCP 服务（或重启客户端）后生效。\n', 'Reconnect the MCP server or restart the client to apply.\n'));
    process.exit(0);
  }
  if (action === 'status') {
    const file = readSettings();
    const { profile, backend } = cfg.resolveTeamProfile();
    process.stdout.write(
      L('团队模式状态：\n', 'Team mode status\n') +
        `  DSH_MCP_TEAM: ${process.env.DSH_MCP_TEAM ?? L('未设置', 'unset')}\n` +
        `  ${L('设置文件', 'Settings file')}: ${cfg.TEAM_SETTINGS_FILE} (team=${file.team ?? L('未设置', 'unset')})\n` +
        `  ${L('生效值', 'Effective')}: ${cfg.TEAM_MODE ? L('开', 'on') : L('关', 'off')} (${L('来源', 'source')}: ${cfg.TEAM_MODE_SOURCE})\n` +
        `  profile: ${profile}\n` +
        `  ${L('团队能力可用', 'Team capabilities available')}: ${backend ? L('是', 'yes') : L('否', 'no')}\n`,
    );
    process.exit(0);
  }
  process.stderr.write(usage);
  process.exit(2);
}

/**
 * `dsh-any-agent wait <target...>`：等完成哨兵（事件驱动 + 轮询兜底）。
 * 必须在 runServer() 之前分派：不启动 Hub、不连 DSH、不碰写锁。
 */
if (argv[0] === 'wait') {
  const { runWait } = await import('../src/wait-cli.mjs');
  process.exit(await runWait(argv.slice(1)));
}

if (argv[0] === 'doctor') process.exitCode = await doctor(argv.slice(1));
else await runServer();

/**
 * 三种运行方式（见 src/daemon.mjs）：
 *   --daemon            常驻进程本体（由转发进程以 detached 方式拉起，不要手动运行）；
 *   DSH_MCP_DAEMON=1    转发进程：连上（必要时拉起）常驻进程，只搬字节；起不来就退回下面的普通模式；
 *   默认                本进程就是 MCP stdio 服务端，客户端断开就收尾退出。
 */
async function runServer() {
  const { createLogger, DAEMON_MODE } = await import('../src/config.mjs');
  const { keepAliveOnRejection, runStdioServer } = await import('../src/boot.mjs');
  const log = createLogger();
  keepAliveOnRejection(log);
  if (argv[0] === '--daemon') {
    const { runDaemon } = await import('../src/daemon.mjs');
    await runDaemon({ log });
    return;
  }
  let daemonFallback = null;
  const proxied = DAEMON_MODE && (await (await import('../src/daemon.mjs')).runProxy({
    log,
    onFallback: (info) => { daemonFallback = info; },
  }));
  if (!proxied) await runStdioServer(log, { daemonFallback });
}
