---
name: init
description: Installs the factory in the current project in one pass. Runs the doctor, shows every finding and proposal on one screen, asks once, then writes the factory files and commits them on factory/init. Use once per project, with --upgrade after a plugin update, or with --vendor when the repository may not load an outside marketplace.
argument-hint: "[--upgrade | --vendor]"
disable-model-invocation: true
allowed-tools: Read, Edit(factory/logs/**), Bash(node "${CLAUDE_PLUGIN_ROOT}/templates/doctor.mjs" *), Bash(node "${CLAUDE_PLUGIN_ROOT}/templates/init/render.mjs" *), Bash(git status*), Bash(git rev-parse*), Bash(git switch -c factory/init*), Bash(git switch -c factory/upgrade-*), Bash(git fetch*), Bash(git add -A), Bash(git commit -m *), Bash(git push -u origin factory/init), Bash(git ls-files*), Bash(factory/run.sh pr *), Bash(factory/run.sh doctor*)
---

# /factory:init

Install the factory in the current project. The plugin files are in `${CLAUDE_PLUGIN_ROOT}`. The plugin version is the `version` in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`. The arguments are `$ARGUMENTS`.

- With `--upgrade`, follow section C.
- With `--vendor`, follow section A, and in step 5 follow section D before render runs.
- Otherwise follow section A.

The person types `/factory:init` and answers one screen. Everything else runs on its own. The `allowed-tools` above pre-approve the skill's own commands: the doctor, render, the init branch and its commit. When Claude Code still asks for a permission, tell the person which command it is and that accepting it once is enough.

Never edit `package.json`, a lockfile, CI files or source files. A repository change is either one the person accepted on the confirmation screen, or a line in `factory/logs/doctor-proposed.patch`. Keep every existing file's content. Add to `CLAUDE.md`, `AGENTS.md`, `.gitignore` and `.claude/settings.json`. Never replace them.

## A. Default mode

### 1. Check

- Work from the root that `git rev-parse --show-toplevel` prints.
- When `factory/VERSION` exists, stop: "The factory is installed at version X. Run /factory:init --upgrade."
- When `git status --porcelain` prints anything, stop. Ask the person to commit or stash first. The install switches branches, and the doctor never touches uncommitted work.

### 2. Run the doctor

Run this as a background command and wait for it to exit:

```
node "${CLAUDE_PLUGIN_ROOT}/templates/doctor.mjs" --root . --out factory/logs/doctor.json
```

Tell the person what it does while it runs: "The doctor reads the repository, then installs and runs every test suite in a fresh worktree of the integration branch. Your checkout is not touched. A large monorepo takes several minutes."

- It prints a report with one line per check: ✔ pass, ✘ fail, ? unknown, ! warning. Each failure carries its cause and its fix.
- It writes every fact, measurement, proposal and question to `factory/logs/doctor.json`. Read that file. It is the source of the confirmation screen.
- Exit 1 means a check failed. That is normal on a real repository. Continue.
- Exit 2 is a usage error. Show it and stop.
- A failure no pattern explains goes to `claude -p` with Sonnet, at most 0.30 USD each. The report marks those answers.

Never repair the repository yourself. A red baseline, a broken install or a missing service is a finding for the screen, not a task.

### 3. Collect the judgement facts

The doctor measured the commands, the branch, the host, the mode, the services, the secrets and the size. It cannot judge these. Read just enough of the repository to fill them:

| Fact | Where to find it |
|---|---|
| `naming_rules` | File names in the main source folders, as markdown list lines |
| `folder_layout` | The doctor's draft in `proposals.facts.folder_layout`. Add one short purpose per folder |
| `hot_files` | The doctor's draft. Add the route index and shared config files when they exist |
| `existing_knowledge` | `.claude/`, `CLAUDE.md`, `AGENTS.md`, `docs/adr/`, `CONTEXT.md` |
| `test_isolation` | The doctor's draft. Correct it when the tests share state the doctor did not see |

### 4. Show one confirmation screen

Show everything on one screen, in this order. Use the doctor's words. Keep each line short.

1. **Repository**: project name, integration branch and why, the code host, the mode and its reason.
2. **Found**: every ✘ and ! line of the doctor report, with its fix. Name the red baseline's failing tests, the lint or test script that cannot fail, the ignored factory paths, the tracked secret-looking fixtures and the platform packages this machine lacks.
3. **Measured**: the install time and each suite's time.
4. **Proposed config**: `commands.install`, `commands.test`, `commands.test_fast`, `commands.lint`, `commands.build`, the targeted test commands, `slots`, `test_timeout_seconds`, `budgets_usd`, `env_file`, `slot_env` and `slot_setup_command`.
5. **This machine only**: the `after_install` commands for `factory/.machine.json`. They are never committed.
6. **Repository changes**: each entry of `repo_changes` with its file and change. Say which ones apply only on a yes below, and that the rest stay in `factory/logs/doctor-proposed.patch`.
7. **Questions**: the doctor's `questions`, numbered, each with its options and the default marked. Then add these three:
   - "Documents to seed in `factory/seeds/` for `/factory:seed`?" Default: none.
   - "May this repository load the outside marketplace `artefacttech/artefactsea`?" Default: yes. No means vendor mode.
   - "Turn on Context7 for library docs? Each query's text goes to context7.com. Never put code or secrets in a query." Default: no. Yes asks for the name of the environment variable that holds the key, or none.

End with: "Answer with the numbers you want to change, or ok to accept every default."

Ask once. Wait for the answer. A follow-up question is allowed only when an answer is unclear.

When the person picks an option marked "stop" (for example "fix first" for a red suite), stop here. Write nothing. Say what to fix and that `/factory:init` runs again afterwards.

### 5. Branch

Run `git switch -c factory/init <base>`, where `<base>` is `facts.git.base.ref` from the doctor JSON, such as `origin/main`. The branch starts from the integration branch, not from the person's current branch. `factory/logs/doctor.json` is untracked and stays.

In vendor mode, follow section D now.

### 6. Write the factory files

1. Write `factory/logs/init-facts.json`. It holds only what the doctor did not decide:
   - the judgement facts of step 3;
   - `answers`: each question id from the doctor JSON with the option number the person chose. Leave out a question to take its default;
   - `seed_documents`, `vendor` (true in vendor mode), and `context7` (`{"enabled": true, "api_key_env": "<NAME>"}` only on a yes);
   - any correction the person made to a proposed value, under the fact's own key, such as `commands` or `slots`;
   - `assumptions`: one line for each judgement you made.
2. Run:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/templates/init/render.mjs" --root . --doctor factory/logs/doctor.json --facts factory/logs/init-facts.json
   ```

   - Exit 2 is a facts problem. Each problem prints as one `render:` line. Correct the facts file and run again. Nothing was written.
   - Exit 1 means a step failed. Show the error and stop.
3. Read the comment at the top of `render.mjs` only when a fact is unclear. It defines every key.

`render.mjs` writes the tree and never branches, commits, pushes or runs a test command:

- `.claude/settings.json`: the template rules with the project's commands, an allow rule for the fast test command and for each targeted test command, and the doctor's deny rules for untracked secret files. It drops a deny rule that would block a project command or hide a tracked file, and records each drop in `factory/README.md`.
- `factory/config.json` with `commands.test_fast`, `test_timeout_seconds`, `slots`, `budgets_usd`, the slot commands and the `context7` block.
- `factory/doctor.mjs`, `factory/run.sh` and the other copies, the repo-conventions skill, `factory/README.md` with the facts table and the doctor's decisions, `factory/VERSION`, the empty state, `docs/adr/README.md` and `CONTEXT.md` when missing.
- `.gitignore`: the doctor's negation lines first when the person said yes, then the factory's runtime lines, including `factory/.machine.json`.
- `factory/.machine.json` with this machine's fixes. Git ignores it.
- `factory/logs/doctor-proposed.patch` with every repository change nobody accepted.
- `factory/standard-baseline.json` on an existing repository, so the code standard counts only new violations.
- `.mcp.json` with the CodeGraph server over 300 source files, and the Context7 server when it is on, pinned to a version, with the key only from the named environment variable.
- The `CLAUDE.md` pointer, at most 3 lines.

### 7. CodeGraph

When `factory/config.json` has `"codegraph": true`, run its `codegraph_index_command` in the root. The first run downloads about 300 MB.

### 8. List every repository change

Run `git status --porcelain`. Show the person:

- every created file under `factory/`, `.claude/` and `docs/`, as one count per folder;
- every changed project file by name, with what changed: `.gitignore` lines, the `CLAUDE.md` pointer, merged `.claude/settings.json` rules, `.mcp.json` servers;
- `factory/logs/doctor-proposed.patch` and the changes in it, which nothing applied. The person applies it with `git apply factory/logs/doctor-proposed.patch` on a branch of their choice.

### 9. Commit

Run `git add -A`. Then commit with the subject `chore(factory): install the factory plugin <version>` and a body that lists the repository changes of step 8. Never add a co-author line.

### 10. Hand over

In host mode:

1. Run `git push -u origin factory/init`.
2. Write the PR body to `factory/logs/init-pr-body.md`: the confirmation screen's facts, the answers, the repository changes and the proposed patch. Run `factory/run.sh pr create --base <base branch> --head factory/init --title "Install the factory plugin <version>" --body-file factory/logs/init-pr-body.md`. It prints the PR URL.
3. Tell the person to merge it. Never merge.

In local mode, push nothing. Tell the person to merge `factory/init` into the base branch when they are ready, for example `git switch <base> && git merge factory/init`. Until then, tickets start from the local `factory/init` branch on their own, and every run takes `--local`.

Then ask the person to open `claude` once in the project root and accept the trust prompt before the first ticket. In an untrusted folder, headless sessions ignore the project's allow rules and load neither `CLAUDE.md` nor `.claude/rules/`. (Measured on Claude Code 2.1.339.)

The next step for the person is `/factory:new`. Then `factory/run.sh console` opens the board, the inbox and every ticket that waits, and `factory/run.sh watch` runs the tickets. The README section "Your day with the factory" describes the rest.

### 11. Smoke test, on request

Run it only when the person asks. Use proof runs 1, 4 and 9 of FACTORY_BUILD.md B10 with `FACTORY_BASE_BRANCH=factory/init`, as the README section "Test a change before release" describes. Write the results into the "Proof runs" section of `factory/README.md`, commit and push.

## C. --upgrade

1. Read `factory/VERSION` and the plugin version. When they are equal, stop.
2. Show the entries of `${CLAUDE_PLUGIN_ROOT}/CHANGELOG.md` between the two versions.
3. Run `git fetch origin` and `git switch -c factory/upgrade-<version> origin/<default branch>`.
4. In a vendored project, replace `vendor/claude-plugins/` with the new version first (section D step 1).
5. Run `node "${CLAUDE_PLUGIN_ROOT}/templates/init/render.mjs" --root . --mode upgrade`. It takes no facts file and no doctor file. It reads the commands and the default branch from `factory/config.json`. Show the printed lines. Exit 1 or 2 means it stopped: show the error and stop. The script refreshes `factory/run.sh` (with the version), `factory/doctor.mjs`, `factory/monitor.mjs`, `factory/confine.mjs`, `factory/services.mjs`, `factory/tickets/_TEMPLATE.md`, `factory/prices.json`, `factory/session-settings.json`, `factory/launchd/factory-watch.plist`, `factory/standard-check.mjs`, `docs/conventions/code-standard.md` and `.claude/rules/code-standard.md`. It refreshes `factory/integrations/board_sync.sh` only while it is still the placeholder.
6. The script merges new permission rules into `.claude/settings.json` as in A6. It adds rules. It never removes a rule the team added. It never adds back a template deny rule that hides a tracked file.
7. The script adds to `factory/config.json` every key the template has and the file lacks. It changes no existing value. A project upgraded from 1.3 gets `commands.test_fast` (empty), `commands.test_targeted` (`[]`), `commands.typecheck` (empty), `read_roots` (`[]`), the `merge` block (mode `manual`) and the `context7` block (off). Run `factory/run.sh doctor --no-verify` and show its proposed `commands.test_fast`, `commands.typecheck` and targeted test commands. Set them only when the person agrees. `commands.test_targeted` holds each targeted command with ` *` at the end. A project upgraded from 1.0.0 gets the `standard` block in `report` mode. A project upgraded from 1.1 gets `"git_host_url": ""`: ask for the base URL when the host is self-hosted or enterprise, and set it. A project upgraded from 1.2 gets the unattended mode keys with their defaults. The script appends the `.gitignore` lines an older project lacks: `factory/.retro.lock`, `factory/.watch.lock`, `factory/.sessions/`, `factory/.machine.json`, and `factory/logs/events.jsonl` when `factory/logs/` is not ignored.
8. The script leaves `factory/memory/`, tickets, `factory/archive/`, `factory/usage.csv`, `factory/BOARD.md`, `factory/README.md` and the `repo-conventions` skill untouched. Leave them untouched too.
9. When the script prints `factory/memory.md exists`, split that file into topic notes as FACTORY_BUILD.md B6.6 describes, write `factory/memory/INDEX.md`, run `factory/run.sh memcheck`, and delete `factory/memory.md`. The split needs judgement, so the script leaves it to you.
10. Write the new version to `factory/VERSION`. Commit, push, and open a PR with `factory/run.sh pr create`, as in A10. In local mode, push nothing. Never merge.

## D. --vendor

For a repository that may not load an outside marketplace.

1. Copy `${CLAUDE_PLUGIN_ROOT}/` to `vendor/claude-plugins/plugins/factory/`. Write `vendor/claude-plugins/.claude-plugin/marketplace.json` with name `artefactsea`, the owner from the plugin's `author`, and one plugin `factory` with source `./plugins/factory`.
2. Register and install from the copy: `claude plugin marketplace add ./vendor/claude-plugins --scope project`, then `claude plugin install factory@artefactsea --scope project`.
3. Set `vendor: true` in the facts file of A6. `render.mjs` then sets `extraKnownMarketplaces.artefactsea.source` to `{"source": "directory", "path": "./vendor/claude-plugins"}`.
4. With `vendor: true`, `render.mjs` writes `<version> vendored from <commit>` to `factory/VERSION`. The commit is `git -C "${CLAUDE_PLUGIN_ROOT}" rev-parse HEAD` when the plugin folder is a git checkout, otherwise `unknown`.

## Never

- Never merge.
- Never overwrite a file the project already has. Add to it.
- Never edit `package.json`, lockfiles, CI files or source files. Propose them in the patch.
- Never repair a red baseline during the install. Report it and let the person choose.
- Never read or print a credential.
- Never connect Jira. `factory/integrations/` holds only the placeholder.
