> Back to [README](../../README.md)

# 📦 Release process

The order matters; two of these steps exist because a bad release shipped without them.

```bash
# 1. Bump the version. SERVER_VERSION reads package.json, nothing else.
npm version patch --no-git-tag-version
#    Bump both versions in server.json too (top level and packages[0]); check:release verifies them.
#    Then edit CHANGELOG.md:
#      - turn [Unreleased] into the new version (that section IS the GitHub Release notes, written for users)
#      - link block at the bottom: [Unreleased] → compare/vx.y.z...HEAD, plus [x.y.z]: …/compare/vprevious...vx.y.z
#    Make the same change in CHANGELOG.zh.md (same version heading and links, Chinese text);
#    check:release fails when the two disagree on headings or links
#    Also prepend this version's bilingual brief summary to website/src/releases.mjs (homepage shows the latest 4 versions; website/test/site.test.mjs checks it)

# 2. Run the static checks and offline suites locally (same set as CI, no tokens, no DSH needed for most).
npm run lint
npm run typecheck
node test/run.mjs
node test/package-check.mjs
npm run check:release   # version / this CHANGELOG section and its links / zh and en CHANGELOG agree / release notes build / doc links / package contents / bilingual docs and machine contracts
npm run docs:counts:check   # check counts in tests.md and the CI comment = the report node test/run.mjs just wrote
npm run docs:counts:check -- --portable
#    A mismatch means tests changed without the numbers being refreshed:
#    node test/run.mjs --all --report .state/test-report.json && npm run docs:counts
#    (model-suite numbers only move with a report made using --all; see "After changing tests" in docs/en/tests.md)
node scripts/release-notes.mjs x.y.z   # preview the notes the Release page will show
npm --prefix website run check         # if website files changed, verify build/tests (merging to main deploys via website-deploy.yml, or run npm --prefix website run deploy locally)

# 3. Verify the tarball itself: builds, installs, starts.
npm pack --dry-run
npm run test:packed              # install the tarball and exercise legacy and modern stdio
npm run test:packed -- --upgrade # fetch npm latest, then upgrade that installation to the candidate
npm run test:packed -- --real    # run the packaged lifecycle with a configured DSH provider
#    Then in a temp dir: npm install <tgz> && node_modules/.bin/dsh-any-agent --version

# 4. Merge into main (via PR, after CI is green), then tag that main commit and push the tag.
git tag -a vx.y.z <commit on main> -m "vx.y.z"
git push origin vx.y.z
```

For an MCP protocol or dispatch change, install the candidate tarball in Codex and in a client that advertises roots. In a temporary workspace, check `dsh_start`, dispatch with a unique `client_run_id`, cancel the host's wait, reconnect, and read the result with the same key. Record the OS, DSH version and installation source, clients, and checks that passed in the [compatibility matrix](compatibility.md).

**Everything after the tag push is done by `.github/workflows/release.yml` — no local `npm publish`:**

1. **npm publish**: checks the tag matches `package.json`, runs `check:release` and `package-check`, then publishes with **npm Trusted Publishing** (GitHub OIDC) and provenance — no `NPM_TOKEN`, and the npm page shows the package was built by this repository's GitHub Actions. Skipped if the version is already on npm. The job finishes only once npm actually serves the version.
2. **GitHub Release**: created only after the npm job. Notes are this version's CHANGELOG section (`scripts/release-notes.mjs`), followed by the install command and a compare link. If the Release already exists only its notes are updated, so re-running is safe. It comes after npm because directories such as Glama rebuild on a new GitHub Release with `npm install -g dsh-any-agent`; a Release that arrives first gets the previous version (on v0.6.4 the Release was public about 2.7 minutes before npm served it).
3. **MCP Registry**: after npm, the workflow logs in to the official MCP Registry with its own GitHub OIDC token (the `io.github.xmtlzzz/*` namespace) and publishes `server.json`. The registry checks ownership through the `mcpName` field inside the npm package, which is why it runs after npm. `mcp-publisher` is pinned and its signature is verified with cosign before it runs.

**Optional release gate (model suites)**. Set the repository variable `MODEL_SUITE_RUNNER` to the label of a self-hosted runner with DSH and a configured provider. A tag push runs `node test/run.mjs --all` and `npm run test:packed -- --real` there before publishing to npm. The package lifecycle and upgrade checks use simulated ACP and run regardless of that setting. To run the same real-provider tests before tagging, dispatch the `model-suites` workflow on that runner. The two workflows share a concurrency group because the full suite cleans up test sessions. Run local model tests separately from those workflows on that machine.
**One-time setup**: npmjs.com → package `dsh-any-agent` → Settings → Trusted Publisher → GitHub Actions, repository `xmtlzzz/dsh-any-agent`, workflow file `release.yml`. Until then the npm job fails with an auth error and no GitHub Release is created; publish locally with `npm publish` as a fallback, then re-run: the npm job skips and the Release is created.

**Refreshing an old Release's notes**: Actions → release → Run workflow with an existing tag (e.g. `v0.6.2`). The npm job skips because the version exists.

**Automatic website deployment (`.github/workflows/website-deploy.yml`)**: pushes to `main` touching `website/**`, `docs/{zh,en}/**`, `README*.md`, `CHANGELOG*.md`, `docs/brand/header.jpg`, or `docs/images/dashboard.{zh,en}.png` automatically run `npm --prefix website run check` and deploy to Cloudflare Workers (also triggerable manually via Actions → `website-deploy` → Run workflow). **One-time setup**: add `CLOUDFLARE_API_TOKEN` (with `Workers Scripts: Edit` permission; plus `CLOUDFLARE_ACCOUNT_ID` only if the token spans multiple accounts) under repository Settings → Secrets and variables → Actions. Until configured, pushes still run the build and tests and skip deployment with a notice instead of failing CI, and `npm --prefix website run deploy` remains available locally.

**A 404 right after publishing is not a failure.** npm ingests new versions asynchronously (`PUT 202`, not `200`), so the registry can lag for a minute. For a CI publish read the npm job's log; for a local publish confirm the npm log shows `http fetch PUT 202`, then wait and check `npm view dsh-any-agent dist-tags`.
