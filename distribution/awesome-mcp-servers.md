# awesome-mcp-servers PR 状态与处理

## 结论：PR 没被拒，只是还在排队

- PR：[punkpeye/awesome-mcp-servers#18990](https://github.com/punkpeye/awesome-mcp-servers/pull/18990) — **OPEN**，创建于 2026-11-09，最近更新 2026-11-24，状态 `MERGEABLE / CLEAN`。
- 标签：`has-emoji`、`valid-name`、`has-glama`（CI 识别通过）。
- diff 只有一行，加在 Coding Agents 区、`x51xxx/copilot-mcp-server` 之后：

```markdown
- [xmtlzzz/dsh-any-agent](https://github.com/xmtlzzz/dsh-any-agent) [![xmtlzzz/dsh-any-agent MCP server](https://glama.ai/mcp/servers/xmtlzzz/dsh-any-agent/badges/score.svg)](https://glama.ai/mcp/servers/xmtlzzz/dsh-any-agent) 📇 🏠 🍎 🪟 🐧 - Drive DeepSeek Harness (DSH) as a long-lived, resumable coding agent from any MCP client: non-blocking dispatch with sentinel-file completion, mid-turn interject/queue/interrupt, approval handling and a live call-chain view.
```

- 维护者 2026-11-24 的自动评论：仓库有几千个 open PR，**优先合并「README 或官网反链 Glama listing」的 server**。你已回复说明 README 有徽章并给了链接，PR 描述里也有 Glama listing 与徽章链接——条件已满足，剩下的就是队列。

## 已做的事（无需再改 PR）

- README 的「Listed on」区已有 Glama 徽章与链接（[README.md](../README.md)）。
- 官网页脚新增 Glama 链接（满足「官网反链也算」）。
- PR 描述已包含 Glama listing 与「Badge in the README」链接。

## 可选动作

- 等。不要重复开新 PR（会重置队列位置/被当 spam）。
- 如果过两周仍无动静，可在原 PR 礼貌补一条评论，例如：

  > The Glama backlink is in the README (`#-listed-on`) and now also in the website footer (`https://dsh-any-agent.xmtlz.dev/`). Happy to adjust the entry format if anything else is needed — thanks for maintaining the list!

- 同时用 `distribution/directories.md` 去补其他目录（Smithery / mcp.so / PulseMCP / Cursor Directory / Docker MCP Catalog），不要把增长押在单个 awesome list 上。
