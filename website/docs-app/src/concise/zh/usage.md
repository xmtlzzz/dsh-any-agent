## 核心工作流：异步派活 → 后台通知 → 审核验收

`dsh_send` 默认异步（`wait=false`），派完立刻拿到 `run_id` 与哨兵文件路径，回合在后台跑完后原子写出结果文件并唤醒等待方：

```text
1. dsh_start(cwd)                           # 创建可跨重启恢复的会话
2. dsh_send(conversation_id, prompt)        # 默认 wait=false，立刻返回 run_id + sentinel_file
3. dsh_status / dsh_read(cursor)            # 可选：查看进度或增量读取输出
4. dsh_interject / dsh_queue / dsh_interrupt # 跑偏时中途改向、排队或中断
5. dsh_get(conversation_id, run_id)         # 回合结束后取完整答复、步号摘要与审核单
6. dsh_review(conversation_id, run_id, verdict="pass", notes="...") # 独立核验后落裁决
```

- **结果返回 ≠ 已验收**：每个结果都附带 `review` 审核单，调用方应用自己的工具核验关键改动或测试，再通过 `dsh_review` 提交 `pass` / `partial` / `fail`（默认 `advisory` 模式不阻塞下次派活）。
- **断线与长等待**：`dsh_get` 支持可选 `wait_ms`（`0–120000`）提前响应完成或待决审批；客户端关闭后在常驻模式（`DSH_MCP_DAEMON=1`）下回合仍继续完成，重连后按原 `run_id` 或 `client_run_id` 取回结果。
- **完成哨兵**：后台等待直接复制回执里生成的 `sentinel_wait_*` 命令（Windows/Bash 下务必用 `sentinel_file_posix`，不要手改路径）；审批策略为 `ask` 时遇到 `CHECK_INBOX` 用 `dsh_inbox` + `dsh_approval_decide` 裁决。

## 多会话并行与 Worktree 隔离

- **同时盯多个任务**：用 `dsh_list(only_running=true)` 列出活跃会话，配合 `dsh_read(conversation_id, cursor)` 按游标增量查看输出，不把整段历史重复灌进上下文。
- **避免和调用方互相覆盖**：双方要同时编辑同一个 Git 仓库时，用 `dsh_start(cwd, isolation="worktree")` 为会话分配独立的 Git worktree 与 `dsh/<时间>-<随机>` 分支。改动保留在分支中供你审核合并，服务绝不自动合并。

## 旁路实时查看（`watch` / `dashboard`）

不经过 agent、也不抢会话写锁，直接旁路查看所有客户端派出的实时调用链、审批与 Token 消耗：

```bash
dsh-any-agent watch --running      # 终端实时流（带 #步号与失败摘要）
dsh-any-agent dashboard --open     # 本地只读网页看板（127.0.0.1 + 一次性 token）
dsh-any-agent dashboard --detach   # 后台驻留（status / stop 管理）
dsh-any-agent dashboard --export <conv>  # 导出无 token 离线 HTML 快照
```

- 看板支持**单任务时间线**（`#step=N` 定位、失败工具内联摘要、卡住诊断）、**在 DSH 中定位**线索与实时 Token / 缓存命中率统计。
- 事件记录级别由 `DSH_MCP_LIVE=detail|meta|off` 控制；**思考正文在任何级别都不写入实时事件流**。

## 思考内容控制

默认 `reasoning=hide`（只返回字数与耗时统计，节省上下文）；需要时可按调用调为 `marker` / `summary` / `full`，或用 `dsh_read(include_reasoning=true)` 仅查看当前进行中回合的实时思考。完成哨兵默认同样省略思考正文，详见[权限与隐私](/docs/security/)。

思考深度默认 `medium`，可在 `dsh_start` 按任务复杂度动态选 `low`/`medium`/`high`/`xhigh`/`max`；`dsh_status`/`dsh_list` 还提供 `phase` 与只含统计的思考心跳（`thinking_chars`/`last_thinking_ago_s`，不含思考正文）。回合结果与审核单会按需附带 401/402 路由切换、Windows 沙箱 ACL 修复与 UTF-8 BOM 变更提示。

<div class="docs-github-more">
  <strong>需要完整哨兵等待脚本（Bash / PowerShell）、原子发布与重连恢复细节？</strong>
  <a href="https://github.com/xmtlzzz/dsh-any-agent/blob/main/docs/zh/usage.md" target="_blank" rel="noopener noreferrer">在 GitHub 阅读完整工具与用法指南 ↗</a>
</div>
