## 五条最容易踩的核心坑

1. **不要把 `dsh-any-agent` 注册进 DSH 自己的 MCP 列表**：会导致 DSH 调 MCP、MCP 再拉 DSH 的无限递归。
2. **看进度用 `watch` / `dashboard`，别在空闲时用 DSH GUI 点开 MCP 会话**：服务持锁期间 GUI 打开是只读的；但若会话已空闲释放，GUI 点开会永久持有写锁直至重启 DSH 桌面端 / `dsh web`（详见[写锁机制](/docs/locking/)）。
3. **一个会话干一件事**：会话历史会持续累积，成本随轮数上升；做完就 `dsh_release`，新任务开新会话，并保持默认的 `reasoning=hide`。
4. **外部 MCP 工具不受 DSH 沙箱限制**：`permission="read-only"` 只约束 DSH 自身的文件与命令工具；若 DSH profile 挂了可写外部 MCP（如数据库/IDA），请移除或改配只读凭据，并在事后核对 `tools_used`。
5. **权限档在 `dsh_start` 时确定，不要在 profile 里写 `defaultPreset`**：写死 `defaultPreset` 会静默覆盖 `read-only`；已有会话恢复时沿用创建时的权限，换档需新建会话。

## 交互与运行边界

| 需求 | 实际能力与建议 |
|---|---|
| 逐字流式输出 | MCP 协议限制无法逐字进模型上下文；人看实时进度用 `watch` / `dashboard`，调用方按游标 `dsh_read` |
| 同一会话并发派活 | ACP 拒绝并发 prompt；改向用 `dsh_interject`（约 100ms 收敛后开新轮），排队用 `dsh_queue` |
| 空闲会话显示 `detached` | 正常现象（默认空闲 10 分钟或超 `DSH_MCP_MAX_LIVE=4` 回收进程），下次派活自动 `resume`；需常驻握锁可传 `keep_alive=true` |
| GUI 看不到新建工作区 | 运行中的 DSH 将工作区缓存在内存；重启 DSH 即可刷新显示（重启前勿在 GUI 改工作区） |
| 给 DSH 传图片 / 改会话名 | 当前 ACP 不支持图片输入与外部重命名 |

## 故障速查

| 报错 / 现象 | 常见原因 | 处理方式 |
|---|---|---|
| `no API key for provider route "deepseek-official"` | 手工 profile 未覆盖 `id: acp` 插件的 `provider/model` | 删除手工改动恢复自动引导，或显式覆盖 `id: acp` 配置 |
| `DSH CLI 入口未找到` | DSH 安装在非常规目录 | 先跑 `dsh-any-agent doctor` 看候选，再设置 `DSH_BIN` 覆盖 |
| `a prompt is already in flight` | 同一会话正在执行回合 | 用 `dsh_interject` 改向、`dsh_interrupt` 中断或排队 |
| GUI 中会话显示只读 | MCP 当前持有写锁 | 正常可安全浏览；需在 GUI 写入时先调用 `dsh_release` |
| MCP 提示写锁被占且 `lock_holder=none` | DSH GUI 占着空闲写句柄 | 重启 DSH 桌面端 / `dsh web`（MCP 绝不强杀 GUI 进程） |
| 后台等待哨兵一直卡住 | 手工改坏了 Windows/POSIX 路径 | 直接使用回执里的 `sentinel_file_posix` / `sentinel_wait_*` |
| `git_snapshot_incomplete: true` 或 `interrupted` | 回合曾被中断或快照未完成 | 先检查工作区实际文件状态，再决定是否用新键重派 |
| `SetNamedSecurityInfoW` error 5 / `Access is denied` | Windows 非提权 UAC 下 `workspace-write` 工作区 ACL 未给当前账户有效 `WRITE_DAC` | 用 `dsh_doctor(cwd=...)` / `dsh-any-agent doctor --cwd <目录>` 预检，按提示备份并 `icacls` 授权后重试 |
| HTTP 401 / 402 鉴权或余额快速失败 | 当前路由凭据无效或账户余额不足 | 查看结果/审核单的 `route_hint`，用 `dsh_start` 切换其他路由或修改 `cordis.patch.yml` |
| 审核单提示 UTF-8 BOM 变更 | `apply_patch` 等改动了 BOM 敏感文件（`.iss`/`.isl`/`.ps1`/`.psm1`/`.psd1`） | 复核受影响文件编码，按需恢复 BOM |

<div class="docs-github-more">
  <strong>需要全部 9 章踩坑分析、内存与回收实测数据、GUI 写锁 A/B 验证与提示词建议？</strong>
  <a href="https://github.com/xmtlzzz/dsh-any-agent/blob/main/docs/zh/caveats.md" target="_blank" rel="noopener noreferrer">在 GitHub 阅读完整使用注意事项（9 章）↗</a>
</div>
