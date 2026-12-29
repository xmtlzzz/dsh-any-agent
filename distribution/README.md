# 分发执行手册（distribution playbook）

本目录是仓库内的分发草稿与执行清单，不随 npm 包发布（`package.json` 的 `files` 不包含它）。

> 主线：产品资产（15 个工具、10 个客户端、双语文档、54 秒宣传片、5 分钟 demo、零依赖测试）已经齐了，缺的是**主动分发**与**归因**。当前来源里几乎没有社区导流。

## 本仓库已经帮你改好的部分

- **一键安装入口 + 渠道归因**：官网 Worker 新增 `/go/<key>` 白名单跳转（`cursor`、`vscode`、`npm`、`github`、`discussions`、`issues`、`install`、`demo`），每次跳转打一条 Workers Logs（含 `from` 渠道），可选 Analytics Engine 绑定 `GO_STATS`；`wrangler.jsonc` 已把 `/go/*` 交给 Worker。官网首页新增 Cursor / VS Code 一键按钮（走 `/go/*`），README 与 README.zh 的按钮也改走 `/go/*`。
- **README / README.zh**：新增「全部 10 个客户端的一键 / 一条命令安装」矩阵（含各客户端 `--only` id 与 Claude Code 手工兜底命令），首屏导航加入 Discussions 入口。
- **Issue 模板引导**：`.github/ISSUE_TEMPLATE/config.yml` 增加 Discussions 与官网文档入口。
- **官网反链 Glama**：页脚新增 Glama 链接（`awesome-mcp-servers` 维护者明确说「README 或官网反链都算优先条件」）。
- **GitHub Discussions**：已开欢迎帖（General 分类）→ <https://github.com/xmtlzzz/dsh-any-agent/discussions/42>，让新用户有地方晒配置/提问。
- **指标快照脚本**：`scripts/metrics-snapshot.mjs`（`npm run metrics:snapshot`）一次抓 npm 下载（周/月/逐日/按版本）与 GitHub views/clones。每周跑一次 `--out metrics/YYYY-MM-DD.json` 留档。
- **分发草稿**：本目录下的 `zh-community-posts.md`、`en-community-posts.md`、`directories.md`、`awesome-mcp-servers.md`，可直接复制修改后发布。

## 发布站点（让 `/go/*` 生效）

改动目前在工作区，**未提交、未推送、未部署**：

```powershell
# PowerShell（Windows）；不要 git add -A，根目录的 package-lock.json 不是本次改动
git add website README.md README.zh.md .github docs distribution scripts package.json
node scripts/commit.mjs -m "docs(distribution): one-click install matrix, tracked /go routes, discussions links, metrics snapshot"
git push
```

推送到 `main` 后 `website-deploy.yml` 会自动部署（需要已配置 `CLOUDFLARE_API_TOKEN`）；没有的话本地：

```bash
npm --prefix website run check
npm --prefix website run deploy
```

部署后自测跳转与日志：

```bash
curl -sI 'https://dsh-any-agent.xmtlz.dev/go/cursor?from=test' | head -5   # 应 302
curl -sI 'https://dsh-any-agent.xmtlz.dev/go/nope' | head -1                 # 应 404
```

## 每周节奏（不要一天全渠道群发）

| 周 | 动作 | 渠道参数 `from=` |
|---|---|---|
| 第 1 周 | README/官网改动上线；发中文首发（V2EX + 掘金）；补交 3 个 MCP 目录 | `v2ex` / `juejin` / `smithery` 等 |
| 第 2 周 | 英文首发（X thread + Show HN + Reddit r/mcp）；B 站发宣传片 | `x` / `hn` / `reddit-mcp` / `bilibili` |
| 第 3 周 | 英文第二波（r/ClaudeAI、r/ClaudeCode、r/cursor）；联系 3~5 位 DSH / AI 编码内容作者 | `reddit-claudeai` / `reddit-claudecode` / `reddit-cursor` / `kol` |
| 第 4 周 | 补 Docker Hub 镜像与 Smithery 卡片；复盘 `metrics:snapshot` 与 `/go/*` 日志，砍掉没带来访客的渠道 | — |

## 每周只看 5 个指标

```bash
npm run metrics:snapshot -- --out metrics/$(date +%F).json
```

1. 每周 GitHub 独立访客（views `uniques`；clones 混入自家 CI，别看）
2. 外部 star 增速
3. 外部 issue / PR / Discussions 数
4. `/go/*` 各渠道跳转次数（Workers Logs 或可选 `GO_STATS` Analytics Engine；或者看官网 Web Analytics 的 `utm_source` 与落地页）
5. 去噪后的周下载基线（npm last-week，注意发版日会冲高）

> 真实量级参考（2026-12 数据）：下载日常基线约 20~80/天，近 14 天 GitHub 独立访客约 42，8 个外部 star；每次发版会带来一次抓取尖峰。目标不是把某天的数字刷高，而是让「每周独立访客 / 外部反馈数」持续上升。
