## 前置要求

- **Node.js ≥ 22.15** 运行本 MCP 服务（npm 版 DSH 的 Node 要求以所装版本为准：`0.2.2-rc.1` 起至少 ≥ 24.9，`0.2.3-alpha.1` 起需 `^24.22.3 || >=26.13.1`；桌面版 DSH 自带运行时，会自动优先使用）。
- **已安装 DeepSeek Harness（DSH）**，且本机 `~/.dsh` 下已有可用模型与凭据（DSH GUI 能正常对话即可）。

> 本服务**不自带**模型路由或 API 密钥，也从不保存凭据；首次启动会自动从本机已有 DSH profile 同步路由到专用的 `dsh-mcp` profile（`DSH_MCP_BOOTSTRAP=0` 可关闭）。

## 快速安装与注册

```bash
npm install -g dsh-any-agent
dsh-any-agent-setup          # 默认 dry-run 预览，不写盘
dsh-any-agent-setup --yes    # 确认后写入配置（写前自动生成 .bak-dsh-* 备份）
```

支持自动探测并增量注册 10 个主流客户端：**Claude Code、Claude Desktop、Codex、Cursor、Windsurf、Zed、Gemini CLI、Antigravity、opencode、VS Code**。写入仅修改 `dsh-any-agent` 条目本身，保留原有格式、注释和其他 MCP 服务。

### 常用管理命令

| 场景 | 命令 |
|---|---|
| 只配置指定客户端 | `dsh-any-agent-setup --only codex,cursor --yes` |
| 指定权限档（默认 `workspace-write`） | `dsh-any-agent-setup --yes --permission read-only` |
| 切回直连 stdio（默认开启常驻进程 `DSH_MCP_DAEMON=1`） | `dsh-any-agent-setup --yes --no-daemon` |
| 升级或移动安装目录后刷新路径 | `dsh-any-agent-setup --repair --yes` |
| 重置已保存的自定义环境变量 | `dsh-any-agent-setup --reset-env --yes` |
| 安全移除注册条目（不卸载 npm 包） | `dsh-any-agent-setup --remove --yes` |
| 列出 / 按批次还原配置备份 | `dsh-any-agent-restore --list` / `--latest` |

> `setup`、`restore`、`workspaces`、`doctor` 也均可通过主命令统一调用（例如 `dsh-any-agent doctor`）。重复运行 `setup` 会保留既有 `DSH_BIN`、`DSH_RUNTIME` 与自定义环境变量。

## 安装自检

1. **终端离线体检**：运行 `dsh-any-agent doctor`（支持 `--json`、`--lang zh|en` 与 `--cwd <目录>`），确认探测到的 DSH 入口、Node 运行时、profile 与常驻进程状态；Windows `workspace-write` 工作区可加 `--cwd` 预检目录 ACL。
2. **客户端连通检查**：重连 MCP 客户端后调用 `dsh_doctor`（不消耗模型调用），核对 `dsh_bin`、`dsh_runtime` 与 `profile`。
3. **端到端短任务验证**：在客户端打开一个项目目录（避免直接选家目录，Windows ACL 沙箱要求临时目录在工作区外），发送：

> 用 `dsh_start` 建一个 `read-only` 会话，传入当前项目目录绝对路径 `cwd`，再调用 `dsh_send(wait=true, client_run_id="install-check")` 让它只回复 `OK`（不调用工具），返回结果与 ID。

## 常见安装问题

| 现象 | 处理 |
|---|---|
| 客户端列表里看不到 `dsh_*` 工具 | 检查客户端 MCP 日志；若移动过安装目录，执行 `dsh-any-agent-setup --repair --yes` |
| `codex mcp list` 最后一列显示 `Unsupported` | 这是 OAuth Auth 列提示，只要 Status 为 `enabled` 即正常 |
| 首次调用耗时十余秒 | 首次需冷启动 DSH 并引导 `dsh-mcp` profile，后续调用会复用常驻进程 |
| 模型路由 / `DSH_BIN` / 写锁报错 | 查看[高频注意事项 · 故障速查](/docs/caveats/#故障速查) |

<div class="docs-github-more">
  <strong>需要手工配置模板、10 个客户端文件路径明细或完整备份还原说明？</strong>
  <a href="https://github.com/xmtlzzz/dsh-any-agent/blob/main/docs/zh/install.md" target="_blank" rel="noopener noreferrer">在 GitHub 阅读完整安装与配置指南 ↗</a>
</div>
