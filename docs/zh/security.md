> 返回 [README](../../README.zh.md)

# 🔐 权限

审批上下文会掩去 GitHub、AWS、Slack 和 JWT 令牌、内嵌 JSON 的凭据字段、各类 URL 中的密码，以及 Authorization、Proxy-Authorization、Cookie、Set-Cookie 和 X-Api-Key 请求头中的凭据。常驻进程控制通道不可用时，仅在操作系统确认 PID 启动时间后发送终止信号。

| 档位 | 审批默认 | 用途 |
|---|---|---|
| `workspace-write`（默认） | `auto-deny` | DSH 沙箱限制可写范围，越界审批默认拒绝 |
| `danger-full-access` | `auto-allow` | 整机写权限，DSH 不再发审批。个人使用最省事：`dsh-any-agent-setup --yes --permission danger-full-access` 把它设成默认档，这本身就算机器侧允许；默认档是别的、只想让个别会话用时，另设 `DSH_MCP_ALLOW_FULL_ACCESS=1` |
| `read-only` | `auto-deny` | 分析不信任样本（恶意软件、来路不明 dump） |

`DSH_MCP_APPROVAL` 同时是本机的默认审批策略和上限，按从严到宽依次为 `auto-deny`、`ask`、`auto-allow`。调用方可以传更严格的 `on_approval`。恢复已有会话时也会应用当前上限。设 `DSH_MCP_APPROVAL=ask` 后重连，可用 `dsh_approval_decide` 逐条裁决。

DSH 按会话档位应用沙箱。启用 `danger-full-access` 后，命令以当前用户权限执行，DSH 会跳过审批。检查不可信内容时用 `read-only`。

显式启用 `auto-allow` 后，DSH 遇到沙箱拦截时可以申请并获得 `sandbox_permissions: danger-full-access`。回合结果记录 `auto_approvals_total`、`auto_escalations_total` 和最多 20 条脱敏审批摘要。审核单会列出放行和提权的次数。

**`read-only` 是强制边界，不只是默认值**：它固定使用 `auto-deny`；给只读会话传 `auto-allow` / `ask` 会在 `dsh_start` 被直接拒绝，审批层也会拒绝来自只读会话的任何权限请求。建会话/resume 后还会回读会话自己记录的权限档；只读档如果在 DSH 投影缓存刷盘窗口内仍读不到记录，会 **fail-closed 拒绝继续**，而不是只依赖审批层兜底。否则 profile 的 `defaultPreset` 加宽松审批策略可能放行写操作（对抗审计实测过）。

## 🧷 输入边界

- **`conversation_id` / `run_id` 是路径安全的单段 id**：它们会参与哨兵、审核、元数据与墓碑的路径拼接；服务只接受字母/数字/`._-` 组成的单段（最长 200），带分隔符或 `..` 的值在 `join()` 之前就被拒绝。覆盖 `dsh_get` 的哨兵回读与 `dsh_review` 的 `<状态目录>/reviews/<会话>/<run>.review.json` 写入。
- **可写档位下 `cwd` 不能是文件系统根目录**：`workspace-write` 选 `/` 或 `C:\` 会让沙箱根变成整个磁盘；家目录/根目录守卫会先解析 symlink，所以指向根目录或家目录的软链也会被拒绝。`danger-full-access` 仍需显式开启。
- **`title_hint` 最长 200 字**（schema + 运行时）：它会写进注册表与侧车，且每轮都会重复落盘。

MCP 宿主在 Windows 上通过 `System32` 的绝对路径执行进程检测、注册表探测和仪表板的浏览器启动命令。Git 从宿主 `PATH` 的绝对路径条目中查找，请只把信任的目录加入 `PATH`。相对的 `DSH_BIN` 和 `DSH_RUNTIME` 以 MCP 服务的工作目录为基准解析，再在目标工作区启动子进程。

## 🪟 会话在 DSH GUI 里的可见性

两件事，别混淆：

| | 取决于 | 现状 |
|---|---|---|
| **工作区是否生效** | 会话的 `cwd` | ✅ 永远正确。进程工作目录、文件落点、沙箱可写根都跟着它 |
| **GUI 里是否分组** | `~/.dsh/storages/workspace.json` 的 `sessionIds` | ⚠️ 本服务会登记，但**正在运行的 DSH 服务把注册表缓存在内存里**，外部改文件要重启 DSH 才生效 |

**"生效"有实测**（[`test/workspace-effect.mjs`](../../test/workspace-effect.mjs)）：桌面两个文件夹各开一个会话，派活时**不给任何路径**，结果两个会话各自把文件写进了自己的工作区、自报的当前目录正确、没有泄漏到 MCP 服务工作目录 / 家目录 / 临时目录 / 另一个工作区（24/24 全过）。

维护命令：

```bash
dsh-any-agent-workspaces --help
dsh-any-agent-workspaces --list                  # 查看注册表
dsh-any-agent-workspaces --backfill              # 扫描磁盘上的会话，全部补登记
dsh-any-agent-workspaces --prune-temp            # 清掉临时目录条目
dsh-any-agent-workspaces --prune-empty           # 清掉"无会话且路径已不存在"的工作区
dsh-any-agent-workspaces --purge-test-sessions   # 删测试会话（规则写得很死）
```

> ⚠️ 重启 DSH 之前**别在 GUI 里操作工作区**，否则服务会用内存状态把文件覆盖回去。

## 🕶️ 日志与隐私

默认**完全静默**，一个字节都不输出。

1. MCP 的 **stdout 是协议通道**，混进任何东西都会破坏报文；
2. 本服务被 Claude/Codex 拉起，它的 stderr 会进**对方的日志**；
3. DSH 子进程的 stderr 可能夹带模型输出（**含思考内容**），所以默认既不转发也不落盘。

| 级别 | 行为 |
|---|---|
| `silent`（默认） | 什么都不输出 |
| `info` | 只输出本服务自己的生命周期事件，**绝不含 DSH 的任何输出** |
| `debug` | 更细的本服务事件；仍不打印 DSH 输出 |
| `DSH_MCP_LOG_STDERR=1` | 额外转发 DSH 原始 stderr（**可能含思考内容**） |

**落盘的回合结果默认省略思考正文。** 本服务保存答复和审核证据，便于调用方断线后取回。

- 不写日志（默认静默）；状态文件与 `<状态目录>/meta/` 下的会话元数据侧车都只有元数据（id、cwd、权限、计数、标题提示），冒烟测试里有一条断言专门守注册表。
- `dsh_status` / `dsh_list` 的 `phase`、`thinking_chars` 与 `last_thinking_ago_s` 只是阶段、字符数和距最近思考块的秒数，不包含思考正文。
- **异步完成哨兵保存答复、用量和经过凭证脱敏的工具输入。** 命令和文件内容仍可能敏感。默认情况下，即使请求 `reasoning=full`，哨兵也会剥离 `result.thinking`，用 `thinking_omitted` 表示是否剥离了思考正文。`dsh_get(run_id)` 可从内存中返回它。启用 `DSH_MCP_SENTINEL_INCLUDE_REASONING=1` 后，保留的 `thinking` 同样经过凭证脱敏。
- **审核记录是第二个刻意落盘的产物**：`<状态目录>/reviews/<会话id>/<run_id>.review.json` 保存裁决、理由/findings、清单与证据摘要。理由、findings、任务预览、证据**以及每个清单项**都走同一套凭证脱敏（清单会拼接 `result.error`），且**不含思考正文**；新清单可能含 HTTP 401/402 的其他路由名（仅路由名，不含密钥/URL）与 Windows 沙箱 ACL 修复提示（含工作区路径、当前账户名与 `icacls` 命令），证据中还可能含 BOM 变更文件路径（`bom_changes`）。它可能引用代码或路径，同样按敏感数据对待。
- 哨兵**与审核记录**默认 7 天后由启动清理删除（`DSH_MCP_SENTINEL_TTL_MS`，`0` 表示永久保留）。
- live 事件流（`<状态目录>/live/`，供 `watch` / `dashboard` 查看）默认带**脱敏后的**命令、路径与 prompt 预览，暴露面不超过哨兵；不含思考内容，同样按 7 天清理。不想落这些预览就设 `DSH_MCP_LIVE=meta`，完全不要就设 `off`。`dashboard` 只监听 `127.0.0.1`，要求一次性 token 并校验 Host 头，且是只读的。

> DSH 会在 `~/.dsh/sessions` 中保存自己的会话日志，用于恢复对话。即使设置 `reasoning=hide`，这份日志仍包含完整的思考正文。

### 📁 本服务写到磁盘上的东西

`<状态目录>` 默认是 `~/.dsh/.dsh-any-agent/`，跟随 `DSH_MCP_STATE`。开启 `DSH_MCP_SENTINEL_INCLUDE_REASONING=1` 后，完成哨兵和临时的 `.running` 检查点都会对保留的 `result.thinking` 做凭证脱敏。即使 `DSH_MCP_STATE` 指向其他目录，下表中的设置文件和工作区注册表锁仍默认位于 `$DSH_HOME/.dsh-any-agent/`。

| 路径 | 内容 | 保留多久 | 怎么关 / 清 |
|---|---|---|---|
| `<状态目录>/conversations.json`、`meta/<会话id>.json` | 会话注册表与元数据：id、cwd、权限、计数、标题提示；不含正文 | 到会话被 forget | `dsh_release(forget=true)` |
| `<状态目录>/runs/<会话id>/<run_id>.json` | 完成哨兵：正文、用量、审核单、工具输入（均已脱敏） | 7 天（`DSH_MCP_SENTINEL_TTL_MS`） | `DSH_MCP_SENTINEL_TOOL_INPUTS=0` 只留工具输入的长度（自动放行审批的命令预览也去掉）。保留文件可继续查询正文 |
| `<状态目录>/runs/<会话id>/run-key-<哈希>.key` | 原回合 ID，文件名含调用方幂等键的哈希 | 启动时按哨兵的保留期清理 | 删除正文后保留此收据可防止重复派发 |
| `<状态目录>/runs/<会话id>/<run_id>.running` | 接单回执：run ID、调用方幂等键、脱敏任务预览、排队或执行状态、所属进程，以及最终 Git 快照前暂存的脱敏结果 | 写出哨兵时删除 | 状态目录应位于支持硬链接的文件系统 |
| `<状态目录>/reviews/<会话id>/<run_id>.review.json` | 审核记录：裁决、理由、清单、证据摘要（已脱敏，可含 `bom_changes` 路径、路由名与 ACL 修复提示） | 同哨兵，7 天 | `DSH_MCP_REVIEW=off` 不自动出审核单 |
| `<状态目录>/live/<会话id>/events.jsonl` | live 事件流：事件类型、时间、工具名、客户端名；默认还带脱敏后的命令 / 路径 / prompt 预览 | 同哨兵，7 天；5 MB 滚动 | `DSH_MCP_LIVE=meta` 去掉预览，`off` 不写 |
| `<状态目录>/settings.json` | `dsh-any-agent team on/off` 写入的团队模式开关 | 重启后保留 | `team off` 关闭，`DSH_MCP_SETTINGS` 可更改文件路径。 |
| `<状态目录>/workspace-registry.lock` | 更新工作区时使用的临时写锁，暂存在 DSH 的 `storages/` 目录之外 | 更新完成后释放 | 启动时清理遗留的锁暂存目录。 |
| `<状态目录>/locks/<会话id>.json` | 写锁持有者登记：本服务与 DSH 子进程的 PID、cwd | 释放会话或进程退出后清 | — |
| `<状态目录>/worktrees/` | `isolation=worktree` 的会话目录（仓库检出 + DSH 的改动） | 干净的随 forget 删；有未提交改动的保留；分支始终保留 | 不用 `isolation=worktree`；`DSH_MCP_WORKTREES_DIR` 换位置 |
| `<状态目录>/daemon-<id>.json`、`daemon-<id>.log`（POSIX 上还有 `.sock`） | 常驻进程的 PID、管道/socket 路径与随机令牌（仅本用户可读）；它的 stderr | 信息文件随进程退出删；日志 10 MB 滚动成 `.1` | `--no-daemon` 退回直连，或 `dsh-any-agent daemon stop` 优雅关闭 |
| `$DSH_HOME/.dsh-any-agent-forgotten/<会话id>.json` | forget 墓碑：会话 id 与时间 | 会话文件不在了就在启动时清 | — |
| `DSH_MCP_AUDIT_FILE` 指向的文件 | 元数据审计：事件、id、裁决、计数；不含 prompt、正文、思考、工具输入 | 10 MB 滚动成 `.1` | 默认不写（不设该变量） |
| `<状态目录>/update-check.json` | `dsh_doctor` 上次从 npm 查到的最新版本号与时间 | 24 小时后重查覆盖 | `DSH_MCP_UPDATE_CHECK=0`（同时不再联网） |
| 客户端配置旁的 `.bak-dsh-<时间戳>` | `dsh-any-agent-setup` 写入前的原配置 | 每个配置文件最多 20 份（`DSH_MCP_BACKUP_KEEP`） | 手动删 |

联网：`dsh_doctor` 默认访问 `registry.npmjs.org` 查询本包最新版本，请求只带固定的包名和 `Accept` 头。响应和缓存的版本必须符合完整 SemVer，联网出错时显示固定的失败原因。可用 `DSH_MCP_UPDATE_CHECK=0` 关闭。模型请求由 DSH 发出，不经过本服务。

DSH 那一侧（不归本服务管）：`~/.dsh/sessions` 里的会话日志（含完整思考，见上）；本服务还会把会话的工作区登记进 DSH 的 `workspace.json`，GUI 才看得到这些会话（`DSH_MCP_REGISTER_WORKSPACE=0` 关闭）。

`registry_lock` 显示注册表写锁的持有进程与时长，活跃持有者的锁会保留。`runs_dir` 也会检查硬链接能力。`worktrees` 估算隔离工作树的文件总大小，未完成的扫描会显示已扫描部分的下限。超过 500 MiB 或扫描不完整时会提示警告。可用 `git worktree list` 与 `git status` 查看保留的改动。
