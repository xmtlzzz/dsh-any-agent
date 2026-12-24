/**
 * 官网首页「近期版本更新」简要说明（按版本从新到旧）。
 *
 * - 每个版本提供中英文 summary + highlights；支持用反引号标记行内代码。
 * - 官网默认最多展示 RECENT_RELEASE_LIMIT（4）个版本，完整历史见 /docs/changelog/。
 * - website/test/site.test.mjs 会校验这里的版本与 CHANGELOG 最近 4 个发布版本一致，
 *   发新版时记得在数组开头补一条（并把更早的版本留在数组末尾，展示时按上限截断）。
 */
export const RECENT_RELEASE_LIMIT = 4;

export const RELEASES = Object.freeze([
  {
    version: '0.8.9',
    date: '2026-12-24',
    tags: ['DSH 0.3.0-rc.5', 'DSH 0.4.0-alpha.1', 'Workspace v3', 'Compatibility'],
    zh: {
      summary: '新增 `workspace.json` v2/v3 双版本兼容以适配 DSH `0.4.0-alpha.1`，修复 `defaultWorkspaceId: null` 校验问题，并完成 `0.3.0-rc.5` 全量与 `0.4.0-alpha.1` 预览实测。',
      highlights: [
        '支持 `workspace.json` v2/v3（`defaultEnvironmentId` 与 `tables.environments`），新建默认保持 v2 以兼容 `0.3.x`，`dsh_doctor` 的 `dsh_storage` 同时接受 v2 与 v3',
        '修复新建空文档或删除默认工作区写入 `defaultWorkspaceId: null` 导致的 `dsh-workspace` Zod 校验失败，读取时同步清理历史 `null`',
        '删除工作区时同步清理独占 environment，`pruneEmptyWorkspaces` 对非 `dir` 或不可解析资源保持 fail-closed，新增 18 项存储安全回归检查',
        '完成 DSH `0.3.0-rc.5` 全量实测（45 离线套件 2,686 项 + 15 真机模型套件 429 项 + 团队冒烟）及 `0.4.0-alpha.1` 预览实测，稳定兼容区间保持 `0.1.7 ~ 0.3.0`',
      ],
    },
    en: {
      summary: 'Adds dual `workspace.json` v2/v3 compatibility for DSH `0.4.0-alpha.1`, fixes `defaultWorkspaceId: null` validation, and completes `0.3.0-rc.5` full-suite and `0.4.0-alpha.1` preview verification.',
      highlights: [
        'Supports `workspace.json` v2 and v3 (`defaultEnvironmentId` and `tables.environments`); new files stay v2 for `0.3.x` compatibility, and `dsh_doctor` `dsh_storage` accepts both',
        'Fixes `workspace.json` writing `defaultWorkspaceId: null` on empty docs or default-workspace removal (failing `dsh-workspace` Zod validation) and cleans legacy `null` on read',
        'Cleans up exclusive environments when dropping a workspace, keeps `pruneEmptyWorkspaces` fail-closed for non-`dir` or unresolvable resources, and adds 18 storage-safety checks',
        'Completes DSH `0.3.0-rc.5` full-suite verification (45 offline suites / 2,686 checks + 15 model suites / 429 checks + team smoke) and `0.4.0-alpha.1` preview testing; stable range stays `0.1.7 ~ 0.3.0`',
      ],
    },
  },
  {
    version: '0.8.8',
    date: '2026-12-21',
    tags: ['Defaults', 'Observability', 'Windows ACL', 'Review'],
    zh: {
      summary: '思考深度默认改为 `medium` 并按任务复杂度动态选档，新增思考心跳、Windows 沙箱 ACL 预检与路由/BOM 提示。',
      highlights: [
        '默认思考深度从 `max` 改为 `medium`，保留 `DSH_MCP_REASONING_EFFORT` 覆盖并新增动态选档指引',
        '`dsh_status` / `dsh_list` 新增无正文 `phase`、`thinking_chars` 与 `last_thinking_ago_s` 心跳，进度通知补充 `thinking N chars`',
        'Windows `workspace-write` 沙箱新增 `workspace_acl` 预检与 `sandbox_acl_hint` 运行期修复提示（`dsh_doctor --cwd`）',
        '401/402 快速失败附 `route_hint`，审核单提示 UTF-8 BOM 变化；DSH `0.3.0-rc.4` 45 套件 2666 项全过',
      ],
    },
    en: {
      summary: 'Reasoning effort now defaults to `medium` with dynamic selection guidance, plus thinking heartbeats, Windows sandbox ACL checks, and route/BOM hints.',
      highlights: [
        'Reasoning effort now defaults to `medium` (still overridable via `DSH_MCP_REASONING_EFFORT`) with dynamic per-task selection guidance',
        '`dsh_status` / `dsh_list` expose text-free `phase`, `thinking_chars`, and `last_thinking_ago_s` heartbeats; progress notifications add `thinking N chars`',
        'Windows `workspace-write` gains a `workspace_acl` preflight (`dsh_doctor --cwd`) and runtime `sandbox_acl_hint` repair guidance',
        'Fast-fail HTTP 401/402 turns attach `route_hint`; review notes flag UTF-8 BOM changes; DSH `0.3.0-rc.4` passed 45 suites / 2,666 checks',
      ],
    },
  },
  {
    version: '0.8.7',
    date: '2026-12-16',
    tags: ['CLI', 'Observability', 'Git delta', 'DSH 0.3.0'],
    zh: {
      summary: '跨平台等待命令落地，并强化运行期可观测性、本轮改动定位与释放体验。',
      highlights: [
        '新增 `dsh-any-agent wait` 事件驱动等待哨兵，支持多个目标、`--mode all|any`、`--approval` 与 `--json`',
        '`dsh_read` 支持 `skip_prompt` / `tail`；工具行带脱敏输入、耗时与失败摘要',
        '单回合 Git 增量进入 `dsh_get` 与审核证据；`dsh_review(release=true)` 可在裁决后释放空闲会话',
        '完成桌面版 DSH `0.3.0-rc.2` 兼容验证：43 个离线套件、2445 项检查',
      ],
    },
    en: {
      summary: 'A cross-platform wait CLI lands, alongside stronger runtime observability, per-turn change tracking, and release ergonomics.',
      highlights: [
        'New `dsh-any-agent wait` event-driven sentinel waiter with multiple targets, `--mode all|any`, `--approval`, and `--json`',
        '`dsh_read` gains `skip_prompt` / `tail`; tool lines now carry redacted inputs, durations, and failure previews',
        'Per-turn Git deltas surface in `dsh_get` and review evidence; `dsh_review(release=true)` frees idle sessions after a verdict',
        'Verified desktop DSH `0.3.0-rc.2`: 43 offline suites, 2,445 checks',
      ],
    },
  },
  {
    version: '0.8.6',
    date: '2026-12-07',
    tags: ['Dashboard', 'CLI', 'MCP'],
    zh: {
      summary: '实时看板升级为带步号时间线并支持离线导出，新增 `doctor` 诊断与 `dsh_get(wait_ms)`。',
      highlights: [
        '只读看板新增稳定步号时间线、任务聚焦视图、离线 HTML 导出与「在 DSH 中定位」',
        '新增双语离线命令 `dsh-any-agent doctor` 与 `setup | restore | workspaces` 统一子命令',
        '`dsh_get(wait_ms)` 支持事件唤醒；`dsh_list` / `dsh_status` 提示待审批、慢工具与卡住',
        '`watch --running`、`dashboard --detach` 与增强的 `daemon status`',
      ],
    },
    en: {
      summary: 'The read-only dashboard gains numbered timelines and offline export, plus a `doctor` CLI and `dsh_get(wait_ms)`.',
      highlights: [
        'Numbered per-run timelines, focused task view, offline HTML snapshots, and Locate in DSH clues',
        'New bilingual `dsh-any-agent doctor` CLI and unified `setup | restore | workspaces` forwarding',
        '`dsh_get(wait_ms)` event wake-up; `dsh_list` / `dsh_status` surface pending approvals, slow tools, and stalls',
        '`watch --running`, `dashboard --detach`, and richer `daemon status`',
      ],
    },
  },
  {
    version: '0.8.5',
    date: '2026-12-01',
    tags: ['Dashboard', 'UX'],
    zh: {
      summary: '只读看板更顺滑、更能查：原地刷新、详情抽屉、筛选搜索与键盘快捷键。',
      highlights: [
        'SSE 快照去重并保留写者存活探测，空闲时按需轮询',
        '工具 / 审批详情抽屉与一键复制，暗亮主题切换与不打断选区的刷新',
        '状态筛选、全文搜索、失败与审批过滤、键盘快捷键及动态标签页标题',
      ],
    },
    en: {
      summary: 'A smoother, more searchable read-only dashboard: non-destructive refresh, detail drawers, filters, and keyboard shortcuts.',
      highlights: [
        'Deduplicated SSE snapshots with writer-liveness checks and idle on-demand polling',
        'Tool and approval detail drawers with one-click copy, light/dark themes, and selection-safe refresh',
        'Status filters, full-text search, failure/approval filtering, keyboard shortcuts, and dynamic tab titles',
      ],
    },
  },
  {
    version: '0.8.4',
    date: '2026-11-30',
    tags: ['Security', 'Reliability'],
    zh: {
      summary: '一次面向协议、存储与官网的加固版本，补齐边界校验、凭据脱敏与一致性检查。',
      highlights: [
        'ACP / MCP 传输缓冲区设限，并发恢复串行化，后台插话返回回执',
        '工作区、YAML 往返、凭据脱敏、profile 引导与 Windows 发现逻辑加固',
        'setup / restore 保留 JSONC 注释与多行 TOML 环境变量，参数校验更严格',
        '实时看板按需轮询并限制事件流；官网 API、CSP 与容器镜像补齐',
      ],
    },
    en: {
      summary: 'A hardening release across transports, storage, and the website: bounded buffers, stricter cleanup, and wider redaction.',
      highlights: [
        'Bounded ACP/MCP transport buffers, serialized concurrent resumes, and receipts for background interjections',
        'Hardened workspace cleanup, YAML round trips, credential redaction, profile bootstrap, and Windows discovery',
        'setup / restore preserve JSONC comments and multiline TOML env values with stricter flag validation',
        'On-demand dashboard polling and bounded event streams; website APIs, CSP, and Docker image updates',
      ],
    },
  },
]);
