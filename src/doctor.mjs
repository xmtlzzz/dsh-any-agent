/**
 * dsh_doctor：只读体检（DSH 可执行文件与版本、profile、状态文件、runs/locks 目录、
 * live 事件流、孤儿锁、会话数与 RSS、生效配置）。只报告，不修改任何东西
 * （目录可写性用一个临时探测文件，写完立刻删掉）。
 *
 * 从 tools.mjs 拆出来：它是处理器表里最长的一项，且只依赖 `hub` 的两个只读字段
 * （conversations / hosts）与一批探测函数。返回值形状与原处理器一致：
 * `{ structured: { ok, verdict, checks }, text }`。
 */

import { inspectDshStorageLayout } from './dsh-contract.mjs';
import { listDaemons } from './daemon-info.mjs';
import { readdirSync, statSync } from 'node:fs';
import { inspectRegistryLock, readRegistry } from './registry.mjs';
import { join } from 'node:path';
import {
  DEFAULT_PERMISSION,
  DEFAULT_REASONING_EFFORT,
  DSH_HOME,
  IDLE_TTL_MS,
  MAX_LIVE,
  MAX_RSS_MB,
  REVIEWS_DIR,
  RUNS_DIR,
  SHARED_PROCESS,
  STATE_FILE,
  TEAM_MODE,
  DAEMON_IDLE_MS,
  DAEMON_MODE,
  STALL_MS,
  TURN_MAX_MS,
  WATCHDOG_AFTER_MS,
  dshVersionStatus,
  probeWritableDir,
  resolveTeamProfile,
} from './config.mjs';
import {
  SOURCE_LABEL,
  discoverDshAsync,
  isNpxCachePath,
  probeRuntimeNodeAsync,
  resolveDshAsync,
  satisfiesNodeRange,
} from './dsh-locate.mjs';
import { inspectProfile } from './bootstrap.mjs';
import { listOrphans, LOCKS_DIR } from './locks.mjs';
import { refreshRssMap, rssMb } from './procstat.mjs';
import { liveSettings } from './live.mjs';
import { L } from './lang.mjs';
import { checkForUpdate } from './update-check.mjs';
import { inspectWorktrees, WORKTREES_DIR } from './worktree.mjs';
import { missingRegisteredSessions } from './workspace.mjs';
import { inspectWindowsWorkspaceAcl } from './win-acl.mjs';

/** DSH 来源的英文叫法（中文用 dsh-locate 的 SOURCE_LABEL）。 */
const SOURCE_LABEL_EN = { env: 'DSH_BIN', desktop: 'desktop app', global: 'npm global', npx: 'npx cache' };
const sourceLabel = (source) => L(SOURCE_LABEL[source] ?? source, SOURCE_LABEL_EN[source] ?? source);

/** live 目录占用超过这个值就提醒（TTL 正常时远到不了）。 */
const STORAGE_WARN_BYTES = 500 * 1024 * 1024;

/**
 * 体检 live 事件流：级别、目录可写、会话数、占用、最近一条事件的时间。
 * 返回 `[status, detail, fix]`，供 add('live', …) 使用。
 */
export function inspectLive({ dir = liveSettings().dir, level = liveSettings().level, now = Date.now() } = {}) {
  if (level === 'off') {
    return [
      'ok',
      L(
        `已关闭（DSH_MCP_LIVE=off）：watch / dashboard 看不到新的派活；目录 ${dir}`,
        `off (DSH_MCP_LIVE=off): watch / dashboard will not see new work; directory ${dir}`,
      ),
      null,
    ];
  }
  try {
    probeWritableDir(dir);
  } catch (e) {
    return [
      'warn',
      L(
        `级别=${level}，但目录不可写：${dir}（${e.message}）—— 派活不受影响，只是 watch / dashboard 看不到事件`,
        `level=${level}, but the directory is not writable: ${dir} (${e.message}) -- dispatching still works, watch / dashboard just see no events`,
      ),
      L('检查权限，或用 DSH_MCP_LIVE_DIR 指向可写目录', 'check permissions, or point DSH_MCP_LIVE_DIR at a writable directory'),
    ];
  }
  let convs = 0;
  let bytes = 0;
  let newest = 0;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    convs++;
    let files;
    try {
      files = readdirSync(join(dir, ent.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile()) continue;
      try {
        const st = statSync(join(dir, ent.name, f.name));
        bytes += st.size;
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      } catch {
        /* 正在滚动 / 被清理：跳过 */
      }
    }
  }
  const mb = (bytes / 1024 / 1024).toFixed(1);
  const age = newest ? Math.round((now - newest) / 60000) : null;
  const last = newest
    ? age < 1
      ? L('最近一条事件：刚刚', 'last event: just now')
      : L(`最近一条事件：${age} 分钟前`, `last event: ${age} min ago`)
    : L('还没有任何事件', 'no events yet');
  const big = bytes > STORAGE_WARN_BYTES;
  return [
    big ? 'warn' : 'ok',
    L(`级别=${level}，${dir}，${convs} 个会话，${mb}MB；${last}`, `level=${level}, ${dir}, ${convs} conversation(s), ${mb}MB; ${last}`),
    big
      ? L(
          '占用偏大：检查 DSH_MCP_SENTINEL_TTL_MS 是否被设成 0（关闭清理），或改用 DSH_MCP_LIVE=meta',
          'large: check whether DSH_MCP_SENTINEL_TTL_MS is 0 (cleanup disabled), or switch to DSH_MCP_LIVE=meta',
        )
      : null,
  ];
}

const MULTIPLE_DAEMONS_FIX = L('运行 dsh-any-agent daemon status，检查 DSH_MCP_DAEMON_IGNORE_ENV。',
  'Run dsh-any-agent daemon status and review DSH_MCP_DAEMON_IGNORE_ENV.');

function inspectCliDaemons() {
  const daemons = listDaemons();
  const aliveDaemons = daemons.filter((d) => d.alive);
  const staleCount = daemons.length - aliveDaemons.length;
  const staleNote = staleCount
    ? L(`；残留信息文件：${staleCount}`, `; stale info files: ${staleCount}`)
    : '';
  if (aliveDaemons.length > 1) {
    const detail = L(`活动常驻进程数：${aliveDaemons.length}`, `active daemons: ${aliveDaemons.length}`);
    return /** @type {const} */ (['warn', detail + staleNote, MULTIPLE_DAEMONS_FIX]);
  }
  const daemon = aliveDaemons[0];
  const mode = `DSH_MCP_DAEMON=${DAEMON_MODE ? 'on' : 'off'}`;
  const detail = daemon
    ? L('活动常驻进程', 'active resident daemon') + ` (id=${daemon.id}, pid=${daemon.pid}, version=${daemon.version ?? '?'})`
    : L(`没有活动常驻进程（${mode}）`, `no active resident daemon (${mode})`);
  const fix = staleCount && !daemon
    ? L('运行 dsh-any-agent daemon stop 清理残留信息文件', 'Run dsh-any-agent daemon stop to clean up stale info files')
    : null;
  return /** @type {const} */ (['ok', detail + staleNote, fix]);
}

/**
 * @param {any} hub
 * @param {{ cwd?: string | null, platform?: NodeJS.Platform | string, exec?: any }} [options]
 */
export async function runDoctor(hub, { cwd = undefined, platform = undefined, exec = undefined } = {}) {
  /** @type {import('./types.mjs').DoctorCheck[]} */
  const checks = [];
  const add = (id, status, detail, fix = null) => checks.push({ id, status, detail, fix });
  /** @type {import('./types.mjs').HubRuntime} */
  const rt = hub.runtime ?? { mode: 'direct' };
  let registeredConversations = [];
  let dshVersion = null;

  try {
    // 体检总是重新探测（不吃 60 秒缓存）：用户刚装/升级完桌面版就来查，必须看到新结果。
    const all = await discoverDshAsync({ fresh: true });
    const dsh = await resolveDshAsync();
    const { bin, version } = dsh;
    dshVersion = version ?? null;
    const fromNpx = isNpxCachePath(bin);
    add(
      'dsh_bin',
      fromNpx ? 'warn' : 'ok',
      `${bin}${version ? ` (DSH ${version})` : ''}` +
        L(`；来源=${sourceLabel(dsh.source)}；运行时=`, `; source=${sourceLabel(dsh.source)}; runtime=`) +
        (dsh.runtime === 'node' ? `node ${process.versions.node}` : dsh.command) +
        (fromNpx ? L(' —— 位于 npx 缓存，清缓存后会失效', ' -- inside the npx cache, gone once the cache is cleaned') : ''),
      fromNpx
        ? L(
            '安装 DeepSeek Harness 桌面版（会被自动识别），或 npm i -g @deepseek-ai/dsh',
            'install the DeepSeek Harness desktop app (detected automatically), or npm i -g @deepseek-ai/dsh',
          )
        : null,
    );

    // DSH 的 engines.node 与实际拉起它的运行时是否匹配（0.2.2 起至少 >= 24.9，0.2.3-alpha.1 起 ^24.22.3 || >=26.13.1）。
    const runtimeNode = await probeRuntimeNodeAsync(dsh);
    const engOk = satisfiesNodeRange(dsh.enginesNode, runtimeNode);
    add(
      'dsh_runtime',
      engOk === false ? 'fail' : runtimeNode ? 'ok' : 'warn',
      L(
        `运行时 Node ${runtimeNode ?? '未知'}，DSH 要求 ${dsh.enginesNode ?? '未声明'}`,
        `runtime Node ${runtimeNode ?? 'unknown'}, DSH requires ${dsh.enginesNode ?? 'nothing declared'}`,
      ) + (engOk === false ? L('，该运行时无法启动 DSH', ', this runtime cannot start DSH') : ''),
      engOk === false
        ? dsh.runtime === 'node'
          ? L(
              '安装桌面版（自带满足要求的运行时，会被优先选用），或升级本机 Node，或用 DSH_RUNTIME 指定一个满足要求的 node',
              'install the desktop app (it bundles a runtime that qualifies and is preferred), upgrade the local Node, or point DSH_RUNTIME at a node that qualifies',
            )
          : L('更新桌面版，或用 DSH_RUNTIME 指定一个满足要求的 node', 'update the desktop app, or point DSH_RUNTIME at a node that qualifies')
        : runtimeNode ? null : L('检查运行时是否可执行，并能报告 Node 版本', 'check that the runtime is executable and can report its Node version'),
    );

    // GUI（桌面版）与本服务是不是同一份 DSH：两边共用 ~/.dsh 会话存储。
    const desktops = all.filter((c) => c.source === 'desktop');
    if (desktops.length === 0) {
      add('dsh_desktop', 'ok', L('未发现 DeepSeek Harness 桌面版（不影响使用）', 'DeepSeek Harness desktop app not found (not required)'));
    } else {
      const gui = desktops[0];
      const same = Boolean(version) && gui.version === version;
      add(
        'dsh_desktop',
        same ? 'ok' : 'warn',
        L(`桌面版 ${gui.version ?? '?'}（${gui.installDir}）`, `desktop app ${gui.version ?? '?'} (${gui.installDir})`) +
          (same
            ? L('，与本服务所用 DSH 一致', ', the same DSH this server uses')
            : L(
                `；本服务用的是 ${version ?? '?'}（${sourceLabel(dsh.source)}）—— 两者共用 ~/.dsh 会话，版本不一致时新版本写的会话可能被旧版本 resume`,
                `; this server uses ${version ?? '?'} (${sourceLabel(dsh.source)}) -- both share the ~/.dsh sessions, so a session written by the newer version may be resumed by the older one`,
              )),
        same
          ? null
          : dsh.source === 'env'
            ? L('去掉 DSH_BIN 让服务自动选用桌面版，或把 DSH_BIN 指向同版本', 'unset DSH_BIN so the server picks the desktop app, or point DSH_BIN at the same version')
            : L('升级/统一两边的 DSH 版本', 'bring both DSH installs to the same version'),
      );
    }
    if (all.length > 1 || (dsh.source === 'env' && all.length > 0)) {
      const candidates = all.map((c) => {
        const picked = c.source === dsh.source && c.bin === bin;
        return `${sourceLabel(c.source)} ${c.version ?? '?'}${picked ? L('（自动选用）', ' (picked)') : ''}`;
      });
      if (dsh.source === 'env') candidates.unshift(L(`已使用 DSH_BIN=${bin}`, `using DSH_BIN=${bin}`));
      add('dsh_candidates', 'ok', candidates.join(L('；', '; ')));
    }

    const vs = dshVersionStatus(version);
    add(
      'dsh_version',
      vs.status,
      `${vs.level}: ${L(vs.note, vs.noteEn)}`,
      vs.status === 'ok'
        ? null
        : vs.level === 'unverified'
          ? L(
              '对照 docs/zh/compatibility.md；升级后跑一遍 npm test，必要时 npm run test:all',
              'see docs/en/compatibility.md; after upgrading run npm test, and npm run test:all if needed',
            )
          : L('升级到 DSH 0.1.7-rc.1 及以上', 'upgrade to DSH 0.1.7-rc.1 or newer'),
    );
  } catch (e) {
    const runtimeInvalid = e.code === 'DSH_RUNTIME_INVALID';
    add(
      runtimeInvalid ? 'dsh_runtime' : 'dsh_bin',
      'fail',
      e.message,
      runtimeInvalid
        ? L('让 DSH_RUNTIME 指向 Node 可执行文件，或移除覆盖以使用默认运行时', 'point DSH_RUNTIME at a Node executable, or remove the override to use the default runtime')
        : L(
          '安装 DeepSeek Harness 桌面版（自动识别），或设置 DSH_BIN 指向 @deepseek-ai/dsh/lib/bin.js',
          'install the DeepSeek Harness desktop app (detected automatically), or point DSH_BIN at @deepseek-ai/dsh/lib/bin.js',
        ),
    );
  }

  const storage = inspectDshStorageLayout(DSH_HOME);
  add('dsh_storage', storage.status, L(storage.detailZh, storage.detailEn), L(storage.fixZh, storage.fixEn));

  const { profile, backend } = resolveTeamProfile(dshVersion);
  try {
    const p = inspectProfile(profile);
    add(
      'profile',
      p.exists ? (p.drifted ? 'warn' : 'ok') : 'warn',
      `${p.dir} exists=${p.exists} managed=${p.managed} drifted=${p.drifted} routes=${p.routes.join(',') || 'none'}`,
      p.exists ? null : L('让服务首启自动创建，或运行 dsh-any-agent-setup', 'let the server create it on first start, or run dsh-any-agent-setup'),
    );
  } catch (e) {
    add('profile', 'fail', e.message);
  }

  try {
    const raw = readRegistry(STATE_FILE);
    if (rt.mode === 'cli') registeredConversations = Array.isArray(raw?.conversations) ? raw.conversations : [];
    if (!raw) add('state', 'warn', STATE_FILE, L('首次保存时自动创建', 'created on first save'));
    else add(
      'state',
      raw.version === 1 ? 'ok' : 'warn',
      `${STATE_FILE} version=${raw.version} conversations=${raw.conversations?.length ?? 0}`,
    );
  } catch (e) {
    add('state', 'fail', e.message, L('检查文件或从备份恢复', 'check the file or restore a backup'));
  }

  try {
    const lock = inspectRegistryLock(STATE_FILE);
    const healthy = lock.state === 'absent' || (lock.state === 'held' && lock.ageMs < 5000);
    const fix = ['empty', 'dead', 'reused'].includes(lock.state)
      ? L('下次写注册表时会重新获取这把锁', 'The next registry write will reclaim this lock')
      : L('检查锁目录和持有进程，等待正在进行的写入完成', 'Inspect the lock directory and owner process, and allow active writes to finish');
    add('registry_lock', healthy ? 'ok' : 'warn', [STATE_FILE + '.lock', lock.state,
      lock.pid && `PID ${lock.pid}`, lock.ageMs != null && `${Math.round(lock.ageMs / 1000)}s`].filter(Boolean).join(' · '), healthy ? null : fix);
  } catch (e) {
    add('registry_lock', 'warn', e.message, L('检查锁目录的访问权限', 'Check access to the registry lock directory'));
  }

  for (const [id, dir] of [
    ['runs_dir', RUNS_DIR],
    ['reviews_dir', REVIEWS_DIR],
    ['locks_dir', LOCKS_DIR],
  ]) {
    try {
      probeWritableDir(dir, { hardlink: id === 'runs_dir' });
      add(id, 'ok', dir);
    } catch (e) {
      const hint = id === 'runs_dir'
        ? L('将 DSH_MCP_RUNS_DIR 指向可写且支持硬链接的目录', 'set DSH_MCP_RUNS_DIR to a writable directory that supports hard links')
        : L('检查权限，或用对应环境变量指向可写目录', 'check permissions, or point the matching environment variable at a writable directory');
      add(id, 'fail', `${dir}: ${e.message}`, hint);
    }
  }

  // live 事件流（watch / dashboard 的数据源）。可选功能、写失败不影响派活，
  // 所以有问题只报 warn，不报 fail；但"为什么 watch 里什么都看不到"要能从这里查出来。
  try {
    add('live', ...inspectLive());
  } catch (e) {
    add('live', 'warn', e.message);
  }

  try {
    const orphans = listOrphans();
    add(
      'orphan_locks',
      orphans.length ? 'warn' : 'ok',
      orphans.length
        ? L(`${orphans.length} 个孤儿锁持有者（可 dsh_takeover）`, `${orphans.length} orphaned lock holder(s) (use dsh_takeover)`)
        : L('没有孤儿锁', 'no orphaned locks'),
    );
  } catch (e) {
    add('orphan_locks', 'warn', e.message);
  }

  const all = [...hub.conversations.values()];
  try {
    const { count, bytes, complete } = await inspectWorktrees();
    const mib = bytes / (1024 * 1024);
    const size = (complete ? mib : Math.floor(mib * 10) / 10).toFixed(1);
    const warn = !complete || bytes > STORAGE_WARN_BYTES;
    add('worktrees', warn ? 'warn' : 'ok', L(
      `${WORKTREES_DIR} · ${count} 个工作树，${complete ? '' : '抽样至少 '}${size} MiB`,
      `${WORKTREES_DIR} · ${count} worktrees, ${complete ? '' : 'sampled at least '}${size} MiB`,
    ), warn ? L('用 git worktree list 查看目录，再用 git status 检查需要保留的改动', 'Use git worktree list to locate checkouts and git status to review changes worth keeping') : null);
  } catch (error) { add('worktrees', 'warn', error.message, L('检查工作树目录的访问权限', 'Check access to the worktree directory')); }
  const alive = all.filter((c) => c.proc?.alive);
  // ★ 共享进程下多个会话共用一个 PID：必须按 PID 去重，否则同一份 RSS 会被按会话
  //   重复累加，"RSS 合计"就会凭空翻几倍，把这行诊断变成误导。
  const livePids = new Set(alive.map((c) => c.proc?.pid).filter(Boolean));
  // 体检要准确数字：先异步刷新进程表（不阻塞事件循环），rssMb 读的就是刚刷新的缓存。
  if (rt.mode !== 'cli' || livePids.size > 0) await refreshRssMap({ force: true });
  let totalRss = 0;
  for (const pid of livePids) totalRss += rssMb(pid) ?? 0;
  add(
    'sessions',
    'ok',
    rt.mode === 'cli' ? L(
      `离线体检（未连接运行中 MCP Hub；注册表记录 ${registeredConversations.length} 个会话）`,
      `offline CLI check (not attached to a live MCP Hub; ${registeredConversations.length} conversation(s) in registry)`,
    ) : L(`共 ${all.length} 个会话，活进程 ${livePids.size} 个`, `${all.length} conversation(s), ${livePids.size} live process(es)`) +
      (SHARED_PROCESS
        ? L(`（共享宿主 ${hub.hosts?.size ?? 0} 个）`, ` (${hub.hosts?.size ?? 0} shared host(s))`)
        : L('（一会话一进程）', ' (one process per conversation)')) +
      L(`，RSS 合计 ${totalRss}MB`, `, RSS total ${totalRss}MB`),
  );
  add(
    'config',
    'ok',
    `profile=${profile} team=${backend ? 'on' : 'off'} permission=${DEFAULT_PERMISSION} effort=${DEFAULT_REASONING_EFFORT} ` +
      `idle_ttl=${IDLE_TTL_MS}ms max_live=${MAX_LIVE} max_rss=${MAX_RSS_MB}MB shared=${SHARED_PROCESS} ` +
      `daemon=${DAEMON_MODE ? 'on' : 'off'} watchdog=${WATCHDOG_AFTER_MS}/${STALL_MS}/${TURN_MAX_MS}ms`,
  );

  // 常驻模式运行状态：区分真正走常驻、普通直连，以及常驻起不来降级到直连。
  if (rt.mode === 'cli') {
    try {
      add('daemon', ...inspectCliDaemons());
    } catch (error) {
      add('daemon_registry', 'warn', error.message);
    }
  } else if (rt.mode === 'daemon') {
    const idleLabel = DAEMON_IDLE_MS > 0 ? `${Math.round(DAEMON_IDLE_MS / 60000)}m` : 'off';
    add(
      'daemon',
      'ok',
      L(
        `常驻模式运行中（id=${rt.endpointId ?? '?'}，pid=${rt.pid ?? process.pid}，空闲退出=${idleLabel}）`,
        `resident daemon active (id=${rt.endpointId ?? '?'}, pid=${rt.pid ?? process.pid}, idle exit=${idleLabel})`,
      ),
    );
  } else if (rt.fallbackReason) {
    add(
      'daemon',
      'warn',
      L(
        `请求了常驻模式但已降级为直连 stdio（${rt.fallbackReason}）`,
        `resident daemon requested but fell back to direct stdio (${rt.fallbackReason})`,
      ),
      L(
        `检查日志 ${rt.logFile ?? 'daemon-*.log'}，或用 dsh-any-agent-setup --yes --no-daemon 切回直连`,
        `check ${rt.logFile ?? 'daemon-*.log'}, or run dsh-any-agent-setup --yes --no-daemon for direct stdio`,
      ),
    );
  } else {
    add(
      'daemon',
      'ok',
      L(
        '直连 stdio 模式（重启客户端会中断运行中回合；需常驻请用 dsh-any-agent-setup --yes --daemon）',
        'direct stdio mode (restarting the client stops in-flight turns; use dsh-any-agent-setup --yes --daemon to keep turns alive)',
      ),
    );
  }

  try {
    const count = rt.mode === 'cli' ? 0 : listDaemons().filter((d) => d.alive).length;
    if (count > 1) {
      const daemon = checks.find((check) => check.id === 'daemon');
      daemon.status = 'warn';
      daemon.detail += L('；活动常驻进程数：', '; active daemons: ') + count;
      daemon.fix = [daemon.fix, MULTIPLE_DAEMONS_FIX].filter(Boolean).join(' ');
    }
  } catch (error) {
    add('daemon_registry', 'warn', error.message);
  }

  // 工作区登记漂移检测：识别运行中的 DSH GUI 内存把 workspace.json 覆盖回去的情况。
  try {
    const sync = missingRegisteredSessions(rt.mode === 'cli' && all.length === 0 ? registeredConversations : all);
    if (sync.skipped) {
      add('workspace_sync', 'ok', L('已关闭工作区登记（DSH_MCP_REGISTER_WORKSPACE=off）', 'workspace registration off (DSH_MCP_REGISTER_WORKSPACE=off)'));
    } else if (sync.missing.length) {
      add(
        'workspace_sync',
        'warn',
        L(
          `${sync.missing.length}/${sync.checked} 个项目会话未出现在 DSH workspace.json 中（可能被运行中的 GUI 内存覆盖）`,
          `${sync.missing.length}/${sync.checked} project conversation(s) missing from DSH workspace.json (likely overwritten by a running GUI)`,
        ),
        L('先退出/重启 DSH GUI，再运行 dsh-any-agent-workspaces --backfill 补登记', 'restart DSH GUI first, then run dsh-any-agent-workspaces --backfill'),
      );
    } else {
      add(
        'workspace_sync',
        'ok',
        L(`已核对 ${sync.checked} 个项目会话，workspace.json 登记完整`, `checked ${sync.checked} project conversation(s); workspace.json is in sync`),
      );
    }
  } catch (e) {
    add('workspace_sync', 'warn', e.message);
  }
  add(
    'team',
    backend ? 'ok' : TEAM_MODE ? 'warn' : 'ok',
    backend
      ? L(
          `on（profile=${profile}，${backend === 'native' ? 'DSH 会话团队模式' : '实验版团队模式'}）`,
          `on (profile=${profile}, ${backend === 'native' ? 'DSH session team mode' : 'experimental team mode'})`,
        )
      : TEAM_MODE
        ? L(
            'requested but unavailable：DSH 版本未知或不支持，或者 profile 缺少兼容的团队配置',
            'requested but unavailable: unknown or unsupported DSH version, or no compatible team configuration in the profile',
          )
        : L('off（opt-in：dsh-any-agent team on）', 'off (opt-in: dsh-any-agent team on)'),
    backend
      ? null
      : TEAM_MODE
        ? L('检查 DSH 版本 / profile，或 dsh-any-agent team off', 'check the DSH version / profile, or run dsh-any-agent team off')
        : null,
  );

  // 仅当调用方显式传入工作区目录时才追加：不传 cwd 时体检项与旧版本完全一致。
  if (cwd !== undefined && cwd !== null) {
    try {
      const acl = await inspectWindowsWorkspaceAcl(cwd, { platform: platform ?? undefined, exec: exec ?? undefined });
      add('workspace_acl', acl.status, acl.detail, acl.fix ?? null);
    } catch (error) {
      add(
        'workspace_acl',
        'warn',
        error.message,
        L('检查工作区路径与访问权限', 'Check the workspace path and access permissions'),
      );
    }
  }

  // npm 上有没有新版本：只在这里联网（最多 4 秒、缓存 24 小时）；查不到不算问题。
  const upd = await checkForUpdate();
  if (upd.status === 'off') {
    add('update', 'ok', L(`当前 ${upd.current}；未检查新版本（DSH_MCP_UPDATE_CHECK=0）`, `current ${upd.current}; update check off (DSH_MCP_UPDATE_CHECK=0)`));
  } else if (upd.status === 'unknown') {
    add('update', 'ok', L(`当前 ${upd.current}；查不到 npm 上的最新版本（${upd.error}），不影响使用`, `current ${upd.current}; could not read the latest version on npm (${upd.error}), not required`));
  } else {
    add(
      'update',
      upd.newer ? 'warn' : 'ok',
      L(`当前 ${upd.current}，npm 最新 ${upd.latest}`, `current ${upd.current}, latest on npm ${upd.latest}`) +
        (upd.newer ? L(' —— 有新版本', ' -- a newer version is available') : L('（已是最新）', ' (up to date)')),
      upd.newer
        ? L('npm i -g dsh-any-agent@latest，然后重启 MCP 客户端（看 CHANGELOG 了解改了什么）', 'npm i -g dsh-any-agent@latest, then restart the MCP client (see the CHANGELOG for what changed)')
        : null,
    );
  }

  const ok = !checks.some((c) => c.status === 'fail');
  let heading = L('体检通过', 'All checks passed');
  if (!ok) heading = L('体检发现失败项', 'Some checks failed');
  else if (checks.some((c) => c.status === 'warn')) heading = L('体检通过，有警告项', 'Checks passed with warnings');
  const lines = checks.map(
    (c) =>
      `${c.status === 'ok' ? '✓' : c.status === 'warn' ? '⚠' : '✗'} ${c.id}: ${c.detail}` +
      (c.fix ? ` → ${c.fix}` : ''),
  );
  return {
    structured: { ok, verdict: ok ? 'ok' : 'fail', checks },
    text: `${heading}\n${lines.join('\n')}`,
  };
}
