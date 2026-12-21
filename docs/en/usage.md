> Back to [README](../../README.md)

## 📋 Workflow: dispatch, then collect later

MCP tool calls **block**, so `dsh_send` **does not block by default** (`wait=false`): you get a receipt immediately, the turn runs in the background, and the sentinel file wakes you when it finishes. The whole flow:

```text
1. dsh_send(conversation_id, prompt, wait=false)
     → { run_id: "run-abc123", background: true }        # returns without waiting for the turn

2. …keep working on something else (verified: another conversation ran a full turn meanwhile)…

3. dsh_status(conversation_id)
     → state=running | elapsed=3.5s | current_tool=pwsh | out=37 chars

4. dsh_read(conversation_id, cursor)                      # peek mid-flight
     → [me] … | [turn] turn 1 started | [tool] pwsh [in_progress]

5. dsh_get(conversation_id, run_id)                       # collect the result
     → status=done, elapsed=20.3s, full answer,
       review: { status: "pending", checklist: [...], submit: { tool: "dsh_review", ... } }

6. dsh_review(conversation_id, run_id, verdict="pass", notes="checked the diff and ran the tests")
     → review: { status: "pass", reviewed_at: "...", review_file: "..." }
```

**A returned result is not "done" until the caller has reviewed it.** Every result carries a `review` ticket: a checklist derived from the turn (did it change files? did it end normally? which tools ran?) plus the evidence needed to check it. Use your own tools to verify at least one claim — read the changed files, inspect `git diff`, run the relevant test — then submit a verdict with `dsh_review`. The default `advisory` mode does **not** block the next `dsh_send`; it only makes the review request part of the returned payload instead of something the caller has to remember. `fail` / `partial` require `notes` (or `findings`). A failed review is **not** fed back to DSH automatically — dispatch a fix with `dsh_send` when you decide to.

`run_id` is the receipt. Use it or the original `client_run_id` with `dsh_get` during sentinel retention, including after a restart; results carry `run.turn`, `run.step_count`, and `run.tool_steps` (per-tool `#step` numbers matching the dashboard timeline and DSH Trajectory, with failed steps highlighted in the summary). For a running or queued turn, optional `wait_ms` (0–120000 ms) lets `dsh_get` wait and return early when the run settles or a pending approval arrives, reporting `waited_ms` and `wait_reason` (`completed` / `approval_pending` / `timeout` / `aborted`). With only `conversation_id`, `dsh_get` and the `run` field of `dsh_status` show the most recently started turn across MCP instances sharing the same run directory. `dsh_list` and `dsh_status` also report `pending_approval_count`, `tool_elapsed_ms`, an `attention` warning for pending approvals, slow tools (≥60 s), or prolonged inactivity, and for active conversations the `phase` (`thinking` / `tool` / `answer` / `waiting_approval`; `null` when idle) plus a reasoning heartbeat `thinking_chars` / `last_thinking_ago_s` (character counts and seconds since the last reasoning chunk only — **never reasoning text**); `dsh_list(only_running=true)` includes those fields too. Local process and queue statistics describe the instance you queried. Look up an unstarted queued run by its ID.

The server saves receipt metadata before accepting a run. On restart, it marks unstarted queued runs as cancelled and turns that did not return an ACP result as interrupted. If the ACP result was already saved, recovery preserves its original outcome and redacted answer. A recovered result with `git_snapshot_incomplete: true` needs a manual workspace check. Reuse the original key to retrieve the result and use a new key when you intend to execute the task again.

On upgrade, the server creates separate idempotency receipts for retained results. If a result directory is read-only, keep the original result file, restore write access, and restart the server to retry the migration. Other conversations remain available.

If the host cancels a blocking MCP request, the server stops waiting and sending progress. A dispatched turn continues to its sentinel. Use `dsh_interrupt` to stop a running turn.

## 🔔 Workflow: get notified on completion (no polling)

**When approvals are set to `ask`**, use the wait commands in the receipt. They also watch an empty `.approval` file. On `CHECK_INBOX`, check `dsh_inbox`, resolve pending requests with `dsh_approval_decide` and resume waiting. Only `DONE` means the result file is ready. While waiting for a queued run, also check approvals for the active turn. If neither file appears, the command prompts an inbox check after half the approval timeout (150 seconds by default).

Besides `run_id`, `wait=false` returns a **`sentinel_file`** path, **`sentinel_file_posix`** (the Bash/MSYS form — use it directly; hand-converting Windows paths is the easiest way to make your waiter hang until timeout), and a cross-platform **`sentinel_wait_cli`** command. When the turn ends — **whether it succeeds, fails, or is cancelled** — the service **atomically writes** a small file there containing the final `status`, `result` (including per-turn changed files `diff_stat.turn_changed_entries`), and the **review ticket** (`result.review`). So you neither poll nor block: **wait with the cross-platform `dsh-any-agent wait` CLI (event-driven, supports multiple runs with `--mode all|any`, `--approval`, `--json`) or a background task in your host; the moment it lands, you're woken up.**

```bash
# Cross-platform event-driven wait (accepts file paths or <conversation_id>:<run_id> shorthands)
dsh-any-agent wait <sentinel_1> <sentinel_2> --mode all --json
dsh-any-agent wait <conv_id>:<run_id> --approval --json
```

Or wait with a Bash or PowerShell background task:

```bash
# sent="$sentinel_file_posix"   ← copy it straight from the tool result
sent='/c/Users/you/.dsh/.dsh-any-agent/runs/<conversation_id>/<run_id>.json'
dl=$(( $(date +%s) + 7500 ))          # the turn's maximum duration (2h by default) + 5 min; the receipt's command uses the actual limit
until [ -f "$sent" ]; do
  [ "$(date +%s)" -ge "$dl" ] && { echo "TIMEOUT"; exit 1; }
  sleep 2
done
echo "DONE"                            # task exits → host wakes you → read the file to collect
```

On a Windows host where Git Bash is unavailable (or hangs), wait on the native `sentinel_file` with PowerShell. On Windows the background receipt's structured content carries a ready-made, escaped **`sentinel_wait_powershell`** — use it directly:

```powershell
$f='C:\Users\you\.dsh\.dsh-any-agent\runs\<conversation_id>\<run_id>.json'   # write ' as '' inside the path
$dl=(Get-Date).AddSeconds(7500)
while(-not (Test-Path -LiteralPath $f)){ if((Get-Date) -gt $dl){ 'TIMEOUT'; exit 1 }; Start-Sleep -Seconds 2 }
'DONE'
```

Once the file exists: **read it** for `status` and `result` (preferred — immune to the in-memory window and survives restarts), or use `dsh_get(conversation_id, run_id)`. When a turn used many tools, the full result (every tool's complete input included) can exceed the client's per-call tool-result limit; pass `max_chars` (e.g. 8000) to `dsh_get`: the budget now applies to **both** text and structured — the answer is truncated and each tool keeps only its name/status plus `input_chars`. The full version is always in the sentinel file.

Design notes (especially under **concurrent multi-session** use):

- **No cross-talk**: the path is `<state dir>/runs/<conversation_id>/<run_id>.json`, namespaced by conversation. `run_id` sequence numbers are counted per-conversation, so two conversations *can* mint the same `run_id` in the same millisecond — the per-conversation directory keeps them apart. Arm one background task per run; each completes and wakes you independently.
- **Latch semantics**: the file is written once and kept. Even if the run finishes *before* you arm the waiter, `[ -f ]` is immediately true — you never miss it.
- **Atomic publication.** The server writes a complete temporary file (`tmp`), then creates the sentinel with a hard link (`link`). The first writer wins, so concurrent recovery preserves the published result. `dsh_review` updates it atomically with a temporary file and `rename`.
- **Completion is not pushed**: "completion notification" is entirely the sentinel file plus your background waiter; the server sends no MCP notification for it. The only notifications it sends are progress: when a call carries a `progressToken`, a blocking call (`dsh_send(wait=true)`, `dsh_interject`) reports every 5 seconds how long it has waited, the current tool name and how many characters the turn has produced (plus `thinking N chars` when no tool is active and reasoning characters exist) — never commands, paths or text.
- **Review survives the sentinel**: `result.review` is written with the result, so a caller that only reads the file still sees the checklist. `dsh_review` then **atomically rewrites** that review block (`status` → `pass`/`partial`/`fail`, plus `notes`, `reviewed_at`, `review_file`); the latch itself never disappears. Review records live under `<state dir>/reviews/` and are pruned on the same 7-day TTL as sentinels.
- **Reasoning in the sentinel.** By default, the sentinel omits `result.thinking` and records whether it was removed in `thinking_omitted`. It keeps the answer, thinking statistics, usage and credential-redacted tool inputs. `dsh_get(run_id)` can return reasoning while the result is in memory. See [Logging and privacy](security.md).

> On startup, the service prunes sentinels and review records older than seven days by default. Set `DSH_MCP_SENTINEL_TTL_MS` to change the retention period or set it to `0` to disable pruning. Keep the sentinel while you need the answer. A separate `.key` receipt retains the original run ID for the same retention period. If only the receipt remains, retrying returns `replayed: true` and `result_available: false`. On upgrade, the service creates receipts for retained results using their original file timestamps.

## 🧵 Workflow: many conversations at once

```text
1. dsh_list(only_running=true)
     - … | id=448b239b… | 🔵 running (9s, tool=pwsh, 40 chars this turn) | cwd=…
     - … | id=33427096… | 🔵 running (8s, 34 chars this turn)        | cwd=…
2. dsh_read(id,  cursor=0, skip_prompt=true)      # skip your own prompt echo; focus on tools/approvals/output
3. dsh_read(id2, tail=10, skip_prompt=true)       # jump straight to the latest 10 entries and advance the cursor
4. dsh_read(id,  cursor=<prev>, skip_prompt=true) # resume incrementally; entries that grew reappear (match by seq)
```

## 🌿 Workflow: editing the same repository as the caller (worktree isolation)

While DSH works in the background you (the caller) are often still editing the same repository. Both sides touching the same files overwrite each other, and `workspace_changed` and the review evidence pick up the other side's changes. Use `dsh_start(isolation="worktree")`:

- The server creates a worktree for the git repository `cwd` is in (under this server's state directory, not inside the repository) and a branch `dsh/<time>-<random>`, and the conversation works there; a `cwd` in a subdirectory maps to the same subdirectory in the worktree;
- It starts from the main checkout's current **HEAD**: **uncommitted** changes there are not carried over (the start result says so);
- The new worktree has no `node_modules`, virtual environment or build output, so DSH often has to install dependencies first — which is why it is off by default;
- The changes stay on that branch for **you to review and merge**; the server never merges;
- `dsh_release(forget=true)` deletes the worktree directory if it is clean (the branch and its commits stay); with uncommitted changes it is kept and the path is reported;
- For safety the repository's own git hooks and filter drivers (`smudge` / `clean`) **do not run** when the worktree is created, checked or removed (the repository may be untrusted), so hooks such as husky's that install things on checkout do not run either, and files tracked with Git LFS are pointer files in the worktree (DSH can run `git lfs pull` there if it needs them).
## 👀 Side view: what the dispatched work is doing

The calling agent can `dsh_read`, but you, sitting in front of the client, usually only see one `dsh_send`. The server writes each conversation's activity to a live event stream (`<state dir>/live/<conversation_id>/events.jsonl`), so you can watch the call chain **without going through the agent**:

```text
client (who dispatched) → conversation → run (send / queue / interject) → tool calls · approvals
```

```bash
dsh-any-agent watch
```

```bash
dsh-any-agent dashboard
```

- `watch [conversation id prefix]`: live call chain in the terminal with `#step` numbering and failed tool error previews (`--running` shows active conversations only, `--once` prints once and exits, `--runs N` shows the last N runs per conversation).
- `dashboard`: a **read-only** local page; prints a URL with a one-time token (binds `127.0.0.1` only, checks the Host header, has no control that changes state); add `--open` to launch it in your default browser, `--conv <id>` / `--run <id>` / `--step <N>` to jump straight to a target, `--export <conv> [--run <id>] [--step <N>] [--out <file>]` to export an offline HTML snapshot from the CLI, or `--detach` with `dashboard status` / `dashboard stop` to run it in the background.
- **Task timeline and stuck diagnostics**. Choose **Timeline** on a run to see its numbered tools, approvals, interjects, and interrupts in one list; failed tools show a redacted first-line error preview inline. Click a colored segment to jump to its step and open the details (runs over 40 steps compact into 40 severity-colored bins with hotspot chips and a `#step` Enter jump box). Conversations awaiting approval, running one tool for ≥60 s, or interrupted by a dead writer are flagged in the sidebar, the top **Attention** filter, and a run diagnostic banner. **Copy link** copies the run URL with `&view=task` in its fragment and **Copy step link** adds `step=N` alongside the conversation and run IDs, showing a confirmation toast. Live links require the same running local dashboard and carry its access token.
- **Locate in DSH**. Find the workspace and native title in the inspector, or copy the prompt excerpt into DSH Search. In the step drawer, use the turn number and **Copy filter** to narrow the Trajectory. Check the lock hint before opening the GUI. If MCP needs to resume an unlocked session later, use the copied `dsh tui --resume <id>` command and exit the TUI to release its lock.
- **Offline HTML**. Choose **Export** on a run to download a snapshot of that run, or **Export conversation** in the conversation header to export all runs in the conversation (or run `dsh-any-agent dashboard --export <conv>` from the CLI). Open the file in a browser and use `#step=N` to jump to a step. The file contains the recorded previews shown in the dashboard and omits the dashboard access token, process metadata, and unrelated runs.
- **Interface language**: both follow your system language (`DSH_MCP_LANG` / `LANG` / the OS locale); pass `--lang en|zh` to choose. The page also has a switch in its top-right corner, and remembers your choice.
- Both are separate processes: they don't start the server, never touch the write lock and never talk to DSH, and they show conversations dispatched from every client (Claude Code, Codex, Cursor, …) together.
- A run whose writer process has exited without finishing is shown as interrupted.
- **Token usage**: each run's input / output / cache read-write delta, the session total and context-window use, updated while the run is going (numbers come from DSH's own session record). The dashboard's side column has a "Token usage" panel and a per-turn chart.
- Tune with `DSH_MCP_LIVE`: `detail` (default; redacted command/path/prompt previews), `meta` (tool names, status, timing, approval kinds only), `off`. **Reasoning is never written at any level.** Event files share the sentinels' 7-day TTL; `dsh_release(forget=true)` deletes them too.

## 🤫 Reasoning: hidden by default

DSH separates reasoning from answer text at the model layer, and ACP exposes them as **two independent streams**. This server hides reasoning by default and returns only **statistics** (characters, duration, chunk count) — so the caller knows thinking happened without paying for it in context.

Reasoning effort defaults to `medium` (override with `DSH_MCP_REASONING_EFFORT`; empty or invalid values fall back to `medium`). Choose `reasoning_effort` dynamically in `dsh_start` by task complexity: `low` = 1–2 file small edits, targeted compile/lint fixes, copy/comment changes, read-only smoke checks; `medium` (default) = routine feature work, CLI/tests, docs sync, clear refactors; `high` = cross-module architecture changes, system-level/Win32/FFI/unsafe/COM/GDI, security-boundary parsing/sandbox, complex state machines; `xhigh` / `max` = rare hard debugging (concurrency races, memory/handle leaks, cryptography/protocol boundaries); pass `default` to restore the Provider default.

- `reasoning=hide` (default) — content dropped, stats returned
- `reasoning=marker` / `summary` / `full` — progressively more content (mind your context budget)
- `dsh_read(include_reasoning=true)` — live reasoning of the *currently running* turn only; it is never buffered and is discarded when the turn ends

> This server omits reasoning from its own logs, state and live streams. Completion sentinels and `.running` checkpoints omit it by default. With `DSH_MCP_SENTINEL_INCLUDE_REASONING=1`, both redact credentials from retained `thinking` before writing. DSH always stores full reasoning for resume in `~/.dsh/sessions/**/session.v4.jsonl.zstd`, even with `reasoning=hide`.

## 🧭 Automatic hints in turn results

- **401/402 route switch**: when a zero-step fast failure (or startup failure) hits HTTP 401/402 auth/billing errors, the result and review ticket carry `route_hint`: names of other available routes in the current profile only (never keys or URLs). Switch with `dsh_start(provider="<route>", model="<model>")`, or edit `cordis.patch.yml` and retry.
- **Windows sandbox ACL fix**: when a tool or error hits `SetNamedSecurityInfoW` error 5, the result carries `sandbox_acl_hint` with reversible commands to back up first, then `icacls /grant "<account>:(OI)(CI)F"` and `/restore` on the parent directory.
- **UTF-8 BOM review**: when this turn changed `.iss` / `.isl` / `.ps1` / `.psm1` / `.psd1` files and their UTF-8 BOM presence differs from before the turn/HEAD (for example `apply_patch` stripped a BOM), the result carries `bom_changes` and the review ticket, evidence and rendering remind you to verify encoding.
- **Preflight**: `dsh_doctor(cwd="<workspace path>")` (terminal `dsh-any-agent doctor --cwd <dir>`) preflights the workspace ACL `WRITE_DAC` on Windows to catch that error 5 early.
