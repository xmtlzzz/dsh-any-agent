# English community drafts (copy, tweak, post — one channel per day)

> Shared assets: 54-second promo `https://dsh-any-agent.xmtlz.dev/#video` · 5-minute token-free replay `npm run demo -- --replay` · site `https://dsh-any-agent.xmtlz.dev/` · repo `https://github.com/xmtlzzz/dsh-any-agent`.
>
> Rules: lead with the concrete scenario, show one command, disclose you are the author, and say the requirement out loud (DSH must be installed with a working model route).

---

## 1. X / Twitter thread (6 posts)

1/ I built an MCP server that turns DeepSeek Harness into a long-running background coding agent your main client can hire.

Hand it a goal from Claude Code / Codex / Cursor, walk away, collect the result later. 15 dispatch tools, zero runtime deps.

`https://github.com/xmtlzzz/dsh-any-agent`

2/ The problem: DSH is GUI-first. Its own `sdk` profile has 3 requests and can't resume, cancel, or answer approvals. So an editor agent can't safely hand it a multi-hour task.

3/ What dispatch looks like:
- `dsh_send(wait=false)` returns a `run_id` + sentinel file immediately — completion is a file, not polling
- conversations survive client restarts and crashes (`dsh-any-agent-setup --yes` enables resident process mode by default)
- `dsh_interject` / `dsh_queue` / `dsh_interrupt` steer mid-flight
- `dsh_inbox` + `dsh_approval_decide` bridge approvals; default tier is `workspace-write` with escalation denied

4/ You can also watch it without asking the agent: `dsh-any-agent watch` (terminal) or `dashboard` (local read-only page, 127.0.0.1 + one-time token) show the call chain, tool durations and token usage — from every client together, without touching the write lock.

5/ 54-second demo (dispatch → interject → sentinel → caller review): `https://dsh-any-agent.xmtlz.dev/#video`
Zero-token replay: `npm run demo -- --replay`

6/ Install (needs Node ≥ 22.15 + DSH with model route):
```
npm install -g dsh-any-agent
dsh-any-agent-setup        # preview
dsh-any-agent-setup --yes  # write
```
One-click: Cursor `https://dsh-any-agent.xmtlz.dev/go/cursor?from=x` · VS Code `https://dsh-any-agent.xmtlz.dev/go/vscode?from=x`
10 clients supported. Feedback very welcome: `https://github.com/xmtlzzz/dsh-any-agent/discussions`

---

## 2. Show HN

**Title**: Show HN: dsh-any-agent – drive DeepSeek Harness as a background coding agent from any MCP client

**URL**: `https://dsh-any-agent.xmtlz.dev/?utm_source=hn&utm_medium=social&utm_campaign=dist`

**First comment**:

> Author here. I use Claude Code / Codex as my main client, but for long running jobs (repo migrations, writing tests, trying several branches in parallel) I wanted DeepSeek Harness to do the work with my own DeepSeek route. DSH is GUI-first and its sdk profile only exposes 3 requests — no resume, cancel or approvals — so I wrote this MCP server on top of its ACP session.
>
> What it does: non-blocking dispatch with sentinel-file completion, resume across client restarts/crashes, mid-turn interject/queue/interrupt, an approval inbox, per-conversation git worktree isolation, and a local read-only watch/dashboard for the call chain and token usage. 15 tools total — it only owns dispatch semantics, no file/shell tools (those stay in DSH).
>
> Requires Node ≥ 22.15 and DSH installed with a working model route. Windows ACL sandbox and DSH GUI write-lock caveats are documented. The project is 2 months old (0.8.x) and DSH itself moves fast, so compatibility is a rolling target.
>
> Try it: `npm install -g dsh-any-agent && dsh-any-agent-setup` (previews first), or the 54s video on the site. Happy to answer anything about the ACP/sentinel/lock design.

---

## 3. Reddit — r/mcp

**Title**: I built an MCP server that lets any client orchestrate DeepSeek Harness as a long-running background agent

**Body**:

> Disclosure: I'm the author.
>
> `dsh-any-agent` wraps DeepSeek Harness (DSH) over ACP and exposes 15 dispatch tools: start a conversation, send a task (returns immediately with `run_id` + sentinel file), read incremental output, interject/queue/interrupt, approve or deny escalations, review the result, manage the write lock, and run a health check. File/shell tools stay inside DSH.
>
> It's a local stdio MCP server, zero runtime dependencies, bilingual (en/zh), works with Claude Code, Claude Desktop, Codex, Cursor, Windsurf, Zed, Gemini CLI, Antigravity, opencode and VS Code. Setup previews changes and backs up every config before writing, with `restore`.
>
> Requirements: Node ≥ 22.15 and DSH installed with credentials/model route. It does not ship models or credentials.
>
> Demo (54s): https://dsh-any-agent.xmtlz.dev/#video
> Install: `npm install -g dsh-any-agent && dsh-any-agent-setup`
> Repo: https://github.com/xmtlzzz/dsh-any-agent
>
> I'd love feedback on the tool surface (is 15 tools too many?) and on the approval bridge design.

---

## 4. Reddit — r/ClaudeAI and r/ClaudeCode

**Title**: Let Claude Code hand long tasks to DeepSeek Harness in the background (MCP, resume-aware, approval bridge)

**Body**:

> Author here. If you keep Claude Code as your main client but want long-running or cheap parallel jobs on another agent, this MCP server lets you dispatch from Claude Code (or Codex/Cursor/...) to DeepSeek Harness:
>
> - `dsh_send(wait=false)` → `run_id` + a sentinel file; no polling
> - resume after restarting the client (`setup --yes` defaults to resident process mode)
> - `dsh_interject` / `dsh_queue` / `dsh_interrupt` and `dsh_inbox` for approvals
> - `dsh_review` for caller-side verdicts (pass/partial/fail), advisory only
> - `dsh-any-agent watch` / `dashboard` to watch the call chain and token usage without touching the write lock
> - worktree isolation per conversation via `dsh_start(isolation="worktree")`
>
> Setup: `npm install -g dsh-any-agent && dsh-any-agent-setup` (preview) then `--yes`. It writes only its own entry, with per-file backups and a `restore` command. Claude Code fallback: `claude mcp add dsh-any-agent -- npx -y dsh-any-agent@latest`.
>
> Requires DSH installed and configured. 54s demo: https://dsh-any-agent.xmtlz.dev/#video · Repo: https://github.com/xmtlzzz/dsh-any-agent
>
> Feedback welcome — especially if you've hit the DSH GUI write lock.

---

## 5. Reddit — r/cursor

**Title**: One-click add dsh-any-agent to Cursor: dispatch long tasks to DeepSeek Harness in the background

**Body**:

> Author of an open-source MCP server. If you use Cursor as your main client and want to offload long tasks to DeepSeek Harness (DSH), this adds it in one click via `npx` (DSH itself must already be installed):
>
> → https://dsh-any-agent.xmtlz.dev/go/cursor?from=reddit-cursor
>
> What it gives Cursor: non-blocking dispatch with sentinel-file completion, resume across restarts, mid-turn steering, an approval bridge, and a local read-only dashboard for the call chain/token usage. 15 dispatch tools; zero runtime deps.
>
> Requirements and caveats are in the README. 54s video: https://dsh-any-agent.xmtlz.dev/#video
>
> Happy to hear what breaks in Cursor specifically.

---

## 6. dev.to / Hashnode post outline

**Title**: Turning DeepSeek Harness into a background coding agent for any MCP client

1. The gap: main client is great at interactive work, weak at multi-hour background jobs; DSH is great at long agentic runs, but GUI-first.
2. Why ACP instead of wrapping the CLI (session identity on disk, resume, approvals, cancellation).
3. The 15-tool dispatch surface (start/send/list/read/get/review/interject/interrupt/queue/takeover/release/inbox/status/approval_decide/doctor).
4. Completion as a file: `run_id` + atomic sentinel, and the `wait` CLI.
5. Write locks, worktree isolation, and the GUI caveat.
6. Permissions: `read-only` fail-closed, `workspace-write` default, approval inbox.
7. Engineering notes: zero runtime deps, text-level config writes (why `JSON.parse` is not enough for `~/.claude.json`), backups/restore, cross-platform CI.
8. Limits + how to try it (link with `?utm_source=devto&utm_medium=article&utm_campaign=dist`).
