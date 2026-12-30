# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

**English** · [中文](CHANGELOG.zh.md)

## [Unreleased]

- Extended the stable verified `DSH_COMPAT` range to `0.1.7 ~ 0.4.0` (`verifiedBelow: '0.4.1-0'`), recorded the DSH `0.4.0-rc.2` full-suite run in `fullSuiteRuns` (45 offline suites + 15 real-provider model suites / 429 checks + team-mode smoke + isolated-sandbox `workspace.json` v2→v3 round trip, covering Node 24.22.3 and 26.15.1), and completed the desktop DSH `0.4.1-alpha.1` preview full-suite run (still kept as an `unverified` warning).
- Fixed `discoverDsh()` and `discoverDshAsync()` in `src/dsh-locate.mjs` negative-caching empty `[]` discovery results for 60 seconds (empty results now clear `discoveryCache` instead of being cached), avoiding persistent "DSH CLI not found" errors for up to 60 seconds after a transient registry export failure or a fresh DSH install, and added offline regression tests.

## [0.8.9] — 2026-12-24

- Added dual-version `workspace.json` v2/v3 compatibility (`src/dsh-contract.mjs` and `src/workspace/store.mjs`), supporting DSH `0.4.0-alpha.1`'s `defaultEnvironmentId` and `tables.environments` (new files still default to v2 for `0.3.x` compatibility, deleting a workspace also cleans up its exclusive environment, `pruneEmptyWorkspaces` stays fail-closed for unresolvable/non-`dir` resources, and `dsh_doctor`'s `dsh_storage` accepts both v2 and v3).
- Fixed `workspace.json` writing `defaultWorkspaceId: null` when creating a new empty document or deleting the default workspace (now omitted, and historical `null` is cleaned on read), satisfying `dsh-workspace`'s Zod validation (`workspaceId.optional()`) in DSH `0.3.0-rc.5` and `0.4.0-alpha.1`.
- Recorded the full-suite compatibility test for DSH `0.3.0-rc.5` (45 offline suites, 2,686 checks + 15 real-provider model suites, 429 checks + team-mode smoke, written to `DSH_COMPAT.fullSuiteRuns`) and completed preview testing for `0.4.0-alpha.1` (keeping the stable `DSH_COMPAT` range at `0.1.7 ~ 0.3.0`); also fixed `test/cycle.mjs` (`MAX_LIVE=2` explicitly sets `DSH_MCP_SHARED_PROCESS=0`), `test/workspace-effect.mjs` (Windows junction compatibility via `realpathSync.native`), and `test/win-acl.mjs` (macOS `/var` symlink `realpathSync` comparison).

## [0.8.8] — 2026-12-21

- Added a bilingual "Recent releases" timeline to the homepage, generated from `website/src/releases.mjs` and capped at the latest four released versions by default, with a link to the full changelog.
- Updated the website and bilingual docs with the actual DSH 0.3.0-rc.3 Node requirement (`^24.22.3 || >=26.13.1` from 0.2.3-alpha.1) and called out the new `dsh-any-agent wait` CLI on the homepage.
- Verified compatibility with local Windows desktop DSH `0.3.0-rc.3`: all 43 offline suites (2,445 checks, including `test/smoke.mjs` 56/56) passed, and `DSH_COMPAT` now records the rc.3 full-suite run under 0.8.7. Real-provider model suites could not complete in this check because the provider account returned HTTP 402 (insufficient funds).
- Changed the default reasoning effort from `max` to `medium` (`DEFAULT_REASONING_EFFORT` fallback when `DSH_MCP_REASONING_EFFORT` is unset or invalid) while preserving the `DSH_MCP_REASONING_EFFORT` override, added dynamic per-task selection guidance (`low`/`medium`/`high`/`xhigh`/`max`) to the bilingual `dsh_start.reasoning_effort` descriptions and server instructions, and surfaced `effort=...` in `dsh_doctor`'s `config` check.
- Added reasoning-phase liveness observability: `dsh_status` and `dsh_list` now expose `phase` (`thinking`/`tool`/`answer`/`waiting_approval`), `thinking_chars`, and `last_thinking_ago_s` without leaking reasoning text, and `progressToken` progress notifications include a text-only `thinking N chars` heartbeat during pure thinking phases.
- Added Windows `workspace-write` sandbox ACL preflight and runtime repair hints: `dsh_doctor` accepts optional `cwd` (CLI `dsh-any-agent doctor --cwd <dir>`) and runs a `workspace_acl` check (SID-based non-elevated UAC determination, filters inherited-only `(IO)` ACEs, resolves Junctions via `realpathSync`, uses absolute `System32` tool paths against hijacking, and prints reversible `icacls /save` → `/grant` → parent `/restore` commands); turns hitting `SetNamedSecurityInfoW` error 5 automatically attach a redacted `sandbox_acl_hint` sentinel shown in review handoff, `renderSendResult`, and `dsh_get`.
- Added fast-fail route hints and review BOM reminders: zero-step fast failures and startup failures matching HTTP 401/402 list available route names from `cordis.patch.yml` (no secrets or URLs, with distinct wording for multiple vs single routes) in `route_hint`; turns that modify `.iss`/`.isl`/`.ps1`/`.psm1`/`.psd1` with UTF-8 BOM changes (including >40 changed files and Git renames) attach `bom_changes` and remind reviewers to re-check.
- Verified compatibility on local Windows desktop DSH `0.3.0-rc.4`: all 45 offline suites (**2,666** checks) passed, including live `test/smoke.mjs` 56/56; the website Astro build (26 pages) and 53 tests passed. `test/contract.snapshot.json` gained only the backward-compatible optional parameter `dsh_doctor.cwd` (`SENTINEL_SCHEMA=1` unchanged).

## [0.8.7] — 2026-12-16

- Added the zero-dependency cross-platform `dsh-any-agent wait <target...> [--mode all|any] [--timeout <sec>] [--approval] [--json]` CLI subcommand for event-driven sentinel waiting (`fs.watch` + low-frequency fallback) across one or many concurrent runs (supporting direct paths and `<conversation_id>:<run_id>` shorthands without booting Hub or touching write locks), and surfaced `sentinel_wait_cli` first in background receipts (prioritizing CLI and PowerShell on Windows before the Git Bash fallback) while keeping the 15-tool MCP surface unchanged.
- Enhanced `dsh_read` and runtime observability: added optional `skip_prompt` (omits `kind=user` echoes without stalling the cursor) and `tail` (jumps to the latest N matching entries and advances the cursor), enriched `OutBuffer` tool lines with redacted input previews, terminal durations (≥100 ms), and first-line failure error previews (frozen across duplicate terminal snapshots), and recorded concise redacted approval lifecycle events (`auto-deny` / `read-only-deny` / `auto-allow` / `pending` / `decided` / `timeout` / `cancelled`) in `OutBuffer`.
- Prioritized caller `title_hint` as `title` in `Conversation.snapshot()` (matching the live viewer) while preserving DSH's auto-generated title in `native_title` and reporting `title_source`, added per-turn Git workspace deltas (`diffWorkspaceSnapshots` → `diff_stat.turn_changed_files` / `turn_changed_entries`, surfaced in `dsh_get`, `renderSendResult`, and review evidence without leaking pre-existing dirty files), reported global `live_remaining` / `live_hosts` / deduplicated `total_rss_mb` on `dsh_release`, and added optional `release: true` to `dsh_review` to free idle sessions atomically after recording a verdict.
- Verified compatibility with local Windows desktop DSH `0.3.0-rc.2` (extending `DSH_COMPAT` to `0.1.7 ~ 0.3.0` with 43 offline suites / 2,445 checks including live `test/smoke.mjs` 56/56), updated `test/contract.snapshot.json` (3 additive optional params only), and synchronized bilingual documentation, website FAQ/inspector entries, and test counts.

## [0.8.6] — 2026-12-07

- Upgraded the live read-only dashboard with numbered per-run timelines (`#1`, `#2`, …), compact overview strips (auto-bucketing runs over 40 steps into 40 severity-colored bins with clickable hotspot chips and a `#step` jump box), single-task focus view (`#conv=...&run=...&step=N&view=task`), token-free offline HTML snapshot exports for single runs and whole conversations (`GET /export` and `dashboard --export <conv>`), inline redacted first-line error previews (`error_preview`) for failed tools, stuck/attention diagnostics (pending approvals, tools running ≥60s, interrupted writers), copy-link confirmation toasts, and a **Locate in DSH** inspector panel (workspace, native DSH title, copyable DSH Search excerpt, `dsh tui --resume` command, Trajectory turn/filter clues, and live write-lock guidance).
- Added CLI quality-of-life upgrades: bilingual offline `dsh-any-agent doctor [--json] [--lang zh|en]` (plus a post-apply hint in `setup`), unified subcommand forwarding for `dsh-any-agent setup | restore | workspaces` while preserving all standalone binaries, `watch --running` with `#step` numbers and failed error previews, `dashboard --conv/--run/--step` deep-linking, `dashboard --detach | status | stop` (reused automatically by `dashboard --open` for the same live directory while keeping foreground mode token-free on disk), and enriched `dsh-any-agent daemon status` (live connected client count via the authenticated control channel, permission tier, profile, RSS, start time, and log path).
- Extended the MCP dispatch tools while keeping the 15-tool surface and `SENTINEL_SCHEMA=1` compatible: `dsh_get` now accepts optional `wait_ms` (`0–120000`) with event-driven settlement and early pending-approval wake-up, persists and aligns `turn`, `step_count`, and `tool_steps` (`#step` indices per tool call) across memory and sentinels (highlighting failed `#step` entries), and `dsh_list` / `dsh_status` surface `pending_approval_count`, `tool_elapsed_ms`, and `attention` warnings for pending approvals, slow tools, or stalled runs.

## [0.8.5] — 2026-12-01

- Deduplicated live dashboard SSE snapshots on unchanged polls while keeping periodic writer-liveness checks and preserving `generated_at` on published frames.
- Upgraded the read-only live dashboard UI with non-destructive refresh (pause/resume with `p`, automatic deferral while selecting text, lightweight relative-time and running-duration ticks, and background-tab pause), inline expandable tool/approval detail drawers with wrapped previews and one-click copy for `conversation_id`, `cwd`, `run_id`, and command previews, plus a persisted light/dark theme toggle.
- Added interactive top-bar status filters, full-text search across prompts, errors, and tool calls, call-chain expand/collapse and failure/approval filtering, right-inspector tool/file cross-filtering and token-bar run jumping, keyboard shortcuts (`/`, `Escape`, `j`/`k`, `p`), `stop_reason` and cross-client badges, dynamic `document.title` alerts, a manual reconnect banner, thin scrollbars, accurate hidden-row counting, and full bilingual punctuation/enum parity.

## [0.8.4] — 2026-11-30

- Bounded ACP and MCP transport buffers and serialized concurrent resumes. Quarantine and marker cleanup preserve ownership evidence. Background interjections return receipts, worktree operations validate their targets, and MCP instructions describe the resulting behavior.
- Workspace cleanup validates paths and stored schemas. YAML settings survive round trips, credential redaction covers more formats, and profile bootstrap scrubs secrets and checks ownership. Windows memory and executable discovery handle localized RSS and sanitize PATH. Blank environment values, ASAR discovery, IDs and stdio framing are handled more strictly.
- Setup preserves JSONC comments and multiline TOML environment values. Setup and restore validate flags before selecting files, restore reports JSON on every exit path, and forced writes retain private permissions.
- The live dashboard polls on demand while idle, limits event streams, hashes inline scripts for CSP, and opens the full dashboard URL on Windows. Website APIs handle HEAD and method errors, send security headers and tolerate cache-write failures. The Docker image includes `procps` for process start-time checks.

## [0.8.3] — 2026-11-27

- Concurrent Windows registry writers retry NTFS sharing errors while inspecting and releasing locks. Startup skips busy staging directories and continues pruning abandoned ones.
- Lock-marker cleanup preserves unreadable heartbeats. Windows run lookups retry busy files and recover the completed result when publication overtakes a receipt read.
- Daemon shutdown tolerates discovery-file cleanup failures. Fallback termination verifies the process start time and uses the same Windows process handle to terminate it.
- Sentinel and review retention continues when a conversation directory disappears or cannot be listed.

## [0.8.2] — 2026-11-27

- Fixed YAML sequence and empty-collection round trips, shared-process eviction, and Git snapshot ordering between queued turns.
- Serialized workspace updates, replaced files atomically, and limited metadata writes to changed or missing sidecars. Daemon shutdown verifies process start time before sending a signal.
- Added storage format diagnostics, daemon identity exclusions, credential redaction patterns, and bilingual documentation checks (including website tool read-only hints and bilingual `reference.md` env-var parity).
- Fixed subcommand help and live viewing when a read is short, a run ID is missing, conversation IDs share a prefix, or `events.jsonl` rotates with unread tail events. Live directory paths containing `=` now work.
- Opt-in reasoning is credential-redacted before checkpoints and sentinels are written. Audit events still append when rotation fails, workspace registration stages its lock under `$DSH_HOME/.dsh-any-agent/`, and startup removes abandoned workspace-lock staging directories.

## [0.8.1] — 2026-11-26

- Added zero-repo-dependency static JSDoc typechecking (`npm run typecheck` via pinned `typescript@5.8.3` + `@types/node@22` over `src/`, `bin/`, and `scripts/`), resolved all 126 `checkJs` diagnostics without `@ts-ignore`, fixed static bugs caught by the checker (including an unreachable `REGISTER_WORKSPACE === 'off'` branch and recursive `src/` scanning in `test/package-check.mjs`), and enforced both `typecheck` and `i18n-en` in GitHub Actions CI.
- Upgraded `dsh-any-agent daemon stop` to shut down resident daemons gracefully over the authenticated local named pipe / Unix socket control channel (`hub.shutdown()` flushes the registry, writes `interrupted` sentinels for active turns, releases child locks, and removes info files cleanly on Windows as well as POSIX), falling back to `SIGTERM` only if unresponsive.
- Added non-blocking async DSH discovery and runtime Node probing (`discoverDshAsync`, `resolveDshAsync`, `probeRuntimeNodeAsync`, `applyRuntimeOverrideAsync`) sharing caches with the synchronous helpers, wired them into `dsh_doctor`, and added background discovery pre-warming on server startup so shared multi-client daemons do not block the event loop on Windows registry export or Electron runtime checks.
- Unified package version lookup on `PKG_VERSION` across `src/mcp.mjs` and `bin/setup.mjs`, updated bilingual MCP server `INSTRUCTIONS` to reflect current GUI write-lock release guidance and full English error localization, and documented `daemon` and `workspace_sync` checks plus full-suite `0.8.1` verification in the compatibility matrix.

## [0.8.0] — 2026-11-26

- `dsh-any-agent-setup --yes` now enables resident process mode (`DSH_MCP_DAEMON=1`) by default so active turns survive client closes and reconnects; pass `--no-daemon` for direct stdio (`0`), and re-running setup without either flag preserves your existing `DSH_MCP_DAEMON` value. Added `dsh-any-agent daemon status|stop`, tightened daemon proxy startup fallback from 15s to 6s, and added `daemon` and `workspace_sync` checks to `dsh_doctor`.
- Clarified external write-lock guidance when DSH GUI holds a conversation lock (switching or archiving in the GUI does not release the lock; restart DSH desktop / `dsh web` to reclaim it, and use `dsh-any-agent watch` or `dashboard --open` for read-only progress). Added a concise live-view hint to `dsh_start`.
- Completed bilingual (`DSH_MCP_LANG=en|zh`) coverage for user-facing errors and CLI commands (`setup` and `restore`), decoupled session config failure checks from localized text via structured `failedKeys`, and added the `i18n-en` regression suite.
- Split the six largest core modules (`clients`, `conversation`, `tools`, `hub`, `workspace`, and `live-view`) into focused sub-modules behind backward-compatible facades, added zero-runtime JSDoc definitions (`src/types.mjs`), and added static import-cycle detection (`[cycle]`) to `npm run lint`.
- Fixed stale version display on the project website by shortening `/api/version` edge cache freshness to 3 minutes with synchronous refresh before stale fallback, setting `Cache-Control: no-store` for browser responses, and preventing client-side version downgrades.

## [0.7.9] — 2026-11-25

- In `ask` mode, pending approvals wake background runs. Queued and replayed receipts include the Bash or PowerShell wait command for text-only clients.
- Re-running setup preserves custom environment variables and a saved `DSH_BIN`. Use `--reset-env` for an explicit reset. Global installs now include `dsh-any-agent-workspaces` with English and Chinese help.
- Resident processes publish their endpoint after startup succeeds and acknowledge authentication before forwarding MCP traffic. The proxy closes its copy of the log handle. Live log rotation retries on the next write after a failure.
- Registry writers recover abandoned locks. `dsh_doctor` checks registry locks, hard-link support and worktree space usage. Review records and updated result files retain owner-only permissions on POSIX.

## [0.7.8] — 2026-11-25

- `dsh_doctor` now distinguishes warnings in its summary and identifies the active installation when `DSH_BIN` overrides discovery. Startup and diagnostic directory checks use exclusive temporary files to preserve existing files.
- Run receipts and crash recovery now live in a dedicated module. A separate tracker owns per-turn live events and token accounting. Existing session data, idempotency keys and completion files carry forward on upgrade.
- Clarified runtime requirements, team-mode versions and what is stored locally in the installation and privacy guides.

## [0.7.7] — 2026-11-19

### Fixed

- Recognize quoted Codex table names during installation, repair and removal. Existing entries such as `["mcp_servers"."dsh-any-agent"]` can be updated safely.
- Continue starting the MCP server if a historical idempotency receipt cannot be created. The original result stays readable and migration retries on the next startup.
- After a handoff between MCP clients, `dsh_get` and `dsh_status` identify the most recently started turn, including a turn running in another instance that shares the same state directory.
- A retained idempotency receipt prevents a second dispatch after the caller deletes a result file and reconnects. Retries return the original run ID with `result_available: false` when only the receipt remains.
- Select the most recently started turn after queue promotion. Shared ACP sessions now report their active team profile and use the matching team prompt behavior.
- Keep commented JSONC client configurations valid on removal. Restore Antigravity backups to the directory where the original configuration lived, including the legacy directory.
- Preserve adjacent Codex tables with brackets in quoted project names during setup and removal.
- Finish restoring selected client backups before rotating the backup history.
- Serialize concurrent conversation registry updates and report write failures. Read UTF-8 BOM files and preserve unreadable registries for recovery.

## [0.7.6] — 2026-11-18

### Added

- Use `dsh-any-agent-setup --repair` to preview refreshed launch paths in existing client entries. Add `--yes` to apply while keeping permission, approval, daemon and other settings.

### Fixed

- Report known runtime incompatibility and missing workspace directories before spawning DSH. An invalid explicit DSH path includes instructions for restoring automatic discovery.
- Reject directories supplied as DSH CLI or runtime paths, and report process launch failures without waiting for an ACP timeout.
- Discover on-disk sessions even when the first registered session refers to a missing workspace.

## [0.7.5] — 2026-11-16

### Fixed

- Use system executable paths for Windows process checks, registry discovery and the dashboard browser launcher. Resolve DSH overrides before changing the child process working directory, and ignore relative PATH entries when looking up host tools.
- Verify the lock holder's OS start time before terminating it during takeover. Older registrations without a verified start time require release from the original host.
- Validate npm update responses and cached versions as complete SemVer strings and keep response text out of diagnostic errors.

## [0.7.4] — 2026-11-16

### Fixed

- Resolve host Git from absolute PATH entries for snapshots and worktree operations, so a same-named executable in the workspace cannot intercept the command on Windows.
- Use DSH's session team mode from 0.2.2-rc.2, keeping standard subagents and enabling the shared task board for new sessions when opted in. Clear stale team settings from managed profiles when team mode is off, even if the original model route source is unavailable.
- Use the resolved DSH version to select the team profile whenever an ACP process starts. Queued and resumed dispatches follow the receiving process after an in-place upgrade.
- Record the test runtime while the test temp directory still exists, so Windows desktop DSH is reported correctly.

## [0.7.3] — 2026-11-13

### Changed

- `dsh_get` can find the most recently started turn on disk when called with
  only a conversation ID after reconnecting.
- Save the ACP outcome before collecting the final Git snapshot. If the service
  exits during collection, recovery preserves the outcome and answer and
  reports that the snapshot is incomplete.
- Check upgrades from the published 0.7.2 package in CI and before release.
- Add an installation check that users can run in their MCP client.

## [0.7.2] — 2026-11-13

### Fixed

- Graceful shutdown waits for turns that have already received an ACP result to
  finish writing their result files, including the final Git snapshot.

### Changed

- CI runs the installed package lifecycle on Linux, Windows, and macOS and
  verifies that reconnecting returns the saved answer and stop reason.
- The manual model workflow also exercises the installed package against a
  real provider and shares the release workflow's runner concurrency group.

## [0.7.1] — 2026-11-12

### Changed

- `workspace-write` denies escalation by default. `DSH_MCP_APPROVAL` caps the
  policy requested by the caller, including when a stored session resumes.
  To review escalation requests individually, set `DSH_MCP_APPROVAL=ask` in
  the MCP server configuration and reconnect.
- Accepted run receipts and idempotency keys survive restarts during sentinel
  retention. Unstarted queued runs receive a cancelled sentinel on recovery.
- The watchdog quarantines an unresponsive ACP process after a bounded grace
  period and records `watchdog_timeout`. In-flight turns sharing that process
  also stop. If a shared process exits unexpectedly, failure sentinels preserve
  the output collected before the exit.
- Support MCP `2026-07-28` discovery and per-request metadata alongside the
  handshake protocol. Validate tool arguments, require explicit `cwd` for
  ambiguous roots, and stop sending progress when a blocking request is cancelled.
- Publish output schemas for start, send and get. Exercise an installed tarball
  in CI and run the same lifecycle with a real provider on the model runner.

- **Fewer documents in the repository root.** The usage notes moved to
  `docs/zh/caveats.md` / `docs/en/caveats.md`, the archived design draft to
  `docs/history/design-v0.2.md` (not shipped), and `CONTRIBUTING.md` /
  `SECURITY.md` to `.github/` (GitHub still shows them; the package no longer
  ships `SECURITY.md`). The new-machine guide `USAGE-MIGRATION.md` / `.en.md`
  duplicated the setup doc and described an offline bundle that no longer
  exists, so it is gone: its remaining points (problems right after setup, a
  full uninstall) are now in `docs/*/install.md`. Links in the READMEs, the
  website, the issue forms and the docs point to the new places.
- **The README covers 0.7.0.** Its feature table mentions interrupted
  sentinels, the watchdog and worktree isolation, and no longer says
  worktrees are left to the agent or need outer tooling; the setup doc is
  listed as covering 10 clients (the count missed Antigravity).
- **A Chinese changelog, `CHANGELOG.zh.md`,** with every release since 0.1.0.
  The release check compares version headings, dates, order and release links.

### Website

- **The star count no longer sticks to an old number.** The header badge
  asked `api.github.com` from each visitor's browser; unauthenticated calls
  get 60 per hour per IP, so behind a shared proxy exit (or with
  `api.github.com` timing out) the page kept the count cached in the browser.
  A small worker (`website/src/worker.mjs`) now answers `/api/stars` from the
  edge: it caches the count for 10 minutes, returns the last good value at
  once and refreshes in the background when that copy has expired, and gives
  up on GitHub after 2 s when nothing is cached. An optional `GITHUB_TOKEN`
  secret raises its quota. Every other path is still served straight from
  the static assets, and the page falls back to GitHub when `/api/stars` is
  missing (static hosting, local preview).
- **Copy follows 0.7.0:** interrupted sentinels, resident-process mode
  (`setup --daemon`), the watchdog, worktree isolation, the rule for
  `danger-full-access`, and `dsh_doctor`'s update check; the "Resume" demo
  shows the interrupted sentinel.
- No horizontal scroll at phone width (the footer links did not wrap), and a
  missing space in the English hero.

## [0.7.0] — 2026-11-11

Running turns hold up better. An optional resident process keeps a turn
going when the client closes or reconnects (checked by quitting the Claude
desktop app mid-turn), a watchdog stops turns that stall or run past a cap,
and a turn cut off by the server exiting still gets a sentinel. Sentinels
gain a format version backed by a contract test, and `dsh_doctor` reports
when a newer release is on npm.

### Added

- **Turn watchdog.** A turn that has run 15 minutes and then makes no progress
  for 10 minutes (no answer, thinking, tool-status or usage update from DSH) is
  cancelled with `session/cancel`, the same path as `dsh_interrupt`: output so
  far is kept, files are not rolled back, and the turn ends normally with its
  sentinel. While any tool of the turn is still running the allowance is 3×
  (a long `npm install` or test run sends no updates); while an approval waits on the caller it is
  not judged at all. A separate 2-hour cap (`DSH_MCP_TURN_MAX_MS`) ignores
  progress, so a turn looping while it keeps producing output still stops. The
  result, the sentinel and the review ticket carry `watchdog: {reason, …}`;
  `dsh_status` shows the time since the last progress. Tune with
  `DSH_MCP_WATCHDOG_AFTER_MS` / `DSH_MCP_STALL_MS` / `DSH_MCP_TURN_MAX_MS`;
  `0` turns each off.
- **Resident process mode: turns survive the client (`DSH_MCP_DAEMON=1`).**
  MCP clients shut a server down by closing stdin and then killing it, and on
  Windows the client's job object kills the whole process tree (measured with
  a Node/libuv client, both on a crash and on a spec shutdown), so closing or
  reconnecting the client used to interrupt a running turn with no sentinel.
  With `DSH_MCP_DAEMON=1` the process the client launches only forwards bytes
  to a detached resident process that owns the hub, the DSH processes and the
  turns; killing the forwarder leaves a running turn to finish and write its
  sentinel. Clients with the same configuration (state directory, version,
  `DSH_*` and locale variables, credential variables whose names end in
  `_KEY` such as `DEEPSEEK_API_KEY` or a profile's `apiKeyEnv`, `*_PROXY`, and
  the `dsh-any-agent team on/off` setting) share one resident process; a
  different configuration gets its own, so a client with another API key (or
  one reconnecting after a key rotation) does not run on the old key. A
  credential kept in a variable with another name is not covered: rename it
  or leave resident mode off. Connections must present a random token from a
  user-only info file. With no clients and no turns it exits after
  `DSH_MCP_DAEMON_IDLE_MS` (10 min). If it cannot start, the forwarder falls
  back to the normal stdio server. Live events (`watch` / `dashboard`) name
  the client of the connection that dispatched each conversation and run, not
  whichever client connected last. Off by default for now;
  `dsh-any-agent-setup --yes --daemon` writes `DSH_MCP_DAEMON=1` into the
  client configs (re-running setup without `--daemon` takes it out again).
  The resident process's stderr log rolls over to `.1` past 10 MB. The resident
  process costs one extra Node process (about 75 MB idle, measured); DSH
  processes are unchanged.
- **Optional worktree isolation: `dsh_start(isolation="worktree")`.** The
  conversation works in a new git worktree and branch `dsh/<time>-<random>`
  (under the state directory, not inside the repository), based on the main
  checkout's HEAD, so the caller can keep editing the original directory. The
  start result says when uncommitted changes in the main checkout were left
  behind. Changes stay on the branch for the caller to merge; `dsh_release
  (forget=true)` deletes a clean worktree and keeps the branch, and keeps a
  dirty one. The git commands that create, check and remove the worktree run
  none of the repository's hooks or filter drivers (`smudge` / `clean`), so
  files tracked with Git LFS are pointer files in the worktree. Off by
  default: a fresh worktree has no installed dependencies.
- **Sentinels carry `schema: 1`, and the public contract is written down.**
  Within one `schema` sentinel fields are only added; a breaking change bumps
  it. The compatibility doc states the same rules for the MCP tool surface.
  A new suite, `test/contract.mjs`, compares the tool surface and the sentinel
  fields with a checked-in snapshot and fails on any difference; `--update`
  rewrites the snapshot, but refuses when sentinels changed incompatibly
  without a `schema` bump.
- **`dsh_doctor` says when a newer release is on npm.** The new `update`
  check reads this package's `latest` from the npm registry only when
  `dsh_doctor` runs (4 s timeout, cached for 24 hours in the state directory)
  and warns when it is newer than the running version. Offline or a timeout
  reads as unknown, not as a problem. `DSH_MCP_UPDATE_CHECK=0` turns the
  request off.
- **`DSH_MCP_SENTINEL_TOOL_INPUTS=0` keeps tool inputs out of sentinels.**
  Each tool then keeps its name, status and `input_chars`, and auto-approval
  summaries drop their `command_preview`; `dsh_get` from memory still has the
  inputs. The security doc gained a table of everything
  this server writes to disk, how long it stays and how to turn it off.
- **`dsh_doctor`'s report is available in English.** It follows `DSH_MCP_LANG`
  / the system language like every other tool result. The takeover report and
  the "DSH not found" error text are still Chinese only.
- **CI builds the `Dockerfile`** and checks that the image answers `--version`
  and an MCP `initialize` over stdio.
- **Optional release gate.** With the repository variable `MODEL_SUITE_RUNNER`
  set to a self-hosted runner that has DSH and credentials, a tag push runs the
  full model-backed suite on the tagged commit before npm publish. Unset, the
  release workflow behaves as before.
- **One-click install for Cursor and VS Code.** The README has install buttons
  for both (they run `npx -y dsh-any-agent@latest`; DSH still has to be
  installed), a Cursor plugin manifest (`.cursor-plugin/plugin.json`) lists
  the server on cursor.directory, and the directory badges (Glama, mcprush)
  have their own README section.

### Changed

- **The sentinel waiter's deadline follows the turn cap.** The ready-made
  Bash and PowerShell wait commands in a background receipt gave up after 35
  minutes, so a turn longer than that woke the caller with `TIMEOUT` while it
  was still running. They now wait the turn's maximum duration plus 5 minutes
  (2 h 5 min by default; 35 minutes when `DSH_MCP_TURN_MAX_MS=0`). The
  watchdog ends a turn at the cap with a sentinel and an exiting server writes
  one too, so a `TIMEOUT` now means the server was killed and never restarted.
- **`conversation.mjs` is split up.** The terminal-result builders, the
  `dsh_read` output buffer, the run records and busy queue, and the approval
  rules moved to `run-result.mjs`, `out-buffer.mjs`, `run-ledger.mjs` and
  `approval-policy.mjs`. No behavior change.

### Fixed

- **`dsh_status` and `dsh_get` without `run_id` show the turn that is
  actually running.** They returned the most recently created run record, so a
  run queued behind the current turn, or queued and then cancelled, took its
  place: `dsh_status` could report `state: running` next to a cancelled run.
  They now return the running turn, or else the last one that started.
- **`tools_used[].name` is filled in with real DSH.** DSH's `tool_call`
  carries the tool name in `title` (`pwsh`, `read`) and no `name`, so every
  entry in results and sentinels had `name: null`, and so did the `tool` of
  live approval events. An identifier-like title now fills `name`, the same
  rule the live tool events already used; a descriptive title such as
  `read src/a.ts` does not, and a `name` sent by DSH still wins.
- **A turn cut off by the server exiting now gets a sentinel.** When the
  server stopped mid-turn (the client closed, reconnected or crashed), nobody
  wrote the turn's sentinel, so a caller's background waiter ran to its
  timeout and `dsh_get` answered "unknown run_id". The server now writes a
  `status: "error"`, `stop_reason: "interrupted"` sentinel for running turns
  as the first step of shutting down. If it was killed outright, each turn
  leaves a `<run_id>.running` marker naming the server's PID and start time,
  and the next server to start writes the sentinel for markers whose owner is
  gone (a reused PID with a different start time counts as gone; an unknown
  start time does not). Files the turn changed are not rolled back.
- **`dsh-any-agent-setup --permission danger-full-access` produces a working
  config.** It writes `DSH_MCP_PERMISSION=danger-full-access`, but the server
  also wanted `DSH_MCP_ALLOW_FULL_ACCESS=1`, so every `dsh_start` was refused.
  A client config whose default tier is `danger-full-access` now counts as
  allowing it on the machine. `DSH_MCP_ALLOW_FULL_ACCESS=1` is still needed
  only when the default is another tier and a caller asks for full access
  per conversation. The README and the permissions doc now state the trust
  model plainly: the server only dispatches, permissions follow DSH and the
  owner's configuration, and anyone who can call the tools can run commands.
- **Reading process memory no longer stalls the server.** `rss_mb` came from a
  synchronous `tasklist` (Windows, about 0.6 s per call) or `ps`, run whenever
  `dsh_status`, `dsh_get`, `dsh_list` or `dsh_start` built a snapshot with a
  cache older than 5 s; ACP messages and approvals of every conversation waited
  for it. The process table is now read asynchronously: snapshots return the
  cached value at once and refresh it in the background, so `rss_mb` can be
  `null` for the first seconds after a process starts. The RSS budget
  (`DSH_MCP_MAX_RSS_MB`) and `dsh_doctor` await a fresh read; the reaper then
  re-checks each conversation it picked, so one that started a turn (or was
  used) during that read is not stopped.
- **`dsh_doctor` no longer says a DSH version was verified by this release line
  when it was not.** The `dsh_version` note now tells apart the versions the
  current line re-ran the full suite on (0.6.x: DSH 0.2.1) from the rest of the
  verified range (0.1.7 – 0.2.2), whose last full run was on 0.5.x. Both stay
  `ok`; only the wording changed, to match the compatibility table.

## [0.6.9] — 2026-11-10

Tool results now come back in English as well, `dsh-any-agent-setup` can
register with Antigravity, and the docs stop describing the pre-0.4.0
idle-reaping defaults.

### Added

- **Tool results are available in English.** What a tool returns now follows the
  same language setting as the tool descriptions (`DSH_MCP_LANG`, else the
  system language): the result text of every tool, background and queue
  receipts, review tickets and their checklists, and the errors for bad
  arguments, unknown conversations and write-lock conflicts. Still Chinese
  only: `dsh_doctor`'s report, the takeover report, and less common errors
  raised deeper in a turn.
- **`dsh-any-agent-setup` registers with Antigravity.** The entry goes into
  `~/.gemini/config/mcp_config.json` (`mcpServers`), which the Antigravity IDE
  and CLI share. Antigravity counts as installed when that file exists or when
  `~/.gemini/antigravity` / `~/.gemini/antigravity-cli` does, since the file is
  only created once the first MCP server is added. Older builds read
  `~/.gemini/antigravity/mcp_config.json`; that file is used instead when it
  exists and the new one does not.

### Changed

- **`dsh-any-agent-setup` lost code no client used.** The path that registered
  through a client's own CLI has been dead since Claude Code moved to in-place
  edits; it and a duplicated read-only check are gone. No behavior changed.

### Fixed

- **Stale idle-reaping defaults in the docs and the `dsh_release` description.**
  Several places still said `DSH_MCP_IDLE_TTL_MS` defaults to `0` (never reap)
  and `DSH_MCP_MAX_LIVE` to `8`; since 0.4.0 they are 10 minutes and `4`. The
  `dsh_release` tool description that callers see now says `MAX_LIVE=4`, and the
  docs point to `dsh_start(keep_alive=true)` or `DSH_MCP_IDLE_TTL_MS=0` for
  conversations that must keep the write lock.

## [0.6.8] — 2026-11-10

Clients now see the tools in English when the system is not set to Chinese,
every tool carries MCP annotations and a title, and `dsh-any-agent-setup
--remove` puts a config back exactly as it was before install.

### Added

- **Every tool now declares all four MCP annotations** (`readOnlyHint`,
  `destructiveHint`, `idempotentHint`, `openWorldHint`). The six query tools —
  `dsh_list`, `dsh_read`, `dsh_get`, `dsh_status`, `dsh_inbox`, `dsh_doctor` —
  are marked read-only, so clients no longer have to treat them like the tools
  that dispatch work or stop processes.

- **Tool descriptions and the server instructions are available in English.**
  Titles, tool descriptions, parameter descriptions and `instructions` now
  follow the system language, the same rule `watch` and `dashboard` already
  use; set `DSH_MCP_LANG=en` or `zh` to choose. On a system that is not set to
  Chinese this changes what the client shows from Chinese to English. The text
  a tool returns at run time is still Chinese.
- **Every tool has a `title`, and `dsh_list`, `dsh_status` and `dsh_inbox`
  declare an `outputSchema`.** Only those three have a fixed result shape; the
  others vary by path, and a wrong schema would make clients reject their
  results, so they declare none.
- **Progress notifications for blocking calls.** When a `tools/call` carries a
  `progressToken`, the server sends `notifications/progress` every 5 seconds
  until the call returns: elapsed time, current tool name and characters
  produced so far. Nothing is sent without a token. Completion is still
  signalled by the sentinel file.
- **`server.json` lists the environment variables a client may want to set**
  (`DSH_BIN`, `DSH_MCP_PERMISSION`, `DSH_MCP_APPROVAL`, `DSH_MCP_LANG`).
- **A `Dockerfile`** that runs the server over stdio. It has not been built in
  CI yet.

### Fixed

- **`dsh-any-agent-setup --remove` puts a config back the way it was before
  setup touched it.** Three cases did not round-trip. An empty container that
  was already yours (for example `"mcpServers": {}`) was deleted along with our
  entry; it now stays. A config file setup had created itself (`--force` on a
  client that was not installed) was left behind as an empty `{}` or a
  zero-byte `config.toml`; it is now deleted, after the usual backup. Removal
  decides by comparing against the `.bak-dsh-*` backups taken before install.
- **Removing our entry from a file that holds nothing else deletes the file.**
  This also applies to a config you wrote by hand that contains only the
  `dsh-any-agent` entry. A backup is kept first, and a file that was already
  empty before setup ran is left alone.
- **A UTF-8 BOM at the start of Codex's `config.toml` is no longer dropped.**
  JSON configs already kept theirs; the TOML path did not.

## [0.6.7] — 2026-11-09

A licensing and documentation release: the package now carries the copyright
notice of the project it started from. No code changed.

### Changed

- **Credit the project dsh-any-agent started from.** dsh-any-agent began as
  [Moer2831/Deepseek-DSH-MCP](https://github.com/Moer2831/Deepseek-DSH-MCP)
  (MIT), where the server was called `dsh-mcp`. Its copyright notice is now kept
  in `LICENSE` next to ours, as the MIT license asks, and both READMEs plus the
  "why is the profile still called `dsh-mcp`" notes say where the code came from.

## [0.6.6] — 2026-11-09

`dsh-any-agent-setup` edits Codex's `config.toml` more carefully: your comments
survive, multi-line strings are never cut, and forms it cannot edit safely are
refused instead of duplicated. The MCP server itself is unchanged.

### Fixed

- **`dsh-any-agent-setup` no longer deletes your comments in Codex's
  `config.toml`.** A comment right after our table — typically the note above
  the next table, or a setting you had commented out — was treated as part of
  our table and removed by `--remove`, and again whenever `--yes` rewrote an
  outdated entry. Trailing comments and blank lines now stay where they are.
- **A line inside a multi-line string is no longer mistaken for a table
  header.** A `"""` / `'''` string containing a line like
  `[mcp_servers.dsh-any-agent]` was cut in half, leaving a file Codex could not
  read.
- **Entries setup cannot edit safely are refused instead of duplicated.** If our
  server was written by hand as a dotted key (`dsh-any-agent.command = …`) or
  inside an inline `mcp_servers = { … }` table, `--remove` left it in place and
  `--yes` appended a second definition, which made the whole config invalid.
  Setup now reports it and leaves the file untouched.

## [0.6.5] — 2026-11-09

Tool descriptions now say which sibling tool to use where the choice is easy to
get wrong, and the release workflow publishes to npm before it creates the
GitHub Release. No runtime behavior changed.

### Changed

- **Tool descriptions name the right sibling where agents could pick the wrong
  one.** The server instructions listed `dsh_interject(mode='queue')` and
  `dsh_send(queue=true)` as interchangeable, but only `dsh_send(queue=true)`
  returns at once: `dsh_interject` blocks until the new turn ends, and its queue
  mode does not enter the `dsh_queue` queue. `dsh_interrupt` / `dsh_interject`
  and `dsh_review` / `dsh_approval_decide` now state the boundary up front;
  `dsh_interrupt` says the cancelled turn keeps its partial output and does not
  roll back file changes; `dsh_status` says it reads in-memory state without
  starting DSH and returns the write-lock holder `lock_holder`.
- **The GitHub Release is created only after npm serves the new version.** The
  release workflow ran both jobs at once, so the Release went public about 2.7
  minutes before npm had the package; anything that rebuilds on a new Release
  (Glama's auto-release runs `npm install -g dsh-any-agent`) could install the
  previous version under the new tag. The npm job now waits until the version is
  visible, and both the Release and the MCP Registry job run after it.

## [0.6.4] — 2026-11-09

A security and reliability release: every finding from an external audit of
0.6.3 was reproduced against the real code path, fixed, and given a regression
test.

### Security

- **The workspace git snapshot no longer runs repository-configured commands.**
  `git status` ran on the host, outside DSH's sandbox, and executed any clean
  filter the repository's `.git/config` defined — even for read-only sessions.
  Filter drivers are now disabled for the snapshot, submodules are not entered,
  and a driver name that cannot be overridden safely makes the snapshot fail
  closed. `DSH_MCP_GIT_STATUS=0` still turns snapshots off entirely.
- **`DSH_MCP_ALLOW_FULL_ACCESS` now also guards resuming.** With the switch off,
  new `danger-full-access` sessions were refused but an existing one could still
  be resumed with full access.
- **Permission check compares the real sandbox, not just the preset name.** A
  profile could define a preset called `read-only` with a `danger-full-access`
  sandbox and pass verification.
- **Cross-drive junctions can no longer pass the disk-root guard** (Windows): a
  junction on `C:` pointing at `D:\` was compared against the wrong drive.
- **`watch` strips terminal control sequences** from session titles, tool names
  and previews, so content such as an OSC 52 sequence cannot rewrite the
  clipboard of the terminal showing it.
- **Legacy `llm-deepseek.baseURL` credentials are no longer copied** into the
  managed profile; `user:pass@` is removed as it already was for `llm-pi-ai`.

### Fixed

- **`setup --remove` for Codex** no longer deletes a `[[array-table]]` that
  follows our table, nor `dsh-any-agent = …` keys that belong to other tables.
- **`setup` no longer overwrites a client config saved after planning**; it
  re-plans against the current file. A JSON config with **duplicate
  `dsh-any-agent` keys** is now reported as failed and left untouched, instead of
  reporting success while the last (stale) entry stays effective.
- **A malformed line from DSH (`null`, a number, an array) no longer crashes the
  whole MCP server.**
- **MCP roots**: two concurrent `dsh_start` calls without `cwd` both wait for the
  client's answer, and a late reply from before a project switch can no longer
  overwrite the new project directory.
- **`forget` is reliable**: it reports failure (and keeps the session) when the
  tombstone cannot be written, cancels queued runs instead of dispatching them
  afterwards, refuses while another live instance holds the session's write
  lock, and no instance dispatches work to a forgotten session.
- **`dsh_interrupt` during a cold start** (process spawn + resume) now really
  stops the run before it is sent, instead of reporting `interrupted=true` and
  dispatching the prompt anyway. `dsh_interject(mode='interject')` gets the same
  fix.
- **`client_run_id` stays valid for a long run**: running and queued runs are
  never evicted from the in-memory history. Two concurrent
  `dsh_interject(mode='queue')` calls both run instead of one failing.
- **`workspace_changed`** is now true when a turn edits and commits files (the
  tree is clean before and after, but HEAD moved).
- **Shared DSH process**: concurrent callers wait for the ACP handshake; a
  rejected `session/close` no longer reports the session as released while the
  process still holds its lock; a slowly stopping old process no longer removes
  the host (and its new process) from the pool.
- **Several instances sharing one registry** keep each other's new entries and
  no longer write turn counts back to stale values.
- Release workflow: the MCP Registry job now waits (up to 10 minutes) until npm
  serves the new version. On the first v0.6.3 run it registered seconds after
  `npm publish`, and the registry's npm lookup still returned 404.

### Changed

- Docs and website: the raw server default is `workspace-write` (it has been
  since 0.5.0); `danger-full-access` requires `DSH_MCP_ALLOW_FULL_ACCESS=1`.
- Tests: `npm test` runs every suite under its own temp root and only cleans up
  inside it; standalone `node test/cleanup.mjs` no longer deletes
  `%TEMP%\dsh-any-agent-*` directories unless given `--purge-temp`. The live
  suites `workspace-effect` and `acceptance` refuse to run (instead of deleting
  them afterwards) when `Desktop/dsh-any-agent-test-A|B` already exist.

## [0.6.3] — 2026-11-08

### Added

- **English interface for `watch` and `dashboard`.** Both follow the system
  language (`DSH_MCP_LANG`, then `LC_ALL` / `LC_MESSAGES` / `LANG`, then the OS
  locale) and take `--lang zh|en`; the dashboard also has a switch in its corner
  and remembers the choice.
- **`dashboard --open`** launches the page in the default browser.
- **MCP Registry listing.** `server.json` and `mcpName` in `package.json`; the
  release workflow publishes to the official MCP Registry after npm, logging in
  with GitHub OIDC and running a pinned, cosign-verified `mcp-publisher`.
  `check:release` keeps `server.json` in step with `package.json`.
- **Community files**: `CONTRIBUTING.md`, issue forms (bug report asks for
  `dsh_doctor` output), a pull request checklist, and Dependabot for GitHub
  Actions and `video/`.
- README: CI badge and dashboard screenshots; the website gets the promo video.
- `docs/en/live-view-design.md` (the design was Chinese-only).
- **`dsh_doctor` checks the live event stream.** A new `live` check reports the
  level, whether the live directory is writable, how many conversations it holds,
  its size and when the last event was written — so "why is `watch` empty?" has
  an answer. Problems are warnings, not failures: the live view never affects a run.
- **Release automation.** `release.yml` now builds the GitHub Release notes from
  the version's CHANGELOG section (`scripts/release-notes.mjs`, with the install
  command and a compare link) instead of GitHub's one-line generated notes, and
  updates the notes of an existing Release on re-run. A second job publishes to
  npm from CI with **provenance via npm Trusted Publishing** (no `NPM_TOKEN`),
  after checking the tag matches `package.json` and running the release gate; it
  skips versions already on npm. Needs a one-time Trusted Publisher setup on
  npmjs.com — see `docs/en/release.md`.
- **`SECURITY.md`**: how to report a vulnerability privately, supported versions,
  and what is in and out of scope.

### Changed

- Website: the observability card and a new FAQ entry cover `watch` / `dashboard`
  and token usage; the GUI FAQ now points to them as the lock-free way to follow
  progress.
- **Smaller npm package** (935 KB → about 370 KB packed): maintainer scripts,
  images and the archived `DESIGN.md` are no longer shipped; `docs/zh` and
  `docs/en` still are. `package-check` now fails if repo-only paths come back.
- `DESIGN.md` is marked as an archived early draft, with links to the current docs.
- Dashboard "Files" panel lists only files actually read or written, not the
  directories searched by `grep` / `glob`.

### Fixed

- Running some offline suites on their own (`node test/dispatch-tools.mjs`, …)
  wrote live events into the real `~/.dsh/.dsh-any-agent/live`, where they showed
  up in `watch` / `dashboard`. They now use a temporary live directory
  (`test/live-sandbox.mjs`), as `npm test` already did.
- `check:release` treated a version's CHANGELOG section as non-empty whenever any
  later version followed it; it now checks the section itself, that release notes
  can be built from it, and the compare links at the bottom. The `[Unreleased]`
  link and the missing `[0.6.1]` / `[0.6.2]` links were corrected.

## [0.6.2] — 2026-11-08

### Added

- **Token usage in the live view.** A new `usage` event carries the run's token
  delta (uncached input, output, cache read, cache write), the session total and
  the context-window use, read from DSH's own projection cache. It updates during
  a run (throttled to every 2 s, only when the numbers change; verified against
  real DSH, which updates its totals after every model step) and once more with
  the final numbers after the run ends. `watch` shows per-run and session totals;
  the dashboard adds a token stat, per-run tokens on each turn, and a "Token 消耗"
  panel (input / output / cache-hit rate, composition, context window, per-turn
  chart). Counts are metadata only and are written at every level except `off`.

### Changed

- **`watch` redraws in place.** It now runs on the terminal's alternate screen
  (like `top`) and rewrites only the lines that changed, instead of clearing the
  screen every tick — which in Windows Terminal piled every frame into the
  scrollback. Lines are clipped to the terminal width (CJK counted as two
  columns) and the frame to its height; leaving restores the original screen.
- **Dashboard: inspector column and scrollable turns.** Wide screens get a right
  column for the selected conversation: totals, per-tool breakdown, files read /
  written, approvals. A long turn scrolls inside its card (hidden scrollbar, edge
  fades, a "↓ N 条" hint), follows the newest tool while you are at the bottom,
  and keeps your position across live updates when you scroll up. The page no
  longer caps its width, so ultra-wide screens are filled.
- Viewers prefer the caller's `title_hint` over DSH's native title, which is only
  a truncated prefix of the first prompt.

### Fixed

- Dashboard: on narrow screens the token stat's long label widened the header
  and caused horizontal scrolling; stat labels now truncate and the full token
  breakdown is in a tooltip.

## [0.6.1] — 2026-11-08

### Added

- **Live call-chain view of dispatched work.** The server now appends each
  conversation's activity — run start/end (with how it was dispatched: send,
  queue or interject, and which MCP client sent it), tool calls on status change,
  approvals and their decisions — to `<state dir>/live/<conversation_id>/events.jsonl`.
  Two new read-only subcommands show it without going through the calling agent:
  `dsh-any-agent watch` (terminal tree) and `dsh-any-agent dashboard` (local page on
  `127.0.0.1` with a one-time token and Host check, no controls). Both run as
  separate processes, never touch the write lock, and merge conversations from
  every client. `DSH_MCP_LIVE=detail|meta|off` (default `detail`: redacted
  previews, the same exposure as sentinels) and `DSH_MCP_LIVE_DIR`. Reasoning is
  never written; write failures never affect a run; files follow the sentinel
  TTL and are deleted on `forget`. Design: `docs/zh/live-view-design.md`.

## [0.6.0] — 2026-11-07

### Added

- **Zero-config DSH discovery, including the desktop app.** The server now finds
  the DeepSeek Harness desktop app on its own (Windows uninstall registry via
  `reg export`, plus default install paths on every platform), reads the CLI's
  version and `engines` straight out of `resources/app.asar` with plain Node,
  and launches it on the app's bundled Electron runtime in Node mode
  (`ELECTRON_RUN_AS_NODE=1`). Previously only npx caches and npm global installs
  were searched, so with the desktop app on 0.2.2-rc.1 the server silently ran a
  stale 0.2.1-rc.5 from an npx cache. Candidates are ranked runnable-first →
  newest → desktop > npm global > npx. `DSH_BIN` stays as an explicit override
  (it may point inside an `.asar`); new `DSH_RUNTIME` overrides the launcher,
  both with `DSH_BIN` and on its own for auto-discovered npm/npx installs (whose
  `engines.node` is then re-checked against it); the desktop app always keeps its
  bundled runtime.
- `dsh_doctor`: `dsh_bin` shows the source and runtime; new `dsh_runtime`
  (launcher's Node vs DSH's `engines.node` — 0.2.2 needs Node ≥ 24.9),
  `dsh_desktop` (warns when the GUI and this server run different DSH versions
  over the shared `~/.dsh`), and `dsh_candidates`.
- Background receipts on Windows carry `sentinel_read_powershell`, a reader that
  passes `-Encoding UTF8` (Windows PowerShell 5.1 otherwise misreads the BOM-less
  sentinel and `ConvertFrom-Json` fails on CJK text).
- `npm run lint` (`scripts/lint.mjs`, no npm dependencies): `node --check` on every
  `.mjs`, relative import paths that resolve with exact case, named imports that
  are real exports (including `await import()` destructuring and `node:`
  builtins), and unused named imports. Runs first in every CI offline cell and at
  the Node 22.15 floor; `test/lint.mjs` is its regression suite. Its first run
  removed nine unused imports.
- **Test counts in the docs are generated, not hand-edited.** `test/run.mjs`
  writes a machine-readable report (`.state/test-report.json` by default,
  `--report <path>`; per suite: passed/failed/skipped/duration, plus platform,
  Node, DSH and client-fixture context), every suite prints a standard summary
  line, and `npm run docs:counts` rewrites the per-suite counts, totals and the
  CI scope comment from it; `npm run docs:counts:check` fails on any mismatch.
  The CI offline job runs the check on the platform-independent suites, and the
  release checklist includes it. Several hand-maintained numbers were wrong and
  are corrected (e.g. failure-terminal 10, not 11).

### Changed

- **Internal: `src/hub.mjs` and `src/tools.mjs` are split into cohesive modules**
  with no behaviour change. From `hub.mjs`: `conversation.mjs` (the `Conversation`
  class), `git-snapshot.mjs`, `hub-store.mjs` (meta sidecar and forget
  tombstones), `sentinel.mjs`, `workspace-guard.mjs`, `acp-session.mjs`. From
  `tools.mjs`: `tool-defs.mjs`, `tool-render.mjs`, `doctor.mjs`. Both files
  re-export every name they exported before, so existing import paths still work.
- `model-suites` workflow finds DSH through the project's own `resolveDsh()`
  (`scripts/detect-dsh.mjs`) instead of `command -v dsh`, so a self-hosted runner
  with only the desktop app installed works without secrets; `DSH_BIN` stays an
  optional override.
- **`dsh-any-agent-workspaces --purge-test-sessions --ids …` now refuses
  sessions whose cwd is not a test directory**, even when named explicitly, and
  reports them as skipped. The purge also removes every artifact of a test
  session (projection cache, registry entry, sentinels, reviews, locks), not
  just its session directory.
- Compatibility matrix: DSH 0.2.1-rc.5 and 0.2.2-rc.1 are **verified** (full
  suites, 2026-11-06); 0.2.3+ is unverified.
- Server `instructions` cut from ~4.4k to ~1.5k characters with the hard rules
  first. Clients truncate long instructions (Claude Code dropped the old tail,
  including the "don't" rules); `smoke` now enforces a 2400-character cap.
- `node test/run.mjs` runs **every** suite and lists all failures at the end;
  `--bail` restores stop-at-first-failure. One stale assertion used to hide the
  eleven model-backed suites after it.

### Fixed

- **Test runs left residue in the real `~/.dsh`.** Purging a test session removed
  only its session directory; the DSH projection cache
  (`storages/session_projcache/sessions/<id>.json`) was never removed, so about
  400 orphan files piled up, and the project's own `runs/`, `reviews/`, `meta/`,
  `locks/` and registry entries leaked too (eight suites kept their state loose
  under `%TEMP%`, where nothing cleaned it). Every model-backed suite now purges
  exactly the sessions it created (plus DSH-spawned subagent sessions) with every
  artifact in its own `finally`; `test/cleanup.mjs` is only the backstop and also
  sweeps old orphans. The purge refuses any session whose cwd is not a test
  directory, even when named by id, and no longer re-registers every temp session
  on disk into the GUI workspace list as a side effect. New offline suite
  `residue-purge` proves both halves in a sandboxed `DSH_HOME`. With
  `DSH_MCP_KEEP_EVIDENCE=1`, `cleanup.mjs` now skips the whole sweep, so the
  sessions and state directories that `acceptance` / `workspace-effect` keep for
  inspection survive the end-of-run cleanup.
- **`dsh_read` merged different tool calls into one entry.** Consecutive tool
  updates in a turn were concatenated (`read [in_progress]read [completed]pwsh …`)
  under the first call's `tool_call_id`. Each tool call now has its own entry and
  a status update replaces it in place; only streamed text is still merged, so an
  empty turn's start/end markers also stay separate. Because an in-place update
  can give an earlier entry a higher revision, `dsh_read` now pages in revision
  order (entries in a page are still returned in time order) so a small `limit`
  can never skip an unread entry, and `gap` is computed from entries actually
  evicted from the ring buffer instead of assuming revisions grow along it.
- **`answer` ran message segments together.** Text DSH sends before and after a
  tool call is two messages, but the collected answer joined them with no
  separator (`…where possible.1) package.json…`). A blank line now separates a
  segment that follows a tool call (none is added when the previous segment
  already ends with a newline, or before the first text); `dsh_read` entries are
  unchanged.
- **A clean repository is a 0-change snapshot, not `null`.** `null` now only means
  "no snapshot" (not a git repo, git unavailable, disabled). A turn that removed
  the last change used to report `workspace_changed=true` with `diff_stat=null`.
- **A cold `session/resume` that DSH never answers is retried once.** A live
  `test/multi.mjs` run once hit `ACP request timed out: session/resume` (60 s of
  silence from a freshly spawned DSH); a rerun passed and it did not reproduce in
  ~70 controlled resume cycles, 40 of them under concurrent load. The write lock is
  ruled out (DSH takes it with a zero-timeout wait and refuses instantly), so it
  looks like a rare stall inside the DSH process. `resume` is idempotent and the
  failure path already kills the process and waits for it to exit, so `ensureAlive`
  now rebuilds the process and retries exactly once — only for a timeout, never for
  a write-lock refusal or invalid params, and not on a shared host that still carries
  other conversations. `AcpProcess` timeout errors now carry `code=ACP_TIMEOUT` and
  `method`, and the DSH stderr tail at the moment of a timeout goes to the opt-in
  `DSH_MCP_LOG_STDERR` log. New offline suite `resume-retry` (fake ACP server).
- Tests: `timeout` asserts that a negative `timeout_ms` is rejected (the 0.4.0
  behaviour) instead of the old "wait forever" semantics, and no longer passes on
  an error result; `list` asserts caching via `probe_cached` instead of a 500 ms
  wall-clock threshold; `integration`'s queue check uses a code token instead of
  requiring the model to echo a phrase verbatim; `capability` prints the tool
  error text when a call fails instead of an empty `err=`.

## [0.5.2] — 2026-11-05

### Fixed

- **`workspace_changed` no longer misses real edits.** The turn snapshot now
  fingerprints every `git status` entry (status line + per-path size/mtime,
  with untracked directories expanded recursively), not just the first 40
  status lines. A file that was already dirty and changed again, or any change
  past the 40th entry, is detected; `changed_files` and `entries` keep their
  old meaning (`entries` is still display-truncated to 40).
- **`gitStatus` is asynchronous.** Turn start/end snapshots now use `execFile`
  instead of `spawnSync`, so a large repository's `git status` (up to 8 s) no
  longer blocks the shared MCP event loop, ACP messages, approvals or other
  conversations. `busy` is still set before any await; turn finalization keeps
  releasing `busy`, waking interject waiters and scheduling the drain before
  waiting for git, and only writes the sentinel after the result (including
  `workspace_changed` and the review ticket) is complete.
- `--no-optional-locks` is passed as a **global** git option (before the
  subcommand); previously `git status ... --no-optional-locks` exited 129, so
  every real snapshot was `null` and `workspace_changed` stayed false.
- **`dsh_get(max_chars)` now bounds the whole response.** The budget used to
  apply only to the rendered text while `structured.run.result` kept every
  tool's full input, so a 77-tool turn came back as ~75K characters and was
  rejected by Claude Code's per-call limit even with `max_chars=8000`. With
  `max_chars > 0`, structured is compacted too: the answer is truncated and
  `tools_used[]` keeps `id/title/name/status/kind` plus `input_chars`
  (`run.result_compacted: true`). `max_chars=0` (default) is unchanged; the
  full result is always in the sentinel file.
- **`dsh_doctor` flags unverified DSH versions and fragile entry points.** A new
  `dsh_version` check grades the DSH version against the compatibility matrix
  (`verified` 0.1.7 ≤ v < 0.2.0 → ok; `partial`, `unsupported`, `unverified`
  such as 0.2.x, or unreadable → warn). `dsh_bin` warns when DSH resolves from
  an npx cache (`_npx/<hash>/`), which disappears on cache cleanup.

### Added

- **Auto-approved approvals are visible.** Under `on_approval=auto-allow`, every
  turn result now carries `auto_approvals_total`, `auto_escalations_total`
  (requests with `sandbox_permissions`, e.g. `danger-full-access`) and up to 20
  redacted `auto_approvals` summaries (tool, escalation, justification, command
  preview). The review ticket's evidence and checklist call them out, so a
  `workspace-write` session that silently escalated no longer looks like it
  stayed in bounds. Defaults are unchanged; use `on_approval=ask` to gate each.
- **PowerShell sentinel waiter.** On Windows the background receipt includes a
  ready-made, quote-escaped `sentinel_wait_powershell` command (also in the
  text), and the server instructions document it, for hosts where Git Bash is
  missing or hangs.

### Website

- Playground: step backward, stateful connection-line status, sentinel receipt
  pulse, and a "try interject" cross-scenario action on dispatch frames.
- Code snippets now use one-pass syntax highlighting (quoted keys, values,
  comments and arrows) without nested spans; the Cursor config tab and copy
  success icon were added; `/en/` HTML is explicitly revalidated.
- Navigation now surfaces the FAQ; English and Chinese nav order match.

### Documentation

- Fix the profile-creation command in `USAGE-NOTES.md` / `.en.md`: it needs
  `dsh --profile dsh-mcp --from-default-profile acp`, and 0.5.0+ normally
  bootstraps the profile automatically.
- Correct the team-mode profile default in `docs/zh/limits.md` and the
  architecture diagrams: `dsh-mcp` is default; `dsh-team` is used only when
  team mode is on.
- Clarify the website README's Node.js floor (website build ≥ 22; the MCP
  server itself requires ≥ 22.15).

## [0.5.1] — 2026-11-04

### Security

- **Path-safe ids before any state-file join.** `conversation_id` and `run_id`
  are now validated as single path segments before building sentinel, review,
  metadata or tombstone paths. Values containing `/`, `\`, `:`, `..` or other
  separators are rejected instead of being passed to `path.join`; this closes
  a traversal in `dsh_get`'s sentinel read-back and in `dsh_review`'s
  `<state>/reviews/<conv>/<run>.review.json` write.
- **Filesystem-root `cwd` is rejected for writable tiers.** Choosing `/` or
  `C:\` with `workspace-write` made the sandbox root the whole disk; symlinked
  paths are resolved before the home/root guard, so a symlink to the root or
  home cannot bypass it.
- **`title_hint` is capped at 200 characters** (schema + runtime). It is
  persisted in the registry and sidecar on every turn; an unbounded value was
  a stable disk/memory amplifier.
- **`dsh_doctor` checks `reviews/` writability**, alongside `runs/` and
  `locks/`.
- **MCP tool dispatch only accepts own handler properties**, so names such as
  `constructor`, `toString` or `__proto__` are reported as unknown tools
  instead of reaching the prototype chain.

### Features

- **Caller review (`dsh_review`).** Every completed turn now carries a
  `review` ticket in its result, `structuredContent`, `dsh_get` output and
  async sentinel: a checklist derived from the turn (workspace changed? normal
  stop? which tools ran?), the evidence needed to check it, and a `dsh_review`
  entry. The calling agent can record `pass` / `partial` / `fail` with notes
  and findings; the verdict is written atomically to
  `<state dir>/reviews/<conversation_id>/<run_id>.review.json` and written back
  into the in-memory run and the sentinel (so an async caller no longer sees a
  stale `pending`). `fail`/`partial` require a reason; running/unknown runs are
  refused. Default `advisory`: the ticket is loud but **does not block** the
  next `dsh_send`, and a failed review is not fed back to DSH automatically.
  Set `DSH_MCP_REVIEW=off` (or pass `review: "off"`) to disable tickets.
  Review records share the sentinel's 7-day TTL and credential redaction,
  including checklist items interpolated from `result.error` (Codex review
  finding on #2).

## [0.5.0] — 2026-11-03

### Process model

- **The shared ACP process is now the default.** Sessions with the same `(cwd, permission)`
  land on one DSH process: a second session costs ≈300 ms instead of a ≈4 s cold start, and the
  300–480 MB is paid once per group instead of once per conversation.
  `DSH_MCP_SHARED_PROCESS=0` restores one process per conversation (worth it when you need hard
  isolation). Different workspaces or permission tiers still get separate processes —
  `dsh-base` keeps the sandbox root and the approval policy process-wide.
- **`dsh_takeover` no longer kills a shared process blind.** When the PID it is about to kill
  still carries other sessions, it refuses unless `force=true` and reports them as
  `shared_sessions`; with `force` it says how many went down with it.
- **`dsh_doctor` de-duplicates RSS by PID** and reports the shared host count, so "live processes"
  and "RSS total" stop multiplying by the number of sessions riding one process.
- Stale comments corrected: `DSH_MCP_IDLE_TTL_MS=0` is no longer the default (10 minutes since 0.4.0).

### Team mode and defaults

- **Agent Teams is now opt-in.** `DSH_MCP_TEAM` defaults to off. Enable with
  `dsh-any-agent team on` (writes `<DSH_HOME>/.dsh-any-agent/settings.json`),
  disable with `team off`, inspect with `team status`; no client config editing.
  When on, the profile switches to `dsh-team`, the legacy subagent tools are
  disabled, and `dsh_send` adds the "form a team when needed" line.
- **The default session permission is now `workspace-write`** (was
  `danger-full-access`). `permission=danger-full-access` additionally requires
  `DSH_MCP_ALLOW_FULL_ACCESS=1` on the machine, so a bare `dsh_start` can no
  longer hand the caller whole-machine write access.
- `dsh_doctor` has a dedicated `team` check: on / off / requested-but-unavailable.

### Demo

- **`npm run demo`** — a five-minute, end-to-end case: create a conversation, dispatch a task with
  `wait=false`, interject twice while it runs, collect the sentinel, then verify the artifacts on
  disk (including `node --test`) instead of trusting the model's own summary. It runs against an
  isolated registry / sentinel / lock directory, so it never touches your daily
  `~/.dsh/.dsh-any-agent`. `--replay` walks a recorded transcript with no DSH and no tokens;
  `--keep` keeps the workspace. Ships as `demo/` in the npm package.

## [0.4.0] — 2026-11-03

### Memory

- **Idle reaping is on by default.** `DSH_MCP_IDLE_TTL_MS` now defaults to
  10 minutes (was `0` = never). Idle sessions release their DSH process and
  resume automatically on the next call; the write lock is released with it.
  Set `0` to restore the old "hold the lock forever" behavior.
- **`DSH_MCP_MAX_LIVE` defaults to 4** (was 8), keeping the worst case around
  1.2–1.9 GB instead of 2.5–4 GB at the documented 300–480 MB/session.
- **`keep_alive` on `dsh_start`.** A session created with `keep_alive: true`
  is exempt from idle TTL and `MAX_LIVE`; it keeps its DSH process (and write
  lock) until `dsh_release`. Use it for "must stay attached" sessions.
- **Global RSS budget** via `DSH_MCP_MAX_RSS_MB` (default `0` = off). When the
  sum of live child RSS exceeds the budget, the least-recently-used idle
  sessions are reaped until it fits. `keep_alive` sessions are reaped last.
- **`dsh_list` / `dsh_status` report `rss_mb`** (and `keep_alive`), so the cost
  is visible instead of guessed.
- **Optional child heap cap** via `DSH_MCP_CHILD_MAX_OLD_SPACE_MB` (default
  `0` = off). It appends `--max-old-space-size=<n>` to the child's
  `NODE_OPTIONS` without clobbering existing options.
- **Experimental shared ACP process** via `DSH_MCP_SHARED_PROCESS=1`. Sessions
  with the same `(cwd, permission)` share one DSH process; ACP supports
  concurrent sessions over one connection and DSH gives each session its own
  Agent. Measured on DSH 0.1.7: two sessions → one PID, second `session/new`
  took ~300 ms instead of ~4 s. Same `(cwd, permission)` is required because
  `sandbox-policy.workspaceRoot`/`mode` and `approval.policy` are process-wide
  in `dsh-base`. Trade-off: a process crash takes down the whole group; the
  host writes error sentinels for every in-flight run and each session resumes
  on the next call.

### Dispatch surface

- **`dsh_inbox`** — a cross-conversation approval inbox. `dsh_status` remains
  single-conversation; this tool lists every pending approval with
  conversation id/title, approval id, tool, reason, input, options and age.
- **`client_run_id` idempotency** on `dsh_send` / `dsh_interject`: resubmitting
  the same key returns the first run (`replayed=true`) instead of creating a
  second one. The key is written into the sentinel and evicted together with
  the run record.
- **Session queue** via `dsh_send(queue=true)` (explicit opt-in; the default
  busy behavior stays "error") plus **`dsh_queue`** for list/remove/update/
  promote. Sentinels are written only at terminal state; removing a queued
  item writes a `cancelled` sentinel.
- **`dsh_get` text budget**: `max_chars` truncates only the rendered text
  (structured content keeps the full result) and reports
  `answer_truncated` / `next_offset`.
- **`dsh_doctor`** — read-only health check: DSH binary/version, profile
  existence/drift, state file, `runs`/`locks` writability, orphan lock holders,
  session/RSS totals, effective config.
- **Optional metadata audit** via `DSH_MCP_AUDIT_FILE`: JSONL records for
  start/send/queue/interject/interrupt/approve/release/takeover. It records
  IDs, decisions and counts only — never prompts, answers, thinking or tool
  input. Rotates at 10 MB.
- **`resolveDshBin` prefers the newest cached DSH** instead of the first
  directory it finds. This machine had both 0.1.5 and 0.1.7 cached; picking
  0.1.5 silently hid the experimental Agent Teams packages.
- **README positioning section**: the server is a dispatcher, not a capability
  aggregator; DSH owns its tools/skills/teams, and dispatch is on demand.

### Team mode

- **Agent Teams is on by default** (`DSH_MCP_TEAM=1`). The default profile is
  now `dsh-team`, auto-created from the same routing source with
  `@deepseek-ai/dsh-experimental-agent-team` +
  `@deepseek-ai/dsh-experimental-tool-agent-team`; the legacy `subagent` tools
  are disabled, matching the official team profile layer. Requires DSH
  `>= 0.1.7-0` (the packages ship with 0.1.7-rc.1).
- `dsh_send` injects a short "form a team if this needs parallel or multi-role
  work" line before the caller's prompt; simple tasks are not forced into a
  team. `dsh_send(team=false)` disables it for one call; `DSH_MCP_TEAM=0`
  returns to `dsh-mcp` and disables injection.
- `TEAM_ACTIVE` is false when the selected profile does not actually contain
  the team package, so an explicit `DSH_MCP_PROFILE` pointing at a non-team
  profile does not inject a tool the agent cannot use.
- **Switching**: `DSH_MCP_TEAM=0` returns to `dsh-mcp` and disables injection;
  `dsh_send(team=false)` disables it for one call; `DSH_MCP_PROFILE` still
  wins over the default profile. `dsh_start` / `dsh_doctor` report the
  effective team mode and profile.

### Correctness

- **A failed `ensureAlive` now has a terminal state.** It wakes every
  `dsh_interject` waiter, writes an `error` sentinel, and attaches
  `runId`/`status`/`sentinelFile` to the thrown error. Previously an interject
  that arrived during a lock-conflict/cold-start window could wait forever
  (`timeout_ms=0` has no timer).
- **`dsh_approval_decide` reports the effective outcome.** `decideApproval`
  returns `effective: 'selected' | 'cancelled'` (plus `reason: 'no_option'`);
  the tool text no longer claims "decided as allow" when ACP actually received
  `cancelled`.
- **`dsh_get` can read a run back from its sentinel.** On a memory miss it
  reads `RUNS_DIR/<conversation>/<run_id>.json`, returns
  `run.source='sentinel'`, and always includes `sentinel_file` /
  `sentinel_file_posix`.
- **Reap/respawn race fixed.** `stop()` is registered as `recycling` and
  `proc` is cleared only after the child is confirmed gone, so a concurrent
  `dsh_send` waits instead of spawning a new process against an unreleased
  write lock. `lastChildPid` is updated only after a successful resume, so a
  failed resume no longer loses the previous generation's takeover clue.
- **`timeout_ms` is validated.** Non-finite or negative values now raise
  instead of silently becoming `NaN`/immediate background receipts.

### Tests

- New `failure-terminal.mjs` (interject wake + error sentinel + approval
  effective + sentinel read-back).
- New `shared-host.mjs` (session routing, exit fan-out, refcount teardown,
  RSS helper).
- New `shared-process.mjs` (real-DSH shared process; skips without DSH).
- New `dispatch-tools.mjs` (`dsh_inbox`, `client_run_id` idempotency, session
  queue operations, `dsh_get` text budget).
- `guards.mjs` and `smoke.mjs` updated for the new defaults and the
  `keepAlive` metadata field.

## [0.3.9] — 2026-11-02

### Security / robustness

- **UTF-8 stream framing is lossless.** MCP and ACP now use a shared
  `LineDecoder` backed by `StringDecoder`, so a multi-byte Chinese/emoji
  character split across stream chunks is no longer silently replaced by
  U+FFFD. Covers both input prompts and DSH output.
- **Concurrent adoption of the same disk session is deduplicated.** `Hub.get`
  now shares one in-flight `findSessionHeader`/adoption promise per id and
  rechecks the registry, preventing two Conversation objects (and the
  unreachable child/write-lock leak that followed).
- **`read-only` runtime verification fails closed.** It waits up to ~10s
  (covering DSH's projection-cache flush window); if no recorded permission is
  available, the call is refused instead of relying on an approval layer that
  a danger sandbox may never invoke.
- **`spawned_at` is reset when the child PID changes.** PID-reuse protection no
  longer rejects takeover of a legitimate restarted child.
- **`forget` tombstones survive unreadable session headers.** Header read is
  three-state (found / missing / error); only a genuinely missing session file
  prunes a tombstone.
- **`DSH_MCP_SENTINEL_INCLUDE_REASONING=1` no longer disables redaction.**
  Thinking is kept, but answer/error/title/tool inputs are still sanitized.
- **`close`/`releaseAll`/`shutdown` keep lock registrations until the child is
  confirmed dead.** If stop times out, the registration is retained so
  takeover can still attribute the orphan; `forget` is refused while the child
  is alive.
- setup preserves the target file's mode (e.g. 0600) and rejects an invalid
  `--permission` with exit code 2.
- `restore --latest` excludes its own `pre-restore-*` safety copies, so running
  it twice no longer undoes the first restore.

### Behavior

- `workspace_changed` compares git-status entry snapshots instead of object
  identity; output now says "workspace state changed" rather than claiming a
  per-turn file count.
- `dsh_takeover` prefers a live `known_child_pid` when the marker points at a
  dead child.

### Website

- Mobile navigation keeps the language switch visible; the footer also carries
  a language link.
- `hero.jpg` and `favicon.svg` are content-hashed; all `/assets/*` can stay
  immutable.
- Light-theme muted/faint/accent colors were darkened to meet WCAG AA on the
  surfaces they are used on.

### Docs / tests

- README/Chinese README/USAGE-MIGRATION: workspace-write approval semantics,
  setup's `workspace-write` default, Zed `context_servers`, English npm publish
  step, current route/limit links.
- New `line-decoder` suite (4), expanded sentinel redaction (19), tombstone
  pruning (10), permission adoption (17), state/lock safety (26), sandbox guard
  (21), setup (45), config-safety (407). Offline total 843 / 879 with nine
  client fixtures; website 29.

## [0.3.8] — 2026-11-02

### Changed

- `npm test` now works without a local DSH: smoke still checks handshake and
  the tool table, then skips session-dependent sections instead of failing, so
  all offline suites run. `npm run test:all` is the explicit full-suite entry.
- Added the `model-suites` workflow for a self-hosted runner with DSH and
  provider credentials; hosted runners print an explicit skip.
- Added an English `USAGE-MIGRATION.en.md` and linked it from the English
  README and `/en/` install section.

### Testing

- Removed the remaining always-true `check(..., true)` assertions; cleanup
  checks now assert actual release/forget results or timeout state.
- `prune` runs with an isolated `DSH_HOME` so it cannot touch real tombstones.
- Added 8 static accessibility tests for both locales (28 website tests total
  counting the existing site/release/demo suites).
- `readHeaderAsync` now uses `StringDecoder` for multi-byte UTF-8 boundaries.

### Website

- `robots.txt` now mirrors the complete Cloudflare Managed crawler list, not
  just the four most common bots.

## [0.3.7] — 2026-11-02

### Fixed

- **Session-header lookup no longer blocks the event loop.** `Hub.get()`,
  `Hub.load()` and `pruneStaleTombstones()` now use a streaming
  `readHeaderAsync()` that stops at the first newline, with a 5 s timeout and
  1 MiB header cap. Large session logs can no longer stall MCP requests,
  heartbeat renewal, or approval handling while recovering an unknown
  conversation. The synchronous reader remains only in the explicit
  workspace CLI/test-cleanup path.
- **Website robots policy mirrors Cloudflare Managed content.** The generated
  `robots.txt` now states `Content-Signal: search=yes, ai-train=no` and
  disallows GPTBot/ClaudeBot/Google-Extended/CCBot, so non-Cloudflare hosts
  and the repository agree with the production policy.
- Website tests now cover the English locale, robots policy, hreflang, CSP
  hash, and bilingual pages (20 tests).

## [0.3.6] — 2026-11-02

Post-0.3.5 hardening (remaining completeness-audit items).

### Fixed

- `dsh_status` now reports `lock_holder_reason` and no longer calls `none`
  "your GUI" when the conversation is simply idle/released; the GUI hint is
  only shown after an actual lock conflict.
- `dsh_get` reports `title_source` (`native` / `title_hint` / `null`) and no
  longer labels a `title_hint` fallback as "DSH generated".
- `dsh_read` caps a single output entry at 200k characters (keeps the tail)
  so one runaway tool output cannot grow the in-memory buffer without bound.
- `dsh_list` exposes `probe_ok` / `probe_error` / `probe_cached`; a failed
  on-disk probe is no longer indistinguishable from "no sessions".
- MCP clients that send `notifications/roots/list_changed` now invalidate the
  cached project directory and re-request `roots/list`.
- Client config backups rotate (default 20 per file, `DSH_MCP_BACKUP_KEEP`);
  `dsh-any-agent-restore` writes atomically and preserves the target mode.
- The shared `workspace.json` writer keeps a `<file>.bak-dsh` last-known-good
  copy before replacing it.
- `dsh_takeover` now compares the child's OS start time with the registration
  before sending SIGKILL; a mismatched PID (reuse) is refused.
- Website: full English page at `/en/`, hreflang alternates, bilingual sitemap,
  JSON-LD, Cloudflare Insights domains in CSP, and a pre-paint theme script
  (CSP sha256) so light-system users no longer see a dark flash.

### Known residual items

- Cloudflare Managed robots.txt / Content Signals are dashboard-managed; the
  repository documents the split instead of trying to override them.
- Session-log header decompression is still synchronous; it is bounded by the
  fact that only the header is parsed, but a very large log can still block
  the event loop briefly. A fully async reader needs a broader refactor of
  `Hub.get`/`findSessionHeader`.

## [0.3.5] — 2026-11-02

Completeness-audit follow-up. Data-safety and privilege boundaries first,
then documentation/CI truthfulness.

### Security

- **Unknown permission on an adopted external session now fails closed to
  `read-only`.** It previously fell back to `danger-full-access` when the
  projection cache had no permission record.
- **Runtime permission read-back.** After `session/new` and every
  `session/resume`, the session's own recorded `permissions.preset` is read
  back; a mismatch (for example a profile `defaultPreset`) fails the call
  instead of silently escalating. `dsh_get` exposes `permission_verified`.
- **Workspace-write semantics documented honestly.** Out-of-workspace
  requests are auto-allowed by default; pass `on_approval=ask` to adjudicate.

### Fixed

- **Temp-path prefix bug could delete real sessions.** `isTempPath` now
  compares path segments, so `tmpdir()+'Suffix'` and `/tmpfoo` are no longer
  treated as the OS temp directory. Automatic cleanup only deletes
  test-created sessions (`tmpdir()/dsh-any-agent-*` and the Desktop test
  folders); `tempOnly` remains an explicit manual flag.
- **`setup` no longer invokes `claude mcp get`.** That probe made Claude Code
  rewrite `~/.claude.json` (dropping `projects[*].history` and adding keys).
- **First-start profile bootstrap works in the published package.** The
  undeclared `js-yaml` dependency is replaced by a built-in YAML subset parser
  (`src/yaml-lite.mjs`); generated profiles include the three permission
  presets but never `defaultPreset`. A route without a default provider/model
  fails with an actionable error instead of writing an empty `acp` config.
- **State/sentinel/lock storage moved to `$DSH_HOME/.dsh-any-agent`.** The
  old in-package `.state` location is migrated once (including metadata
  sidecars). Startup now fails loudly if the directories are unwritable, and
  a sentinel write failure is surfaced as `sentinel_error`.
- **Corrupt `workspace.json` is no longer overwritten** with an empty
  document; register/prune report the error and leave the file byte-identical.
  The temp filename is unique per writer.
- **`defaultLaunch` uses `fileURLToPath`**, so install paths containing
  spaces or non-ASCII characters no longer become percent-encoded.
- **`release(all=true)` now skips busy conversations by default** (pass
  `force=true` to interrupt them); the interject timeout description matches
  the busy-path behavior.
- Numeric env guards: negative sentinel TTL no longer deletes every sentinel;
  empty permission/reasoning-effort values fall back to defaults.
- `ACP clientInfo.version` now comes from `package.json`.

### Tests

- New offline suites: `bootstrap-profile`, `workspace-safety`,
  `permission-adopt`, `state-safety` (81 checks total). `package-check` is
  part of `node test/run.mjs`; `acceptance` is part of `--all` (it self-skips
  without IDA); `reasoning-check` now asserts rather than only printing.
- CI runs every offline suite and the website build/tests; stale counts in
  the SCOPE header and READMEs were corrected (815 checks on five client
  fixtures, 851 with nine; CI offline 786/822).

## [0.3.4] — 2026-11-02

Docs-only release. No runtime code changed; this publishes the updated
README (Star History, corrected setup wording) and the website source so the
npm package page matches the repository. The site is deployed separately at
<https://dsh-any-agent.xmtlz.dev/>.

### Changed

- README / README.zh: add the Star History chart and keep the measured
  setup impact-scope note.
- Website: the release version is read at runtime from npm (fallback:
  GitHub release/tag) instead of being baked at build time; the CSP allows
  those endpoints; canonical and Open Graph URLs use the public domain.
- Website wording now states that copying the model route into the ACP
  profile needs a YAML parser (js-yaml), that external MCP servers are
  configured in the DSH profile, and that `setup --yes` writes absolute
  node/entry paths plus env.

## [0.3.3] — 2026-11-02

An adversarial audit of the 0.3.2 MCP surface found one safety boundary that
could be bypassed and several places where the implementation and the docs
disagreed. This release closes them, with regressions for each.

### Security

- **`read-only` is now a hard boundary.** `dsh_start` rejects
  `permission=read-only` combined with `on_approval=auto-allow`/`ask`, and the
  approval layer refuses every permission request from a read-only
  conversation. Previously DSH could ask for a `sandbox_permissions` escalation
  and a permissive policy would let the write through while the session record
  still said `read-only`.

### Fixed

- **`dsh_read` no longer loses streamed text.** The cursor is a revision
  number: text appended to an already-read entry is delivered again, so a
  polling caller sees the rest of the message. `limit` is clamped to 1..500.
- **`dsh_release(forget=true)` is terminal.** It writes a tombstone under
  `$DSH_HOME/.dsh-any-agent-forgotten`; by-id lookups fail with a recovery
  path, lists exclude the session, and stale tombstones are pruned at startup.
- **A failed `dsh_start` no longer leaves a write-lock marker.** It was
  visible as an orphan holder after an invalid provider/model.
- **Real approval context.** The permission request's `toolCallId` is
  correlated with the earlier `tool_call` update, so
  `pending_approval_details` carries the command and reason instead of an
  opaque id.
- **Sentinels redact tool inputs** with the approval credential rules, and
  `thinking_omitted` is always a boolean.
- **Empty prompts fail synchronously** instead of producing an accepted
  receipt for a turn that immediately errors.
- **`dsh_start` rejects an unknown provider/model** instead of silently
  falling back to the profile default model.
- **Pending approvals are cancelled and cleared** when a turn ends or a
  conversation closes.
- **`queue`-mode interject honors `timeout_ms`** (0 = wait forever).
- Tests: `read-cursor`, `sentinel-redaction` and `forget-tombstone`
  regressions; `real-configs` checks entry keys rather than a bare substring;
  test teardown removes only the conversation ids it created; acceptance
  skips explicitly when no IDA MCP is configured.

### Changed

- `dsh_read` cursor semantics: entries reappear when their text grows; match
  by `seq` and replace the text.
- Documentation now states that **DSH's own session log contains reasoning**
  (even with `reasoning=hide`); the "never reaches disk" guarantee covers this
  server's logs, sentinels and registry only.
- README links the official site at <https://dsh-any-agent.xmtlz.dev/> and
  records the measured config impact scope for the nine supported clients.

## [0.3.2] — 2026-10-30

Two fixes and one feature, all from driving this server from Claude Code
rather than from reading the code.

### Added

- **`cwd` is optional and defaults to the project the client has open.** The
  client already knows which folder the user is working in, but nothing asked
  it. `initialize` now records the client's `roots` capability, and
  `dsh_start` without `cwd` sends one `roots/list` request and converts the
  returned `file://` URI to a path. "DSH works where the client is looking"
  becomes the default, which also removes the usual way to land on the home
  directory by building the path by hand. A client that does not advertise
  roots, or does not answer in time, gets an actionable error naming an example
  `cwd` — it never guesses a directory. `projectDir()` is exposed on the
  server object for callers that want the raw value.
- **The home directory is rejected as a working directory, with the reason.**
  DSH's own ACL sandbox requires its temp directory to be *outside* the
  workspace. On Windows `%TEMP%` is `C:/Users/<name>/AppData/Local/Temp`,
  inside the home directory, so `cwd: C:/Users/<name>` made the first shell
  command fail with `Windows ACL: temp root must be outside the workspace` —
  several layers away from the cause and easy to mistake for a broken install.
  The combination is now refused up front, naming both escapes: a narrower
  project directory, or `permission=read-only` / `danger-full-access`.
- `snapshot()` returns `title_hint` alongside `title`. DSH's own title is a
  truncated prefix of the first message (13–15 characters, e.g.
  `这是一次连通性冒烟测试，请`), which is what the GUI shows. `title` is
  unchanged — it stays the field the GUI reads, so the two agree — and the
  hint is returned separately rather than replacing it.

### Changed

- The `title_hint` tool description now states what happens: DSH's generated
  title wins for display, and the hint is returned alongside it, instead of
  the vaguer "fallback display".

### Tests

- `test/roots.mjs` — 12 checks over a real stdio handshake: that the server
  sends `roots/list` when the client advertises it, that an answered root
  becomes the working directory, that an unsupported client gets the
  actionable message, and that a nonexistent explicit `cwd` still reports
  cleanly.
- `test/workspace-titles.mjs` — 15 checks: the home-directory guard's
  case-insensitive and trailing-separator handling (asserted only where the
  filesystem actually has it), that `read-only` is still allowed, and that the
  two title fields do not overwrite each other.
- 660 offline checks across eleven suites, green on Ubuntu and Windows for
  Node 22 and 24.

## [0.3.1] — 2026-10-30

0.3.0 could overwrite a client config the user had deliberately made
read-only. Caught by CI on Linux, not on Windows, which is the interesting
part.

### Fixed

- **A read-only config was silently replaced on POSIX.** Writes go through
  write-to-temp then `rename`, and `rename` only requires the *directory* to
  be writable — not the target file. A `chmod 444` `~/.codex/config.toml`
  was therefore replaced as if the bit were not there. Windows `rename`
  returns EPERM for a read-only target, so the same code passed on
  `windows-latest` and failed on `ubuntu-latest`; the bug had been in 0.3.0
  the whole time. Writability is now checked with `access(W_OK)` before
  writing, so both platforms refuse.
- **`--force` never actually overrode anything.** It was parsed, documented
  and passed to neither the read-only check nor the writer. It now clears the
  read-only bit, writes, and **restores the original mode** — verified, so it
  does not leave a file whose permissions were quietly changed.

### Changed

- A file the current identity cannot write to is reported as
  `config file is read-only, refusing to overwrite it (use --force to
  override)` rather than a generic write failure, and no backup or temp file
  is left behind.

### Tests

- 633 offline checks across nine suites, all green, on Ubuntu and Windows for
  Node 22 and 24. The read-only section now asserts refusal, an untouched
  file, no stray temp file, and that `--force` writes *and* restores the
  mode. The root skip remains for hosts where permission bits genuinely do
  not apply.

## [0.3.0] — 2026-10-30

**Configuration impact is now a bounded, auditable property.** Registering this
server with any of nine MCP clients changes exactly one entry per client and
nothing else — including in configs with comments, CRLF endings, a BOM or keys
that collide only by letter case. `package.json` reports `0.3.0`; both
`dsh-any-agent --version` and `dsh-any-agent-setup --version` print it.

### Added

- **Nine clients, up from five.** `dsh-any-agent-setup` now detects and
  registers with Claude Code (`claude-code`), Claude Desktop
  (`claude-desktop`), Codex (`codex`), Cursor (`cursor`), Windsurf
  (`windsurf`), Zed (`zed`), Gemini CLI (`gemini`), opencode (`opencode`)
  and VS Code (`vscode`) — these ids are what `--only` and the `--json`
  output use. A client that is not installed is still skipped, never failed.
- **Per-client config shapes, written correctly rather than generically.**
  VS Code keeps MCP servers under `servers` (not `mcpServers`); opencode
  takes one `command` array (`{ type: "local", command: [exe, ...args],
  enabled: true }`) instead of separate `command`/`args`; Zed uses
  `context_servers`; Codex gets the two `[mcp_servers.dsh-any-agent]`
  sections. Claude Code is now edited like every other JSON client — a
  text-level `mcpServers` edit of `~/.claude.json` with a `type: "stdio"`
  entry — rather than registered through `claude mcp add`.
- **A JSON scanner that does not build a value object.** `~/.claude.json`
  really does hold a `projects` map with keys differing only in letter case
  (`.../Rust` next to `.../rust`), which is enough to break a naive
  `JSON.parse`; rewriting the file wholesale would destroy the user's project
  list. The scanner walks the text into a tree of byte ranges (tolerating
  comments and trailing commas, because Zed and VS Code configs allow them),
  so the case-colliding keys are never materialised — only the range of our
  own entry is touched.
- **JSON writes are text-level now: exactly one entry is rewritten, in place.**
  Earlier versions re-serialised the whole file, so values survived but
  formatting did not. Setup now locates its own entry in the existing text and
  replaces only that span, so indentation (2-space, 4-space, tabs), key order,
  CRLF line endings, a UTF-8 BOM and a missing trailing newline all come back
  byte-identical apart from the entry itself.
- `--json` — **stdout is one parseable object and nothing else; every
  human-readable line moves to stderr.** Shape: `{ ok, mode, clients: [{ id,
  label, path, status, summary, error? }], changed, skipped, failed }` with
  `mode` being `plan`, `apply` or `remove`. That split is the contract — a
  caller can pipe stdout straight into a JSON parser. Exit code still reports
  failure (`0` / `1`).
- `--home <dir>` — point setup at a sandbox (or any) home directory instead of
  the real `HOME`/`USERPROFILE`/`APPDATA`, so registering, re-registering and
  removing can be exercised without touching a live config.
- `--force` — exactly two effects: create a missing directory or file (the
  default does that too; the flag makes it dependable under automation and
  when the client itself is not detected), and overwrite a same-named entry
  whose shape is not what this program expects. It never removes another
  entry and never skips validation.

### Changed

- **The blast radius is now stated as a property, not a promise.** For every
  client, setup writes one entry named `dsh-any-agent` and `--remove` deletes
  exactly that entry. Nothing else in the file is re-serialised, re-indented or
  reordered.
- **Codex (`config.toml`) is edited line-wise.** Other `[tables]`, their
  comments, top-level keys (`model`, `approval_policy`, `sandbox_mode`) and
  CRLF endings are carried over unchanged; `--remove` puts the file back the
  way it was.
- **`dsh-any-agent-restore`** — a companion CLI for the backups. Setups and
  removals both leave `<file>.bak-dsh-<stamp>` copies of the pre-operation
  bytes, which is only useful if you can find the right one and put it back:
  `--list` shows every copy newest-first, `--latest` / `--stamp` / `--file`
  restore one, and `--dry-run` previews. A restore backs up the current file
  as `.bak-dsh-pre-restore-<stamp>` first, so a mistaken restore can itself be
  undone. Covered by 9 checks in `test/config-safety.mjs`, including
  recovering a deliberately corrupted config.
- **Backups can no longer overwrite each other.** Two runs inside the same
  millisecond produced the same filename, so the second copy silently replaced
  the first — and the replaced one could be the only state worth going back to.
  A colliding name now gets a `-2`, `-3` suffix instead.
- **The backup path is reported.** `--json` gained a `backup` field per client
  and the human output prints `backup: <path>` under each written entry;
  before this, a backup was created but you had to guess where it went.
- **A backup before every write**: `<file>.bak-dsh-<timestamp>`, one per run
  per file, holding the exact pre-write bytes. No backup is left behind by a
  preview.
- **Measured on seven real configs, not fixtures.** Registering added exactly
  one `dsh-any-agent` entry per client and preserved every pre-existing line —
  comments, CRLF endings, a 238-line Codex config, the 182693-byte
  `~/.claude.json` — and a subsequent `--remove` restored all seven files
  byte for byte.
- **The round trip was run on the real home, with backups.** `--yes` then
  `--remove --yes` were executed against the developer machine's actual
  configs after backing all seven up. Removal is verified as the strict inverse
  of registration: taking our single entry out of the backup with the same
  editing engine must reproduce the file then on disk, byte for byte. All seven
  match. Other MCP servers were unchanged field by field (Cursor still has
  stitch / obsidian-mcp-server / codegraph / rea), Zed still has all 32
  top-level settings keys, and `~/.claude.json` still parses with its 67
  top-level keys, 60 project entries and both case-only duplicate keys.
  `codex mcp list` reads the file normally afterwards, so nothing needs hand
  repair.
- **One deliberate change to an existing entry**: because the launch command is
  derived from where setup runs, registering from this checkout replaced the
  bundled `node/node.exe` in the pre-existing Cursor entry with the system
  `node.exe`. That is the one entry we own; no other server was touched.
- **Preview mode is a hard guarantee, not a report.** Without `--yes` nothing
  is written and no subprocess that writes is started. The Claude Code path
  used to shell out to `claude mcp add`, which writes immediately — and, worse,
  rewrites `~/.claude.json` in its own formatting with no backup we could
  restore. It is now a text-level edit like every other client, and a preview
  is a pure read: no CLI is invoked at all.
- **`claude mcp get` is used only as a read-only confirmation.** When the
  `claude` CLI happens to be installed, a completed write is followed by one
  `claude mcp get` probe and the summary says
  `(confirmed by claude mcp get)`; if the client has not picked the entry up
  yet the summary says so instead. The probe never writes.
- README (both languages): a per-client table of config file paths and exactly
  what install / update / remove / undo touch, replacing the older "JSON is
  re-serialised" caveat.
- `test/sandbox-home.mjs` + `test/sandbox-guard.mjs` (18 checks) — a test
  sandbox can no longer point at real user data. The guard refuses the real
  `home`, its subdirectories, case variants, the filesystem root, and any path
  outside `os.tmpdir()`; `setup` and `removal-scope` now create and destroy
  their HOME only through this module and fail if they go back to calling
  `mkdtempSync`/`rmSync` directly.
- `test/removal-scope.mjs` — 24 checks proving unregistering touches only
  its own entry. Given configs holding unrelated MCP servers, top-level Codex
  settings (`model`, `approval_policy`, `sandbox_mode`) and Zed settings
  (`theme`, `vim_mode`, a sibling `context_servers` child), it registers and
  then removes, and asserts every other value is byte-identical afterwards.
  Also covers removing something that was never there: no error, no write.
- README (both languages): a table for install / update / remove / undo, the
  measured before-after of `--remove` per client, and an explicit note that
  `--remove` does **not** uninstall the package.
- `dsh-any-agent-setup --help` now states that only one entry per client is
  added and exactly that entry is removed, that other MCP servers are never
  read or rewritten, and that the recorded path is absolute — moving or
  deleting the installation leaves clients reporting `CONNECTION_CLOSED`
  until setup is re-run from the new location.

### Fixed

- **Setup used to reformat a config it was only supposed to add one key to.**
  The previous writer parsed each JSON client config and re-emitted it with
  `JSON.stringify(..., null, 2)`, which silently normalised indentation, key
  order, line endings and the trailing newline of every unrelated entry — the
  values survived, the formatting did not. Writes now replace only the bytes
  belonging to setup's own entry, and the invariant is asserted in
  `test/config-safety.mjs` rather than described in prose.
- **A throwaway verification script deleted parts of the operator's real
  home directory.** Not a bug in `setup` — a bug in the harness used to
  verify it. The script kept its sandbox path in `$home`, which is a
  read-only automatic variable in PowerShell; with
  `$ErrorActionPreference = 'Continue'` the failed assignment was silent, so
  `$env:USERPROFILE` still pointed at the intended sandbox name while the
  cleanup line `Remove-Item $home -Recurse -Force` resolved to the real
  profile. Three runs, each killed by a 120 s timeout mid-delete, removed part
  of `~/.codex`, `~/.cursor` and `~/.claude` (the package's own config
  entries survived; user data around them did not).

  Evidence it was a sandbox-escape rather than a write: stray
  `~/.cursor/mcp.json.bak-dsh-*` files contained the fixture the script had
  written (`{"mcpServers":{"keep":...}}`), i.e. it was writing to the real
  profile. `sandbox-guard` now makes that impossible to do silently.

### Tests

- **632 offline checks, all green on 0.3.0** — `guards` 31, `prune` 11,
  `approval-details` 24, `sandbox-guard` 18, `setup` 41, `removal-scope`
  24, `config-safety` 403, `real-configs` 66, `package-check` 14. Every
  suite exited 0; none needs a model, a DSH install or a provider. **619 of
  those assertions are in the client-registration suites** (`setup`,
  `removal-scope`, `config-safety`, `real-configs`), which is where this
  release's work actually is. The model-backed suites (462 checks) were last
  measured in full for 0.1.2 and are re-run with `node test/run.mjs --all`.
- `test/real-configs.mjs` — **66 checks against real configs rather than
  fixtures.** It copies this machine's actual client files into a temp
  directory — the 182693-byte `~/.claude.json` with its hundreds of
  `projects` entries and case-colliding keys, a 238-line Codex
  `config.toml`, Zed's full `settings.json` — registers, then removes, and
  requires every file back byte for byte. Where those files do not exist (CI),
  the suite prints `skipped` explicitly instead of passing vacuously.
- `test/config-safety.mjs` — **403 checks**, the fixture matrix for the
  property this release is about, per client and against a throwaway home: a
  preview leaves every file byte-identical and creates no backup;
  register-then-remove restores every other entry byte-for-byte and leaves no
  top-level key behind; 4-space, 2-space and tab indentation, single-line
  JSON, a missing trailing newline, CRLF endings and a UTF-8 BOM all survive a
  write; malformed JSON and a read-only file are refused without damaging the
  original, while a missing directory is created safely; the second `--yes`
  is a no-op with no new backup; removing an entry that was never written
  writes nothing and exits `0`; and every `.bak-dsh-<stamp>` appears once
  and equals the pre-write bytes.
- `test/removal-scope.mjs` — 24 checks; `test/setup.mjs` — 41 checks,
  including spawning the command written into a config and requiring a valid
  `initialize` answer.
- **Verified against a real home, read-only.** Running `setup --json` (plan
  mode) over an operator's actual profile left all seven existing client
  configs — `~/.claude.json` (182693 B), `~/.cursor/mcp.json` (1396 B),
  `~/.codex/config.toml` (6647 B), `~/.gemini/settings.json` (465 B),
  `~/.config/opencode/opencode.json` (441 B), Zed's `settings.json`
  (5647 B) and Claude Desktop's `claude_desktop_config.json` (247 B) — with
  identical size, mtime and SHA-256, created no `.bak-dsh-*` file and created
  no new config. All nine clients were reported. With `--home <tmp>` every
  reported path moved inside that directory, `APPDATA` included.

## [0.1.2] — 2026-10-29

One-line fix, but it decides whether `dsh-any-agent-setup` can register
Claude Code on Windows at all.

### Fixed

- **Registration with Claude Code failed on any path containing a space.**
  `process.execPath` is `C:\Program Files\nodejs\node.exe` on a default
  Windows install, and setup passed it to the `claude` CLI through a shell
  without quoting. cmd split the argument:

      Command: C:\Program
      Args:    Files\nodejs\node.exe D:\...\bin\dsh-any-agent.mjs

  Nothing reported an error. `claude mcp add` exited 0, and the JSON written
  to the config was correct — the only symptom was `CONNECTION_CLOSED` when
  Claude Code tried to start the server. Cursor, Zed and Codex were unaffected
  because they receive a JSON/TOML value rather than a shell argument.
  Arguments containing whitespace are now quoted.

### Added

- `test/setup.mjs` grew a ninth group that closes the gap which let the above
  through: it takes the entry setup just wrote, spawns it exactly as a client
  would, and requires a valid `initialize` response. Every earlier check
  asserted file contents; none asked whether the command in that file runs.
  35 → 41 checks.

### Documented

- **What setup does and does not touch**, with before/after counts measured on
  a machine holding real MCP servers: Cursor 4→5 entries, Codex 2→3 sections,
  Claude Code 5→6 servers, Zed 33→33 keys, every pre-existing entry unchanged.
  Also states the one thing that does change: JSON configs are re-serialised,
  so values are preserved but whitespace is not.
- **A release checklist**, including the two traps hit while shipping 0.1.0
  and 0.1.1 — npm returning 202 while the registry still 404s for a minute,
  and shields.io serving five-minute-stale badges (`license: package not
  found` is its generic failure text, not a missing licence) — plus the
  `npm deprecate` step for a broken published version and the fact that it
  requires interactive OTP and therefore cannot run in CI.

## [0.1.1] — 2026-10-29

A correctness release. Two of the fixes matter if you are on Node 20 or were
relying on `dsh-any-agent-setup` to preview before writing.

### Fixed

- **`engines` was wrong: this needs Node ≥ 22.15, not ≥ 20.** `src/workspace.mjs`
  imports `zstdDecompressSync` from `node:zlib` to read DSH session headers;
  that API does not exist before 22.15, and a named import of a missing export
  is a load-time error. On Node 20 the server exited with code 1 before it
  could answer a single request, and `package.json` had been telling people
  Node 20 was fine. Both `engines` and the README now say 22.15.
- **`dsh-any-agent-setup` wrote files during a dry run.** Every writer path
  called the backup-and-write helper unconditionally and only *reported*
  "would write" afterwards, so a preview run with no `--yes` modified the
  client configs it found and left `.bak-dsh-*` files behind. The Claude Code
  path shelled out to `claude mcp add` during the preview, which writes
  immediately. All three paths now return a preview and stop before touching
  disk, and a dry run performs no subprocess that can mutate state.
- **Claude Code registration broke on paths containing spaces.** On Windows
  `process.execPath` is `C:\Program Files\nodejs\node.exe`, and the setup
  command handed it to the `claude` CLI through a shell without quoting, so it
  was split into `C:\Program` plus a stray `Files\nodejs\node.exe` argument.
  The written config looked correct and Claude Code reported
  `CONNECTION_CLOSED`. Every argument is now quoted when it contains a space.

### Added

- `dsh-any-agent --version` / `--help`, answered before the hub starts, so
  asking for a version spawns no reaper and touches no registry. Same for
  `dsh-any-agent-setup`.
- `test/setup.mjs` — 41 checks over the client-config writer, run against a
  throwaway HOME: dry run is byte-identical, existing entries survive, writes
  are idempotent, `--remove` takes out only its own entry, a corrupt config is
  refused rather than rewritten, absent clients are skipped, the Codex TOML
  block round-trips, and — added after the quoting bug — the command written
  into the config is spawned for real and must answer `initialize`.
- `test/package-check.mjs` — catches what only a tarball reveals: a missing
  `bin` field, a path without `./`, a missing shebang, `private:true`, test or
  state paths in `files`, and an `engines` floor that contradicts what the
  source actually imports.
- GitHub Actions: guards, prune, approval-details and setup across Node 22/24
  on Linux and Windows, plus a packaging job that packs, installs into a
  scratch project and asserts the tarball carries no state, tests or
  credentials.

### Changed

- `SERVER_VERSION` now comes from `package.json` instead of a hard-coded copy
  in `src/mcp.mjs`, so `npm version` cannot leave it stale.

## [0.1.0] — 2026-10-29

First public release, published to npm as [`dsh-any-agent`](https://www.npmjs.com/package/dsh-any-agent).

### Added

- **MCP server over stdio** that drives DeepSeek Harness (DSH) as a long-lived
  background coding agent. Speaks only the four standard MCP methods
  (`initialize`, `ping`, `tools/list`, `tools/call`), so any client that can
  launch a stdio server works — no host-specific extensions.
- **11 `dsh_*` tools**: `dsh_start`, `dsh_send`, `dsh_list`, `dsh_read`,
  `dsh_get`, `dsh_interject`, `dsh_interrupt`, `dsh_takeover`,
  `dsh_release`, `dsh_approval_decide`, `dsh_status`.
- **Resume across processes.** Conversation identity is DSH's `sessionId` on
  disk, not the process. A crash, an idle reap, or restarting this whole server
  costs nothing: the next call transparently resumes the session, memory intact.
- **Asynchronous dispatch with sentinel files.** `dsh_send(wait=false)` returns
  a `run_id` and a `sentinel_file` immediately; the turn writes that file
  atomically when it finishes, so a background task in the host wakes the caller
  instead of polling. Sentinels are namespaced per conversation, latched, and
  carry the answer but never the reasoning.
- **Mid-turn steering.** `dsh_interject` redirects a running turn (cancel, then
  immediately start a new one with history preserved); `dsh_interject(mode=queue)`
  defers a remark until the current turn ends. `dsh_interrupt` stops a turn
  without damaging the conversation.
- **Write-lock handling.** DSH conversations carry a cross-process write lock
  that never expires while the holder lives and has no steal API. `dsh_status`
  reports `lock_holder` (`self` / `stale-mcp` / `live-mcp` / `none`), and
  `dsh_takeover` preempts only the cases that are provably safe — it never kills
  a GUI, because GUI conversations live inside the single `dsh web` process.
- **Approval bridging** to the calling client, with credential-shaped fields
  redacted from both the structured context and the displayed title.
- **First-start profile bootstrap.** On first use the server scaffolds
  `~/.dsh/profiles/dsh-mcp/` from the shipped `acp` template and copies model
  routes from an existing profile. Only route *declarations* are copied
  (`apiKeyEnv`, `baseURL`, `api`, `models`, `reasoningEfforts`); `apiKey`
  — a field the adapter never reads — and `headers` are stripped. No credential
  is ever requested, stored or written by this project.
- **Reasoning hidden by default.** Only statistics (characters, duration, chunk
  count) reach the caller; reasoning never reaches disk, with one deliberate
  opt-out (`DSH_MCP_SENTINEL_INCLUDE_REASONING=1`).
- **Silent by default.** Not one byte on stderr, so nothing pollutes the host's
  logs; stdout carries the protocol and nothing else.
- **Workspace maintenance CLI** (`dsh-any-agent-workspaces`): `--list`,
  `--backfill`, `--prune-temp`, `--prune-empty`, `--purge-test-sessions`.
- Documentation: `README.md` / `README.zh.md`, `USAGE-NOTES.md` /
  `USAGE-NOTES.en.md` (gotchas), `USAGE-MIGRATION.md` (new-environment setup),
  `DESIGN.md` (protocol-level design notes).

### Verified

- **528 checks green** across 18 suites (492 in-suite + 36 acceptance), including
  resume-with-memory across processes, sentinel atomicity under concurrency,
  four lock-holder classifications, permission-tier enforcement read back from
  the session's own record, and real model calls through a provider.
- **Zero runtime dependencies** — Node built-ins only
  (`child_process`, `crypto`, `fs`, `module`, `os`, `path`, `url`, `zlib`).
- Installation from the published tarball: `npm install -g dsh-any-agent`
  creates the `dsh-any-agent` / `.cmd` / `.ps1` shims, the server answers
  `initialize` with `serverInfo: dsh-any-agent@0.1.0`, exposes all 11 tools, and
  returns a real model reply with zero bytes on stderr.
- Documentation claims were re-measured before release rather than trusted.
  Three figures did not survive: `dsh_send(wait=false)` was documented as
  returning "in ~1 ms" (measured 81 ms), interruption as converging in
  "~18 ms" (no test produced it; four samples of the `waited_ms` field gave
  91/102/105/119 ms), and a conversation as costing "~120 MB"
  (measured 295–476 MB, and self-contradictory in the original sentence).
  The README's Tests section now states the rule: every number is either
  printed by a suite or measured with a command the reader can re-run, and
  measured values carry their method.

### Known limitations

- No token-level streaming into model context (an MCP limitation).
- True mid-turn steering is impossible — ACP rejects concurrent prompts, so
  interjection is implemented as cancel-then-restart.
- Image prompts are unsupported (ACP advertises `promptCapabilities.image: false`).
- Restarting the MCP server takes its child processes with it: in-flight turns
  are interrupted and no sentinel lands. The write lock *is* released, so a
  restart always gets it back.
- A conversation that dies before its first successful turn may never have
  materialized on disk; resume then fails with a clear error.
- No renaming — DSH's title subsystem has no external rename API.
- `session/list` returns only `{sessionId, cwd}` and excludes already-open
  sessions; titles are filled in from DSH's projection cache.

### Notes

- The DSH profile is intentionally still named `dsh-mcp`, as are the
  `DSH_MCP_*` environment variables and the `# dsh-mcp:managed` marker line.
  These are persisted identifiers: renaming them would disconnect existing
  profiles, sessions and client configs. The product name changed; the on-disk
  contract did not. See the README FAQ.

[Unreleased]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.9...HEAD
[0.8.9]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.8...v0.8.9
[0.8.8]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.7...v0.8.8
[0.8.7]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.6...v0.8.7
[0.8.6]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.5...v0.8.6
[0.8.5]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.4...v0.8.5
[0.8.4]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.9...v0.8.0
[0.7.9]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.8...v0.7.9
[0.7.8]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.7...v0.7.8
[0.7.7]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.6...v0.7.7
[0.7.6]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.5...v0.7.6
[0.7.5]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.9...v0.7.0
[0.6.9]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.8...v0.6.9
[0.6.8]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.7...v0.6.8
[0.6.7]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.6...v0.6.7
[0.6.6]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.5...v0.6.6
[0.6.5]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.4...v0.6.5
[0.6.4]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.9...v0.4.0
[0.3.9]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.8...v0.3.9
[0.3.8]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.7...v0.3.8
[0.3.7]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.1.2...v0.3.0
[0.1.2]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/xmtlzzz/dsh-any-agent/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/xmtlzzz/dsh-any-agent/releases/tag/v0.1.0
