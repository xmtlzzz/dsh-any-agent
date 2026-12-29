<div align="center">

<img src="https://raw.githubusercontent.com/xmtlzzz/dsh-any-agent/main/docs/brand/header.jpg" width="100%" alt="dsh-any-agent：蓝发鲸鱼娘捧着白米饭，坐在深蓝色编程桌前">

**给任何 MCP 客户端配一个能长期共事的编码搭子。**

**[官网](https://dsh-any-agent.xmtlz.dev/)** · [English](README.md) · **简体中文**

[![npm version](https://img.shields.io/npm/v/dsh-any-agent.svg?style=flat-square)](https://www.npmjs.com/package/dsh-any-agent)
[![node](https://img.shields.io/node/v/dsh-any-agent.svg?style=flat-square)](https://nodejs.org)
[![license](https://img.shields.io/npm/l/dsh-any-agent.svg?style=flat-square)](LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg?style=flat-square)](package.json)
[![tests](https://img.shields.io/github/actions/workflow/status/xmtlzzz/dsh-any-agent/tests.yml?branch=main&label=tests&style=flat-square)](https://github.com/xmtlzzz/dsh-any-agent/actions/workflows/tests.yml)

[官网](https://dsh-any-agent.xmtlz.dev/) · [快速开始](#快速开始) · [主要优势](#-主要优势) · [工具](#-工具) · [实时查看](#-实时查看派出去的活在干什么) · [使用注意事项](docs/zh/caveats.md) · [讨论区](https://github.com/xmtlzzz/dsh-any-agent/discussions) · [更新日志](CHANGELOG.zh.md)

</div>

🧪 离线套件在 CI 中全绿（Linux / Windows / macOS）· 👀 新增实时调用链视图（`watch` / `dashboard`，含 token 用量）· 🔌 MCP over stdio · 📦 零依赖 · 📜 MIT

一个 MCP 服务端，把 DeepSeek Harness 当作**长驻的编码 agent** 来驱动。开个会话、扔个目标，它自己写代码、跑脚本、派子代理；你随时能看、能插话、能回头验收。

**Claude Code · Claude Desktop · Codex · Cursor · Windsurf · Zed · Gemini CLI · Antigravity · opencode · VS Code**，以及任何支持 MCP over stdio 的客户端。

## 🎯 解决什么问题

你的编辑器里已经有一个编码 agent 了。你**没有**的是这样一个 agent：

- **把几小时的长活交给它，然后走开** —— 回头再来收结果；
- **跨重启不丢** —— 编辑器重启、会话断开、机器空闲回收，对话都还在；`dsh-any-agent-setup --yes` 默认开启常驻进程模式（`DSH_MCP_DAEMON=1`，加 `--no-daemon` 可切回直连 stdio），正在跑的回合也能扛住客户端关掉 / 重连；
- **跑偏时能中途插话** —— 改口、打断，而不毁掉已经做的工作；
- **同时跑好几个**，像切窗口一样轮流盯；
- **看得见它在干什么** —— 不用问 agent，自己就能看到它调了哪些工具、批了哪些审批、花了多少 token。

DSH（DeepSeek Harness）本身**全都能做** —— 它有文件/shell 工具、技能、子代理、workflow —— 但它是个 GUI 优先的应用。它自带的 `sdk` profile 只暴露 3 个请求，不能 resume、不能 cancel、不能应答审批。

**这个服务就是缺的那层适配器：** 把 DSH 变成一个*守规矩的后台 agent*，任何 MCP 客户端都能雇它、盯它、收它的活。

> 可以理解成 shell 里的 `&` —— 只不过后台跑的是个 agent。

## ✨ 主要优势

| 能力 | 你能得到什么 |
|---|---|
| 🔄 **进程死了对话也不丢** | 对话身份在磁盘上。进程崩溃、被空闲回收、甚至整个服务重启，都不影响继续——下次调用自动 `resume`，记忆完整（跨进程实测）。 |
| 🗣️ **不用傻等** | 回合跑偏了能**插话改口**（约 100ms 收敛到 idle，四次打断实测），或**排队**等这轮跑完再说；打断后会话不损坏。 |
| 📡 **跑完自动通知** | 长任务用 `wait=false` 立刻返回 `run_id`。`ask` 模式下后台等待命令会在需要审批时返回 `CHECK_INBOX`。回合结束时**原子写出哨兵文件**，唤醒宿主的后台等待任务。看门狗会停下卡住或超过时限的回合。服务正常退出时会为未完成的回合写出 `interrupted` 哨兵，若被强制终止，则在下次启动时补写。 |
| 🌿 **可以同时改同一个仓库** | `dsh_start(isolation="worktree")` 给会话独立的 Git worktree 和分支，你可以继续编辑原目录。在 worktree 里审核改动，确认后合并提交。默认关闭。 |
| 🪟 **多会话并发** | `dsh_list(only_running)` 看谁在跑，`dsh_read` 游标式增量读——像切窗口一样轮流盯。 |
| 👀 **你自己就能看见** | `dsh-any-agent watch`（终端）或 `dsh-any-agent dashboard`（本地只读网页）把派出去的活展开成调用链：客户端 → 会话 → 回合 → 工具调用 / 审批，带每回合 token 与上下文占用，回合进行中实时更新。独立进程、不碰写锁，所有客户端派的活一起看。 |
| 🧠 **灰色思考默认隐藏** | 调用方看到字数和耗时。本服务默认从落盘结果中移除思考正文。DSH 自己保留会话日志用于恢复会话。 |
| 🤫 **默认完全静默** | 一个字节都不输出，不污染宿主日志；stdout 只走协议。 |
| 🧩 **能力可叠加** | DSH 自己还能挂别的 MCP（IDA Pro、浏览器、内部工具）——这是一座通往整个工具箱的桥。 |
| 🛡️ **只读会话** | DSH 限制自己的文件和命令工具，并拒绝审批请求。外部 MCP 工具按各自服务端的权限执行。 |
| 🔎 **让调用方审核，而不是盲转述** | 每个结果都带 `review` 审核单（清单 + 证据 + `dsh_review` 入口）。调用方用自己的工具核验后记录 `pass` / `partial` / `fail`。默认 advisory：不阻塞下一次派活，审核不通过也不会被悄悄回灌给 DSH。 |

## 🧭 定位：本服务只负责"派活"，能力复用 DSH

**它不是能力聚合器，而是派发层。** DSH 已经有的能力，本服务默认不重做、不代理、不预加载——
调用方给一个目标，DSH 自己决定用哪些工具、技能、子代理或团队。

| 归 DSH 管（本服务不碰） | 归本服务管（派发语义） |
|---|---|
| 文件读写、shell、搜索、编辑 | 会话身份与跨崩溃 resume |
| 技能、子代理、Agent Teams、任务板 | 异步派活、收据、完成哨兵 |
| 模型路由、沙箱、审批策略 | 增量读、插话、中断、实时调用链视图 |
| 记忆/上下文/压缩 | 审批桥、写锁治理、队列、收件箱 |
| agent 在会话里自己用 git 建的 worktree | 安装、状态、体检、审计；可选的会话级 worktree 隔离（`isolation="worktree"`） |

**按需派发**：`dsh_send` 只传目标，不传工具清单，也不要求调用方先了解 DSH 有哪些工具。
DSH 的 agent 按任务自己选能力——包括它自己新长出来的能力（比如 Agent Teams），
本服务不需要为每一个新能力加一个 MCP 工具。

**团队模式（0.5.0 起按需开启）**：默认关闭。运行 `dsh-any-agent team on` 并重连后，
profile 默认切到 `dsh-team`。DSH `0.2.2-rc.2` 起，新会话使用共享任务板和普通子代理工具。
DSH `0.1.7-rc.1` 至 `0.2.2-rc.1` 的实验版团队模式会把普通子代理工具换成 9 个团队工具。两种模式的成员都共享一个工作区。
运行 `dsh-any-agent team off` 并重连后，新会话默认关闭团队模式。实验版可用 `dsh_send(team=false)` 关闭本次派发的组队提示。

**只有"派发语义"本身需要的才做成工具**：建会话、派活、读进度、验收、审核、插话、中断、审批、
队列、收件箱、状态、释放、抢占、体检。文件读写 / shell / 编辑器 / 任务板都不做。

**什么时候需要外层再加东西**：只有当你需要"保证"而不是"行为"时——
例如多个顶层会话并发改同一个仓库，需要 worktree 隔离（`dsh_start(isolation="worktree")` 给每个会话一个独立的 git worktree 和分支）；团队协作则优先让 DSH 自己开团队
（成员共享一个工作区）。

## 快速开始

需要 **Node.js ≥ 22.15**，并且**已安装 DSH、配置好可用的模型路由与凭据**。详见[前置要求](docs/zh/install.md)。

```bash
npm install -g dsh-any-agent
dsh-any-agent-setup
dsh-any-agent-setup --yes
```

第二条命令只预览，加 `--yes` 才会写入配置（`setup`、`restore`、`workspaces` 与 `doctor` 也都可以直接作为 `dsh-any-agent <子命令>` 调用）。可在终端先运行 `dsh-any-agent doctor` 检查 DSH、profile 与路由，再重新连接客户端的 MCP 服务，按[安装自检](docs/zh/install.md#3-自检)确认能连通和取回结果。[先派活，回头验收](docs/zh/usage.md)展示了在项目里派活和收结果的完整流程。

**只配置一个客户端。** 安装后，用下面两条命令替换上面的两条 setup 命令。第一条预览 Codex 的 MCP 配置变更，第二条写入配置。

```bash
dsh-any-agent-setup --only codex
dsh-any-agent-setup --only codex --yes
```

将 `codex` 换成你要配置的客户端 ID，例如 `claude-code`、`cursor` 或 `vscode`。运行 `dsh-any-agent-setup --help` 可查看全部 ID。

**重连后取结果**。用会话 ID 和原 `run_id` 或 `client_run_id` 调用 `dsh_get`。只记得会话 ID 时，`dsh_get` 也能查到最近一次已开始的回合。结果文件默认在服务启动时清理超过 7 天的记录。保留结果文件可在重连后读取正文。即使删除该文件，保留期内用原幂等键重试仍会返回原回合 ID。

只用 Cursor 或 VS Code？也可以一键添加（运行的是 `npx -y dsh-any-agent@latest`；DSH 仍需先装好）：

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://dsh-any-agent.xmtlz.dev/go/cursor?from=readme)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_MCP_server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://dsh-any-agent.xmtlz.dev/go/vscode?from=readme)

<details>
<summary><strong>全部 10 个客户端的一键 / 一条命令安装</strong></summary>

一键按钮经官网 `/go/*` 跳转并运行 `npx -y dsh-any-agent@latest`（仍需先装好 DSH）。`dsh-any-agent-setup --only <id>` 先预览、加 `--yes` 才写入；写入前会备份配置，各客户端对应的文件见[安装与配置](docs/zh/install.md)。

| 客户端 | 一键 / 一条命令 | `--only` id |
|---|---|---|
| Cursor | [一键添加到 Cursor](https://dsh-any-agent.xmtlz.dev/go/cursor?from=readme) 或 `dsh-any-agent-setup --only cursor --yes` | `cursor` |
| VS Code | [在 VS Code 安装](https://dsh-any-agent.xmtlz.dev/go/vscode?from=readme) 或 `dsh-any-agent-setup --only vscode --yes` | `vscode` |
| Claude Code | `dsh-any-agent-setup --only claude-code --yes`（手工兜底：`claude mcp add dsh-any-agent -- npx -y dsh-any-agent@latest`） | `claude-code` |
| Claude Desktop | `dsh-any-agent-setup --only claude-desktop --yes` | `claude-desktop` |
| Codex | `dsh-any-agent-setup --only codex --yes` | `codex` |
| Windsurf | `dsh-any-agent-setup --only windsurf --yes` | `windsurf` |
| Zed | `dsh-any-agent-setup --only zed --yes` | `zed` |
| Gemini CLI | `dsh-any-agent-setup --only gemini --yes` | `gemini` |
| Antigravity | `dsh-any-agent-setup --only antigravity --yes` | `antigravity` |
| opencode | `dsh-any-agent-setup --only opencode --yes` | `opencode` |

其他任何说 MCP over stdio 的客户端：`{"command":"npx","args":["-y","dsh-any-agent@latest"]}`。有新问题、配置心得或功能想法，欢迎来[讨论区](https://github.com/xmtlzzz/dsh-any-agent/discussions)聊。

</details>

> **第一次派活前：** 先读[使用注意事项](docs/zh/caveats.md)，尤其是模型配置与外部 MCP 的权限边界。**外部 MCP 工具的副作用不受 DSH 沙箱约束。** 新机器部署按[安装与配置](docs/zh/install.md)逐步操作。

> **默认使用 `workspace-write`，越界审批默认拒绝。** 如需逐条审批，在 MCP 服务配置中设 `DSH_MCP_APPROVAL=ask` 后重连。调用方可以选择更严格的策略。处理不可信内容请用 `read-only`。详见[权限与隐私](docs/zh/security.md)。

> **想先看效果？** 先看 [54 秒宣传片](https://dsh-any-agent.xmtlz.dev/#video)（派活、插话、哨兵落地、调用方复核，终端画面回放自一次真实运行）：
>
> <a href="https://dsh-any-agent.xmtlz.dev/#video"><img src="https://raw.githubusercontent.com/xmtlzzz/dsh-any-agent/main/website/src/media/promo-poster.jpg" width="560" alt="▶ 播放 dsh-any-agent 宣传片（54 秒）"></a>
>
> 再自己跑一遍：`npm run demo` 是一条能跑通的 5 分钟路径：派活 → 中途插话两次 → 脚本自己复核产物（连 `node --test` 都替你跑）。不想花 token 就先 `npm run demo -- --replay`。见 [5 分钟案例](docs/zh/demo.md)。

<details>
<summary>展开完整目录</summary>

- **快速开始** —— [安装并连接](#快速开始) · [更新日志](CHANGELOG.zh.md)
- **先看这里** —— [解决什么问题](#-解决什么问题) · [主要优势](#-主要优势) · [为什么不是包一层](docs/zh/architecture.md) · [前置要求](docs/zh/install.md) · [安装配置](docs/zh/install.md)
- **怎么用** —— [工具](#-工具) · [实时查看](#-实时查看派出去的活在干什么) · [先派活回头验收](docs/zh/usage.md) · [跑完自动通知](docs/zh/usage.md) · [多会话并发](docs/zh/usage.md)
- **行为** —— [权限](docs/zh/security.md) · [思考内容](docs/zh/usage.md) · [日志与隐私](docs/zh/security.md) · [工作区与 GUI](docs/zh/security.md)
- **难点** —— [写锁](docs/zh/locking.md)
- **参考** —— [环境变量](docs/zh/reference.md) · [测试](docs/zh/tests.md) · [已知限制](docs/zh/limits.md) · [为什么还叫旧 profile 名？](docs/zh/limits.md)

</details>

## 🧰 工具

| 工具 | 作用 |
|---|---|
| `dsh_start` | 建会话：工作区、权限档、审批策略、**思考深度（默认 `medium`；按任务复杂度动态选 `low`/`medium`/`high`/`xhigh`/`max`）**、模型 |
| `dsh_send` | 派任务。**默认 `wait=false`：立刻返回 `run_id` + `sentinel_file`**，回合在后台跑，跑完由哨兵文件通知你（推荐）。`wait=true` 才原地阻塞到回合结束；到期（`timeout_ms`，默认 0 = 一直等）**只会转后台，不取消回合、不丢结果** |
| `dsh_list` | 所有会话及运行状态：`running` / `idle` / `detached`，已跑时长、当前工具、本轮输出、`phase` 与思考心跳（`thinking_chars` / `last_thinking_ago_s`，只含字数与秒数、不含思考正文），以及待决审批、慢工具或长时间无进展提醒。`only_running=true` 只看活动会话 |
| `dsh_read` | **游标式增量读**——看正在跑的会话此刻吐出了什么（含脱敏工具输入/耗时/错误预览与审批事件）。支持 `skip_prompt=true` 跳过提示回显、`tail=N` 直取最近 N 条；cursor 是**修订号**，按 `seq` 替换全文 |
| `dsh_get` | 会话详情和回合结果（含 `turn` 轮次与本轮增量改动文件）。传 `run_id` 或 `client_run_id` 查指定回合，只传会话 ID 查当前或最近已开始的回合。可选 `wait_ms`（0–120000）等待回合结束或出现待决审批时提前返回；重启后可读回保留的磁盘结果和审核单 |
| `dsh_review` | **调用方审核**。对已完成的 run 提交 `pass` / `partial` / `fail`，可带理由与 findings；传 `release=true` 可在记下裁决后顺手释放空闲会话进程。裁决写入 `<状态目录>/reviews/<conversation_id>/<run_id>.review.json`，并回写内存 run 与哨兵。默认 advisory：**不阻塞**下一次 `dsh_send`。审核单也会标出 HTTP 401/402 路由切换建议、Windows 沙箱 ACL 修复提示与 BOM 敏感文件的 UTF-8 BOM 变更（`result.bom_changes`） |
| `dsh_interject` | 会话在忙时插话：`interject` 打断并改口，`queue` 等本轮跑完接着说。**这一轮同样会写哨兵**，返回里给 `sentinel_file`。两种模式以及会话空闲时都会**阻塞到新回合跑完**；想排队又不阻塞用 `dsh_send(queue=true)` |
| `dsh_takeover` | **抢占写锁**。核实持锁进程的系统启动时间后才能终止它。接管另一个活着的实例还需要 `force=true`。无法核实身份时的处置见[写锁](docs/zh/locking.md)。 |
| `dsh_interrupt` | 只停下、不说新话（会话不会损坏）；停下并改口用 `dsh_interject` |
| `dsh_release` | 交还会话（释放写锁并汇报剩余活进程与总 RSS，之后可在你自己的 DSH GUI 里打开）。仍可 resume；`forget=true` 会写墓碑，此后按 id 查询一律拒绝，直到删除 `$DSH_HOME/.dsh-any-agent-forgotten/<id>.json` |
| `dsh_approval_decide` | 裁决待决审批（仅当 `on_approval=ask`） |
| `dsh_status` | 轻量状态查询（单个会话），含 `turn` 轮次、当前工具耗时、`phase`（`thinking` / `tool` / `answer` / `waiting_approval`）、思考心跳统计（`thinking_chars` / `last_thinking_ago_s`，不含思考正文）、卡住/审批提醒与写锁持有者 `lock_holder` |
| `dsh_inbox` | **跨会话待决审批收件箱**：一次列出所有会话的审批、原因、输入与等待时长；裁决仍用 `dsh_approval_decide` |
| `dsh_queue` | 查看和调整 `dsh_send(queue=true)` 的队列。服务重启后，未执行的回执会转为取消 |
| `dsh_doctor` | 只读体检：DSH 版本、profile、常驻进程数、DSH 存储格式（`dsh_storage`）、工作区同步、注册表锁、结果目录硬链接、工作树占用、孤儿锁、会话与 RSS、生效配置（含 `effort=`）。可选 `cwd` 追加 Windows `workspace-write` 的 NTFS `WRITE_DAC` ACL 预检（`workspace_acl`，含 UAC 拆分令牌说明与可回滚的 `icacls` 备份/授权/回滚命令）；终端也可直接运行 `dsh-any-agent doctor [--json] [--cwd <dir>]` |

如果体检报告多个常驻进程，请运行 `dsh-any-agent daemon status`。常见 IDE 会话令牌会被自动忽略，其他临时变量可以通过 `DSH_MCP_DAEMON_IGNORE_ENV` 排除。

每个工具都声明了全部四个 MCP 注解（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`）。只读取状态的六个标成只读：`dsh_list`、`dsh_read`、`dsh_get`、`dsh_status`、`dsh_inbox`、`dsh_doctor`。工具标题、描述、服务说明、工具返回正文与常见报错均提供中英文两份：默认跟随系统语言，也可以设 `DSH_MCP_LANG=zh|en`。

## 👀 实时查看：派出去的活在干什么

上面的工具是给**调用方 agent** 用的。坐在客户端前的**你**，通常只看到一次 `dsh_send`。0.6.1 起，服务会把每个会话的活动写成本地事件流，你可以**不经过 agent** 直接看调用链：

```text
claude-code  pid 8328
└─ e896d16a  温度换算小模块  运行中 · 累计 278k/17k · 上下文 3%
   ├─ ✓ run-…-1  [send] · done · 1m24s · 8 工具 · 69k↑ 4.1k↓ tok
   └─ ▶ run-…-2  [queue] · running · 156k↑ 12k↓ tok
         ✓ read   temp.js                  13ms
         ✓ edit   temp.js                  18ms
         ◆ 审批 auto-allow ⚠ danger-full-access  node --test
         ▶ pwsh   node --test
```

```bash
dsh-any-agent watch
```

```bash
dsh-any-agent dashboard --open
```

<img src="https://raw.githubusercontent.com/xmtlzzz/dsh-any-agent/main/docs/images/dashboard.zh.png" width="100%" alt="dsh-any-agent dashboard：左栏按客户端分组的会话，中间是回合时间线与每次工具调用的时间条，右栏是概览、Token 消耗、工具分布与涉及文件（示例数据）">

- **`watch`**：终端里原地刷新的调用链（同 `top`，不刷屏），带 `#步号` 与失败工具首行错误摘要。`watch <会话id前缀>` 只看一个会话，`--running` 只看运行中会话，`--once` 打印一次就退出。
- **`dashboard`**：本地只读网页，`--open` 直接用默认浏览器打开，`--conv/--run/--step` 直达目标位置，`--export <conv>` 支持命令行离线导出，`--detach` / `status` / `stop` 支持后台运行与管理。左栏按客户端分组列出会话并标注待关注状态；中间是带稳定步号（`#1`、`#2`…）的回合时间线，含类轨迹彩色总览条、单任务聚焦视图（`#conv=...&run=...&step=N` / `&view=task`）、失败工具内联错误摘要、卡住诊断（待审批 / 慢工具 ≥60s / 写者退出）、单回合与整会话无 token 离线 HTML 快照导出（支持 `#step=N`）、工具耗时条与审批/提权高亮；右栏是概览、**在 DSH 中定位**（工作区、DSH 原生标题、一键复制 DSH 搜索词与 `dsh tui --resume` 命令、实时写锁提示）、工具分布、涉及文件、审批，以及 **Token 消耗**（输入 / 输出 / 缓存命中、上下文窗口、每回合用量）。
- **中文 / English**：界面默认跟随系统语言，`--lang zh|en` 可指定；网页右上角也能随时切换。
- **不打扰正在跑的活**：两者都是独立进程，只读事件文件，不碰写锁、不连 DSH。想看进度就用它们，**别在 DSH GUI 里点开 MCP 驱动的会话**（那会抢走写锁，见[使用注意事项 3.10](docs/zh/caveats.md)）。
- **安全与隐私**：dashboard 只监听 `127.0.0.1`，地址带一次性 token 并校验 Host 头，没有任何能改变状态的按钮。事件里的命令、路径、prompt 预览都先脱敏；**思考内容任何级别都不写**。`DSH_MCP_LIVE=meta` 只记工具名与状态，`off` 完全关闭。

> 详细说明见 [工具与用法 · 旁路查看](docs/zh/usage.md)，事件格式与设计取舍见 [实时查看设计](docs/zh/live-view-design.md)。

## 📚 文档地图

| 文档 | 内容 |
|---|---|
| [安装与配置](docs/zh/install.md) | 前置要求、profile 引导、10 个客户端注册 |
| [5 分钟案例](docs/zh/demo.md) | 一条能跑通的端到端路径：派活、插话、自己复核 |
| [工具与用法](docs/zh/usage.md) | 派活/验收、哨兵、多会话、实时查看、思考内容 |
| [使用注意事项](docs/zh/caveats.md) | 踩坑合集：模型路由、成本、并发与写锁、权限、隐私、故障速查 |
| [实时查看设计](docs/zh/live-view-design.md) | 事件流格式、`watch` / `dashboard`、token 来源、隐私取舍 |
| [团队模式](docs/zh/team.md) | 默认行为、关闭步骤（各客户端）、验证与回退 |
| [权限与隐私](docs/zh/security.md) | 权限档、审批、GUI 可见性、日志 |
| [写锁](docs/zh/locking.md) | 四类持有者、takeover、GUI 竞争 |
| [环境变量](docs/zh/reference.md) | 全部开关与默认值 |
| [测试](docs/zh/tests.md) | 离线/集成套件与覆盖 |
| [已知限制](docs/zh/limits.md) | 限制、profile 命名 |
| [兼容性](docs/zh/compatibility.md) | DSH 版本矩阵、团队包要求、升级检查 |
| [架构](docs/zh/architecture.md) | 为什么用 ACP、与 sdk/插件对比 |
| [发布流程](docs/zh/release.md) | 发版清单 |

## 🧑‍🤝‍🧑 团队模式（按需开启）

默认关闭。运行 `dsh-any-agent team on` 或 `dsh-any-agent team off`，然后重连。
DSH `0.2.2-rc.2` 起会保留每个会话的团队状态。

> 完整步骤（命令、验证、回退）见 [团队模式](docs/zh/team.md)。

## 📇 收录与评分

<!-- 目录站 / 注册表的徽章统一放这里，不放页首（页首只留包本身的状态）。
     每行一个 20px 小徽章，按字母序；同一站点有大卡片和小徽章时用小徽章。 -->

<p align="center">
  <a href="https://glama.ai/mcp/servers/xmtlzzz/dsh-any-agent"><img src="https://glama.ai/mcp/servers/xmtlzzz/dsh-any-agent/badges/score.svg" height="20" alt="dsh-any-agent MCP server on Glama"></a>
  <a href="https://m8ven.ai/mcp/xmtlzzz-dsh-any-agent-ypgfnj?s=readme"><img src="https://m8ven.ai/badge/mcp/xmtlzzz-dsh-any-agent-ypgfnj?v=7c88b6fc8313c05af27cf83f262b9ac1" height="20" alt="M8ven Score"></a>
  <a href="https://mcprush.com/to/dsh-any-agent-mcp?ref=badge"><img src="https://mcprush.com/badge/dsh-any-agent-mcp/score.svg" height="20" alt="DSH Any Agent MCP on mcprush"></a>
</p>

## 🙏 致谢

dsh-any-agent 基于 [Moer2831/Deepseek-DSH-MCP](https://github.com/Moer2831/Deepseek-DSH-MCP)（MIT）发展而来，本服务在那里叫 `dsh-mcp`。ACP 客户端、会话中枢、写锁处理、哨兵文件、[最初的设计稿](docs/history/design-v0.2.md)以及最初的测试套件都来自该项目；客户端安装与恢复、团队模式、实时调用链视图、调用方审核和发布流程是在这里新增的。原项目的版权声明保留在 [LICENSE](LICENSE) 中。

## Star History

<a href="https://www.star-history.com/?repos=xmtlzzz%2Fdsh-any-agent&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=xmtlzzz/dsh-any-agent&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=xmtlzzz/dsh-any-agent&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=xmtlzzz/dsh-any-agent&type=date&legend=top-left" />
 </picture>
</a>
