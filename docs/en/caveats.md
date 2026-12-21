# Usage Notes

> Back to [README](../../README.md) · [中文](../zh/caveats.md)

Practical gotchas and trade-offs you *will* hit when letting Claude / Codex drive DSH through this MCP server. Each item is **symptom → cause → fix**.

---

## 1. Setup

**1.1 The profile must exist first.** Otherwise every turn fails with `no adapter registered for provider "xxx"`. This server ships no provider config; it drives `~/.dsh/profiles/dsh-mcp/`. Create it with `dsh --profile dsh-mcp --from-default-profile acp` and fill in your own provider per [`profile-example/cordis.patch.yml`](../../profile-example/cordis.patch.yml). On 0.5.0+ the server bootstraps this profile on first start, so the manual command is normally only needed when `DSH_MCP_BOOTSTRAP=0` or the profile is broken.

**1.2 ★ The most common trap: ACP's model does NOT come from `agent-default-model`.** You configure your provider there, yet turns fail with `no API key for provider route "deepseek-official"`. ACP reads the `dsh-acp` plugin's own `config.provider` / `config.model`, which the `acp` bundle hard-codes. You must override the `acp` row:

```yaml
- id: acp
  name: "@deepseek-ai/dsh-acp"
  config:
    provider: <yours>
    model: <yours>
```

**1.3 ACP's reasoning effort defaults to empty** (= "Provider default"), not to maximum; this server explicitly sets `medium` by default. It applies the selected level on every `session/new` and after every `session/resume` (override with `DSH_MCP_REASONING_EFFORT`; empty or invalid values fall back to `medium`, and `reasoning_effort: "default"` restores the Provider default). Choose dynamically by task complexity in `dsh_start` (`low|medium|high|xhigh|max`): small edits and targeted fixes use `low`, routine work and docs sync use `medium`, cross-module/system-level/security-boundary work uses `high`, and only hard debugging needs `xhigh`/`max`. Don't default to maximum unless the task justifies it.

**1.4 Never register dsh-any-agent into DSH's own MCP list.** DSH is an MCP client, this server is an MCP server; pointing one at the other recurses forever.

**1.5 `DSH CLI entry not found`.** Auto-detection finds the DeepSeek Harness desktop app (Windows uninstall registry plus default install paths on every platform; the CLI inside `app.asar` runs on the app's bundled runtime), npm global installs and the npx cache. Check `dsh_candidates` in `dsh_doctor`; for portable or custom locations set `DSH_BIN` explicitly (it may point inside `app.asar`).

## 2. Cost and budget

**2.1 `dsh_send` does NOT block by default — stop passing `wait=false` manually.** It is already the default: you get a `run_id` + `sentinel_file` immediately, the turn runs in the background, and the sentinel file wakes you when it finishes. Only pass `wait=true` when you genuinely want to block; it occupies the caller's own turn, and on reaching `timeout_ms` (**default `0` = wait forever**) it **does not cancel the turn and does not lose the result** — it merely downgrades to background and hands you a receipt. A timeout is therefore no longer a disaster, and you should never invent one yourself. Collect with `dsh_get(conversation_id, run_id)` or, better, by reading the sentinel file (immune to the in-memory window).

**2.2 Conversations are long-lived and history accumulates.** Cost grows with turn count. **One conversation per task**; release and start fresh for unrelated work. Watch `context_pressure` from `dsh_get`.

**2.3 Compaction makes the model forget old detail.** DSH summarizes old context under pressure; the model loses fine detail (the on-disk log keeps everything — only the model's view shrinks). Restate critical constraints each turn.

**2.4 `reasoning=full` is expensive** — reasoning is often several times longer than the answer. Keep the default `hide` (stats only); use `marker`/`summary` when you need a peek, `full` only for debugging.

**2.5 Find a turn after reconnecting.** Use `dsh_get` with the original `run_id` or `client_run_id`. The latest 20 records are kept in memory, and saved results remain queryable during sentinel retention. If you only have the conversation ID, call `dsh_get` with that ID for the current or most recently started turn.

**2.6 Sentinel files consume disk.** They are a *latch*: written once and kept so a late waiter never misses one, so they don't vanish on their own. The service **prunes sentinels older than 7 days at startup** (`DSH_MCP_SENTINEL_TTL_MS`, `0` disables). Keep the file while you need the answer. A separate receipt protects the key during retention. Sentinels **contain no reasoning** — `result.thinking` is stripped and a boolean `thinking_omitted` is always present. They also carry usage and **credential-redacted tool inputs**, so treat them as sensitive files.

**2.7 Watch tokens in the dashboard instead of waiting for the bill (since 0.6.2).** Run `dsh-any-agent dashboard` (or `watch`): each run's input / output / cache read-write tokens update **while the run is going**, and the side column's token panel adds cache-hit rate, context-window use and a per-turn chart. A sudden drop in cache hits, or one turn far above the others, is your cue to look at what it is doing and whether to interject. The numbers come from DSH's own session record (`tokenUsage` / `contextPressure` in the projection cache) — this server reads them rather than estimating. Session totals include runs from before the live view existed; until DSH has written them the panel shows no data.

## 3. Concurrency and lifecycle

**3.1 One turn per conversation at a time.** ACP rejects concurrent prompts: `a prompt is already in flight for this session`. To redirect, use `dsh_interject` (`interject` = stop and redirect, `queue` = speak after the current turn); to stop, `dsh_interrupt`.

**3.2 Idle processes are reaped after 10 minutes by default.** Since 0.4.0 `DSH_MCP_IDLE_TTL_MS` defaults to `600000` (10 minutes), with a `DSH_MCP_MAX_LIVE=4` cap on live processes. To keep a specific conversation attached (and holding the write lock), use `dsh_start(keep_alive=true)`; to never reap at all, set `DSH_MCP_IDLE_TTL_MS=0` (see 3.12 for the cost). `dsh_status` showing `detached` just means no process is attached — **this is not an error**; the conversation lives on disk and the next call resumes it transparently.

**3.3 Opening a conversation in the GUI.** While this MCP server holds the write lock, the GUI opens the session read-only. You can read the turns and answers. To write in the GUI, release the session with `dsh_release`, then open it. Opening an unlocked session gives the GUI the write handle until you restart the DSH desktop app or `dsh web`.

**3.4 Session ids are server-assigned.** Never invent one; take ids from `dsh_start` / `dsh_list`.

**3.5 ★ The write lock: one writer per conversation at a time.** A session suddenly stops responding with a vague error (`Internal error`, or "this session is in use") and re-dispatching doesn't help. Cause: a DSH session directory carries a **cross-process write lock** whose semantics are "**the holder keeps it while it lives**", with **no API to take it from a live holder**. This server keeps a DSH process alive per conversation, so the GUI can read the session while this server holds the lock. The GUI cannot write or take the lock. If the GUI opens an unlocked session, `session/resume` cannot acquire it until the DSH desktop app or `dsh web` restarts. The error is opaque because `SessionAlreadyOwnedError` is not a standard JSON-RPC error — ACP wraps it as a generic `-32603 "Internal error"` and hides the real cause in `error.data` (this server now surfaces and translates it). Fix: read `lock_holder` from `dsh_status` — `stale-mcp` (alive but wedged: its heartbeat expired; a real crash releases the lock automatically) → `dsh_takeover` verifies its process identity and takes over without `force`; `live-mcp` (another live dsh-any-agent instance) → `dsh_release` on that side, or `dsh_takeover(force=true)`; `none` (most likely your GUI holds it) → **never killed by us** — restart the DSH desktop app / `dsh web` to release the lock (switching away or archiving does not release it); use `dsh-any-agent watch` / `dashboard` to observe progress.

**3.6 ★ "Taking the lock" means killing the holder, so we must know who that is.** The lock is a Windows named kernel semaphore (or POSIX `flock`), released by the OS when the holder process dies — killing is the *only* way to take it. So this server registers a conversation **only once it actually holds it** (`<state dir>/locks/<conversation id>.json`, with pid + heartbeat). Holders it cannot identify are **never killed**. Why the GUI is untouchable: GUI conversations run inside the single **`dsh web` process** (not one process per conversation), so killing the lock holder would take down your entire UI *and every GUI conversation in that process, including the one you're reading*. Sessions on disk survive resumption, but in-flight turns are lost. Use `dsh_release` to hand writing over to the GUI. You can already read the conversation there while the MCP holds the lock.

**3.7 ★ Crash vs. wedge — measured, don't guess.** A **crash** (the MCP is killed or restarted): the DSH children it spawned **exit with it** — their stdio is a pipe to the parent, so closing it gives them EOF and they shut down. **The lock is therefore released automatically; no orphan keeps holding it**, so a restart always gets it back. On the next startup, the server publishes a sentinel from its saved record. It preserves an ACP result already on disk and marks unfinished turns as interrupted. A **wedge** (the MCP is alive but stalled; no heartbeat for 90 s) is what `stale-mcp` really means, and `dsh_takeover` verifies its process identity and takes over without `force`. Judge with `dsh_status`'s `lock_holder` — and note that `none` does not mean "the lock is free"; it can also mean "a process we don't manage holds it" (usually the GUI).

**3.8 ★ The async dispatch lifecycle ("dispatch, wait for the task, come back later").** Dispatching asynchronously never leaves a half-held lock: the lock follows the **process** — alive means held, exited means released. Idle reaping is safe: past `DSH_MCP_IDLE_TTL_MS` (10 minutes by default) the process is reaped, the lock is released, and the next dispatch resumes it automatically. Reaping **confirms the process really exited before deleting the registration** (otherwise the lock becomes anonymously held and even `dsh_takeover` refuses). Coming back later has three outcomes: the process is still alive → you continue; it was reaped or you released it → it is rebuilt and resumed automatically; **someone else holds the lock** → you get a "write lock is held" error that names the holder (see 3.5). After the MCP server restarts, query by the original run ID or idempotency key. If the turn was interrupted, inspect the workspace before dispatching again with a new key.

**3.9 ★★ The silent privilege-escalation trap (the most dangerous pitfall here).** Symptom: `dsh_start(permission: 'read-only')` **returns** `"read-only"` while the session actually runs with **full access** — you think you are analysing a sample in a sandbox and you are not. Cause: if the profile sets `defaultPreset`, `dsh-permission-presets` applies it **at session creation** to the sandbox mode and approval policy, **overriding** the mode `dsh-base` derived from `DSH_PERMISSION_MODE`; pinning `danger-full-access` therefore escalates every session. Correct form: **define the presets but do not write `defaultPreset`**. The plugin then falls back to its inferred default (matching a preset by the sandbox + approval pair), and `dsh-base`'s rule — `mode = DSH_PERMISSION_MODE ?? 'workspace-write'`, `policy = (mode === 'danger-full-access') ? 'never' : 'ask'` — lines up with the three tiers exactly, so **each session's real tier is decided by the env passed at spawn time**. `profile-example/cordis.patch.yml` already does it this way. How to verify: **do not trust the tool's return value** (that is exactly what used to lie) — read **the session's own record** (`permissions.preset` / `sandboxMode` in the projection cache). `test/permission.mjs` does precisely that, checking all three tiers and that their recorded values differ. One more caveat: the tier is fixed at **`dsh_start`**; DSH is designed so that **a resumed session keeps its recorded permission**, so changing the `permission` argument later will not alter an existing conversation — create a new one to change tiers.

**3.10 ★★ Opening an unlocked conversation in the web UI (A/B test).** A separate process successfully called `session/resume` twice while the MCP had no child processes. After opening the session in the web UI, the same probe returned `already owned by an active write handle`. The `dsh web` process had acquired the free lock. If the MCP still holds it, the GUI opens read-only (§3.12). To follow progress independently of either writer, use `dsh-any-agent watch` or `dsh-any-agent dashboard` for live tools, approvals and tokens. An agent can use `dsh_read` or wait for the sentinel.

**3.11 ★★ The GUI keeps an acquired write handle.** After the GUI opened an unlocked session, switching to another conversation left the write lock in place. Waiting or archiving also left it in place. To hand writing back to the MCP, restart the DSH desktop app or `dsh web`.

**3.12 ★★ The lossless answer: keep the MCP holding the lock (`keep_alive=true` or `DSH_MCP_IDLE_TTL_MS=0`).** The full causal chain, all measured: with a non-zero TTL (the 10-minute default is one), a task finishes, the conversation sits idle past that TTL, **idle reaping kills the child and frees the write lock**, you happen to open that conversation in the web UI right then, **the GUI takes the lock and never returns it** (navigating away ✗, waiting ✗, **archiving ✗** — verified that the archive really landed), and from then on every MCP resume fails. That is "the caller can never get back in after a task". The fix: start the conversations that must stay held with **`dsh_start(keep_alive=true)`** (exempt from idle-TTL and `MAX_LIVE` reaping), or set **`DSH_MCP_IDLE_TTL_MS=0`** globally (never reap), so the MCP keeps holding the write lock. Then opening it in the GUI **opens it read-only and you can still read it** (measured: the turns and answers are visible), and probing from a separate instance confirms **the holder is still this server's own PID with a fresh heartbeat** — the lock was never taken. **Neither side is harmed**: you keep visibility, while the MCP's turns keep running and later calls reconnect normally. Zero data loss, zero duplication, zero extra disk. The cost, measured: **300–480 MB per live conversation** (two cold starts of a single active conversation added 476 MB and 295 MB; roughly linear, so ten conversations reach 3–5 GB). It will not blow up, but it is real. Three ways to control it: ★ **on by default — `DSH_MCP_MAX_LIVE=4`**: over the cap, the **least recently used** process is reaped (a running turn is never reaped), giving "**bounded memory, locks kept where it matters**" ✓; **after a batch of work — `dsh_release(all=true)`** frees every **idle** conversation, dropping memory ✓ and it is lossless (the logs are on disk, everything resumes on demand ✓); busy turns are skipped by default — pass `force=true` to interrupt them too; or keep `DSH_MCP_IDLE_TTL_MS` at a millisecond value (10 minutes by default; at the cost of the lock being takeable ✗). In one line: reaping saves memory but hands the lock away; not reaping spends memory to buy "never silently locked out". Your data is never at risk either way: a GUI-pinned conversation is intact, and the MCP resumes it normally once `dsh web` restarts — what you lose is only immediate usability, not content.

## 4. Permissions and safety

**4.1 Full access requires local opt-in.** The server and setup default to `workspace-write`. Setting the machine’s default permission to `danger-full-access` authorizes full access. With another default, a full-access session requires `DSH_MCP_ALLOW_FULL_ACCESS=1`. Explicitly enabling `auto-allow` permits sandbox escalations requested by DSH.

**4.2 The public approval policy is `on_approval` (`auto-allow` / `auto-deny` / `ask`).** For per-request decisions, set `DSH_MCP_APPROVAL=ask` in the MCP client configuration and reconnect. Use `dsh_approval_decide` to review requests from a `workspace-write` session.

**4.3 External MCP tools run with their own permissions.** DSH’s sandbox governs its file and shell tools. For read-only work, remove write-capable external servers from the DSH profile or configure those servers with read-only credentials. Use `tools_used` to review calls afterwards.

**4.4 Session logs contain plaintext.** DSH keeps conversations under `~/.dsh/sessions` for resume. This MCP server also saves the redacted answer in the completion sentinel and includes task and tool previews in its default live event stream. Review these files before sharing them. See the paths, retention periods and settings in [Permissions and privacy](security.md).

**4.5 ★ Windows non-elevated UAC `workspace-write` sandbox fails with `SetNamedSecurityInfoW` error 5.** Symptom: on Windows a `workspace-write` conversation fails while tightening workspace ACLs, with `SetNamedSecurityInfoW failed: error 5` / `Access is denied`. Cause: in a non-elevated (Medium integrity) session the UAC split token makes `BUILTIN\Administrators` deny-only; even when `icacls` shows an inherited `BUILTIN\Administrators:(F)`, the process has no effective `WRITE_DAC`, so DSH's `SetNamedSecurityInfoW` call is denied. Preflight/diagnosis: call `dsh_doctor(cwd="<absolute workspace path>")` or run `dsh-any-agent doctor --cwd <dir>` in a terminal. Passing `cwd` adds the `workspace_acl` check: on Windows it resolves junctions to the real path and checks the current account's effective `WRITE_DAC`, returning `warn` with exact fix commands when missing or denied; on non-Windows it only checks that the directory exists. Fix (back up first, reversible): 1) `icacls "<dir>" /save "<dir>.acl.bak"`; 2) `icacls "<dir>" /grant "<DOMAIN\User>:(OI)(CI)F"` to grant the current account full control (including `WRITE_DAC`); 3) roll back with `icacls "<parent>" /restore "<dir>.acl.bak"` (at a volume root, restore against the directory itself). For a bulk repair including the parent directory, run the same `/save` + `/grant` on the parent (a volume root has no parent to repair in bulk). In-turn hint: when a tool or error hits `SetNamedSecurityInfoW` error 5, the result automatically carries `sandbox_acl_hint` (with those commands) and surfaces it in the review checklist, `renderSendResult`, and `dsh_get`.

**4.6 ★ `apply_patch` and similar edits can strip UTF-8 BOMs: review tickets flag them.** BOM-sensitive extensions: `.iss` / `.isl` / `.ps1` / `.psm1` / `.psd1`. When this turn changed such a file and its UTF-8 BOM presence differs from the pre-turn snapshot or HEAD (for example `apply_patch` stripped the BOM), the result carries `bom_changes` (each entry `{ path, before, after }`) and surfaces it in the review checklist, `evidence.bom_changes`, the `renderReviewSection` summary, and `dsh_get` (requires the per-turn Git status snapshot; not checked in non-Git directories or with `DSH_MCP_GIT_STATUS=0`). Fix: verify the affected files' encoding and restore the BOM when needed for installer scripts (`.iss`/`.isl`) or PowerShell scripts (`.ps1`, etc.). Turns without BOM changes do not get the field.

## 5. Interaction limits

| You want | Reality |
|---|---|
| Token-by-token streaming | ❌ Cannot enter model context (MCP limitation). Callers get per-step results; humans follow stderr logs |
| Mid-turn steering | ❌ ACP rejects concurrent prompts. `dsh_interject` is the equivalent: cancel + immediately start a new turn (~100 ms to converge — the `waited_ms` field, four samples gave 91/102/105/119 ms, covering only `session/cancel` through reaching idle) |
| Paste a screenshot | ❌ ACP advertises `promptCapabilities: {image: false}` |
| Rename a conversation | ❌ DSH's title subsystem has no external rename API; titles come from the first message |
| Have the agent ask you questions | ⚠️ `ask_user_question` isn't mounted in the sdk/acp profiles; it won't block waiting for you |

## 6. Workspace visibility

**6.1 "Effective" and "displayed" are different things.** Effectiveness depends on the conversation's `cwd` — always correct, verified. Display depends on `sessionIds` in `~/.dsh/storages/workspace.json`.

**6.2 ★ The running DSH server caches the registry in memory.** MCP-created conversations pile up under "Ungrouped" in the GUI. This server writes the registration file, but a running DSH won't re-read it — **restart DSH**. ⚠️ Before restarting, don't touch workspaces in the GUI, or the server will write its in-memory state back over the file.

**6.3 Temp directories are skipped by default** (`DSH_MCP_REGISTER_WORKSPACE=project`) so test runs don't flood your GUI. Use `all` to include them.

**6.4 Running the tests must not leave anything in `~/.dsh`.** Symptom: the session count under `~/.dsh` keeps growing, and `storages/session_projcache/sessions/` holds many orphan files whose session directories are long gone. Cause: model-backed tests use your real `~/.dsh` (the credentials live there, so it cannot be isolated), and the old cleanup removed the session directory but neither the projection cache nor this project's own `runs/reviews/meta/locks/live`. Now: every model-backed suite removes the sessions it created, with every artifact, in its own `finally`, and `node test/cleanup.mjs` is the global backstop. **Only sessions whose cwd is a test directory are ever deleted** — naming an id does not bypass that. See `docs/en/tests.md`.

## 7. Privacy

**7.1 Silent by default** — not one byte. MCP's stdout is the protocol channel, and stderr lands in Claude/Codex's logs.

**7.2 Reasoning in logs and saved results.** It is not logged, and the state file holds metadata only. Only `dsh_read(include_reasoning=true)` returns live reasoning of the currently running turn, discarded when it ends.

The completion sentinel carries the answer, usage and credential-redacted tool inputs. By default it strips `result.thinking` even with `reasoning=full`. `thinking_omitted` records whether reasoning was removed. `dsh_get(run_id)` can still return it while the result is in memory.

> ⚠️ **DSH's own session log (`~/.dsh/sessions/**/session.v4.jsonl.zstd`) contains the full reasoning text**, even with `reasoning=hide`. That is DSH's storage (what makes resume possible) and is outside this server's control; the MCP completion sentinel and its temporary `.running` checkpoint omit reasoning by default. With `DSH_MCP_SENTINEL_INCLUDE_REASONING=1`, both apply credential redaction to the retained `thinking` before writing.

**7.3 Be careful with `DSH_MCP_LOG_STDERR=1`** — it forwards DSH's raw stderr, which may contain reasoning. Local debugging only.

**7.4 What the live event stream holds (since 0.6.1).** `watch` / `dashboard` read `$DSH_HOME/.dsh-any-agent/live/<conversation_id>/events.jsonl`. With the default `DSH_MCP_LIVE=detail` there is one line per dispatch, tool call (on status change), approval, run end and token update, with **redacted** short previews of commands, paths and prompts — no more than the sentinels already hold. **Reasoning has no place in the event format and is never written at any level.** Set `meta` to keep only tool names, status, timing, approval kinds and token counts, or `off` to write nothing. Event files share the sentinels' 7-day TTL and are deleted by `dsh_release(forget=true)`. The dashboard binds `127.0.0.1` only, its URL carries a one-time token, and it exposes nothing that changes state.

## 8. Troubleshooting

| Error | Meaning | Fix |
|---|---|---|
| `no adapter registered for provider "xxx"` | profile lacks that provider | check `llm-pi-ai` in your profile patch |
| `no API key for provider route "deepseek-official"` | **classic trap**: `id: acp` not overridden | see §1.2 |
| `a prompt is already in flight for this session` | concurrent dispatch | `dsh_interject` / `dsh_interrupt` |
| `Invalid params: unknown session` | prompted an old id without resuming | handled automatically; seeing it means the flow was bypassed |
| `-32601 Method not found: session/setConfigOption` | ACP methods are snake_case | correct name is `session/set_config_option` |
| workspace does not exist / is not a directory | invalid `cwd` | create it, use an absolute path |
| `unknown conversation` | wrong id / different server instance | get ids from `dsh_list` |
| `unknown run_id` | no readable record in memory or on disk | check the ID and sentinel retention period; inspect the workspace if needed |
| `DSH process is not running` | reaped or crashed | just dispatch again; it resumes automatically |
| resume fails | the conversation died before its first successful turn and may never have materialized | read-only history; start a new conversation |
| GUI shows the conversation read-only | the MCP holds the write lock | Read the content there. To write, use `dsh_release` and reopen the session. The GUI then holds the lock until the DSH desktop app or `dsh web` restarts. |
| GUI workspace edits wiped this server's registration | server overwrote the file from memory | re-run `--backfill`, and restart DSH before touching the GUI |
| waiter for the sentinel never returns | wrong path — usually a hand-converted Windows path | use **`sentinel_file_posix`** straight from the tool result; keep a timeout as a backstop |
| sentinel has no `thinking` field | sentinels omit reasoning by default | read `result.thinking_stats` for the numbers; use `dsh_get(run_id)` for the content while it's in memory |
| `SetNamedSecurityInfoW` error 5 / `Access is denied` | Windows non-elevated UAC workspace ACL gives the current account no effective `WRITE_DAC` | Preflight with `dsh_doctor(cwd=...)` per §4.5, then back up, grant, and retry |
| HTTP 401 / 402 auth or billing fast failure | Current route credentials are invalid or the account has insufficient balance | Check `route_hint` in the result/review ticket, switch with `dsh_start(provider=..., model=...)` using a listed route, or edit `cordis.patch.yml` and retry |

## 9. Getting the best results

1. **Give goals, not commands.** DSH is an agent: say "add tests for this module and make them pass", not "run pytest". It picks tools, plans steps, and spawns subagents on its own.
2. **One conversation per task** — mixing unrelated work pollutes history and costs more.
3. **Split long work into dispatch + collect**: `wait=false` → do something else → `dsh_get(run_id)`.
4. **Review output via workspace changes** — `workspace_changed` compares a **full** `git status` snapshot fingerprint taken before and after the turn (status line plus each dirty/untracked path's size and mtime; untracked directories are expanded recursively), so an already-dirty file that changes again, or a change past the 40th entry, is still detected. `diff_stat` lists the current dirty files (it is not a per-turn diff).
5. **Review the result, don't just relay it** — every result carries a `review` ticket. Check at least one claim with your own tools (read the changed file, inspect `git diff`, run the relevant test), then record `pass` / `partial` / `fail` with `dsh_review`. Default `advisory` does not block the next send; `fail`/`partial` need a reason, and a failed review is not fed back to DSH automatically.
6. **Ask for a plan first** if you want to approve before execution (DSH has plan mode).
7. **Three cost knobs**: lower `reasoning_effort`, keep `reasoning=hide`, release and start fresh.
8. **Don't paste large code blocks into the prompt** — tell it which file to read instead; DSH has its own file tools.
