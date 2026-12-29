# MCP 目录 / 收录提交清单

提交时统一用下面的文案与链接；每个目录的 `from=` 参数不同，方便在 Workers Logs 里区分来源（也是之后决定加码/砍渠道的依据）。

## 统一素材

- **一句话描述（英文，≤ 160 字符）**：
  `MCP server that drives DeepSeek Harness (DSH) as a long-lived, resumable coding agent: background dispatch, mid-turn steering, approvals, live call-chain view.`
- **一句话描述（中文）**：
  `把 DeepSeek Harness (DSH) 接进任意 MCP 客户端当后台编码 agent：非阻塞派发、断线续跑、中途插话、审批回桥、只读实时看板。`
- **npm 包 / 命令**：`dsh-any-agent`，stdio 启动命令 `npx -y dsh-any-agent@latest`
- **仓库**：<https://github.com/xmtlzzz/dsh-any-agent>
- **官网**：<https://dsh-any-agent.xmtlz.dev/>
- **文档**：<https://dsh-any-agent.xmtlz.dev/docs/>
- **官方 MCP Registry 名**：`io.github.xmtlzzz/dsh-any-agent`
- **标签**：`mcp`, `deepseek`, `deepseek-harness`, `coding-agent`, `claude-code`, `codex`, `cursor`, `resume`, `agent-orchestration`, `stdio`
- **系统要求**：Node ≥ 22.15；需要已安装 DSH 并配好模型路由/凭据（不附带模型与凭据）
- **环境变量（可选）**：`DSH_MCP_LANG=en|zh`、`DSH_MCP_PERMISSION=workspace-write`、`DSH_MCP_APPROVAL=auto-deny|ask|auto-allow`、`DSH_MCP_DAEMON=1`

## 状态与待办

| 目录 | 状态 | 你需要做的 |
|---|---|---|
| 官方 MCP Registry（registry.modelcontextprotocol.io） | ✅ 已由 release workflow 自动发布（`io.github.xmtlzzz/dsh-any-agent`） | 无需动作；可在 registry 页面搜包名确认展示 |
| Glama（glama.ai） | ✅ 已有 listing、A 评分与 README 徽章；官网页脚已补反链 | 无需动作 |
| M8ven / mcprush | ✅ README 已有徽章 | 无需动作 |
| awesome-mcp-servers（punkpeye） | ⏳ PR #18990 仍 OPEN（见 `awesome-mcp-servers.md`） | 等队列；PR 描述与 Glama 反链已满足维护者的优先条件 |
| Smithery（smithery.ai） | ⬜ 未提交 | 登录后用 Web 提交（或 `smithery mcp publish`）；stdio 命令填 `npx -y dsh-any-agent@latest`；链接带上 `from=smithery` |
| mcp.so | ⬜ 未提交 | 站点 Submit 表单：仓库链接 + 上面的英文描述 + 安装命令 |
| PulseMCP（pulsemcp.com） | ⬜ 未提交 | Submit 表单，填同一套素材 |
| Cursor Directory（cursor.directory） | ⬜ 未提交 | 提交 MCP，可直接给一键链接 `https://dsh-any-agent.xmtlz.dev/go/cursor?from=cursordir` |
| Docker Hub + Docker MCP Catalog | ⬜ 镜像未发布（仓库已有 `Dockerfile`） | `docker build -t <dockerhub-user>/dsh-any-agent . && docker push <dockerhub-user>/dsh-any-agent`；镜像只含 server，运行需带 DSH：`--build-arg DSH_VERSION=<ver>` 或挂载 DSH 并设 `DSH_BIN`，挂载 `~/.dsh` 提供模型路由/凭据；然后向 Docker MCP Catalog 提交 |
| mcp-get（GitHub: michaellatman/mcp-get） | ⬜ 未提交 | 按其 README 提 issue/PR 或 registry 条目 |
| mcpservers.org | ⬜ 未提交 | Submit 表单 |
| 中文目录 / 聚合站（如 mcpmarket 等） | ⬜ 未提交 | 搜「MCP 服务器大全 提交」，用中文一句话描述 + 仓库链接 |
| 其他 awesome 列表 | ⬜ 选 2~3 个即可 | 例：`awesome-deepseek`、`awesome-claude-code`、`awesome-ai-agents`；先看 CONTRIBUTING 与收录标准，每个列表单独一个 PR，别一次全提 |

> 提示：目录类渠道通常是每周个位数到几十的长尾流量，不要为它排期太多时间；真正带量的是 1~2 篇社区帖 + DSH 官方生态入口。
