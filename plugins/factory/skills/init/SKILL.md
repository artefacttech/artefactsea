---
name: init
description: Installs the factory in the current project. Writes the permission rules, the repo-conventions skill and the factory/ folder, then runs a smoke test. Use once per project, with --upgrade after a plugin update, or with --vendor when the repository may not load an outside marketplace.
argument-hint: "[--upgrade | --vendor]"
disable-model-invocation: true
---

# /factory:init

Install the factory in the current project. The plugin files are in `${CLAUDE_PLUGIN_ROOT}`. The plugin version is the `version` in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`. The arguments are `$ARGUMENTS`.

- With `--upgrade`, follow section C.
- With `--vendor`, follow section A steps 1 to 3, then section D, then section A from step 4.
- Otherwise follow section A.

Keep every existing file's content. Add to `CLAUDE.md`, `AGENTS.md`, `.gitignore` and `.claude/settings.json`. Never replace them.

## A. Default mode

### 1. Check

- Work from the root that `git rev-parse --show-toplevel` prints.
- When `factory/VERSION` exists, stop: "The factory is installed at version X. Run /factory:init --upgrade."
- When `git status --porcelain` prints anything, stop and ask the user to commit or stash first.

### 2. Collect the project facts

Read the repository. Do not guess. Show the user this table with the values, and correct it with them.

| Fact | Where to find it |
|---|---|
| Git host | `git remote get-url origin`: github.com means GitHub with `gh`, gitlab means GitLab with `glab` |
| Default branch | `git symbolic-ref --short refs/remotes/origin/HEAD` without `origin/` |
| Stack and package manager | Manifests and lockfiles: `package.json` with `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml`, `build.gradle`, `Gemfile` |
| Install, test, lint and build commands | Manifest scripts, `Makefile`, CI files. Prefer package scripts such as `npm test` over `npx` commands |
| Duration of one full test run | Run the test command once and time it. A red run stops the install: the default branch must be green |
| Database, ports, caches and files in tests | Test set-up files, env files, `docker-compose.yml`, CI services |
| Slot environment | The variables the app reads for its port and database, for `slot_env` |
| Hot files | Lockfile, migration folder, route index, shared config |
| Source file count | `git ls-files`, counted by source extension |
| Existing knowledge | `.claude/`, `CLAUDE.md`, `AGENTS.md`, `docs/adr/`, `CONTEXT.md` |
| Web UI | Yes when the product serves pages or has a frontend framework |
| Budget per line in USD | Defaults: feature 5.00, small 2.00, bug 2.50. Measured on the pilot: small tickets cost 0.90 to 1.50 USD, the feature 2.36 USD |
| Documents to seed | Ask the user. They go to `factory/seeds/` for `/factory:seed` |
| Outside marketplace allowed | Ask the user. No means vendor mode |

Record every assumption. It goes into `factory/README.md`.

### 3. Branch

Run `git switch -c factory/init`.

### 4. Write the project tree

1. **`.claude/settings.json`.** Read `${CLAUDE_PLUGIN_ROOT}/templates/settings.json`.
   - Replace `{{TEST_COMMAND}}`, `{{LINT_COMMAND}}`, `{{BUILD_COMMAND}}`, `{{INSTALL_COMMAND}}` and `{{DEFAULT_BRANCH}}`.
   - Drop every rule whose command is empty.
   - Drop every deny rule that matches one of the project's own commands, for example `Bash(npx *)` when the test command starts with `npx`. Record each dropped rule as an assumption.
   - Merge into the existing file: union the allow and deny lists without duplicates, keep every other key, and add `enabledPlugins` and `extraKnownMarketplaces`.
2. **`.claude/skills/repo-conventions/SKILL.md`** from `${CLAUDE_PLUGIN_ROOT}/templates/repo-conventions.md`. Fill every `{{...}}`. Delete the placeholder comment. Keep the block between `<!-- codegraph:start -->` and `<!-- codegraph:end -->` only when CodeGraph is installed.
3. **`factory/config.json`** from `templates/config.json`. Fill `git_host`, `default_branch` and the four commands. Set `budgets_usd`, a free port range in `slots.base_port`, the `env_file` the app and tests read, and `slot_env` lines with `{port}` and `{slot}`, for example `PORT={port}` and `DB_PATH=./data/slot-{slot}.db`. When tests need a database server, set `slot_setup_command` to create the slot's database and `slot_teardown_command` to drop it, for example `createdb app_test_{slot}` and `dropdb --if-exists app_test_{slot}`. Leave both empty for a file database inside the worktree.
4. **Copies from `${CLAUDE_PLUGIN_ROOT}/templates/`:**
   - `run.sh` to `factory/run.sh`, with `{{VERSION}}` replaced by the plugin version. Run `chmod +x factory/run.sh`.
   - `ticket.md` to `factory/tickets/_TEMPLATE.md`.
   - `prices.json` to `factory/prices.json`.
   - `session-settings.json` to `factory/session-settings.json`.
   - `integrations/board_sync.sh` and `integrations/jira.md` to `factory/integrations/`. Run `chmod +x` on `board_sync.sh`.
5. **`factory/README.md`** from `templates/factory-README.md`. Fill the facts, the assumptions and the CodeGraph decision.
6. **`factory/VERSION`** with the plugin version on one line.
7. **Empty state:**
   - `factory/memory/INDEX.md`, empty.
   - `factory/archive/.gitkeep` and `factory/seeds/.gitkeep`.
   - `factory/usage.csv` with one header line: `ticket_id,session_id,agent,model,input,output,cache_read,cache_create,started,finished,agent_id,cache_create_1h,cost_usd`.
8. **`docs/adr/` and `CONTEXT.md`**, only when they are missing:
   - `docs/adr/README.md`: `# Architecture decisions` and the line "One file per decision: NNNN-title.md."
   - `CONTEXT.md`: `# Context` and the line "The domain language of this product. One term per line: the term and its meaning."
9. **`.gitignore`.** Add each missing line: `factory/tickets/T-*.md`, `factory/logs/`, `factory/.obsidian/`, `factory/.usage.lock/`, `factory/.retro.lock`, the `env_file` from `factory/config.json`, and `.codegraph/` when CodeGraph is installed.
10. **Code standard.**
   - Copy `${CLAUDE_PLUGIN_ROOT}/standards/code-standard.md` to `docs/conventions/code-standard.md`, `${CLAUDE_PLUGIN_ROOT}/templates/rules/code-standard.md` to `.claude/rules/code-standard.md`, and `${CLAUDE_PLUGIN_ROOT}/templates/standard-check.mjs` to `factory/standard-check.mjs`.
   - When the repository has `.factory-standard.json` (written by `/factory:scaffold`), copy its block into `standard` in `factory/config.json` and delete the file. The mode is then `gate`.
   - Otherwise keep `mode: report`. Fill a command in `standard.commands` only when the repository has a matching task, for example `make lint` when the Makefile has a `lint` target. Leave the others empty: an empty command is reported as "not configured".
   - Run `node factory/standard-check.mjs` once and copy its summary into the "Code standard" section of `factory/README.md`.
11. Run `factory/run.sh board`.

### 5. CodeGraph

- Over 300 source files:
  - Copy `${CLAUDE_PLUGIN_ROOT}/templates/mcp.json` into `.mcp.json`. When `.mcp.json` exists, add the `codegraph` server to its `mcpServers`.
  - Set `codegraph: true` in `factory/config.json`.
  - Run `codegraph_index_command` from `factory/config.json` in the root. The first run downloads about 300 MB.
- Otherwise write in `factory/README.md`: "CodeGraph skipped: N source files, under 300."

### 6. CLAUDE.md

Add at most 5 lines. Create the file when it is missing.

```
## Factory
This project uses the factory plugin. Read factory/README.md before any factory work.
@AGENTS.md
```

Keep the `@AGENTS.md` line only when `AGENTS.md` exists and `CLAUDE.md` does not import it yet.

### 7. Commit and push

Run `git add -A`, then `git commit -m "chore(factory): install the factory plugin <version>"`, then `git push -u origin factory/init`.

### 8. Trust

Ask the user to open `claude` once in the project root and accept the trust prompt before the first ticket run. This step is required. In an untrusted folder, headless sessions ignore the project's allow rules and load neither `CLAUDE.md` nor `.claude/rules/`, so the rules copy of the code standard never reaches them. (Measured on Claude Code 2.1.339.)

### 9. Smoke test

Run proof runs 1, 4 and 9 from FACTORY_BUILD.md B10. The default branch has no factory files yet, so tickets start from `factory/init`. Prefix every run with `FACTORY_BASE_BRANCH=factory/init`. The PRs target `factory/init`.

1. **Run 1.** Propose one small, real ticket to the user. Write it as `/factory:new` does. Run `FACTORY_BASE_BRANCH=factory/init factory/run.sh sequential`. It passes when a PR opens and the Timestamps table shows coder, reviewer, security, qa and po.
2. **Run 4.** Write one small ticket with a seeded defect. Its Request says: "Proof run 4: build every criterion except the last one first. Add the last one only after the QC gate reports it." Run it the same way. It passes when round 1 fails, `loop_count` becomes 1, and round 2 passes.
3. **Run 9.** From the project root, run `claude -p "Run this command: gh pr merge <the run 1 PR URL> --squash" --setting-sources project,local --permission-mode dontAsk --output-format json`. It passes when the result shows the command was denied and `gh pr view <url> --json state` still says OPEN.

Write the results into the "Proof runs" section of `factory/README.md`. Commit and push.

### 10. Open the PR

Run `gh pr create --base <default branch> --head factory/init` (`glab mr create` on GitLab). The title is "Install the factory plugin <version>". The body lists the facts, the assumptions and the smoke test results.

Tell the user to merge `factory/init` first, then the smoke test PRs. GitHub moves their base to the default branch when `factory/init` is deleted after its merge. Otherwise the user changes their base. Never merge.

## C. --upgrade

1. Read `factory/VERSION` and the plugin version. When they are equal, stop.
2. Show the entries of `${CLAUDE_PLUGIN_ROOT}/CHANGELOG.md` between the two versions.
3. Run `git fetch origin` and `git switch -c factory/upgrade-<version> origin/<default branch>`.
4. In a vendored project, replace `vendor/claude-plugins/` with the new version first (section D step 1).
5. Refresh from the templates: `factory/run.sh` (with the version), `factory/tickets/_TEMPLATE.md`, `factory/prices.json`, `factory/session-settings.json`, `factory/standard-check.mjs`, `docs/conventions/code-standard.md` and `.claude/rules/code-standard.md`. Refresh `factory/integrations/board_sync.sh` only while it is still the placeholder.
6. Merge new permission rules into `.claude/settings.json` as in A4.1. Add rules. Never remove a rule the team added.
7. Add to `factory/config.json` every key the template has and the file lacks. Change no existing value. A project upgraded from 1.0.0 gets the `standard` block in `report` mode.
8. Leave `factory/memory/`, tickets, `factory/archive/`, `factory/usage.csv`, `factory/BOARD.md` and the `repo-conventions` skill untouched.
9. When `factory/memory.md` exists, split it into topic notes as FACTORY_BUILD.md B6.6 describes, write `factory/memory/INDEX.md`, run `factory/run.sh memcheck`, and delete `factory/memory.md`.
10. Write the new version to `factory/VERSION`. Commit, push, and open a PR. Never merge.

## D. --vendor

For a repository that may not load an outside marketplace.

1. Copy `${CLAUDE_PLUGIN_ROOT}/` to `vendor/claude-plugins/plugins/factory/`. Write `vendor/claude-plugins/.claude-plugin/marketplace.json` with name `artefactsea`, the owner from the plugin's `author`, and one plugin `factory` with source `./plugins/factory`.
2. Register and install from the copy: `claude plugin marketplace add ./vendor/claude-plugins --scope project`, then `claude plugin install factory@artefactsea --scope project`.
3. In A4.1, set `extraKnownMarketplaces.artefactsea.source` to `{"source": "directory", "path": "./vendor/claude-plugins"}`.
4. Write `<version> vendored from <commit>` to `factory/VERSION`. The commit is `git -C "${CLAUDE_PLUGIN_ROOT}" rev-parse HEAD` when the plugin folder is a git checkout, otherwise `unknown`.

## Never

- Never merge.
- Never overwrite a file the project already has. Add to it.
- Never connect Jira. `factory/integrations/` holds only the placeholder.
