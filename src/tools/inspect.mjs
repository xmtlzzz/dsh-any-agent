/**
 * 结果查看与审核类 MCP 工具：dsh_read、dsh_get、dsh_review。
 */

import { existsSync } from 'node:fs';
import { toPosixPath } from '../config.mjs';
import { audit } from '../audit.mjs';
import { L } from '../lang.mjs';
import { laterStartedRun } from '../run-ledger.mjs';
import { compactResultForBudget, renderReviewSection } from '../tool-render.mjs';
import { liveProcessSummary } from '../hub/reaper.mjs';

const isActiveRun = (run) => run?.status === 'running' || run?.status === 'queued';

export async function latestRun(hub, conv) {
  if (conv.currentRun) return conv.currentRun;
  const saved = await hub.readLatestStoredRun?.(conv.id);
  const local = conv.getRun();
  if (!saved || conv.currentRun || local?.run_id === saved.run_id) return local;
  return local ? laterStartedRun(saved, local) : saved;
}

export function createInspectHandlers(hub) {
  return {
    async dsh_read(args) {
      const conv = await hub.get(args.conversation_id);
      const r = conv.readOut({
        cursor: args.cursor ?? 0,
        includeReasoning: args.include_reasoning === true,
        limit: args.limit ?? 200,
        skipPrompt: args.skip_prompt === true,
        tail: args.tail,
      });
      const render = (e) => {
        if (e.kind === 'user') return `[${L('我', 'me')}] ${e.text}`;
        if (e.kind === 'text') return `[DSH] ${e.text}`;
        if (e.kind === 'tool') return `[${L('工具', 'tool')}] ${e.text}`;
        if (e.kind === 'turn') return `[${L('轮次', 'turn')}] ${e.text}`;
        if (e.kind === 'approval') return `[${L('审批', 'approval')}] ${e.text}`;
        return `[${e.kind}] ${e.text}`;
      };
      const flags = [
        L(`状态=${r.state}`, `state=${r.state}`),
        r.current_tool ? L(`正在执行=${r.current_tool}`, `running=${r.current_tool}`) : null,
        `cursor=${r.cursor}`,
        r.gap ? L('⚠️缓冲已覆盖中间一段，去重不保证', '⚠️the buffer overwrote part of the middle; de-duplication is not guaranteed') : null,
        r.has_more ? L('还有更多（继续用新 cursor 拉）', 'more available (keep reading with the new cursor)') : null,
      ].filter(Boolean);
      const body = r.entries.length ? r.entries.map(render).join('\n') : L('(游标之后没有新输出)', '(no new output after the cursor)');
      const think = r.live_thinking
        ? L('\n--- 当前回合实时思考 ---\n', '\n--- Live reasoning of the current turn ---\n') + r.live_thinking
        : '';
      return { structured: r, text: `${flags.join(' | ')}\n\n${body}${think}` };
    },

    async dsh_get(args, { signal = undefined } = {}) {
      const waitMs = args.wait_ms ?? 0;
      if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 120_000) {
        throw new Error(L('wait_ms 必须是 0 到 120000 之间的有限数字', 'wait_ms must be a finite number from 0 to 120000'));
      }
      const conv = await hub.get(args.conversation_id);
      let run = null;
      let runSource = null;
      if (args.client_run_id) {
        run = conv.getRunByClientId(args.client_run_id);
        if (!run) {
          throw new Error(L(
            `未知或已过期的 client_run_id: ${args.client_run_id}`,
            `Unknown or expired client_run_id: ${args.client_run_id}`,
          ));
        }
        runSource = run.source ?? 'client_run_id';
      } else if (args.run_id) {
        try {
          run = conv.getRun(args.run_id);
        } catch {
          run = null;
        }
      } else {
        run = await latestRun(hub, conv);
      }
      if (run && !runSource) runSource = run.source ?? 'memory';
      if (args.run_id && !run) {
        throw new Error(L(
          `未知 run_id: ${args.run_id}（内存只留最近 20 条；哨兵文件 ${hub.runSentinelPath(args.conversation_id, args.run_id)} 也不存在或不可读）`,
          `Unknown run_id: ${args.run_id} (only the latest 20 are kept in memory, and the sentinel file ${hub.runSentinelPath(args.conversation_id, args.run_id)} does not exist or cannot be read)`,
        ));
      }
      let waitResult = null;
      if (waitMs > 0 && run) {
        const start = performance.now();
        let reason = 'completed';
        if (isActiveRun(run)) {
          const runId = run.run_id;
          const pending = [...conv.pendingApprovals.values()].some((approval) => approval.runId === runId)
            || (conv.pendingApprovals.size > 0 && conv.currentRun?.run_id === runId);
          if (pending) reason = 'approval_pending';
          else {
            const pollStored = runSource === 'receipt' && !conv.runs.some((local) => local.run_id === runId)
              ? () => {
                const saved = hub.readStoredRun(conv.id, runId);
                if (saved && ['done', 'error', 'cancelled'].includes(saved.status)) return /** @type {const} */ ('completed');
                const marker = hub.runSentinelPath(conv.id, runId) + '.approval';
                return existsSync(marker) ? /** @type {const} */ ('approval_pending') : null;
              }
              : undefined;
            reason = await conv.waitForRun(runId, { waitMs, signal, pollStored });
          }
          // Keep looking up the selected run even if another turn has started.
          run = conv.getRun(runId);
          runSource = run.source ?? (args.client_run_id ? 'client_run_id' : 'memory');
        }
        waitResult = { waited_ms: Math.round(performance.now() - start), wait_reason: reason };
      }
      // The live observation fields are exposed by dsh_list and dsh_status.
      const {
        tool_elapsed_ms: _toolElapsed,
        pending_approval_count: _approvalCount,
        attention: _attention,
        phase: _phase,
        thinking_chars: _thinkingChars,
        last_thinking_ago_s: _lastThinkingAgo,
        ...snap
      } = conv.snapshot();
      const meta = [];
      const nativeTitle = snap.native_title;
      let titleLine;
      if (snap.title_source === 'title_hint') {
        titleLine = L('对话名: ', 'Title: ') + (snap.title ?? L('(尚未生成)', '(not generated yet)')) + ' (title_hint)';
        if (nativeTitle && nativeTitle !== snap.title) {
          titleLine += L(` / DSH 原生标题: ${nativeTitle}`, ` / DSH native title: ${nativeTitle}`);
        }
      } else if (snap.title_source === 'native') {
        titleLine = L('对话名: ', 'Title: ') + (snap.title ?? L('(尚未生成)', '(not generated yet)')) +
          L('（DSH 自动生成）', ' (generated by DSH)');
        if (snap.title_hint && snap.title !== snap.title_hint) {
          titleLine += L(` / 标题提示: ${snap.title_hint}`, ` / title hint: ${snap.title_hint}`);
        }
      } else {
        titleLine = L('对话名: ', 'Title: ') + (snap.title ?? L('(尚未生成)', '(not generated yet)')) +
          L('（尚未生成）', ' (not generated yet)');
        if (snap.title_hint && snap.title !== snap.title_hint) {
          titleLine += L(` / 标题提示: ${snap.title_hint}`, ` / title hint: ${snap.title_hint}`);
        }
      }
      meta.push(titleLine);
      meta.push(L(`工作区: ${snap.cwd}`, `Workspace: ${snap.cwd}`));
      meta.push(L('状态: ', 'State: ') + (snap.busy
        ? L('忙', 'busy')
        : snap.alive ? L('空闲(进程活着)', 'idle (process alive)') : L('未打开(可用 resume 复活)', 'not open (resumable)')));
      meta.push(L(`权限档: ${snap.permission} / 审批 ${snap.on_approval}`, `Permission: ${snap.permission} / approval ${snap.on_approval}`));
      meta.push(L(`轮数: ${snap.turns}`, `Turns: ${snap.turns}`));
      if (snap.model) {
        meta.push(L('模型: ', 'Model: ') + `${snap.model.provider}/${snap.model.model}${snap.model.reasoningEffort ? ` (${snap.model.reasoningEffort})` : ''}`);
      }
      if (snap.usage) meta.push(`token: in=${snap.usage.uncachedInputTokens ?? 0} out=${snap.usage.outputTokens ?? 0} cache=${snap.usage.cacheReadTokens ?? 0}`);
      if (snap.context_pressure) {
        meta.push(L('上下文压力: ', 'Context pressure: ') + `${snap.context_pressure.pressureTokens}/${snap.context_pressure.contextWindow}`);
      }
      if (snap.pending_approvals?.length) meta.push(L('待决审批: ', 'Pending approvals: ') + snap.pending_approvals.join(', '));
      if (snap.queue_length) {
        meta.push(L(`队列: ${snap.queue_length} 条待执行（dsh_queue list）`, `Queue: ${snap.queue_length} waiting (dsh_queue list)`));
      }
      for (const detail of snap.pending_approval_details ?? []) {
        const summary = [detail.title ?? detail.tool, detail.reason ?? detail.description].filter(Boolean).join(' — ');
        meta.push(`  ${detail.approval_id}: ${summary.slice(0, 300)}` + L('（操作输入见 pending_approval_details）', ' (the operation input is in pending_approval_details)'));
      }
      const answerFull = String(run?.result?.answer ?? '');
      const capRaw = Number(args.max_chars);
      const cap = Number.isFinite(capRaw) && capRaw > 0 ? Math.floor(capRaw) : 0;
      const truncated = cap > 0 && answerFull.length > cap;
      const stepCount = run
        ? (run.status === 'running'
          ? (conv.runStepCount?.(run.run_id) ?? (Number.isInteger(run.step_count) ? run.step_count : null))
          : (Number.isInteger(run.step_count) ? run.step_count : (conv.runStepCount?.(run.run_id) ?? null)))
        : null;
      const toolSteps = run
        ? (run.status === 'running'
          ? (conv.runToolSteps?.(run.run_id) ?? (run.tool_steps && typeof run.tool_steps === 'object' ? run.tool_steps : null))
          : (run.tool_steps && typeof run.tool_steps === 'object' ? run.tool_steps : (conv.runToolSteps?.(run.run_id) ?? null)))
        : null;
      if (run) {
        const metaParts = [];
        if (Number.isInteger(run.turn)) metaParts.push(L(`第 ${run.turn} 轮`, `turn ${run.turn}`));
        if (Number.isInteger(stepCount) && stepCount > 0) metaParts.push(L(`共 ${stepCount} 步`, `${stepCount} step(s)`));
        const turnLabel = metaParts.length ? L(`（${metaParts.join('，')}）`, ` (${metaParts.join(', ')})`) : '';
        meta.push('');
        meta.push(
          L(`回合 ${run.run_id}${turnLabel}: 状态=${run.status}`, `Run ${run.run_id}${turnLabel}: status=${run.status}`) +
            (runSource === 'sentinel'
              ? L('（来自哨兵文件；内存记录已过期或服务重启过）', ' (from the sentinel file; the in-memory record expired or the server restarted)')
              : '') +
            (run.elapsed_ms != null ? L(` 耗时=${(run.elapsed_ms / 1000).toFixed(1)}s`, ` elapsed=${(run.elapsed_ms / 1000).toFixed(1)}s`) : '') +
            (run.status === 'running' ? L('（还在跑，可继续用 dsh_read 看输出）', ' (still running; follow the output with dsh_read)') : ''),
        );
        if (run.prompt_preview) meta.push(L(`  指令: ${run.prompt_preview}`, `  Prompt: ${run.prompt_preview}`));
        if (run.result?.answer) {
          if (truncated) {
            meta.push(L(`  最终答复（已截断，共 ${answerFull.length} 字）:`, `  Final answer (truncated; ${answerFull.length} chars in total):`));
            meta.push(answerFull.slice(0, cap));
            meta.push(L(
              `  …（余下 ${answerFull.length - cap} 字；max_chars=0 取全文）`,
              `  … (${answerFull.length - cap} more chars; max_chars=0 returns the full text)`,
            ));
          } else {
            meta.push(L('  最终答复:', '  Final answer:'));
            meta.push(answerFull);
          }
        }
        if (run.result?.thinking_stats?.chars) {
          meta.push(L(`  （思考 ${run.result.thinking_stats.chars} 字已隐藏）`, `  (${run.result.thinking_stats.chars} chars of reasoning hidden)`));
        }
        if (run.result?.error) meta.push(L(`  ⚠️ 失败: ${run.result.error}`, `  ⚠️ Failed: ${run.result.error}`));
        if (run.result?.route_hint) {
          meta.push(`  ↪ ${L('路由切换提示: ', 'Route switch hint: ')}${run.result.route_hint}`);
        }
        if (run.result?.sandbox_acl_hint) {
          meta.push(L('  ⚠️ 沙箱 ACL 修复提示:', '  ⚠️ Sandbox ACL fix hint:'));
          meta.push(`  ${String(run.result.sandbox_acl_hint).replace(/\n/g, '\n  ')}`);
        }
        const failedSteps = Array.isArray(run.result?.tools_used) && toolSteps
          ? run.result.tools_used
            .map((t) => ({ t, step: toolSteps[t?.id] }))
            .filter(({ t, step }) => t?.status === 'failed' && Number.isInteger(step))
          : [];
        if (failedSteps.length) {
          const list = failedSteps.map(({ t, step }) => `#${step} ${t.name ?? t.title ?? t.id}`).join(', ');
          meta.push(L(`  失败步骤: ${list}`, `  Failed steps: ${list}`));
        }
        if (run.result?.git_snapshot_incomplete) {
          meta.push(L('  已恢复回合结果，最终 Git 快照未完成。', '  Turn result recovered before the final Git snapshot completed.'));
        }
        const diffStat = run.result?.diff_stat;
        const hasTurnDelta = Array.isArray(diffStat?.turn_changed_entries);
        const touched = hasTurnDelta
          ? diffStat.turn_changed_entries
          : (run.result?.workspace_changed !== false && Array.isArray(diffStat?.entries) ? diffStat.entries : []);
        if (touched.length) {
          const shown = touched.slice(0, 8);
          const total = hasTurnDelta
            ? (diffStat?.turn_changed_files ?? touched.length)
            : (diffStat?.changed_files ?? touched.length);
          const more = Math.max(0, total - shown.length);
          meta.push(L(
            `  本轮改动文件 (${total}): ${shown.join(', ')}${more ? ` +${more} more` : ''}`,
            `  Files changed this turn (${total}): ${shown.join(', ')}${more ? ` +${more} more` : ''}`,
          ));
        }
        const review = run.review ?? run.result?.review;
        if (review) {
          meta.push('');
          meta.push(renderReviewSection(review));
        }
      }
      const sentinelFile = run && run.result_available !== false ? hub.runSentinelPath(args.conversation_id, run.run_id) : null;
      const runView = run
        ? {
            run_id: run.run_id,
            client_run_id: run.client_run_id ?? null,
            source: runSource,
            status: run.status,
            turn: Number.isInteger(run.turn) ? run.turn : null,
            step_count: Number.isInteger(stepCount) ? stepCount : null,
            tool_steps: toolSteps,
            started_at: run.started_at ? new Date(run.started_at).toISOString() : null,
            ended_at: run.ended_at ? new Date(run.ended_at).toISOString() : null,
            elapsed_ms: run.elapsed_ms,
            prompt_preview: run.prompt_preview,
            answer_chars: answerFull.length,
            answer_truncated: truncated,
            next_offset: truncated ? cap : null,
            review: run.review ?? run.result?.review ?? null,
            result: cap > 0 ? compactResultForBudget(run.result, cap) : run.result,
            ...(run.result_available === false ? { result_available: false } : {}),
            ...(cap > 0 ? { result_compacted: true } : {}),
          }
        : null;
      if (sentinelFile) {
        meta.push(L(`\n哨兵文件: ${sentinelFile}`, `\nSentinel file: ${sentinelFile}`));
        if (cap > 0) {
          meta.push(L(
            '（max_chars 已同时压缩 structured：正文截断、工具输入只留长度；完整结果读这个文件）',
            '(max_chars also compacted the structured output: the answer is cut and tool inputs keep only their length; read this file for the complete result)',
          ));
        }
      }
      if (waitResult?.wait_reason === 'approval_pending') {
        meta.push(L('回合正在等待审批。', 'The run is waiting for approval.'));
      } else if (waitResult?.wait_reason === 'timeout') {
        meta.push(L('等待超时，回合尚未结束。', 'The wait timed out before the run ended.'));
      }
      return {
        structured: {
          ...snap,
          run: runView,
          ...waitResult,
          ...(sentinelFile
            ? { sentinel_file: sentinelFile, sentinel_file_posix: toPosixPath(sentinelFile) }
            : {}),
        },
        text: meta.join('\n'),
      };
    },

    async dsh_review(args) {
      const conv = await hub.get(args.conversation_id);
      const r = conv.submitReview(args.run_id, {
        verdict: args.verdict,
        notes: args.notes,
        findings: args.findings,
      });
      audit('review', {
        conversation_id: conv.id,
        run_id: args.run_id,
        verdict: args.verdict,
      });
      /** @type {Record<string, any> | null} */
      let releaseInfo = null;
      const lines = [
        L(`审核已记录：${r.run_id} → ${r.status}（${r.review_id}）`, `Review recorded: ${r.run_id} → ${r.status} (${r.review_id})`),
        r.notes ? L(`理由: ${r.notes}`, `Reason: ${r.notes}`) : L('理由: (未填写)', 'Reason: (none given)'),
      ];
      if (Array.isArray(r.findings) && r.findings.length) {
        lines.push(L('问题:', 'Findings:'));
        for (const f of r.findings) lines.push(`  - ${f}`);
      }
      lines.push(L(`审核记录: ${r.review_file}`, `Review record: ${r.review_file}`));
      lines.push(L(
        '审核只记录裁决，不会自动回灌给 DSH；需要修复请用 dsh_send 再派活。',
        'A review only records the verdict; it is not fed back to DSH. Dispatch again with dsh_send if something needs fixing.',
      ));
      if (args.release === true) {
        if (conv.busy) {
          const summary = liveProcessSummary(hub);
          releaseInfo = { released: false, release_skipped: 'busy', ...summary };
          lines.push(L(
            `审核已记录；会话正在跑另一个回合，本次未释放进程。当前剩余活进程 ${summary.live_remaining} 个，总 RSS: ${summary.total_rss_mb}MB；跑完后可再 dsh_release。`,
            `The review was recorded; the conversation is busy with another turn, so no process was released. ` +
              `Remaining live processes: ${summary.live_remaining}, total RSS: ${summary.total_rss_mb}MB. Call dsh_release after it finishes.`,
          ));
        } else if (!conv.proc?.alive) {
          const summary = liveProcessSummary(hub);
          releaseInfo = { released: false, release_skipped: 'already_detached', ...summary };
          lines.push(L(
            `审核已记录；会话进程已不在，无需释放。当前剩余活进程 ${summary.live_remaining} 个，总 RSS: ${summary.total_rss_mb}MB。`,
            `The review was recorded; the conversation process is already gone, so there was nothing to release. ` +
              `Remaining live processes: ${summary.live_remaining}, total RSS: ${summary.total_rss_mb}MB.`,
          ));
        } else {
          const rel = await conv.close({ forget: false });
          audit('release', {
            conversation_id: conv.id,
            forgotten: false,
            deleted: false,
            via: 'review',
          });
          const summary = liveProcessSummary(hub);
          releaseInfo = {
            released: rel.closed === true,
            ...(rel.error ? { release_error: rel.error } : {}),
            ...summary,
          };
          lines.push(rel.closed === true
            ? L(
                `已释放会话进程。当前剩余活进程 ${summary.live_remaining} 个，总 RSS: ${summary.total_rss_mb}MB。`,
                `Conversation process released. Remaining live processes: ${summary.live_remaining}, total RSS: ${summary.total_rss_mb}MB.`,
              )
            : L(
                `⚠️ 审核已记录，但未确认释放会话进程：${rel.error ?? '原因未知'}。当前剩余活进程 ${summary.live_remaining} 个，总 RSS: ${summary.total_rss_mb}MB。`,
                `⚠️ The review was recorded, but process release was not confirmed: ${rel.error ?? 'unknown reason'}. Remaining live processes: ${summary.live_remaining}, total RSS: ${summary.total_rss_mb}MB.`,
              ));
        }
      }
      return {
        structured: releaseInfo ? { ...r, ...releaseInfo } : r,
        text: lines.join('\n'),
      };
    },
  };
}
