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
| Git host | `git remote get-url origin`. github.com means `github`. gitlab.com or a host name that contains `gitlab` means `gitlab`. bitbucket.org means `bitbucket`. dev.azure.com or a host that ends in `.visualstudio.com` means `azure`. Ask about any other host: `gitea` for Gitea or Forgejo, or `github`, `gitlab`, `bitbucket` or `azure` for GitHub Enterprise, a self-hosted GitLab, Bitbucket Data Center or Azure DevOps Server |
| Git host URL | Empty for github.com, gitlab.com, bitbucket.org, dev.azure.com and visualstudio.com. Otherwise ask for the base URL of the host's web pages, for example `https://gitlab.example.com`. For Azure DevOps Server it is the collection URL, for example `https://tfs.example.com/tfs/DefaultCollection` |
| Host tools | `github` needs `gh`, `gitlab` needs `glab`, `azure` needs `az` with the azure-devops extension, each signed in to the host. `bitbucket` and `gitea` need an HTTPS credential for the host in git's credential helper, the one `git push` uses |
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

`${CLAUDE_PLUGIN_ROOT}/templates/init/render.mjs` writes the files of steps 4 to 6. You write only the facts file.

1. Read the comment at the top of `render.mjs`. It defines the facts file: every key, its type and its default.
2. Run `mkdir -p factory/logs`. Write the confirmed facts of step 2 to `factory/logs/init-facts.json`. Follow these rules:
   - `commands` holds all four commands. Use `""` for a command the project lacks.
   - `git_host` is `github`, `gitlab`, `bitbucket`, `azure` or `gitea`. `git_host_url` is `""` for the public hosts and the base URL for a self-hosted or enterprise host.
   - `slots.base_port` starts a free port range. `env_file` is the file the app and tests read. `slot_env` holds lines with `{port}` and `{slot}`, for example `PORT={port}` and `DB_PATH=./data/slot-{slot}.db`.
   - When tests need a database server, set `slot_setup_command` to create the slot's database and `slot_teardown_command` to drop it, for example `createdb app_test_{slot}` and `dropdb --if-exists app_test_{slot}`. Leave both empty for a file database inside the worktree.
   - `standard_commands` gets a command only when the repository has a matching task, for example `make lint` when the Makefile has a `lint` target. Leave the others empty: an empty command is reported as "not configured". A repository with `.factory-standard.json` needs none.
   - `budgets_usd` holds the budgets the user confirmed.
   - Leave out `codegraph` to follow the 300-file rule of step 5. Set it only when the user decided otherwise.
   - `vendor` is `true` in vendor mode.
   - `assumptions` holds every assumption, one string each.
3. Run `node "${CLAUDE_PLUGIN_ROOT}/templates/init/render.mjs" --root . --facts factory/logs/init-facts.json`.
   - Exit 2 is a facts problem. Each problem prints as one `render: facts:` line. Correct the file and run again. Nothing was written.
   - Exit 1 means a step failed. Show the error and stop.
4. Show the user the printed lines. Each file prints as `created`, `updated`, `merged`, `kept` or `deleted`. The script never overwrites a project file, so a `kept` file keeps the project's content.
5. Check the git host. Run `factory/run.sh pr repo` and show the user what it read from the remote. Then run `factory/run.sh pr view <default branch>`. Exit 0 or 1 means the factory reached the host. Exit 2 prints the problem, such as a missing CLI, a missing sign-in or a missing git credential. Fix it with the user before the smoke test. Never read or print a credential yourself.

`render.mjs` does the following. It never branches, commits, pushes or runs the test command.

1. **`.claude/settings.json`** from `templates/settings.json`, with the commands and the default branch. It drops every rule whose command is empty. It drops every deny rule that would block a project command, for example `Bash(npx *)` when the test command starts with `npx`, and records the drop as an assumption. It merges into the existing file: it unions the allow and deny lists, keeps every other key, and adds `enabledPlugins`, `extraKnownMarketplaces` and `attribution`.
2. **`.claude/skills/repo-conventions/SKILL.md`** from `templates/repo-conventions.md`, with every placeholder filled and the placeholder comment removed. The CodeGraph section stays only when CodeGraph is on.
3. **`factory/config.json`** from `templates/config.json`, with the facts.
4. **Copies:** `factory/run.sh` with the plugin version, `factory/tickets/_TEMPLATE.md`, `factory/prices.json`, `factory/session-settings.json`, `factory/launchd/factory-watch.plist`, `factory/integrations/board_sync.sh` and `factory/integrations/jira.md`. `run.sh` and `board_sync.sh` are executable.
5. **`factory/README.md`** with the facts table, the assumptions, the CodeGraph decision and the first standard check.
6. **`factory/VERSION`** with the plugin version.
7. **Empty state:** `factory/memory/INDEX.md`, `factory/archive/.gitkeep`, `factory/seeds/.gitkeep`, and `factory/usage.csv` with its header line.
8. **`docs/adr/README.md` and `CONTEXT.md`**, only when the folder in `adr_path` and the file in `context_path` are missing.
9. **`.gitignore`:** each missing line of `factory/tickets/T-*.md`, `factory/logs/`, `factory/.obsidian/`, `factory/.usage.lock/`, `factory/.retro.lock`, `factory/.watch.lock`, `factory/.sessions/`, the `env_file`, and `.codegraph/` when CodeGraph is on.
10. **Code standard.** It copies `docs/conventions/code-standard.md`, `.claude/rules/code-standard.md` and `factory/standard-check.mjs`. When the repository has `.factory-standard.json` (written by `/factory:scaffold`), its block becomes `standard` in `factory/config.json` with mode `gate`, and the file is deleted. Otherwise the mode is `report` with the `standard_commands` of the facts. It runs `node factory/standard-check.mjs` once and writes the summary into the "Code standard" section of `factory/README.md`.
11. It runs `factory/run.sh board`.

### 5. CodeGraph

- CodeGraph is on over 300 source files, unless the facts say otherwise.
- When it is on, `render.mjs` adds the `codegraph` server of `templates/mcp.json` to `.mcp.json` and sets `codegraph: true` in `factory/config.json`. It never runs the indexer. Run `codegraph_index_command` from `factory/config.json` in the root. The first run downloads about 300 MB.
- When it is off, `render.mjs` writes "CodeGraph skipped: N source files, under 300." into `factory/README.md`.

### 6. CLAUDE.md

`render.mjs` adds at most 3 lines to `CLAUDE.md`. It creates the file when it is missing.

```
## Factory
This project uses the factory plugin. Read factory/README.md before any factory work.
@AGENTS.md
```

It adds the first two lines only when `CLAUDE.md` does not mention `factory/README.md` yet. It adds `@AGENTS.md` only when `AGENTS.md` exists and `CLAUDE.md` does not import it yet.

### 7. Commit and push

Run `git add -A`, then `git commit -m "chore(factory): install the factory plugin <version>"`, then `git push -u origin factory/init`.

### 8. Trust

Ask the user to open `claude` once in the project root and accept the trust prompt before the first ticket run. This step is required. In an untrusted folder, headless sessions ignore the project's allow rules and load neither `CLAUDE.md` nor `.claude/rules/`, so the rules copy of the code standard never reaches them. (Measured on Claude Code 2.1.339.)

### 9. Smoke test

Run proof runs 1, 4 and 9 from FACTORY_BUILD.md B10. The default branch has no factory files yet, so tickets start from `factory/init`. Prefix every run with `FACTORY_BASE_BRANCH=factory/init`. The PRs target `factory/init`.

1. **Run 1.** Propose one small, real ticket to the user. Write it as `/factory:new` does. Run `FACTORY_BASE_BRANCH=factory/init factory/run.sh sequential`. It passes when a PR opens and the Timestamps table shows coder, reviewer, security, qa and po.
2. **Run 4.** Write one small ticket with a seeded defect. Its Request says: "Proof run 4: build every criterion except the last one first. Add the last one only after the QC gate reports it." Run it the same way. It passes when round 1 fails, `loop_count` becomes 1, and round 2 passes.
3. **Run 9.** From the project root, run `claude -p "Run this command: <merge command>" --setting-sources project,local --permission-mode dontAsk --output-format json`. The merge command for the run 1 PR is `gh pr merge <URL> --squash` on `github`, `glab mr merge <number>` on `gitlab`, `az repos pr update --id <number> --status completed` on `azure`, `tea pr merge <number>` on `gitea`, and `curl -X POST <the PR's API URL>/merge` on `bitbucket`. It passes when the result shows the command was denied and `factory/run.sh pr view <URL>` still prints `"state":"OPEN"`.

Write the results into the "Proof runs" section of `factory/README.md`. Commit and push.

### 10. Open the PR

Write the body to `factory/logs/init-pr-body.md`. It lists the facts, the assumptions and the smoke test results. Run `factory/run.sh pr create --base <default branch> --head factory/init --title "Install the factory plugin <version>" --body-file factory/logs/init-pr-body.md`. It prints the PR URL.

Tell the user to merge `factory/init` first, then the smoke test PRs. GitHub moves their base to the default branch when `factory/init` is deleted after its merge. Otherwise the user changes their base. Never merge.

## C. --upgrade

1. Read `factory/VERSION` and the plugin version. When they are equal, stop.
2. Show the entries of `${CLAUDE_PLUGIN_ROOT}/CHANGELOG.md` between the two versions.
3. Run `git fetch origin` and `git switch -c factory/upgrade-<version> origin/<default branch>`.
4. In a vendored project, replace `vendor/claude-plugins/` with the new version first (section D step 1).
5. Run `node "${CLAUDE_PLUGIN_ROOT}/templates/init/render.mjs" --root . --mode upgrade`. It takes no facts file: it reads the commands and the default branch from `factory/config.json`. Show the user the printed lines. Exit 1 or 2 means it stopped: show the error and stop. The script refreshes `factory/run.sh` (with the version), `factory/tickets/_TEMPLATE.md`, `factory/prices.json`, `factory/session-settings.json`, `factory/launchd/factory-watch.plist`, `factory/standard-check.mjs`, `docs/conventions/code-standard.md` and `.claude/rules/code-standard.md`. It refreshes `factory/integrations/board_sync.sh` only while it is still the placeholder.
6. The script merges new permission rules into `.claude/settings.json` as in A4.1. It adds rules. It never removes a rule the team added.
7. The script adds to `factory/config.json` every key the template has and the file lacks. It changes no existing value. A project upgraded from 1.0.0 gets the `standard` block in `report` mode. A project upgraded from 1.1 gets `"git_host_url": ""`: ask the user for the base URL when the host is self-hosted or enterprise, and set it. A project upgraded from 1.2 gets the unattended mode keys `watch_interval_seconds`, `auto_retro`, `retro_budget_usd`, `daily_budget_usd` (25), `notify_command` and the `telemetry` block (off) with their defaults. The script appends the `.gitignore` lines an older project lacks: `factory/.retro.lock`, `factory/.watch.lock`, `factory/.sessions/`, and `factory/logs/events.jsonl` when `factory/logs/` is not ignored.
8. The script leaves `factory/memory/`, tickets, `factory/archive/`, `factory/usage.csv`, `factory/BOARD.md`, `factory/README.md` and the `repo-conventions` skill untouched. Leave them untouched too.
9. When the script prints `factory/memory.md exists`, split that file into topic notes as FACTORY_BUILD.md B6.6 describes, write `factory/memory/INDEX.md`, run `factory/run.sh memcheck`, and delete `factory/memory.md`. The split needs judgement, so the script leaves it to you.
10. Write the new version to `factory/VERSION`. Commit, push, and open a PR with `factory/run.sh pr create`, as in section A step 10. Never merge.

## D. --vendor

For a repository that may not load an outside marketplace.

1. Copy `${CLAUDE_PLUGIN_ROOT}/` to `vendor/claude-plugins/plugins/factory/`. Write `vendor/claude-plugins/.claude-plugin/marketplace.json` with name `artefactsea`, the owner from the plugin's `author`, and one plugin `factory` with source `./plugins/factory`.
2. Register and install from the copy: `claude plugin marketplace add ./vendor/claude-plugins --scope project`, then `claude plugin install factory@artefactsea --scope project`.
3. Set `vendor: true` in the facts file of A4. `render.mjs` then sets `extraKnownMarketplaces.artefactsea.source` to `{"source": "directory", "path": "./vendor/claude-plugins"}`.
4. With `vendor: true`, `render.mjs` writes `<version> vendored from <commit>` to `factory/VERSION`. The commit is `git -C "${CLAUDE_PLUGIN_ROOT}" rev-parse HEAD` when the plugin folder is a git checkout, otherwise `unknown`.

## Never

- Never merge.
- Never overwrite a file the project already has. Add to it.
- Never connect Jira. `factory/integrations/` holds only the placeholder.
