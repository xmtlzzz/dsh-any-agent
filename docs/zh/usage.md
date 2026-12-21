> 返回 [README](../../README.zh.md)

## 📋 用法：先派活，回头再验收

MCP 工具调用是**阻塞**的，所以 `dsh_send` **默认就不阻塞**（`wait=false`）：派完立刻拿到收据，回合在后台跑，跑完由哨兵文件唤醒你。整个流程是这样：

```text
1. dsh_send(conversation_id, prompt, wait=false)
     → { run_id: "run-abc123", background: true }        # 不等回合跑完就返回

2. …继续做你自己的事（实测：期间在另一个会话上跑完了一整个回合）…

3. dsh_status(conversation_id)
     → state=running | elapsed=3.5s | current_tool=pwsh | out=37 chars

4. dsh_read(conversation_id, cursor)                      # 中途偷看
     → [我] … | [轮次] 第 1 轮开始 | [工具] pwsh [in_progress]

5. dsh_get(conversation_id, run_id)                       # 验收
     → status=done, elapsed=20.3s, 完整答复,
       review: { status: "pending", checklist: [...], submit: { tool: "dsh_review", ... } }

6. dsh_review(conversation_id, run_id, verdict="pass", notes="已看 diff 并跑过测试")
     → review: { status: "pass", reviewed_at: "...", review_file: "..." }
```

**结果返回 ≠ 已完成。** 每个结果都带一张 `review` 审核单：根据这一轮的情况生成核验清单（有没有改文件、回合是否正常结束、用了哪些工具），并附上证据摘要。调用方应该用自己的工具独立核验至少一项关键声明（读改动的文件、看 `git diff`、跑相关测试），再用 `dsh_review` 提交裁决。默认 `advisory` **不阻塞**下一次 `dsh_send`，它的作用是把"先审核"放进返回载荷本身，而不是依赖调用方记得。`fail` / `partial` 必须给 `notes` 或 `findings`。审核不通过**不会**自动回灌给 DSH——要不要再派修复回合由调用方自己决定。

`run_id` 是验收凭据。在哨兵保留期内，即使服务重启，也可以用 `run_id` 或原 `client_run_id` 调用 `dsh_get` 查询；返回结果会附带 `run.turn`、`run.step_count` 与 `run.tool_steps`（各工具调用对应的 `#step` 步号，与看板时间线及 DSH 轨迹对齐，失败步骤会直接在文本里列出）。对正在跑或排队的回合，可传 `wait_ms`（0–120000 毫秒）让 `dsh_get` 等待：回合结束或出现待决审批时立刻提前返回，并附上 `waited_ms` 与 `wait_reason`（`completed` / `approval_pending` / `timeout` / `aborted`）。只传 `conversation_id` 时，`dsh_get` 和 `dsh_status` 的 `run` 字段都按实际启动时间返回最近回合，包含共享同一回合目录的其他 MCP 实例。`dsh_list` 与 `dsh_status` 也会给出 `pending_approval_count`、`tool_elapsed_ms`、`attention` 提醒（待决审批、工具运行 ≥60 秒、长时间无进展），以及活跃会话的阶段 `phase`（`thinking` / `tool` / `answer` / `waiting_approval`，空闲为 `null`）和思考心跳 `thinking_chars` / `last_thinking_ago_s`（只含思考字符数与距最近思考块的秒数，**不含思考正文**）；`dsh_list(only_running=true)` 同样包含这些字段。进程状态和队列统计描述当前连接的实例。未开跑的排队任务可按 ID 单独查询。

服务接单前先落盘收据元数据。重启时，未开跑的排队任务会标为取消，尚未收到 ACP 结果的回合会标为中断。ACP 结果已暂存时，恢复会保留原终态和脱敏正文。如果最终 Git 快照没完成，结果会带 `git_snapshot_incomplete: true`，请检查实际工作区改动。原幂等键用于取回原结果，确认需要重新执行时使用新键。

升级时，服务会为保留的旧结果补写独立的幂等收据。若某个结果目录只读，请保留原结果文件，恢复该目录的写权限并重启服务，迁移会再次执行。其他会话仍可使用。

宿主取消阻塞中的 MCP 请求时，服务停止等待和发送进度。已派发的回合会继续运行并写出哨兵。要停止回合，请调用 `dsh_interrupt`。

## 🔔 用法：跑完自动通知（不轮询）

**审批策略为 `ask` 时**，使用回执中的等待命令，同时监听完成文件和空的 `.approval` 提醒文件。收到 `CHECK_INBOX` 就查 `dsh_inbox`、用 `dsh_approval_decide` 裁决并继续等待；`DONE` 表示结果文件可读。排队回合也要留意当前执行回合的审批。 如果一直没有文件出现，等待命令会在审批时限的一半时提醒检查一次，默认 150 秒。

`wait=false` 除了 `run_id`，还会返回 **`sentinel_file`**（哨兵文件路径）、**`sentinel_file_posix`**（Bash/MSYS 形式，**直接用它，不要手工转换**——转错了等待任务会一直挂到超时）以及跨平台等待命令 **`sentinel_wait_cli`**。回合结束时——**无论成功、失败还是被取消**——本服务都会往这个路径**原子写出**一个含最终 `status`、`result`（含本轮增量改动 `diff_stat.turn_changed_entries`）与**审核单**（`result.review`）的小文件。于是你不用轮询、也不用傻等：**用跨平台 CLI `dsh-any-agent wait`（事件驱动、支持一次等多个 run 与 `--mode all|any` / `--approval` / `--json`）或宿主后台任务等它出现即可，文件一到就会唤醒你。**

```bash
# 跨平台事件驱动等待（支持直接路径或 <conversation_id>:<run_id> 简写，多路并发推荐）
dsh-any-agent wait <sentinel_1> <sentinel_2> --mode all --json
dsh-any-agent wait <conv_id>:<run_id> --approval --json
```

也可以直接用 Bash 或 PowerShell 后台任务等哨兵：

```bash
# sent="$sentinel_file_posix"   ← 直接用工具返回里那个字段
sent='/c/Users/you/.dsh/.dsh-any-agent/runs/<conversation_id>/<run_id>.json'
dl=$(( $(date +%s) + 7500 ))          # 回合总时长上限（默认 2h）+ 5min；收据里的命令已按实际上限算好
until [ -f "$sent" ]; do
  [ "$(date +%s)" -ge "$dl" ] && { echo "TIMEOUT"; exit 1; }
  sleep 2
done
echo "DONE"                            # 后台任务退出 → 宿主唤醒你 → 读文件收活
```

Windows 宿主上 Git Bash 不可用（或会挂住）时，用 PowerShell 等原生路径 `sentinel_file`。在 Windows 上，后台收据的 structured 里有拼好、已转义的 **`sentinel_wait_powershell`**，直接用它：

```powershell
$f='C:\Users\you\.dsh\.dsh-any-agent\runs\<conversation_id>\<run_id>.json'   # 路径里的 ' 写成 ''
$dl=(Get-Date).AddSeconds(7500)
while(-not (Test-Path -LiteralPath $f)){ if((Get-Date) -gt $dl){ 'TIMEOUT'; exit 1 }; Start-Sleep -Seconds 2 }
'DONE'
```

文件出现后：**直接读它**即得 `status` 和 `result`（推荐——不受内存窗口限制、还扛服务重启），或用 `dsh_get(conversation_id, run_id)` 验收。一个回合用了很多工具时，完整结果（含每个工具的完整输入）可能超过客户端单次工具结果的上限；这时给 `dsh_get` 传 `max_chars`（如 8000）：预算**同时**作用于 text 与 structured，正文截断、工具只留名字/状态与 `input_chars`，完整版本始终在哨兵文件里。

设计要点（尤其**多会话并发**）：

- **不串台**：哨兵路径为 `<状态目录>/runs/<conversation_id>/<run_id>.json`，按会话分目录。`run_id` 的序号是每会话独立计数的，不同会话在同一毫秒可能生成同名 `run_id`——分目录后各写各的，绝不互相覆盖。每个 run 起一个独立后台任务即可，各自完成、各自唤醒。
- **闩锁语义**：文件写一次并保留。即便 run 在你启动等待任务**之前**就已完成，`[ -f ]` 也立刻为真，不会漏。
- **原子发布。** 本服务先写好临时文件（`tmp`），再用硬链接（`link`）发布哨兵。先发布者获胜，并发恢复会保留已发布的结果。`dsh_review` 通过临时文件加 `rename` 原子更新哨兵。
- **完成不靠推送**："跑完通知"完全由这个哨兵文件 + 你的后台等待任务实现，本服务不为此发 MCP 通知。唯一会发的通知是进度：调用带 `progressToken` 时，阻塞中的调用（`dsh_send(wait=true)`、`dsh_interject`）每 5 秒回报一次已等时长、当前工具名和本轮已产出字数（没有活跃工具且有思考字符时也会带上 `thinking N chars`），不含命令、路径或正文。
- **审核不随哨兵消失**：`result.review` 随结果一起写入，所以只读文件的调用方也能看到清单。之后 `dsh_review` 会**原子重写**这个审核块（`status` → `pass`/`partial`/`fail`，并写入 `notes`、`reviewed_at`、`review_file`），闩锁文件本身始终存在。审核记录在 `<状态目录>/reviews/` 下，和哨兵一样按 7 天 TTL 清理。
- **哨兵中的思考内容。** 哨兵默认省略 `result.thinking`，用 `thinking_omitted` 表示是否剥离了思考正文，并保留答复、思考统计、用量与经过凭证脱敏的工具输入。结果仍在内存中时，`dsh_get(run_id)` 可返回思考正文。详见[日志与隐私](security.md)。

> 服务启动时默认清理超过 7 天的哨兵和审核记录。`DSH_MCP_SENTINEL_TTL_MS` 可调整保留期，设为 `0` 可关闭清理。需要读取正文时请保留哨兵。独立的 `.key` 收据按相同保留期保存原回合 ID。仅剩收据时，用原键重试会返回 `replayed: true` 和 `result_available: false`。升级时会为仍保留的结果补建收据，沿用原文件时间。

## 🧵 用法：同时控制多个会话

```text
1. dsh_list(only_running=true)
     - … | id=448b239b… | 🔵进行中(已跑9s, 工具=pwsh, 本轮输出=40字) | cwd=…
     - … | id=33427096… | 🔵进行中(已跑8s, 本轮输出=34字)        | cwd=…
2. dsh_read(id,  cursor=0, skip_prompt=true)      # 跳过自己的 prompt 回显，只看工具/审批/正文
3. dsh_read(id2, tail=10, skip_prompt=true)       # 直跳尾部看最近 10 条，并把游标推到最新
4. dsh_read(id,  cursor=<上次>, skip_prompt=true) # 切回来增量续读；被追加过的条目会再次出现（按 seq 替换全文）
```

## 🌿 用法：和调用方同时改同一个仓库（worktree 隔离）

DSH 在后台跑的时候，你（调用方）多半还在同一个仓库里继续改文件。两边改同一批文件会互相覆盖，`workspace_changed` 和审核单的证据里也会混进对方的改动。这时用 `dsh_start(isolation="worktree")`：

- 服务为 `cwd` 所在的 git 仓库新建一个 worktree（放在本服务的状态目录下，不在仓库里）和分支 `dsh/<时间>-<随机>`，会话在里面干活；`cwd` 是子目录时映射到 worktree 里的同一子目录；
- 基于主检出当前的 **HEAD**：主检出里**未提交**的改动不会带过去（建会话的返回里会提示）；
- 新 worktree 里没有 `node_modules`、虚拟环境、构建产物，DSH 往往要先装依赖 —— 这是默认不开的原因；
- 改动留在那个分支上，**由你审核后自己合并**，服务从不自动合并；
- `dsh_release(forget=true)` 时 worktree 干净就删目录（分支保留，提交不会丢）；有未提交的改动就保留并告诉你路径；
- 出于安全，建、查、删 worktree 时**不跑仓库自带的 git 钩子和 filter 驱动**（`smudge` / `clean`；仓库可能不可信），所以 husky 这类在 checkout 时装东西的钩子也不会跑，Git LFS 管理的文件在 worktree 里只是指针文件（需要的话 DSH 可以在 worktree 里自己 `git lfs pull`）。
## 👀 旁路查看：派出去的活在干什么

调用方 agent 能 `dsh_read`，但坐在客户端前的你通常只看到一次 `dsh_send`。服务会把每个会话的活动写成 live 事件流（`<状态目录>/live/<会话id>/events.jsonl`），你可以**不经过 agent**直接看调用链：

```text
客户端（谁派的） → 会话 → 回合（派活 / 排队 / 插话） → 工具调用 · 审批
```

```bash
dsh-any-agent watch
```

```bash
dsh-any-agent dashboard
```

- `watch [会话id前缀]`：在终端里实时显示带 `#步号` 和失败工具首行错误摘要的调用链（`--running` 只看活动会话，`--once` 打印一次就退出，`--runs N` 每个会话显示最近几轮）。
- `dashboard`：起一个**只读**本地页面，打印出带一次性 token 的地址（只监听 `127.0.0.1`，校验 Host 头，没有任何能改变状态的按钮）；加 `--open` 直接用默认浏览器打开，可配合 `--conv <id>`、`--run <id>`、`--step <N>` 直接定位；`--export <conv> [--run <id>] [--step <N>] [--out <file>]` 可在命令行离线导出 HTML 快照；`--detach` 以后台模式运行并用 `dashboard status` / `dashboard stop` 查看或停止。
- **单任务时间线与卡住诊断**。在回合标题栏点 **单任务**，即可在同一列表查看编号后的工具、审批、插话和中断；失败工具会内联展示脱敏后的首行错误摘要。点击彩色时间条中的色块可跳到对应步骤并展开详情（超过 40 步自动归并成 40 段概览并附热点快捷按钮与 `#步号` 跳转框）。当会话处于待审批、单个工具持续运行 ≥60 秒或写者已异常退出时，左栏、顶部「待关注」筛选与回合内诊断条都会高亮提示。点 **链接** 复制回合地址（片段带 `&view=task`），点 **复制步骤链接** 追加 `step=N`，复制成功会弹出提示。实时链接包含访问 token，须在同一个仍在运行的本地看板中打开。
- **在 DSH 中定位**。在检查器查看工作区和原生标题，或将复制的提示词片段粘贴到 DSH 搜索框。打开步骤详情后，用轮次和 **轨迹搜索词** 缩小轨迹范围。打开 GUI 前先看写锁提示。如果 MCP 之后还要续接未加锁的会话，使用复制的 `dsh tui --resume <id>` 命令，查看完退出 TUI 即可释放写锁。
- **离线 HTML**。在回合标题栏点 **导出** 下载该回合的快照，或在会话顶部点 **导出会话** 下载整个会话的快照（命令行可用 `dsh-any-agent dashboard --export <conv>`）。用浏览器打开文件，可通过 `#step=N` 跳到对应步骤。文件包含看板中已记录的预览，省去看板访问 token、进程元数据和无关回合。
- **界面语言**：两者默认跟随系统语言（`DSH_MCP_LANG` / `LANG` / 系统区域设置），`--lang zh|en` 可指定；网页右上角也能切换，选择会被记住。
- 两者都是独立进程：不启动服务、不碰写锁、不连 DSH，所有客户端（Claude Code、Codex、Cursor…）派出去的会话都能一起看到。
- 写者进程已退出而回合没有结束的，显示为"中断"。
- **token 用量**：每个回合的输入 / 输出 / 缓存读写增量、会话累计和上下文窗口占用，回合进行中就会更新（数字取自 DSH 自己的会话记录）。dashboard 右栏有"Token 消耗"面板和每回合用量图。
- 级别用 `DSH_MCP_LIVE` 调：`detail`（默认，带脱敏后的命令/路径/prompt 预览）、`meta`（只有工具名、状态、计时、审批类型）、`off`。**思考内容在任何级别都不写**。事件文件和哨兵同一个 7 天 TTL；`dsh_release(forget=true)` 会一并删掉。

## 🤫 思考内容：默认隐藏

DSH 在模型层就把思考与正文分开，ACP 又把它们做成**两条独立流**。本服务默认隐藏思考内容，只返回**统计**（字数、耗时、段数）——调用方知道它想过，但不必为思考内容付上下文成本。

思考深度默认 `medium`（可用 `DSH_MCP_REASONING_EFFORT` 覆盖，空串/非法值回落 `medium`）。按任务复杂度在 `dsh_start` 动态选 `reasoning_effort`：`low` = 1–2 文件小改动、定向编译/lint 修复、文案/注释修改、只读冒烟检查；`medium`（默认）= 常规功能开发、CLI/测试、文档同步、清晰重构；`high` = 跨模块架构改造、系统底层/Win32/FFI/unsafe/COM/GDI、安全边界解析/沙箱、复杂状态机；`xhigh` / `max` = 极少数高难疑难排查（并发竞态、内存/句柄泄漏、密码学/协议边界）；传 `default` 还原 Provider default。

- `reasoning=hide`（默认）—— 丢弃内容，返回统计
- `reasoning=marker` / `summary` / `full` —— 逐步放出更多内容（注意上下文预算）
- `dsh_read(include_reasoning=true)` —— 只返回**当前正在跑那一轮**的实时思考；不进缓冲，回合结束即丢弃

> 本服务自己的日志、状态文件和实时事件流均省略思考正文。完成哨兵和 `.running` 检查点也默认省略，开启 `DSH_MCP_SENTINEL_INCLUDE_REASONING=1` 后，两者都会在写入前对保留的 `thinking` 做凭证脱敏。即使使用 `reasoning=hide`，DSH 自己也始终在 `~/.dsh/sessions/**/session.v4.jsonl.zstd` 中保存完整思考正文，以便恢复会话。

## 🧭 回合结果里的自动提示

- **401/402 路由切换**：0 步快速失败（或启动失败）命中 HTTP 401/402 鉴权/余额错误时，结果与审核单会附带 `route_hint`：只列出当前 profile 中其他可用路由名（不含密钥/URL），可传 `dsh_start(provider="<路由名>", model="<模型名>")` 切换，或修改 `cordis.patch.yml` 后重试。
- **Windows 沙箱 ACL 修复**：工具或错误命中 `SetNamedSecurityInfoW` error 5 时，结果挂载 `sandbox_acl_hint`，给出先备份再 `icacls /grant "<账户>:(OI)(CI)F"` 与对父目录 `/restore` 的可回滚命令。
- **UTF-8 BOM 变更复核**：本轮改动 `.iss` / `.isl` / `.ps1` / `.psm1` / `.psd1` 且 UTF-8 BOM 状态相对回合前/HEAD 变化（例如 `apply_patch` 剥离 BOM）时，结果挂载 `bom_changes`，审核单、证据与渲染都会提醒复核编码。
- **预检**：`dsh_doctor(cwd="<工作区路径>")`（终端 `dsh-any-agent doctor --cwd <目录>`）会在 Windows 上预检该工作区 ACL 所需 `WRITE_DAC`，提前发现上述 error 5。
