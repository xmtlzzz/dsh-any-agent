## Core Workflow: Dispatch → Sentinel Notify → Review

`dsh_send` is asynchronous by default (`wait=false`): it returns a `run_id` and sentinel path right away, executes the turn in the background, and atomically writes the completion sentinel when finished:

```text
1. dsh_start(cwd)                             # create a persistent, resumable session
2. dsh_send(conversation_id, prompt)          # wait=false by default → run_id + sentinel_file
3. dsh_status / dsh_read(cursor)              # optional: inspect state or tail output incrementally
4. dsh_interject / dsh_queue / dsh_interrupt  # steer mid-turn, queue follow-ups, or cancel
5. dsh_get(conversation_id, run_id)           # collect final answer, step map, and review ticket
6. dsh_review(conversation_id, run_id, verdict="pass", notes="...") # record verified verdict
```

- **Returned ≠ verified**: Every run includes a `review` ticket. Verify key claims with your own tools before recording `pass`, `partial`, or `fail` via `dsh_review` (advisory by default; never silently feeds failures back to DSH).
- **Reconnect & waiting**: `dsh_get` accepts optional `wait_ms` (`0–120000`) to wake early on completion or pending approvals. With resident daemon mode (`DSH_MCP_DAEMON=1`), turns keep running even if the client disconnects; retrieve results later via `run_id` or `client_run_id`.
- **Sentinel waits**: Use the exact wait snippet from the receipt (`sentinel_file_posix` on Bash/MSYS — never hand-convert Windows paths). Under `DSH_MCP_APPROVAL=ask`, handle `CHECK_INBOX` via `dsh_inbox` and `dsh_approval_decide`.

## Parallel Sessions & Worktree Isolation

- **Supervise multiple runs**: Use `dsh_list(only_running=true)` and `dsh_read(conversation_id, cursor)` to read incremental updates without re-injecting full history.
- **Edit the same repo safely**: Pass `dsh_start(cwd, isolation="worktree")` to give DSH an isolated Git worktree and `dsh/<timestamp>-<rand>` branch. Changes stay on that branch for you to review and merge; the server never auto-merges.

## Out-of-Band Live View (`watch` / `dashboard`)

Inspect live tool chains, approvals, and token usage across every MCP client without touching the conversation write lock:

```bash
dsh-any-agent watch --running           # live terminal call chain with #step & error previews
dsh-any-agent dashboard --open          # local read-only web UI (127.0.0.1 + one-time token)
dsh-any-agent dashboard --detach        # background mode (manage via status / stop)
dsh-any-agent dashboard --export <conv> # export token-free offline HTML snapshot
```

- Includes numbered **single-task timelines** (`#step=N` links, inline error summaries, stuck diagnostics), **Locate in DSH** clues, and live token/cache metrics.
- Controlled by `DSH_MCP_LIVE=detail|meta|off`. **Reasoning text is omitted from live events at every level.**

## Reasoning Visibility

Defaults to `reasoning=hide` (returns character count and duration stats only to protect caller context). Pass `marker`, `summary`, or `full` per call when needed, or `dsh_read(include_reasoning=true)` for the active turn only. Stored sentinels omit reasoning by default; see [Permissions & Privacy](/docs/en/security/).

Reasoning effort defaults to `medium` and can be chosen dynamically in `dsh_start` as `low`/`medium`/`high`/`xhigh`/`max` by task complexity; `dsh_status`/`dsh_list` also expose `phase` and a counts-only reasoning heartbeat (`thinking_chars`/`last_thinking_ago_s`, never reasoning text). Turn results and review tickets flag 401/402 route switches, Windows sandbox ACL fixes, and UTF-8 BOM changes when applicable.

<div class="docs-github-more">
  <strong>Need complete Bash/PowerShell sentinel snippets, atomic publish guarantees, and recovery details?</strong>
  <a href="https://github.com/xmtlzzz/dsh-any-agent/blob/main/docs/en/usage.md" target="_blank" rel="noopener noreferrer">Read the full Tools &amp; Usage guide on GitHub ↗</a>
</div>
