## Requirements

- **Node.js ≥ 22.15** for this MCP server (npm installs of DSH follow the installed version's Node requirement: ≥ 24.9 from `0.2.2-rc.1`, and `^24.22.3 || >=26.13.1` from `0.2.3-alpha.1`; the DSH desktop app bundles its own runtime and is automatically preferred when compatible).
- **DeepSeek Harness (DSH)** installed with a working model provider and credentials under `~/.dsh`.

> This server bundles no model credentials and never stores API keys. On first start it bootstraps a dedicated `dsh-mcp` profile synced from your existing DSH config (`DSH_MCP_BOOTSTRAP=0` disables auto-sync).

## Quick Install & Registration

```bash
npm install -g dsh-any-agent
dsh-any-agent-setup          # dry-run preview; writes nothing
dsh-any-agent-setup --yes    # applies changes with automatic .bak-dsh-* backups
```

Auto-detects and incrementally configures 10 clients: **Claude Code, Claude Desktop, Codex, Cursor, Windsurf, Zed, Gemini CLI, Antigravity, opencode, and VS Code**. Only the `dsh-any-agent` entry is touched; comments, formatting, and sibling MCP servers stay intact.

### Common CLI Commands

| Task | Command |
|---|---|
| Configure specific client(s) only | `dsh-any-agent-setup --only codex,cursor --yes` |
| Set permission tier (default `workspace-write`) | `dsh-any-agent-setup --yes --permission read-only` |
| Switch to direct stdio (resident daemon `DSH_MCP_DAEMON=1` is on by default) | `dsh-any-agent-setup --yes --no-daemon` |
| Refresh paths after upgrading or moving install | `dsh-any-agent-setup --repair --yes` |
| Reset saved custom environment variables | `dsh-any-agent-setup --reset-env --yes` |
| Remove registration cleanly (keeps npm package) | `dsh-any-agent-setup --remove --yes` |
| Inspect or roll back config backups | `dsh-any-agent-restore --list` / `--latest` |

> `setup`, `restore`, `workspaces`, and `doctor` are also available as unified subcommands (e.g., `dsh-any-agent doctor`). Re-running `setup` preserves existing `DSH_BIN`, `DSH_RUNTIME`, and custom env vars.

## Verify the installation

1. **Terminal check**: Run `dsh-any-agent doctor` (supports `--json`, `--lang en|zh`, and `--cwd <dir>`) to inspect the detected DSH binary, Node runtime, profile, and resident daemon status; on Windows add `--cwd` to preflight workspace ACLs for a `workspace-write` workspace.
2. **Client check**: Reconnect the MCP client and call `dsh_doctor` (no model call) to verify `dsh_bin`, `dsh_runtime`, and `profile`.
3. **End-to-end smoke run**: Open a project directory (avoid your home directory directly; Windows ACL sandbox requires temp dirs outside the workspace) and send:

> Start a `read-only` conversation with `dsh_start` using the absolute project `cwd`, then call `dsh_send(wait=true, client_run_id="install-check")` asking it to reply `OK` without calling tools. Return the result and IDs.

## Common Setup Issues

| Symptom | Fix |
|---|---|
| `dsh_*` tools missing in client | Check client MCP logs; after moving installs, run `dsh-any-agent-setup --repair --yes` |
| `codex mcp list` shows `Unsupported` in last column | That is the OAuth Auth column, not an error; `enabled` in Status means it is ready |
| First call takes 10+ seconds | Normal cold start for bootstrapping `dsh-mcp` and spawning DSH; later calls reuse the resident host |
| Model routing / `DSH_BIN` / write-lock errors | See [Key Caveats · Troubleshooting](/docs/en/caveats/#troubleshooting) |

<div class="docs-github-more">
  <strong>Need manual client snippets, exact per-client config paths, or full backup/restore mechanics?</strong>
  <a href="https://github.com/xmtlzzz/dsh-any-agent/blob/main/docs/en/install.md" target="_blank" rel="noopener noreferrer">Read the full Install &amp; Setup guide on GitHub ↗</a>
</div>
