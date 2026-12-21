## Five Must-Know Caveats

1. **Never register `dsh-any-agent` inside DSH's own MCP client list**: That creates infinite recursion (DSH → MCP → DSH…).
2. **Watch progress with `watch` / `dashboard`, not the DSH GUI on idle sessions**: Opening a locked session in the GUI is read-only, but opening an idle unlocked session makes the GUI hold the write lock permanently until DSH Desktop / `dsh web` is restarted (see [Write Lock](/docs/en/locking/)).
3. **One task per conversation**: History accumulates and increases token cost linearly. Call `dsh_release` when done, start fresh for unrelated work, and keep `reasoning=hide` by default.
4. **External MCP tools run outside DSH's sandbox**: `permission="read-only"` restricts DSH's built-in file/shell tools only. For read-only work, remove writable external MCP servers from the DSH profile or configure read-only credentials, and check `tools_used` afterwards.
5. **Permission tier is fixed at `dsh_start` — never set `defaultPreset` in the profile**: Hardcoding `defaultPreset` can silently override `read-only`. Resumed sessions keep their original tier; create a new session to switch tiers.

## Operational Boundaries

| Expectation | Actual Behavior & Guidance |
|---|---|
| Token-by-token streaming | Not supported into caller context over MCP; humans watch via `watch` / `dashboard`, callers tail via `dsh_read` |
| Concurrent prompts in one session | ACP rejects concurrent prompts; steer with `dsh_interject` (~100 ms cancel + restart) or queue via `dsh_queue` |
| Idle session shows `detached` | Normal (default 10 min idle TTL or `DSH_MCP_MAX_LIVE=4` cap); next call auto-resumes. Pass `keep_alive=true` to stay warm |
| New workspace missing in GUI | Running DSH caches workspaces in memory; restart DSH to refresh (avoid editing GUI workspaces before restarting) |
| Image inputs or renaming sessions | Current ACP does not advertise image input or external session rename |

## Troubleshooting

| Error / Symptom | Likely Cause | Fix |
|---|---|---|
| `no API key for provider route "deepseek-official"` | Manual profile did not override `id: acp` provider/model | Let auto-bootstrap regenerate the profile or override `id: acp` explicitly |
| `DSH CLI entry not found` | Non-standard DSH install location | Run `dsh-any-agent doctor` to inspect candidates, then set `DSH_BIN` |
| `a prompt is already in flight` | Turn already running in that conversation | Use `dsh_interject`, `dsh_interrupt`, or `dsh_queue` |
| Session opens read-only in GUI | MCP currently holds the write lock | Safe to inspect; call `dsh_release` first if you need to write in GUI |
| Lock error with `lock_holder=none` | DSH GUI holds the write handle | Restart DSH Desktop / `dsh web` (MCP never kills the GUI) |
| Background sentinel wait hangs | Hand-converted Windows/POSIX path mismatch | Use `sentinel_file_posix` / `sentinel_wait_*` verbatim from the receipt |
| `git_snapshot_incomplete: true` or `interrupted` | Turn interrupted or snapshot incomplete | Inspect actual workspace files before re-dispatching with a fresh key |
| `SetNamedSecurityInfoW` error 5 / `Access is denied` | Windows non-elevated UAC `workspace-write` workspace ACL gives the current account no effective `WRITE_DAC` | Preflight with `dsh_doctor(cwd=...)` / `dsh-any-agent doctor --cwd <dir>`, then back up, grant via `icacls`, and retry |
| HTTP 401 / 402 auth or billing fast failure | Current route credentials are invalid or the account has insufficient balance | Check `route_hint` in the result/review ticket; switch routes via `dsh_start` or edit `cordis.patch.yml` |
| Review ticket flags a UTF-8 BOM change | `apply_patch` or similar changed BOM-sensitive files (`.iss`/`.isl`/`.ps1`/`.psm1`/`.psd1`) | Verify the affected files' encoding and restore the BOM if needed |

<div class="docs-github-more">
  <strong>Want all 9 chapters of deep analysis, memory benchmarks, GUI lock A/B proofs, and prompting tips?</strong>
  <a href="https://github.com/xmtlzzz/dsh-any-agent/blob/main/docs/en/caveats.md" target="_blank" rel="noopener noreferrer">Read the full 9-chapter Usage Notes on GitHub ↗</a>
</div>
