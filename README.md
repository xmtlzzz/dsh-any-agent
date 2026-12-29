<div align="center">

<img src="https://raw.githubusercontent.com/xmtlzzz/dsh-any-agent/main/docs/brand/header.jpg" width="100%" alt="dsh-any-agent — a blue-haired chibi whale-girl eating white rice beside a coding laptop">

**Give any MCP client a coding buddy that sticks around.**

**[Website](https://dsh-any-agent.xmtlz.dev/)** · **English** · [简体中文](README.zh.md)

[![npm version](https://img.shields.io/npm/v/dsh-any-agent.svg?style=flat-square)](https://www.npmjs.com/package/dsh-any-agent)
[![node](https://img.shields.io/node/v/dsh-any-agent.svg?style=flat-square)](https://nodejs.org)
[![license](https://img.shields.io/npm/l/dsh-any-agent.svg?style=flat-square)](LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg?style=flat-square)](package.json)
[![tests](https://img.shields.io/github/actions/workflow/status/xmtlzzz/dsh-any-agent/tests.yml?branch=main&label=tests&style=flat-square)](https://github.com/xmtlzzz/dsh-any-agent/actions/workflows/tests.yml)

[Website](https://dsh-any-agent.xmtlz.dev/) · [Quick start](#quick-start) · [Features](#-why-its-different) · [Tools](#-tools) · [Live view](#-live-view-see-what-the-dispatched-work-is-doing) · [Usage notes](docs/en/caveats.md) · [Discussions](https://github.com/xmtlzzz/dsh-any-agent/discussions) · [Changelog](CHANGELOG.md)

</div>

🧪 Offline suite green in CI on Linux, Windows and macOS · 👀 new live call-chain view (`watch` / `dashboard`, with token usage) · 🔌 MCP over stdio · 📦 Zero dependencies · 📜 MIT

An MCP server that drives DeepSeek Harness as a **long-lived coding agent**. Hand it a goal, let it write code and run scripts, steer it mid-flight, and collect the result when you are ready.

**Claude Code · Claude Desktop · Codex · Cursor · Windsurf · Zed · Gemini CLI · Antigravity · opencode · VS Code** — or any client that speaks MCP over stdio.

## 🎯 The problem this solves

You already have a coding agent in your editor. What you do **not** have is one that can:

- **hand a multi-hour job to another agent and walk away** — then collect the result when it's done;
- **keep the job alive across restarts** of your editor, your session, your machine's idle reap (the conversation always survives, and `dsh-any-agent-setup --yes` enables resident process mode `DSH_MCP_DAEMON=1` by default so even an in-flight turn survives client close/reconnect; pass `--no-daemon` for direct stdio);
- **cut in mid-flight** when it's going the wrong way, without destroying the work;
- **run several of them at once** and switch between them;
- **see what it is doing** without asking the agent — which tools it called, which approvals went through, how many tokens it spent.

DSH (DeepSeek Harness) can do all of that — it has file/shell tools, skills, subagents and workflows — but it is a GUI-first application. Its own `sdk` profile exposes only 3 requests and can't resume, cancel, or answer approvals.

**This server is the missing adapter:** it makes DSH into a *well-behaved background agent* that any MCP client can hire, supervise and collect from.

> Think of it as `&job` — like `&` in a shell, but for an agent.

## ✨ Why it's different

| Capability | What you get |
|---|---|
| 🔄 **A dead process never kills a conversation** | The identity lives on disk. A crash, an idle reap, even restarting this whole server costs you nothing — the next call transparently resumes it, memory intact (verified across processes). |
| 🗣️ **You are never stuck waiting** | Steer a conversation mid-flight — **interject** to stop and redirect (~100 ms to reach idle, measured over four cancelled turns), or **queue** a remark for after the current turn. Interrupting never damages the conversation. |
| 📡 **Completion notification, not polling** | Long tasks return immediately with a `run_id`. In `ask` mode, the background waiter returns `CHECK_INBOX` when an approval needs attention. An atomic **sentinel file** wakes your host's background waiter when the turn ends. The watchdog stops stalled turns and enforces a time limit. The server writes an `interrupted` sentinel for unfinished turns on normal shutdown or on the next startup after a forced kill. |
| 🌿 **Edit the same repository at the same time** | `dsh_start(isolation="worktree")` gives the conversation its own Git worktree and branch while you keep editing the original directory. Review the changes in the worktree and merge its commits when ready. Worktree isolation is off by default. |
| 🪟 **Many conversations at once** | `dsh_list(only_running)` shows what's live; `dsh_read` gives cursor-based incremental output. Cycle between them like windows. |
| 👀 **You can see it yourself** | `dsh-any-agent watch` (terminal) or `dsh-any-agent dashboard` (local read-only web page) lays dispatched work out as a call chain — client → conversation → run → tool calls / approvals — with per-run tokens and context-window use, updating while the run is going. Separate processes, never touch the write lock, and show work from every client together. |
| 🧠 **Reasoning hidden by default** | The caller gets character and timing statistics. The MCP server omits reasoning from stored results by default. DSH keeps its own session log for resume. |
| 🤫 **Silent by default** | Not one byte on stderr, so nothing pollutes your host's logs. stdout carries the protocol and nothing else. |
| 🧩 **Capabilities compose** | DSH can mount its own MCP servers (IDA Pro, browsers, your internal tooling), so this is a bridge to a whole toolbox. |
| 🛡️ **Read-only sessions** | DSH restricts its file and shell tools and denies approval requests. External MCP tools use the permissions of their own servers. |
| 🔎 **Caller review, not blind relay** | Every result carries a `review` ticket (checklist + evidence + `dsh_review` entry). The caller verifies with its own tools, then records `pass` / `partial` / `fail`. Advisory by default — it never blocks the next dispatch, and a failed review is not silently fed back to DSH. |

## 🧭 Positioning: a dispatcher, not a capability aggregator

**This server dispatches; it does not re-implement what DSH already does.** The caller
gives a goal, and DSH decides which tools, skills, subagents or team to use. Nothing
from DSH's tool surface is proxied, duplicated or preloaded.

| Owned by DSH (this server stays out) | Owned by this server (dispatch semantics) |
|---|---|
| File I/O, shell, search, editing | Session identity and cross-crash resume |
| Skills, subagents, Agent Teams, task board | Async dispatch, receipts, completion sentinels |
| Model routing, sandbox, approval policy | Incremental read, interject, interrupt, live call-chain view |
| Memory/context/compaction | Approval bridge, write-lock governance, queue, inbox |
| worktrees the agent creates with git inside a conversation | Setup, status, doctor, audit; optional per-conversation worktree isolation (`isolation="worktree"`) |

**Dispatch on demand**: `dsh_send` passes a goal, not a tool manifest, and the caller
does not need to know DSH's tool list. The DSH agent picks what it needs — including
capabilities added after this server was built (for example Agent Teams). This
server does not grow one MCP tool per DSH feature.

**Team mode (opt-in since 0.5.0)**: off by default. Run `dsh-any-agent team on`
and reconnect to use the `dsh-team` profile by default. From DSH `0.2.2-rc.2`, new
sessions use DSH's shared task board and standard subagent tools. DSH
`0.1.7-rc.1` through `0.2.2-rc.1` replaces the standard subagent tools with
nine experimental team tools. Teammates share one workspace in both modes.

**Only dispatch semantics become tools**: start, send, read, get, review, interject,
interrupt, approve, queue, inbox, status, release, takeover, doctor. No file I/O, no
shell, no editor, no task board.

**When to add something outside DSH**: only when you need a *guarantee* rather than a
*behavior* — for example, several top-level sessions editing the same repository need
worktree isolation (`dsh_start(isolation="worktree")` gives each conversation its own git
worktree and branch). For collaboration, prefer letting DSH run the team itself.

## Quick start

Requires **Node.js ≥ 22.15** and **DSH installed with a working model route and credentials**. See [Requirements](docs/en/install.md) for details.

```bash
npm install -g dsh-any-agent
dsh-any-agent-setup
dsh-any-agent-setup --yes
```

The second command previews the changes; `--yes` applies them (you can also invoke `dsh-any-agent setup`, `restore`, `workspaces`, and `doctor` as subcommands). Run `dsh-any-agent doctor` to verify DSH, profile, and routing from the terminal, then reconnect your client's MCP server and run the [installation check](docs/en/install.md#3-verify-the-installation). The [dispatch workflow](docs/en/usage.md) shows how to send a task in your project and collect the result.

**Configure just one client.** After installing the package, replace the two setup commands above with these. The first previews the Codex configuration change and the second applies it.

```bash
dsh-any-agent-setup --only codex
dsh-any-agent-setup --only codex --yes
```

Replace `codex` with your client ID, such as `claude-code`, `cursor`, or `vscode`. Run `dsh-any-agent-setup --help` to list all IDs.

**Collect results after reconnecting.** Call `dsh_get` with the conversation ID and the original `run_id` or `client_run_id`. With only the conversation ID, it can find the most recently started turn. On startup the server prunes result files older than seven days by default. Keep the result file to retrieve the answer. During retention, a retry with the same key returns the original run ID even after the result file is deleted.

Only using Cursor or VS Code? Add it in one click instead (runs `npx -y dsh-any-agent@latest`; DSH still has to be installed):

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://dsh-any-agent.xmtlz.dev/go/cursor?from=readme)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_MCP_server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://dsh-any-agent.xmtlz.dev/go/vscode?from=readme)

<details>
<summary><strong>One-click / one-command install for all 10 clients</strong></summary>

The one-click links run `npx -y dsh-any-agent@latest` through the site's `/go/*` routes; DSH still has to be installed first. `dsh-any-agent-setup --only <id>` previews the change and `--yes` writes it (it backs up each config first; see [Setup](docs/en/install.md) for the file each client touches).

| Client | One-click / one-command | `--only` id |
|---|---|---|
| Cursor | [Add to Cursor](https://dsh-any-agent.xmtlz.dev/go/cursor?from=readme) or `dsh-any-agent-setup --only cursor --yes` | `cursor` |
| VS Code | [Install in VS Code](https://dsh-any-agent.xmtlz.dev/go/vscode?from=readme) or `dsh-any-agent-setup --only vscode --yes` | `vscode` |
| Claude Code | `dsh-any-agent-setup --only claude-code --yes` (manual fallback: `claude mcp add dsh-any-agent -- npx -y dsh-any-agent@latest`) | `claude-code` |
| Claude Desktop | `dsh-any-agent-setup --only claude-desktop --yes` | `claude-desktop` |
| Codex | `dsh-any-agent-setup --only codex --yes` | `codex` |
| Windsurf | `dsh-any-agent-setup --only windsurf --yes` | `windsurf` |
| Zed | `dsh-any-agent-setup --only zed --yes` | `zed` |
| Gemini CLI | `dsh-any-agent-setup --only gemini --yes` | `gemini` |
| Antigravity | `dsh-any-agent-setup --only antigravity --yes` | `antigravity` |
| opencode | `dsh-any-agent-setup --only opencode --yes` | `opencode` |

Any other client that speaks MCP over stdio: `{"command":"npx","args":["-y","dsh-any-agent@latest"]}`. New: questions, setups and feature ideas are welcome in [Discussions](https://github.com/xmtlzzz/dsh-any-agent/discussions).

</details>

> **Want to see it first?** Watch the [54-second promo](https://dsh-any-agent.xmtlz.dev/en/#video) — dispatch, interject, the sentinel landing and the caller's review, with the terminal replayed from a real run:
>
> <a href="https://dsh-any-agent.xmtlz.dev/en/#video"><img src="https://raw.githubusercontent.com/xmtlzzz/dsh-any-agent/main/website/src/media/promo-poster.jpg" width="560" alt="▶ Play the dsh-any-agent promo (54 seconds)"></a>

> Run the five-minute walkthrough with `npm run demo`. It dispatches a task, interjects twice, then checks the output with `node --test`. Use `npm run demo -- --replay` to replay it without spending tokens. See the [five-minute demo](docs/en/demo.md).

> **Before your first task:** read the [Usage Notes](docs/en/caveats.md), especially the model-config and external-MCP permission boundaries. External MCP tools bypass DSH's sandbox. For a fresh machine, follow [Setup](docs/en/install.md).

> **The default is `workspace-write` with escalation denied.** To review escalation requests individually, set `DSH_MCP_APPROVAL=ask` in the MCP server configuration and reconnect. A tool call may choose a stricter policy. Use `read-only` for untrusted content. See [Permissions & privacy](docs/en/security.md).

<details>
<summary>Full contents</summary>

- **Quick start** — [Install and connect](#quick-start) · [Changelog](CHANGELOG.md)
- **Start here** — [The problem](#-the-problem-this-solves) · [Why it's different](#-why-its-different) · [Why not just wrap the DSH CLI](docs/en/architecture.md) · [Requirements](docs/en/install.md) · [Setup](docs/en/install.md)
- **Using it** — [Tools](#-tools) · [Live view](#-live-view-see-what-the-dispatched-work-is-doing) · [Dispatch then collect](docs/en/usage.md) · [Completion notifications](docs/en/usage.md) · [Many conversations](docs/en/usage.md)
- **Behavior** — [Permissions](docs/en/security.md) · [Reasoning](docs/en/usage.md) · [Logging and privacy](docs/en/security.md) · [Workspace & GUI](docs/en/security.md)
- **Hard parts** — [The write lock](docs/en/locking.md)
- **Reference** — [Environment](docs/en/reference.md) · [Tests](docs/en/tests.md) · [Known limitations](docs/en/limits.md) · [Why the old profile name?](docs/en/limits.md)

</details>

## 🧰 Tools

| Tool | What it does |
|---|---|
| `dsh_start` | Create a conversation: workspace, permission tier, approval policy, **reasoning effort (default `medium`; choose `low`/`medium`/`high`/`xhigh`/`max` dynamically by task complexity)**, model |
| `dsh_send` | Hand it a task. **Defaults to `wait=false`: returns a `run_id` + `sentinel_file` immediately**, the turn runs in the background and the sentinel file notifies you when it's done (recommended). `wait=true` blocks until the turn ends; hitting `timeout_ms` (default `0` = wait forever) **only downgrades to background — the turn is never cancelled and the result is never lost** |
| `dsh_list` | All conversations with live state: `running` / `idle` / `detached`, elapsed time, current tool, output so far, `phase`, and a reasoning heartbeat (`thinking_chars` / `last_thinking_ago_s` — counts and seconds only, never reasoning text), plus attention flags (pending approvals, slow tools, prolonged inactivity). `only_running=true` for active ones |
| `dsh_read` | **Cursor-based incremental read** of what a *running* conversation is producing right now (including redacted tool input/duration/error previews and approval events). Supports `skip_prompt=true` and `tail=N`; the cursor is a **revision number** (match by `seq` and replace) |
| `dsh_get` | Conversation details and turn results (including `turn` and per-turn changed files). Pass `run_id` or `client_run_id` for a specific turn, or use the conversation ID alone for the current or most recently started turn. Optional `wait_ms` (0–120000) waits and wakes early on completion or pending approval; retained results and review tickets remain queryable after a restart |
| `dsh_review` | **Caller review.** Submit `pass` / `partial` / `fail` for a completed run, with notes and optional findings; pass `release=true` to also free the idle session process after recording the verdict. The verdict is written to `<state dir>/reviews/<conversation_id>/<run_id>.review.json` and back into the in-memory run and sentinel. Advisory by default: it never blocks the next `dsh_send`. Review tickets also flag HTTP 401/402 route-switch suggestions, Windows sandbox ACL fix hints, and UTF-8 BOM changes on BOM-sensitive files (`result.bom_changes`) |
| `dsh_interject` | Interject while it's busy: `interject` = stop and redirect, `queue` = wait for the current turn, then speak. **This round writes a sentinel too**, and the reply carries its `sentinel_file`. In both modes, and on an idle conversation, it **blocks until the new turn ends**; to queue without blocking, use `dsh_send(queue=true)` |
| `dsh_takeover` | **Preempt the write lock.** Verifies the holder’s OS start time before terminating it. Another live instance also requires `force=true`. See [Write locks](docs/en/locking.md) for recovery when the holder’s identity cannot be verified. |
| `dsh_interrupt` | Stop the current turn without sending anything new (the conversation stays healthy); to stop and redirect, use `dsh_interject` |
| `dsh_release` | Hand the conversation back (frees the write lock and reports remaining live processes and total RSS so you can open it in your own DSH GUI). Still resumable; `forget=true` writes a tombstone — by-id lookups are refused until you delete `$DSH_HOME/.dsh-any-agent-forgotten/<id>.json` |
| `dsh_approval_decide` | Adjudicate a pending approval (only when `on_approval=ask`) |
| `dsh_status` | Lightweight status check (single conversation), including `turn`, active tool elapsed time, `phase` (`thinking` / `tool` / `answer` / `waiting_approval`), reasoning heartbeat stats (`thinking_chars` / `last_thinking_ago_s`, never reasoning text), attention warnings, and the write-lock holder `lock_holder` |
| `dsh_inbox` | **Cross-conversation approval inbox**: every pending approval with reason, input and age; decide with `dsh_approval_decide` |
| `dsh_queue` | Inspect/modify the session queue: `list` / `remove` / `update` / `promote` (created by `dsh_send(queue=true)`; unstarted queued receipts are marked cancelled after a server restart) |
| `dsh_doctor` | Read-only health check: DSH version, profile, daemon count, DSH storage format (`dsh_storage`), workspace sync, registry locks, result-directory hard links, worktree usage, orphan locks, sessions and RSS, effective config (including `effort=`). Optional `cwd` adds a Windows `workspace-write` NTFS `WRITE_DAC` ACL precheck (`workspace_acl`, with the UAC split-token explanation and exact `icacls` backup/grant/rollback commands); CLI: `dsh-any-agent doctor [--json] [--cwd <dir>]` |

If the health check reports multiple daemons, run `dsh-any-agent daemon status`. Common IDE session tokens are ignored automatically. Use `DSH_MCP_DAEMON_IGNORE_ENV` for additional ephemeral variables.

Every tool declares all four MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). Six only read state and are marked read-only: `dsh_list`, `dsh_read`, `dsh_get`, `dsh_status`, `dsh_inbox`, `dsh_doctor`. Tool titles, descriptions, server instructions, tool output, and user-facing errors all come in English and Chinese: they follow your system language, or set `DSH_MCP_LANG=en|zh`.

## 👀 Live view: see what the dispatched work is doing

The tools above are for the **calling agent**. **You**, sitting at the client, usually see one `dsh_send` and nothing else. Since 0.6.1 the server writes each conversation's activity to a local event stream, so you can watch the call chain **without going through the agent**:

```text
claude-code  pid 8328
└─ e896d16a  temperature module  running · total 278k/17k · context 3%
   ├─ ✓ run-…-1  [send] · done · 1m24s · 8 tools · 69k↑ 4.1k↓ tok
   └─ ▶ run-…-2  [queue] · running · 156k↑ 12k↓ tok
         ✓ read   temp.js                  13ms
         ✓ edit   temp.js                  18ms
         ◆ approval auto-allow ⚠ danger-full-access  node --test
         ▶ pwsh   node --test
```

```bash
dsh-any-agent watch
```

```bash
dsh-any-agent dashboard --open
```

<img src="https://raw.githubusercontent.com/xmtlzzz/dsh-any-agent/main/docs/images/dashboard.en.png" width="100%" alt="dsh-any-agent dashboard: conversations grouped by client on the left, the run timeline with a timing bar per tool call in the middle, overview, token usage, tools and files on the right (sample data)">

- **`watch`**: the call chain in your terminal, redrawn in place like `top` (no scrolling spam), with `#step` numbering and failed tool error previews. `watch <conversation id prefix>` follows one conversation; `--running` filters to active conversations; `--once` prints once and exits.
- **`dashboard`**: a local read-only web page; `--open` launches it in your default browser, `--conv/--run/--step` opens directly at a target, `--export <conv>` writes an offline HTML snapshot from the CLI, and `--detach` / `status` / `stop` runs it in the background. Left: conversations grouped by client with stuck/attention badges. Middle: the numbered run timeline (`#1`, `#2`, …) with a per-task overview strip, single-task view (`#conv=...&run=...&step=N` / `&view=task`), inline error previews, stuck diagnostics (awaiting approval, slow tool ≥60s, interrupted writer), per-run and per-conversation token-free offline HTML snapshot export (`#step=N`), timing bars, and highlighted approvals/escalations. Right: overview, **Locate in DSH** (workspace, native DSH title, copyable DSH Search excerpt, `dsh tui --resume` command, and live write-lock hint), tool breakdown, files touched, approvals, and **token usage** (input / output / cache hit, context window, per-turn chart).
- **English / 中文**: follows your system language by default; pass `--lang en|zh` to choose, or switch from the page's top-right corner.
- **Doesn't disturb running work**: both are separate processes that only read event files — they never touch the write lock or DSH. Use them to watch progress, and **don't open MCP-driven conversations in the DSH GUI** (that takes the write lock; see [usage notes 3.10](docs/en/caveats.md)).
- **Safety and privacy**: the dashboard binds `127.0.0.1` only, its URL carries a one-time token, it checks the Host header, and it has no control that changes state. Command, path and prompt previews are redacted first; **reasoning is never written at any level**. `DSH_MCP_LIVE=meta` keeps only tool names and status; `off` disables it.

> Details in [Usage · side view](docs/en/usage.md); event format and design trade-offs in the [live view design](docs/en/live-view-design.md).

## 📚 Documentation map

| Document | Contents |
|---|---|
| [Setup](docs/en/install.md) | Requirements, profile bootstrap, 10 MCP clients |
| [5-minute demo](docs/en/demo.md) | End-to-end walkthrough: dispatch, interject, caller review |
| [Usage](docs/en/usage.md) | Dispatch/collect, sentinels, many conversations, live view, reasoning |
| [Usage notes](docs/en/caveats.md) | Pitfalls: model routing, cost, concurrency and the write lock, permissions, privacy, troubleshooting |
| [Live view design](docs/en/live-view-design.md) | Event stream format, `watch` / `dashboard`, token source, privacy trade-offs |
| [Team mode](docs/en/team.md) | Default behavior, how to disable (per client), verify and revert |
| [Permissions & privacy](docs/en/security.md) | Tiers, approvals, GUI visibility, logging |
| [Write lock](docs/en/locking.md) | Four holder classes, takeover, GUI contention |
| [Environment variables](docs/en/reference.md) | Every switch and its default |
| [Tests](docs/en/tests.md) | Offline/integration suites and coverage |
| [Known limitations](docs/en/limits.md) | Limits, profile naming |
| [Compatibility](docs/en/compatibility.md) | DSH version matrix, team-package requirements, upgrade checks |
| [Architecture](docs/en/architecture.md) | Why ACP, sdk/plugin comparison |
| [Release process](docs/en/release.md) | Release checklist |

## 🧑‍🤝‍🧑 Team mode (opt-in)

Run `dsh-any-agent team on` or `dsh-any-agent team off`, then reconnect. DSH
`0.2.2-rc.2` and newer remember the team setting for each session.

> Full steps (commands, verification, rollback) are in [Team mode](docs/en/team.md).

## 📇 Listed on

<!-- Directory and registry badges live here, not in the header (which keeps only the package's own status).
     One 20px badge per line, alphabetical; prefer a site's small badge over its large card. -->

<p align="center">
  <a href="https://glama.ai/mcp/servers/xmtlzzz/dsh-any-agent"><img src="https://glama.ai/mcp/servers/xmtlzzz/dsh-any-agent/badges/score.svg" height="20" alt="dsh-any-agent MCP server on Glama"></a>
  <a href="https://m8ven.ai/mcp/xmtlzzz-dsh-any-agent-ypgfnj?s=readme"><img src="https://m8ven.ai/badge/mcp/xmtlzzz-dsh-any-agent-ypgfnj?v=7c88b6fc8313c05af27cf83f262b9ac1" height="20" alt="M8ven Score"></a>
  <a href="https://mcprush.com/to/dsh-any-agent-mcp?ref=badge"><img src="https://mcprush.com/badge/dsh-any-agent-mcp/score.svg" height="20" alt="DSH Any Agent MCP on mcprush"></a>
</p>

## 🙏 Acknowledgements

dsh-any-agent started from [Moer2831/Deepseek-DSH-MCP](https://github.com/Moer2831/Deepseek-DSH-MCP) (MIT), where this server was called `dsh-mcp`. The ACP client, the session hub, write-lock handling, sentinel files, the [original design draft](docs/history/design-v0.2.md) and the first test suites come from that project; client setup and restore, team mode, the live view, caller review and the release pipeline were added here. The original copyright notice is kept in [LICENSE](LICENSE).

## Star History

<a href="https://www.star-history.com/?repos=xmtlzzz%2Fdsh-any-agent&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=xmtlzzz/dsh-any-agent&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=xmtlzzz/dsh-any-agent&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=xmtlzzz/dsh-any-agent&type=date&legend=top-left" />
 </picture>
</a>
