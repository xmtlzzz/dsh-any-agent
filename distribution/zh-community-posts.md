# 中文社区帖草稿（可直接复制，按渠道替换 `from=` 与 `utm_source`）

> 统一素材：54 秒宣传片 `https://dsh-any-agent.xmtlz.dev/#video`；5 分钟零成本回放 `npm run demo -- --replay`；官网 `https://dsh-any-agent.xmtlz.dev/`；仓库 `https://github.com/xmtlzzz/dsh-any-agent`。
>
> 统一原则：讲场景和坑，不堆功能；先给能跑的命令，再给链接；限制写清楚（需要先装 DSH 和模型路由）。

---

## 1. V2EX「分享创造」

**标题**：把 DeepSeek Harness 变成后台编码 agent，接到 Claude Code / Codex / Cursor 里干长活（开源 MCP，零依赖）

**正文**：

> 平常用 Claude Code / Codex 写小活，长任务（批量改仓库、跑迁移、写测试、开几个分支并行试方案）想丢给 DeepSeek Harness（DSH）跑，成本可控，但 DSH 是 GUI 优先的，自带 `sdk` profile 只有 3 个请求，不能 resume/cancel，也处理不了审批。所以我写了个 MCP server（npm：`dsh-any-agent`），把它变成能被任意 MCP 客户端雇佣、监督、收结果的后台 agent。

它能做的（15 个工具，只做派发语义，文件/shell 交给 DSH）：

- `dsh_send(wait=false)` 立刻返回 `run_id` + `sentinel_file`，跑完用哨兵文件通知，不用轮询；
- 断线/重启后按会话 ID 还能接着取结果（`dsh_get` 支持 `run_id`/`client_run_id`）；安装默认开常驻进程模式，客户端关了回合也在跑；
- `dsh_interject` / `dsh_queue` / `dsh_interrupt` 中途插话、排队、打断；`dsh_inbox` + `dsh_approval_decide` 处理审批（默认 `workspace-write`、越界默认拒绝；`read-only` fail-closed）；
- `dsh-any-agent watch` / `dashboard` 本地只读看板：调用链、工具耗时、token 用量、失败首行预览；不碰写锁，多个客户端一起看；
- `dsh_start(isolation="worktree")` 让会话在独立 git worktree/分支里干活，不和你的工作区打架；
- 10 个客户端（Claude Code、Claude Desktop、Codex、Cursor、Windsurf、Zed、Gemini CLI、Antigravity、opencode、VS Code），中英双语，`setup` 预览 + 逐字节备份 + `restore` 回滚。

上手（前置：Node ≥ 22.15 + 已装好 DSH、模型路由能跑）：

```bash
npm install -g dsh-any-agent
dsh-any-agent-setup          # 只预览会改哪些客户端配置
dsh-any-agent-setup --yes    # 确认写入
dsh-any-agent doctor         # 终端自检
```

只用 Cursor / VS Code 可以一键：<https://dsh-any-agent.xmtlz.dev/go/cursor?from=v2ex> ／ <https://dsh-any-agent.xmtlz.dev/go/vscode?from=v2ex>（跑的是 `npx -y dsh-any-agent@latest`，仍需先装 DSH）。其他客户端 `dsh-any-agent-setup --only <id> --yes`，id 表在 README。

先在本地零成本看效果：`npm run demo -- --replay`（回放，不花 token），或官网 54 秒宣传片：<https://dsh-any-agent.xmtlz.dev/#video>。

坦白说限制：必须本地有可用的 DSH + 模型凭据，本项目不带模型也不卖服务；第一次调用要起 DSH，会慢十几秒；Windows 的 workspace-write ACL 沙箱有专门预检与修复提示；在 DSH GUI 里同时打开同一个被驱动会话会抢写锁，文档里写了怎么用 `dsh_release` / `watch` / `dashboard` 规避。项目才两个月（0.8.x），接口和兼容范围还在动，欢迎来 issue/Discussions 拍砖。

- 官网：<https://dsh-any-agent.xmtlz.dev/?utm_source=v2ex&utm_medium=post&utm_campaign=dist>
- 仓库：<https://github.com/xmtlzzz/dsh-any-agent>
- 讨论区：<https://github.com/xmtlzzz/dsh-any-agent/discussions>
- npm：<https://www.npmjs.com/package/dsh-any-agent>

---

## 2. 掘金（技术向长文，建议配看板截图 + 架构图）

**标题**：不包一层 CLI：我是怎么把 DeepSeek Harness 接成 MCP 后台编码 agent 的

**结构**（每节 2~4 段，配截图）：

1. **问题**：主客户端（Claude Code/Codex/Cursor）缺一个能跑几小时、可断线续跑、可中途插话、可审批的外部编码 agent；DSH 本身 GUI 优先，`sdk` profile 不够用。
2. **为什么用 ACP 而不是 wrap CLI**：会话身份落盘、跨进程恢复；DSH 自己的工具/技能/子代理仍在 DSH 侧；MCP server 只暴露 15 个派发语义工具（`dsh_start`、`dsh_send`、`dsh_list`、`dsh_read`、`dsh_get`、`dsh_review`、`dsh_interject`、`dsh_interrupt`、`dsh_queue`、`dsh_takeover`、`dsh_release`、`dsh_inbox`、`dsh_status`、`dsh_approval_decide`、`dsh_doctor`）。
3. **完成通知**：`run_id` + 原子落盘的 sentinel 文件，宿主可以等文件而不是轮询；`dsh-any-agent wait` 支持多回合等待。
4. **写锁与并发**：四种持锁者、`dsh_takeover` 校验进程启动时间、worktree 隔离、`dsh_release` 交还。
5. **审批与权限**：默认 `workspace-write` + `auto-deny`，`read-only` 强制拒绝，`DSH_MCP_APPROVAL=ask` 走 `dsh_inbox`/`dsh_approval_decide`。
6. **可观测**：`watch` / `dashboard` 只读事件流、不碰写锁、本地 127.0.0.1 + 一次性 token；token 用量与离线 HTML 快照。
7. **工程取舍**：零运行时依赖、纯 ESM、文本级配置写入（Claude Code 的 `~/.claude.json` 有只差大小写的重复项目键，不能 `JSON.parse` 重写）、逐字节备份与 `restore`、离线套件在 Linux/Windows/macOS CI 上跑。
8. **限制与后续**：写锁与 GUI、Windows ACL、模型路由来自 DSH、兼容矩阵（`0.1.7 ~ 0.3.0` 已验证，0.3.0-rc.5 全量跑过，0.4.0-alpha.1 预览）。
9. **上手**：安装命令 + 一键按钮 + demo 回放。

**文末 CTA**：官网 <https://dsh-any-agent.xmtlz.dev/?utm_source=juejin&utm_medium=article&utm_campaign=dist> ｜ GitHub ｜ 一键 Cursor <https://dsh-any-agent.xmtlz.dev/go/cursor?from=juejin> ｜ 一键 VS Code <https://dsh-any-agent.xmtlz.dev/go/vscode?from=juejin>

---

## 3. 即刻（短帖）

> 给自己的 Claude Code 配了个「包工头」：主客户端派活，DeepSeek Harness 在后台跑长任务，跑完哨兵文件通知我，中途还能插话改方向。断线重连结果还在，还有个本地只读看板能看每一步工具调用和 token。已适配 10 个 MCP 客户端，装了 DSH 就能用，零依赖开源。
> 一键试试：<https://dsh-any-agent.xmtlz.dev/go/cursor?from=jike> ｜ <https://dsh-any-agent.xmtlz.dev/go/vscode?from=jike>
> 54 秒演示：<https://dsh-any-agent.xmtlz.dev/#video> ｜ 仓库：<https://github.com/xmtlzzz/dsh-any-agent>

---

## 4. 知乎（回答/文章）

**适合回答**：如何把 Claude Code 接入 DeepSeek？/ 有哪些好用的 MCP server？/ 怎么低成本跑长任务编码 agent？

**开头**：先说明自己做了个开源 MCP server，解决「主客户端 → DeepSeek Harness 后台干活」这一段，**需要先有 DSH**。然后给 15 个工具能覆盖的生命周期（派发 / 续跑 / 插话 / 审批 / 验收 / 看板），配官网宣传片与 demo 回放，最后列限制：DSH 路由、写锁、Windows ACL、模型费用。

**链接**：官网 `?utm_source=zhihu&utm_medium=answer&utm_campaign=dist` ｜ 仓库 ｜ Discussions。

---

## 5. B 站（发布 54 秒宣传片或自制录屏）

**标题**：让 Claude Code 指挥 DeepSeek Harness 在后台干活｜开源 MCP 服务 dsh-any-agent（54 秒）

**简介**：

```
派活 → 中途插话 → 哨兵落地 → 调用方复核，54 秒看完整条链路。
dsh-any-agent 是零依赖 MCP server，把 DeepSeek Harness 接进 Claude Code / Codex / Cursor 等 10 个客户端当后台编码 agent：断线续跑、审批回桥、只读看板。
前置：Node ≥ 22.15 + 已装好 DSH 并配置模型路由。
官网：https://dsh-any-agent.xmtlz.dev/?utm_source=bilibili&utm_medium=video&utm_campaign=dist
仓库：https://github.com/xmtlzzz/dsh-any-agent
Cursor 一键：https://dsh-any-agent.xmtlz.dev/go/cursor?from=bilibili
VS Code 一键：https://dsh-any-agent.xmtlz.dev/go/vscode?from=bilibili
5 分钟零成本回放：npm run demo -- --replay
```

**标签**：AI编程、Claude Code、DeepSeek、MCP、开源、Cursor、Codex、编码 agent。

---

## 6. 公众号 / 小红书（短图文）

**标题**：给 Claude Code 配个 DeepSeek 后台搭子

**正文**：三个要点 + 两张图（官网首页、看板截图）+ 一句限制（要先装 DSH）。链接用 `?utm_source=wechat&utm_medium=post&utm_campaign=dist`；二维码/短链指向官网首页即可。
