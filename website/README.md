# dsh-any-agent 官网

中英双语静态官网（`/` 与 `/en/`，带 hreflang），使用现有品牌头图和浏览器本地演示介绍项目。包含异步派活、中途改向、断线恢复、多会话并行、安装配置与常见问题。支持明暗主题、暂停/单步播放、减少动态效果与键盘切换。

## 本地开发

官网构建需要 Node.js ≥ 22.23.4，CI 使用 Node.js 24。

```bash
cd website
npm ci
npm run dev
```

预览地址为 `http://127.0.0.1:8770`。修改源码后重新执行构建或重启预览。

Astro Starlight 在 `/docs/` 和 `/docs/en/` 提供精简的中英文用户文档。`install`、`usage`、`caveats` 的官网精简版位于 `docs-app/src/concise/{zh,en}/`（文末直链 GitHub 完整长文）；`changelog` 与 `compatibility` 由 `scripts/sync-docs.mjs` 自动截取近期版本，其余核心文档直接同步 `../docs/{zh,en}/*.md`；面向维护者的测试体系、实时查看设计稿与发布流程通过外链指向 GitHub 原文。生成的 Markdown 位于 `docs-app/src/content/docs/` 与 `docs-app/public/raw/`，均由 Git 忽略。

仅开发文档时运行 `npm run docs:dev`，打开终端显示的本地地址。修改仓库原文后运行 `npm run docs:sync` 刷新预览。`npm run check` 构建整个网站并检查文档链接、搜索索引、CSP 和站点地图。

```bash
npm run check
npm run build
```

`dist/` 是可独立托管的静态产物；构建从 `../docs/brand/header.jpg` 复制品牌图。页面在运行时从 npm latest 读取版本号（失败时回退 GitHub release/tag），构建不再把版本写死进页面；`src/release.mjs` 负责同步，`src/_headers` 的 CSP `connect-src` 放行这些端点。JS/CSS 使用内容哈希文件名。

首页的「近期版本更新」时间线由 `scripts/build.mjs` 从 `src/releases.mjs` 渲染，默认最多展示 `RECENT_RELEASE_LIMIT`（4）个最近发布版本及其中英文简要说明，并链接到完整更新日志。发新版时在 `src/releases.mjs` 数组开头补一条（中英文 summary + highlights）；`test/site.test.mjs` 会校验展示的版本与 `CHANGELOG.md` / `CHANGELOG.zh.md` 最近 4 个发布版本一致。

## Cloudflare Workers 部署

使用 Cloudflare Workers Static Assets，外加一个小 Worker（`src/worker.mjs`，`wrangler.jsonc` 的 `run_worker_first` 列了 `/api/*` 与 `/go/*`，其余路径直接走静态资源）。`/api/stars` 在边缘缓存 10 分钟、过期时先回最近一次成功值并后台刷新；`/api/version` 在边缘缓存 3 分钟、过期时先同步刷新（总超时 2 秒内依次查 npm / GitHub），仅当上游都不可达时才回退最近一次成功值并标 `stale: true`，同时向客户端返回 `Cache-Control: no-store` 避免被 Zone 默认 Browser Cache TTL 放大，这样页面既不受访客 IP 频控和直连超时影响，也不会把冷门 PoP 的历史旧版本长期锁在浏览器里；页面拿不到边缘端点时（纯静态托管、本地预览）退回直连 npm / GitHub。不需要数据库或后台服务；可选地用 `npx wrangler@4.125.0 secret put GITHUB_TOKEN` 配一个不带任何权限的 GitHub token，把边缘的额度提到每小时 5000 次。

`/go/<key>` 是白名单渠道跳转（`src/worker.mjs` 的 `GO_TARGETS`：`cursor`、`vscode`、`npm`、`github`、`discussions`、`issues`、`install`、`demo`）：302 到表内目标（未知 key 404，非 GET/HEAD 405），供 README、官网和社区帖子里的一键安装按钮做渠道归因。每次跳转向 Workers Logs 打一行 `{ "event": "go", "target": "...", "from": "<渠道>", "referer": "..." }`（`?from=` 只接受短的字母数字/`._-` 标识，其他值丢弃），在 Cloudflare 控制台的 Workers Logs / Observability 里即可按 `from` 统计各渠道点击；若以后给 Worker 绑定一个名为 `GO_STATS` 的 Analytics Engine 数据集，还会同时写数据点（可选，不绑定也能正常跳转）。已有 Wrangler 登录时：

```bash
npm run deploy
```

Wrangler 版本固定为 `4.125.0`，目标名称在 `wrangler.jsonc` 中。首次运行可能下载该版本。后续可在 Cloudflare 控制台为此 Worker 添加自定义域名。

当前部署地址：<https://dsh-any-agent.xmtlz.dev/>（Workers 直连：<https://dsh-any-agent-site.xmtlzloveasuka.workers.dev>）。

`site.config.json` 保存官网地址，用于生成 canonical、Open Graph 图片绝对地址和 sitemap。绑定自定义域名后，更新这个文件并重新构建部署；也可在构建时用 `SITE_URL` 覆盖：

```powershell
$env:SITE_URL = 'https://your-domain.example'
npm run build
```

Cloudflare Workers Git 集成可将根目录设为 `website`，构建命令设为 `npm run build`，部署命令设为 `npx wrangler@4.125.0 deploy`。仓库也自带 GitHub Actions 自动部署工作流（`.github/workflows/website-deploy.yml`）：在仓库 Actions Secrets 中配置 `CLOUDFLARE_API_TOKEN`（`Workers Scripts: Edit` 权限；多账号时再配 `CLOUDFLARE_ACCOUNT_ID`）后，合并到 `main` 的官网与头图/截图改动会自动通过 `npm --prefix website run check` 并发布。

### 部署侧行为（不在仓库中）

- Cloudflare Web Analytics 可能自动注入 `https://static.cloudflareinsights.com/beacon.min.js`；`src/_headers` 的 CSP 已放行该脚本与 `https://cloudflareinsights.com` 上报域。若关闭 Web Analytics，不会注入，CSP 放行也不产生影响。
- Cloudflare 的 Managed robots.txt / Content Signals 在**控制台**管理，会在源站 `robots.txt` 之前追加内容。构建生成的 `dist/robots.txt` 现在**镜像同一套完整策略**（`Content-Signal: search=yes, ai-train=no, use=reference`，并 Disallow Cloudflare Managed 列表中的全部训练/抓取 bot），让非 Cloudflare 主机与仓库不再漂移；若控制台策略改变，请同步 `scripts/build.mjs` 并重新部署。
- 主题在首屏前由内联脚本恢复（CSP 使用构建时生成的 sha256 哈希），避免浅色系统用户先看到深色页面。

## Cloudflare Pages（可选）

同一份 `dist/` 也可以直接部署到 Pages。Git 集成的根目录为 `website`，构建命令为 `npm run build`，输出目录为 `dist`。

## 内容与演示

- 中文页面：`src/index.html`
- English page: `src/index.en.html`
- 视觉样式：`src/style.css`
- 演示场景与状态：`src/demo.mjs`
- 首页版本更新简要说明：`src/releases.mjs`（默认展示最近 4 个版本）
- 播放控制、复制配置与主题：`src/app.mjs`

演示不连接访客本机的 DSH，不调用模型，也不修改文件。示例状态是说明工作流的演示数据。进程中断场景明确区分了“会话可恢复”和“当前回合已中断”。

参考 Magpie 官网的可切换场景、连线和动态状态演示方式；页面代码与产品叙事均针对 dsh-any-agent 编写。形象及生图来源见项目 `docs/brand/README.md`。
