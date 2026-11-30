#!/usr/bin/env node
/**
 * dsh-any-agent-restore -- 把客户端配置退回某一次备份的状态。
 *
 * 为什么需要它：setup 每次写入前都会留 <file>.bak-dsh-<stamp>，但真出事时
 * 手动去每个目录里翻文件名、判断哪个是最新的、再复制回去，很容易挑错一份。
 * 这个命令把「看有哪些备份」和「退回某一份」变成两个明确的操作。
 *
 *   dsh-any-agent-restore --list                    列出所有备份（新的在前）
 *   dsh-any-agent-restore --latest                  退回每个文件最新的那份备份
 *   dsh-any-agent-restore --stamp 2026-10-30T01-35 退回指定批次
 *   dsh-any-agent-restore --file <备份文件>          退回指定的一份
 *   dsh-any-agent-restore --latest --dry-run        只看会做什么
 *
 * 还原本身也是破坏性操作，所以还原前会先把当前状态另存一份
 * （后缀 .bak-dsh-pre-restore-<stamp>），退错了还能再退回来。
 */

import { chmodSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { parseClientFlags } from '../src/clients/flags.mjs';
import { IS_WIN, atomicWrite, backupFile, clientList, pruneBackups, resolveDirs } from '../src/clients.mjs';
import { L } from '../src/lang.mjs';

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
function fail(error, code = 1) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error }));
  else console.error(error);
  process.exit(code);
}
let flags;
try {
  flags = parseClientFlags(argv, ['--help', '-h', '--json', '--list', '--latest', '--dry-run'], ['--file', '--stamp', '--home']);
} catch (e) {
  fail(e.message, 2);
}
const has = (flag) => flags.has(flag);
const log = (s = '') => (JSON_OUT ? process.stderr.write(s + '\n') : process.stdout.write(s + '\n'));

/** 每个客户端配置目录下的备份，按时间从新到旧。 */
function backupsOf(path) {
  const dir = dirname(path);
  const prefix = basename(path) + '.bak-dsh-';
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith(prefix))
    .flatMap((f) => {
      const full = join(dir, f);
      try {
        const st = statSync(full);
        return st.isFile() ? [{ file: full, stamp: f.slice(prefix.length), mtime: st.mtimeMs }] : [];
      } catch (e) {
        if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code)) return [];
        throw e;
      }
    })
    .sort((a, b) => b.mtime - a.mtime);
}

if (has('--help') || has('-h') || argv.length === 0) {
  const help =
    'dsh-any-agent-restore -- roll client configs back to a previous backup\n\n' +
    'Usage:\n' +
    '  --list                     list every backup, newest first\n' +
    '  --latest                   restore the newest backup of each file\n' +
    '  --stamp <stamp>            restore the batch with this stamp\n' +
    '  --file <path>              restore one specific backup\n' +
    '  --dry-run                  show what would happen, write nothing\n' +
    '  --json                     machine-readable output on stdout\n\n' +
    'A restore is itself destructive: the current file is copied aside as\n' +
    '.bak-dsh-pre-restore-<stamp> first, so a restore can be undone.\n';
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, help }));
  else log(help);
  process.exit(has('--help') || has('-h') ? 0 : 1);
}

const dirs = resolveDirs(flags.get('--home'));
const all = [];
try {
  for (const c of clientList(dirs)) {
    for (const target of c.backupTargets ?? [c.pathOf(dirs)]) {
      for (const b of backupsOf(target)) all.push({ client: c.id, target, ...b });
    }
  }
} catch (e) {
  fail(e.message);
}

if (has('--list')) {
  if (JSON_OUT) {
    await new Promise(resolve => process.stdout.write(JSON.stringify({ ok: true, backups: all }, null, 2) + '\n', resolve));
  } else if (!all.length) {
    log(L('没有任何备份。', 'No backups found.'));
  } else {
    log(L(`共 ${all.length} 份备份（新的在前）：`, `${all.length} backup(s), newest first:`));
    for (const b of all) {
      log('  ' + new Date(b.mtime).toISOString() + '  ' + b.client.padEnd(15) + '  ' + b.file);
    }
  }
  process.exit(0);
}

const wantStamp = flags.get('--stamp');
const wantFile = flags.get('--file');
const latest = has('--latest');
const dryRun = has('--dry-run');

if (!wantStamp && !wantFile && !latest) {
  fail(L(
    '需要 --list / --latest / --stamp <stamp> / --file <path> 之一。用 --help 看用法。',
    'Pass one of --list, --latest, --stamp <stamp>, or --file <path>. See --help.',
  ));
}

let chosen;
if (wantFile) {
  const pathKey = (file) => IS_WIN ? resolve(file).toLowerCase() : resolve(file);
  const requestedPath = pathKey(wantFile);
  chosen = all.filter((b) => pathKey(b.file) === requestedPath);
  if (!chosen.length) {
    fail(L('没有这份备份: ', 'Backup not found: ') + wantFile);
  }
} else if (wantStamp) {
  chosen = all.filter((b) => b.stamp.startsWith(wantStamp));
  if (!chosen.length) {
    fail(L(
      `没有 stamp 以 ${wantStamp} 开头的备份。用 --list 看有哪些。`,
      `No backup with a stamp starting with ${wantStamp}. Run --list to see available backups.`,
    ));
  }
  if (new Set(chosen.map(b => b.target)).size !== chosen.length) {
    fail(L('同一文件匹配了多份备份，请用 --file 指定一份。', 'Multiple backups match the same target. Use --file to select one.'));
  }
} else {
  // 每个文件只取最新的一份；但排除本工具自己写的 pre-restore 安全副本，
  // 否则连续两次 --latest 会把上一次还原再撤回去。
  const byTarget = new Map();
  for (const b of all) {
    if (b.stamp.startsWith('pre-restore-')) continue;
    if (!byTarget.has(b.target)) byTarget.set(b.target, b);
  }
  chosen = [...byTarget.values()];
}

if (!chosen.length) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, dryRun, results: [] }));
  else log(L('没有可还原的备份。', 'No backups to restore.'));
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const results = [];
for (const b of chosen) {
  const row = { client: b.client, target: b.target, from: b.file, action: dryRun ? 'would-restore' : 'restored' };
  if (!dryRun) {
    try {
      // 还原也是破坏性操作：先把「现在」也存一份。
      const contents = readFileSync(b.file);
      if (existsSync(b.target)) row.safety = backupFile(b.target, 'pre-restore-' + stamp, { prune: false });
      // tmp + rename：崩溃时不会留下半截配置；还原后保留原文件的权限位。
      const mode = row.safety ? statSync(b.target).mode & 0o7777 : null;
      const readOnly = mode !== null && !(mode & 0o200);
      if (readOnly) chmodSync(b.target, mode | 0o200);
      try {
        atomicWrite(b.target, contents, { mode });
      } finally {
        if (readOnly) chmodSync(b.target, mode);
      }
    } catch (e) {
      row.action = 'failed';
      row.error = e.message;
    }
  }
  results.push(row);
}

const failure = results.find((r) => r.action === 'failed');
for (const row of results) if (row.safety && row.action === 'restored') pruneBackups(row.target);
if (JSON_OUT) {
  process.stdout.write(JSON.stringify({ ok: !failure, dryRun, results, error: failure?.error }, null, 2) + '\n');
} else {
  for (const r of results) {
    const verb = dryRun ? L(' 会从 ', ' would restore from ') : L(' 已从 ', ' restored from ');
    const safety = r.safety ? L(`   （当前状态另存为 ${basename(r.safety)}）`, `   (current file saved as ${basename(r.safety)})`) : '';
    log('  ' + (r.action === 'failed' ? 'FAIL ' : 'OK   ') + r.client.padEnd(15) + verb + basename(r.from) + safety);
  }
  log('');
  log(dryRun
    ? L('预演，没有写任何文件。', 'Dry run; no files were written.')
    : L('还原完成。重启对应的客户端即可生效。', 'Restore complete. Restart the affected client(s) to apply.'));
}
process.exitCode = failure ? 1 : 0;
