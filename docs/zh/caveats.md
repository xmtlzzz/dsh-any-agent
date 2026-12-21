# 使用注意事项

> 返回 [README](../../README.zh.md) · [English](../en/caveats.md)

让 Claude / Codex 通过本 MCP 驱动 DSH 时，会真正踩到的坑与关键取舍。每条都写成 **现象 → 原因 → 对策**。

---

## 一、注册与启动

### 1.1 profile 必须先建，否则连不上模型
- **现象**：所有回合都失败，报 `no adapter registered for provider "xxx"`。
- **原因**：本服务不自带任何 provider 配置，它驱动的是 `~/.dsh/profiles/dsh-mcp/` 这个 profile。
- **对策**：`dsh --profile dsh-mcp --from-default-profile acp`，然后照 [`profile-example/cordis.patch.yml`](../../profile-example/cordis.patch.yml) 填上你自己的 provider。0.5.0+ 首次启动会自动 bootstrap 这个 profile，通常无需手工执行；只有在 `DSH_MCP_BOOTSTRAP=0` 或 profile 损坏时才需要。

### 1.2 ★ 最常见的坑：ACP 的模型不走 `agent-default-model`
- **现象**：明明在 `agent-default-model` 里配了自己的 provider，会话却报 `no API key for provider route "deepseek-official"`。
- **原因**：ACP 的模型读的是 `dsh-acp` 插件自己的 `config.provider` / `config.model`，而 `acp` bundle 把它**硬编码**成了 `deepseek-official`。
- **对策**：profile 补丁层里必须覆盖 `id: acp` 那一行的 `config`：
  ```yaml
  - id: acp
    name: "@deepseek-ai/dsh-acp"
    config:
      provider: <你的 provider>
      model: <你的模型>
  ```

### 1.3 ACP 的思考深度默认**不是** max，本服务默认显式设成 `medium`
- **现象**：以为思考深度已经是最大档，其实不是。
- **原因**：ACP 的 `reasoning_effort` 初始值是**空串**（= "Provider default"）。
- **对策**：本服务在每次 `session/new` 与每次 `session/resume` 之后都会显式下发档位，默认 `medium`（可用 `DSH_MCP_REASONING_EFFORT` 覆盖，空串/非法值回落 `medium`；传 `reasoning_effort: "default"` 可还原 Provider default）。按任务复杂度在 `dsh_start` 动态选 `low|medium|high|xhigh|max`：小改动/定向修复用 `low`，常规开发与文档同步用 `medium`，跨模块/系统底层/安全边界用 `high`，疑难排查才用 `xhigh`/`max`。想省钱就别默认拉满。

### 1.4 千万别把 dsh-any-agent 自己注册进 DSH 的 MCP 列表
- **现象**：无限递归 —— DSH 调用 dsh-any-agent，dsh-any-agent 再拉起一个 DSH……
- **原因**：DSH 是 MCP 客户端，本服务是 MCP 服务端，两边都能挂对方。
- **对策**：不要把它写进任何 DSH profile 的 `dsh-mcp-client` 条目。

### 1.5 `DSH_BIN` 探测失败
- **现象**：启动即报 `DSH CLI 入口未找到`。
- **原因**：DSH 装在非常规位置。本服务自动识别 DeepSeek Harness 桌面版（Windows 卸载注册表 +
  各平台默认安装位置，用桌面版自带运行时跑 asar 里的 CLI）、npm 全局安装和 npx 缓存。
- **对策**：先跑 `dsh_doctor` 看 `dsh_candidates`；便携版/自定义位置再显式设置
  `DSH_BIN=/path/to/node_modules/@deepseek-ai/dsh/lib/bin.js`（可指进 `app.asar` 内部）。

---

## 二、成本与预算（最容易失控的一块）

### 2.1 `dsh_send` **默认就不阻塞** —— 别再多此一举传 `wait=false`
- **现状**：`wait=false` 已经是**默认值**。派完立刻拿到 `run_id` + `sentinel_file`，回合在后台跑，跑完由哨兵文件唤醒你。
- **什么时候才该传 `wait=true`**：只有你真要"原地等结果"时。它会占住调用方自己的回合；到达 `timeout_ms`（**默认 0 = 一直等**）后**不会取消回合、也不会丢结果**，只会转成后台并把收据给你。所以"超时"再也不是灾难，你不必再自己发明超时。
- **验收**：`dsh_get(conversation_id, run_id)`，或直接读哨兵文件（推荐，不受内存窗口限制）。

### 2.2 会话是"长期"的，历史会一直累积
- **现象**：同一个会话聊到后面越来越贵、越来越慢。
- **原因**：`conversation_id` 复用时会带着完整历史继续；token 成本随轮数线性上升。
- **对策**：**一个会话干一件事**，做完就 `dsh_release`；新任务开新会话。需要长跑时留意 `dsh_get` 返回的 `context_pressure`。

### 2.3 上下文压缩会让模型"忘记"老细节
- **现象**：聊了很久之后，agent 记不清早期的具体内容。
- **原因**：DSH 在压力到阈值时会自动压缩（摘要化的旧内容 + 保留最近一部分），**模型看不到老细节了**（注意：磁盘上的会话日志并没丢，压缩只是"模型视角"的）。
- **对策**：关键约束在每轮里重申；或者把重要结论自己记下来。`dsh_get` 的 `context_pressure.pressureTokens / contextWindow` 能提前看出压力。

### 2.4 `reasoning=full` 很烧上下文
- **现象**：账单比预期高很多 / 上下文很快被撑满。
- **原因**：思考内容往往比正文长好几倍。
- **对策**：默认就用 `hide`（只给字数/耗时统计）。真需要时用 `marker` 或 `summary`，`full` 只在排障时短暂使用。

### 2.5 重连后如何找回回合
- 用 `dsh_get` 和原 `run_id` 或 `client_run_id` 查回合。内存保留最近 20 条，磁盘结果在保留期内仍可查询。
- 只有会话 ID 时，直接调用 `dsh_get(conversation_id)` 查当前或最近已开始的回合。

### 2.6 哨兵文件会占磁盘
- **现象**：`$DSH_HOME/.dsh-any-agent/runs/<conversation_id>/` 下文件越攒越多，每个都含完整正文。
- **原因**：哨兵是**闩锁**——写一次并保留，晚到的等待方才能不漏，所以它不会自己消失。
- **对策**：服务**启动时会清掉超过 7 天的**（`DSH_MCP_SENTINEL_TTL_MS` 调，`0` 关闭）。需要回查正文时请保留哨兵文件。独立收据在保留期内防止原幂等键重复派发。哨兵**不含思考内容**（`result.thinking` 被剥掉，并始终给出布尔 `thinking_omitted`）；它还会包含用量与**已按审批规则脱敏的工具输入**，仍应按敏感文件对待。

### 2.7 用 dashboard 盯 token，比事后看账单早（0.6.2 起）
- **现象**：一个回合烧了多少 token，以前只能等结束后看 `dsh_get` 的用量，或者事后看账单。
- **做法**：开 `dsh-any-agent dashboard`（或 `watch`）。每个回合的输入 / 输出 / 缓存读写在**回合进行中**就会更新，右栏"Token 消耗"面板还有缓存命中率、上下文窗口占用和每回合用量图。缓存命中率突然掉下来、或某一轮远高于其它轮，就是该看看它在干什么、要不要插话的时候。
- **数字从哪来**：DSH 自己的会话记录（投影缓存里的 `tokenUsage` / `contextPressure`），本服务只是读出来，不自己估算。会话累计包含 live 之前的回合；DSH 还没写入时面板显示"暂无数据"。

---

## 三、并发与会话管理

### 3.1 一个会话同一时刻只能跑一个回合
- **现象**：`dsh_send` 报"会话正在跑另一个回合"。
- **原因**：ACP **明确拒绝并发 prompt**：`a prompt is already in flight for this session`。
- **对策**：改口用 `dsh_interject`（`interject` 打断改口 / `queue` 排队接着说），或先 `dsh_interrupt`。

### 3.2 空闲进程默认 10 分钟后回收
- **现象**：`dsh_status` 显示 `detached`（没有附着进程）。
- **原因**：0.4.0 起 `DSH_MCP_IDLE_TTL_MS` 默认 `600000`（10 分钟），空闲超时的会话进程会被回收；另有 `DSH_MCP_MAX_LIVE=4` 的保活上限。**`detached` 不是错误** —— 会话本体在磁盘上，下次派活会自动 `session/resume` 复活，历史完整。
- **对策**：想让某个会话一直热着、一直握锁，用 `dsh_start(keep_alive=true)`；想全局不回收，设 `DSH_MCP_IDLE_TTL_MS=0`（代价见 §3.12）。

### 3.3 在 GUI 里打开会话

本服务持有写锁时，GUI 以只读方式打开会话，可以查看回合和答复。要在 GUI 中写入，先用 `dsh_release` 交还会话，再打开它。GUI 打开未加锁的会话后会一直持有写句柄，直到重启 DSH 桌面版或 `dsh web`。

### 3.4 会话 id 是服务端分配的，不要自己编
- **现象**：拿一个手写的 id 去 `dsh_get`，报 `未知会话`。
- **原因**：id 由 DSH 在 `session/new` 时分配，本服务原样保留。
- **对策**：一律从 `dsh_start` / `dsh_list` 拿 id。

---

### 3.5 ★ 写锁：一个会话同一时刻只能有一个写者
- **现象**：某个会话突然动不了，报错含糊（`Internal error` 或「当前会话已被占用」），重派也没用。
- **原因**：DSH 的会话目录有**跨进程写锁**，语义是**持有者活着就永不过期**，而且**没有 API 能从活的持有者手里夺走**。本服务为"保持对话"让 DSH 进程常驻，此时写锁归本服务持有：
  - 本服务持锁期间，GUI 可以只读查看会话，无法写入或夺锁。
  - GUI 打开未加锁的会话后，本服务的 `session/resume` 要等 DSH 桌面版或 `dsh web` 重启才能取得写锁。
- **为什么错误看不懂**：`SessionAlreadyOwnedError` 不是 JSON-RPC 标准错误，会被 ACP 包成笼统的 `-32603 "Internal error"`，真实原因藏在 `error.data` 里（本服务现在会取出来并翻译成人话）。
- **对策**：看 `dsh_status` 的 `lock_holder` 字段：
  - `stale-mcp`（**活着但卡死**：心跳超过 90 秒没续；真正的崩溃会让子进程随管道关闭退出、锁自动释放）→ `dsh_takeover` 核实持锁进程身份后接管（无需 `force`）；
  - `live-mcp`（另一个活着的 dsh-any-agent 实例在用）→ 先在那边 `dsh_release`；确实要夺用 `dsh_takeover(force=true)`；
  - `none`（多半是你自己的 GUI 开着它）→ **本服务绝不杀**，请重启 DSH 桌面版 / `dsh web` 释放写锁（界面切走或归档不会释放）；平时看进度请用 `dsh-any-agent watch` / `dashboard`。

### 3.6 ★ "抢锁" = 杀掉持有者，所以必须先知道那是谁
- **原因**：Windows 上是命名内核信号量，POSIX 上是 `flock`；持有者进程一死，系统就释放 —— 这是**唯一**的夺锁手段。
- **所以**本服务只登记**自己的子进程在真正拿到锁之后**的持有状态（`<状态目录>/locks/<会话id>.json`，含 pid + 心跳）。判定不了的持有者**一律不杀**。
- **为什么对 GUI 绝不杀**：GUI 的会话跑在 **`dsh web` 那一个进程里**（不是一会话一进程）。杀掉占锁的它 = 整个界面 + **该进程里所有 GUI 会话（含你正在看的那个）一起断**。磁盘上的会话能 resume，但进行中的回合会丢。
- 要把写权限交给 GUI，可用 `dsh_release`。本服务持锁时就可以在 GUI 中只读查看会话。

### 3.7 ★ 崩溃 vs 卡死（实测结论，别猜）
- **崩溃**（MCP 被强杀 / 重启）：它拉起的 DSH 子进程会**跟着退出** —— 子进程的 stdio 是连着父进程的管道，管道一关它就见到 EOF 自杀。所以**锁会自动释放，不会留下握着锁的孤儿**，重启后总能拿回来。
  - 下次启动会根据磁盘记录补写哨兵。已暂存 ACP 结果的回合会保留原终态，尚未结束的回合会标为中断。
- **卡死**（MCP 还活着但不动了，心跳超过 90 秒没续）：这才是 `stale-mcp`，用 `dsh_takeover` 核实持锁进程身份后接管（无需 `force`）。
- **判据**：看 `dsh_status` 的 `lock_holder`。注意 `none` 不等于"锁空着"，也可能是"锁在非本服务的进程手里"（多半是 GUI）。

### 3.8 ★ 异步派活的生命周期（"派完 → 等 task → 回头再进"）
- **不会**因为你异步派活就留下什么"半持锁"状态：锁跟着**进程**走 —— 进程活着就握着，进程退出就释放。
- **空闲回收是安全的**：空闲超过 `DSH_MCP_IDLE_TTL_MS`（默认 10 分钟）后回收进程 → 锁释放 → 下次派活自动 resume 复活。回收时**先确认进程真的退出、再删登记**（否则锁会变成"无名持有"，连 `dsh_takeover` 都拒绝）。
- **回头再进的三种情形**：
  - 进程还活着 → 直接续上 ✓
  - 进程已被回收（或你 `dsh_release` 过）→ 自动重建 + resume ✓
  - **锁被别人占着** → 报"写锁被占用"并告诉你是谁（见 §3.5）✓
- **MCP 服务重启后**，先按原回合 ID 或幂等键查询。若结果是 `interrupted`，先核对工作区，再决定是否用新键重派。

### 3.9 ★★ 权限档的无声提权陷阱（最危险的一个坑）

- **现象**：`dsh_start(permission: 'read-only')` **返回** `"read-only"`，但会话**实际跑的是完全权限**。调用方以为在沙箱里分析样本，其实没有。
- **根因**：profile 里若写了 `defaultPreset`，`dsh-permission-presets` 会在**会话创建时**把它"应用到 sandbox 模式与审批策略"，
  从而**盖掉** `dsh-base` 从 `DSH_PERMISSION_MODE` 推导出的模式。钉死 `danger-full-access` 就等于每会话都提权。
- **正确写法**：profile 里**只定义预设、不要写 `defaultPreset`**。此时插件使用"推断默认值"（按 sandbox + approval 的组合去匹配预设），
  而 `dsh-base` 的组合规则是 `mode = DSH_PERMISSION_MODE ?? 'workspace-write'`、`policy = (mode === 'danger-full-access') ? 'never' : 'ask'`，
  正好与三档一一对应 → **每个会话的真实档位就由启动时传入的 env 决定**。`profile-example/cordis.patch.yml` 已是正确写法。
- **怎么验证**：**别看工具的返回值**（那正是会说谎的地方），去读**会话自己记录的事实**（投影缓存里的 `permissions.preset` / `sandboxMode`）。
  仓库里的 `test/permission.mjs` 就是这么做的，三档逐一核对且三档互不相同。
- **另一个注意**：档位是在 **`dsh_start` 时定下的**。DSH 的设计是"**resume 的会话保留它自己记录的权限**"，
  所以事后改 `permission` 参数**不会**改变已有会话 —— 要换档就新建会话。

### 3.10 ★★ 在 web 里打开未加锁的会话（A/B 实测）

MCP 没有子进程时，独立进程连续两次 `session/resume` 都成功。在 web 界面打开会话后，同一探测返回 `already owned by an active write handle`，说明 `dsh web` 取得了原本空闲的写锁。本服务仍持锁时，GUI 只读打开（见 §3.12）。要独立于写锁查看实时工具、审批和 token，可用 `dsh-any-agent watch` 或 `dsh-any-agent dashboard`。agent 可用 `dsh_read` 或等待哨兵。

### 3.11 ★★ GUI 会一直持有已取得的写句柄

GUI 打开未加锁的会话后，切换到其他会话仍会持锁，等待和归档也不会释放。要把写权限交还 MCP，需重启 DSH 桌面版或 `dsh web`。

### 3.12 ★★ 无损解法：让 MCP 一直握着锁（`keep_alive=true` 或 `DSH_MCP_IDLE_TTL_MS=0`）
- **病因链（已完整实测）**：TTL 非零时（默认就是 10 分钟），任务跑完 → 会话空闲超过 TTL → **空闲回收把子进程收掉、写锁腾出来** → 你正好在这时去 web 看进度 → **GUI 拿走锁并且永不归还**（切走 ✗ 等待 ✗ **归档也不释放** ✗，已核实归档确实生效）→ MCP 之后每一次 resume 都失败 = "任务完成后总是接不回去"。
- **解法**：对必须握锁的会话用 **`dsh_start(keep_alive=true)`**（不受空闲 TTL / `MAX_LIVE` 回收），或全局设 **`DSH_MCP_IDLE_TTL_MS=0`（永不回收）**。MCP 就一直握着写锁：
  - 你在 GUI 里点它 → **GUI 以只读方式打开，你照样能看到内容** ✓（实测：能看、能看到回合与答复 ✓）
  - 用独立实例探测确认：**持有者仍是本服务的 PID、心跳新鲜** → **锁没有被抢走** ✓
  - **两边都不受影响**：你看得见进度，而 MCP 的任务照跑、之后照常接回 ✓
  - **零数据损失、零重复、零磁盘开销** ✓
- **代价（实测内存）**：每个保活的会话约 **300–480MB**（两次冷启动实测单个活跃会话新增 476MB / 295MB；**近似线性**，10 个可达 3–5GB）✗ 不会"爆"，但确实要花。三种控制手段：
  - ★ **默认就有：`DSH_MCP_MAX_LIVE=4`** —— 超过就回收**最久没用过**的那个（**在跑的回合绝不回收**）→ "**内存有界，锁尽量在手**" ✓ 窗口内的会话写锁照握、GUI 抢不走 ✓
  - **一批活干完**：`dsh_release(all=true)` 一次放掉**空闲**会话，内存回收 ✓ **无损**（会话日志都在磁盘上，之后照常 resume ✓）；正在跑的回合默认跳过，要连它们一起停掉传 `force=true`（那会中断回合）。
  - 或保持 `DSH_MCP_IDLE_TTL_MS` 为毫秒数（默认 10 分钟；代价：锁可能被 GUI 拿走 ✗）
- **一句话**：回收省内存，但会把锁让出去；不让锁 = 用内存换"永远不会被静默锁死"。
- **数据始终无损**：被 GUI 占住的会话**本体完好**，重启 `dsh web` 后 MCP 照常 resume 它 —— 丢的只是"当下能不能接着用"，不是内容。

## 四、权限与安全（认真看）

### 4.1 服务端裸默认是 `workspace-write`；完全权限要机器侧显式开启
- **现象**：一旦用上 `danger-full-access`，DSH 能碰你账户能碰的任何东西。
- 服务端和 setup 默认使用 `workspace-write`。把机器上的默认档设为 `danger-full-access` 即表示允许完全权限。保留其他默认档时，单个会话要使用完全权限需设置 `DSH_MCP_ALLOW_FULL_ACCESS=1`。显式启用 `auto-allow` 会放行 DSH 申请的沙箱提权。
- **对策**：分析不信任的东西（恶意软件、来路不明的 dump、陌生仓库）时，用 `permission: "read-only"`（沙箱只读 + 审批一律拒绝）。

### 4.2 公开审批参数是 `on_approval`；DSH 内部 `approval: never` 对应 `auto-deny`
- **现象**：以为关掉审批就万事大吉，结果某些操作还是失败。
- **原因**：DSH 内部的 `approval: never` = 每次询问都返回拒绝（确定性拒绝），不是自动放行；公开参数应写 `on_approval: "auto-deny"`。它在 `danger-full-access` 下没有副作用，是因为沙箱根本不产生询问。
- 需要逐条裁决越界请求时，在客户端的 MCP 配置中设置 `DSH_MCP_APPROVAL=ask` 并重连，使用 `workspace-write` 会话和 `dsh_approval_decide` 裁决。

### 4.3 ★ MCP 工具的副作用**不受** DSH 沙箱约束
- **现象**：以为设了 `read-only` 就绝对安全，结果 IDA 数据库被改了 / 外部系统被写了。
- **原因**：DSH 的沙箱管的是它**自己**的文件与命令工具。挂在 DSH 下的**外部 MCP 工具**（例如 IDA Pro 的 `patch` / `rename` / `set_comments`）是在**那个 MCP 服务器**里执行的，DSH 的权限档管不到。
- 要保证外部工具只读，请在 DSH profile 中移除可写工具服务，或为外部服务配置只读凭据。`tools_used` 可供事后核对。

### 4.4 会话日志里会出现明文内容
- **现象**：DSH 的会话日志（`~/.dsh/sessions`）里可能记录到密钥、token 等。
- DSH 用会话日志恢复对话。本 MCP 也会在完成哨兵中保存脱敏后的答复，并在默认的实时事件流中保存任务和工具预览。各文件的位置、保留期限和开关见[权限与隐私](security.md)。
- **对策**：别让 agent 去读凭据文件；分享日志前先筛一遍。

### 4.5 ★ Windows 非提权 UAC 下 `workspace-write` 沙箱报 `SetNamedSecurityInfoW` error 5
- **现象**：Windows 上 `workspace-write` 会话收紧工作区 ACL 时工具失败，错误含 `SetNamedSecurityInfoW failed: error 5` / `Access is denied` / 拒绝访问。
- **原因**：非提权（Medium 完整性）会话的 UAC 拆分令牌把 `BUILTIN\Administrators` 置为 deny-only。即使 `icacls` 里继承着 `BUILTIN\Administrators:(F)`，当前进程也拿不到有效 `WRITE_DAC`，DSH 沙箱调用 `SetNamedSecurityInfoW` 时即被拒绝。
- **预防/诊断**：调用 `dsh_doctor(cwd="<工作区绝对路径>")`，或终端运行 `dsh-any-agent doctor --cwd <目录>`。传入 `cwd` 时追加 `workspace_acl` 检查：Windows 上解析 Junction 真实路径，并核对当前账户的有效 `WRITE_DAC`；缺失或被拒绝时给出 `warn` 与精确修复命令。非 Windows 只校验目录存在。
- **修复（先备份、可回滚）**：
  1. `icacls "<目录>" /save "<目录>.acl.bak"` 备份原 ACL；
  2. `icacls "<目录>" /grant "<DOMAIN\用户>:(OI)(CI)F"` 显式授予当前账户完全控制（含 `WRITE_DAC`）；
  3. 回滚：`icacls "<父目录>" /restore "<目录>.acl.bak"`（卷根目录回滚对目录自身执行）。
  若需连同父目录批量修复，对父目录做同样的 `/save` + `/grant`（卷根目录没有父目录可批量修复）。
- **回合内提示**：工具或错误命中 `SetNamedSecurityInfoW` error 5 时，结果会自动挂载 `sandbox_acl_hint`（含上述修复命令），并进入审核单清单、`renderSendResult` 与 `dsh_get`。

### 4.6 ★ `apply_patch` 等改动可能剥离 UTF-8 BOM：审核单自动提醒复核
- **BOM 敏感扩展名**：`.iss` / `.isl` / `.ps1` / `.psm1` / `.psd1`。
- 当本轮改动这些文件，且 UTF-8 BOM 状态相对回合前快照或 HEAD 发生变化（例如 `apply_patch` 剥离了 BOM）时，结果会挂载 `result.bom_changes`（每项 `{ path, before, after }`），并进入审核单清单、`evidence.bom_changes`、`renderReviewSection` 摘要与 `dsh_get`（依赖每回合 Git 状态快照；非 Git 目录或 `DSH_MCP_GIT_STATUS=0` 时不检测）。
- **对策**：复核受影响文件的编码；安装脚本（`.iss` / `.isl`）或 PowerShell 脚本（`.ps1` 等）确需 BOM 时按原编码恢复。没有 BOM 变化的回合不会出现该字段。

---

## 五、交互体验的边界（别期待错）

| 你想要的 | 实际能做到的 |
|---|---|
| 逐字流式输出 | ❌ 进不了模型上下文（MCP 固有限制）。调用方拿到的是**分步**结果；人能通过 stderr 日志跟进 |
| 中途插话让模型即时改向 | ❌ ACP 拒绝并发 prompt。`dsh_interject` 是等价物：**取消 + 立刻开新回合**，历史保留（打断收敛约 100ms —— 即 `waited_ms` 字段，四次实测 91/102/105/119ms，只含 `session/cancel` 到 idle） |
| 给 DSH 看截图 | ❌ ACP 自报 `promptCapabilities: {image: false}` |
| 给会话改个名字 | ❌ DSH 标题子系统没有对外改名接口，标题一律按首条消息自动生成 |
| 让 agent 主动问我问题 | ⚠️ `ask_user_question` 工具在 sdk/acp profile 里没挂载，它不会卡住等你 |

---

## 六、工作区与 GUI 可见性

### 6.1 "生效"和"显示"是两件事
- **生效**（会话真的在那个目录里干活）取决于会话的 `cwd` —— **永远正确**，已实测。
- **显示**（GUI 里的工作区分组）取决于 `~/.dsh/storages/workspace.json` 里的 `sessionIds`。

### 6.2 ★ 正在运行的 DSH 服务把注册表缓存在内存里
- **现象**：MCP 建的会话在 GUI 里都堆在"未分组"。
- **原因**：本服务会把工作区登记进文件，但**运行中的 DSH 服务不会重读**。
- **对策**：**重启 DSH**。⚠️ 重启前**别在 GUI 里操作工作区**，否则服务会用内存状态把文件覆盖回去。

### 6.3 临时目录默认不登记
- **原因**：跑测试会在 `%TEMP%` 下建一堆工作区，全登记会把你 GUI 灌满。
- **对策**：默认模式 `project` 会跳过临时目录。要连临时目录一起登记就设 `DSH_MCP_REGISTER_WORKSPACE=all`。

### 6.4 跑测试不该在 `~/.dsh` 里留东西
- **现象**：`~/.dsh` 里会话数越攒越多；`storages/session_projcache/sessions/` 里有大量会话目录早已不在的孤儿文件。
- **原因**：真机测试用的是你真实的 `~/.dsh`（凭据在那里，没法隔离）；旧版清理只删会话目录，不删投影缓存，也不清本项目自己的 `runs/reviews/meta/locks/live`。
- **现状**：每个真机套件在 `finally` 里清掉自己造的会话及全部产物，全局 `node test/cleanup.mjs` 兜底；**只有 cwd 是测试目录的会话才会被删**，点名 id 也绕不过。详见 `docs/zh/tests.md`。

---

## 七、隐私与日志

### 7.1 默认完全静默
本服务默认**一个字节都不输出**。这不是洁癖：MCP 的 stdout 是协议通道（混东西进去会破坏报文），而 stderr 会进 Claude/Codex 的日志。

### 7.2 日志和落盘结果中的思考内容
不写日志；状态文件与侧车只有元数据（id / cwd / 权限 / 计数）。只有 `dsh_read(include_reasoning=true)` 才会返回**当前正在跑那一轮**的实时思考，回合结束即丢弃。

完成哨兵保存正文、用量与经过凭证脱敏的工具输入。默认情况下，即使请求了 `reasoning=full`，哨兵也会剥离 `result.thinking`。`thinking_omitted` 表示是否剥离了思考正文。结果仍在内存中时，`dsh_get(run_id)` 仍可返回它。

> ⚠️ **DSH 自己的会话日志 `~/.dsh/sessions/**/session.v4.jsonl.zstd` 含完整 reasoning**（即使 `reasoning=hide` 也照存）。那是 DSH 的存储、resume 的依据，不在本服务控制范围内；本服务的完成哨兵和 `.running` 结果检查点默认省略思考正文，开启 `DSH_MCP_SENTINEL_INCLUDE_REASONING=1` 后，两者都会在写入前对保留的 `thinking` 做凭证脱敏。

### 7.3 `DSH_MCP_LOG_STDERR=1` 要谨慎
它会转发 DSH 子进程的原始 stderr，**其中可能包含思考内容**。只在本地排障时临时开。

### 7.4 live 事件流里有什么（0.6.1 起）
`watch` / `dashboard` 读的是 `$DSH_HOME/.dsh-any-agent/live/<会话id>/events.jsonl`。默认 `DSH_MCP_LIVE=detail`：每次派活、工具调用（状态变化时）、审批、回合结束和 token 用量各一行，带**脱敏后的**命令、路径、prompt 短预览——暴露面不超过哨兵。**思考内容在事件格式里没有位置，任何级别都不写。** 想少记就设 `meta`（只有工具名、状态、计时、审批类型、token 计数），不要就设 `off`。事件文件和哨兵同一个 7 天 TTL，`dsh_release(forget=true)` 会一并删掉。dashboard 只监听 `127.0.0.1`，地址带一次性 token，没有任何能改变状态的接口。

---

## 八、故障速查

| 报错 | 含义 | 处理 |
|---|---|---|
| `no adapter registered for provider "xxx"` | profile 里没这个 provider | 检查 profile 补丁层的 `llm-pi-ai` |
| `no API key for provider route "deepseek-official"` | **经典坑**：没覆盖 `id: acp` 那一行 | 见 §1.2 |
| `a prompt is already in flight for this session` | 同一会话并发派活 | 用 `dsh_interject` 或 `dsh_interrupt` |
| `Invalid params: unknown session` | 拿旧 id 直接 prompt 而没先 resume | 本服务已自动处理；若出现说明流程被绕过 |
| `-32601 Method not found: session/setConfigOption` | ACP 方法是 snake_case | 正确名是 `session/set_config_option`（已修，勿回退成驼峰） |
| `工作区不存在或不是目录` | `dsh_start` 的 cwd 无效 | 先建目录，或用绝对路径 |
| `未知会话: xxx` | id 写错 / 属于别的 MCP 服务实例 | 用 `dsh_list` 取正确 id |
| `未知 run_id: xxx` | 内存与磁盘都没有可读记录 | 核对 ID 和结果保留期，必要时查工作区 |
| `DSH 进程未运行` | 进程被回收/崩了 | 直接再派活即可，会自动 resume |
| resume 失败 | 该会话在首次成功回合前进程就死了，可能从未落盘 | 该会话只能作为历史读；新建会话重来 |
| GUI 中的会话只读 | 本服务持有写锁 | 可直接查看内容。要写入，用 `dsh_release` 交还并重新打开会话。之后 GUI 持锁，直到重启 DSH 桌面版或 `dsh web`。 |
| GUI 里新建工作区后本服务的登记消失 | 服务用内存状态覆盖了文件 | 重新 `--backfill`，并**先重启 DSH** 再动 GUI |
| 等哨兵的后台任务一直不返回 | 路径写错了（最常见是自己手改 Windows 路径） | 直接用工具返回里的 **`sentinel_file_posix`**，别手工转换；同时保留超时兜底 |
| 哨兵文件里没有 `thinking` 字段 | 哨兵默认省略思考正文 | 看 `result.thinking_stats` 拿统计；要看内容用 `dsh_get(run_id)`（内存里还有） |
| `SetNamedSecurityInfoW` error 5 / `Access is denied` | Windows 非提权 UAC 下工作区 ACL 未给当前账户有效 `WRITE_DAC` | 按 §4.5 用 `dsh_doctor(cwd=...)` 预检并按提示备份、授权、重试 |
| HTTP 401 / 402 鉴权或余额快速失败 | 当前路由凭据无效或账户余额不足 | 看结果与审核单里的 `route_hint`，用列出的其他路由调用 `dsh_start(provider=..., model=...)` 切换，或修改 `cordis.patch.yml` 后重试 |

---

## 九、怎么问效果最好（给调用方 agent 的建议）

1. **给它目标，不要给命令**。DSH 是 agent：说"把这个模块的测试补上并跑通"，别说"执行 pytest"。它自己会选工具、分步骤、必要时派子代理。
2. **一个会话一件事**。别往一个会话里塞互不相关的任务，历史会互相污染且越来越贵。
3. **长任务拆成"派活 + 验收"**：`wait=false` → 干别的 → `dsh_get(run_id)`。
4. **要审查产出就用工作区变更**：`workspace_changed` 比较的是本回合前后 `git status` 的**全量**快照指纹（状态行 + 每个脏/未跟踪路径的 size/mtime；未跟踪目录会递归展开），所以"回合前已经脏、回合内又被改内容"或"改动落在第 41 条之后"都能识别。`diff_stat` 列出当前仍处于改动状态的文件（不是本回合的精确 diff）。
5. **审核结果，别直接转述**：每个结果都带 `review` 审核单。用自己的工具核验至少一项关键声明（读改动的文件、看 `git diff`、跑相关测试），再用 `dsh_review` 记录 `pass` / `partial` / `fail`。默认 `advisory` 不阻塞下一次派活；`fail`/`partial` 必须给理由，且审核不通过不会自动回灌给 DSH。
6. **要它先想清楚再动手**：让它先给方案、你确认后再执行（DSH 有计划模式）。
7. **省钱的三个旋钮**：`reasoning_effort` 调低、`reasoning` 保持 `hide`、及时 `dsh_release` 并开新会话。
8. **别在提示词里重复贴大段代码**——告诉它去看哪个文件更划算（DSH 自己有文件工具）。
