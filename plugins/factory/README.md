# factory plugin

The factory turns a request into tickets and runs each ticket through a production line: feature, small task or bug fix. Every line ends at one QC gate. Reviewer, security and QA check the work in parallel, then the product owner accepts or rejects it. The agent opens a PR. A human merges it. After the merge, a retro adds tests and notes to the project memory.

`FACTORY_BUILD.md` at the marketplace root is the full specification.

## Install

Run once per machine:

```
gh auth setup-git
claude plugin marketplace add artefacttech/artefactsea
claude plugin install factory@artefactsea
```

The marketplace repository is private. Claude Code clones it with your git credentials. `gh auth setup-git` makes git use your `gh` sign-in. A `GITHUB_TOKEN` variable alone does not authenticate plugin updates.

Run once per project, in the project root:

```
/factory:init
```

Open `claude` once in the project root before the first factory run, and accept the trust prompt. Headless sessions in an untrusted folder ignore the project's permission rules.

## Normal mode and vendor mode

- **Normal mode.** The project loads the plugin from the `artefactsea` marketplace. `/factory:init` adds `enabledPlugins` and `extraKnownMarketplaces` to the project's `.claude/settings.json`, so teammates are offered the plugin when they open the project.
- **Vendor mode.** For a client repository that blocks outside tooling, run `/factory:init --vendor`. It copies the marketplace and the plugin into `vendor/claude-plugins/`, registers that folder as a project marketplace, and installs the plugin from it. `factory/VERSION` records the version and the source commit.

## Release a version

1. Merge the change on `main` of `artefacttech/artefactsea`.
2. Run the tests: `node --test "plugins/factory/tests/*.test.mjs"`. Run them by path, because the copied Cloudflare skill has test files of its own.
3. Run `claude plugin validate plugins/factory` and `claude plugin validate .`.
4. Raise `version` in `plugins/factory/.claude-plugin/plugin.json`. Never set a version in `marketplace.json`.
5. Add a `CHANGELOG.md` entry. For a promotion PR, write its PR number, for example `(#12)`, and never the project name.
6. Tell the teams. Auto-update is off for private marketplaces, so each engineer runs `claude plugin update factory@artefactsea`, then `/factory:init --upgrade` in each project.

When prices change, update `templates/prices.json` with its source URL and date, and release a version.

## Review a promotion PR

A project retro drafts a promotion PR on branch `promote/<project>-<id>`. Before you merge:

- Check the diff for client names, product names, domain terms and project paths. Ask for a neutral rewrite when one appears.
- Check that the rule is general: it must help any project, not one codebase.
- Keep the change to the smallest rule line in the matching skill.
- After the merge, add the CHANGELOG line with the PR number and release a version. The project's next retro marks the lesson "promoted in <version>".

## How projects upgrade

`/factory:init --upgrade` compares `factory/VERSION` with the installed plugin, shows the CHANGELOG entries in between, refreshes `factory/run.sh`, the ticket template, `prices.json`, `session-settings.json` and the launchd template, and adds new permission rules and config keys. It leaves memory, tickets, the archive, usage and `repo-conventions` untouched, and opens a PR.

## Test a change before release

Point a project at your working copy instead of the installed plugin:

```
FACTORY_PLUGIN_DIR=/path/to/artefactsea/plugins/factory factory/run.sh sequential
```

`run.sh` passes `--plugin-dir` to each ticket session and allows reads in that folder.

## Code standard (1.1.0)

The plugin enforces a code standard: monorepo by default, a single-service variant, language profiles, and pass/fail checks.

| Part | Where |
|---|---|
| The factory edition of the standard, with its changes from the source and their reasons (section 12) | `standards/code-standard.md` |
| Short index the architect, planner, coder and reviewer preload | `skills/code-standard/` |
| Judgement checks for the reviewer | `skills/standard-review/` |
| Mechanical checks, one pass or fail per check | `templates/standard-check.mjs`, copied to `factory/standard-check.mjs` |
| New repository or missing layout pieces | `/factory:scaffold <typescript|python|java|go> [--single-service]` |
| Rules file for people's own sessions | `templates/rules/code-standard.md`, copied to `.claude/rules/` |

Modes, set per project in `factory/config.json`:

- `report` is the default for an existing repository. Failures are listed and never block.
- `gate` is the default for a repository made by `/factory:scaffold`. A new failure fails the QC gate, and the commit guard checks commit titles.
- `off` runs nothing.

TypeScript and Python are full profiles. Java and Go are drafts: they get rules and a scaffold, but their failures never block a gate.

Agents get the standard through skills, because skills load in every session. `.claude/rules/` loads in a headless session only after someone accepts the folder's trust prompt.

## Git hosts (1.2.0)

The factory works with five git hosts. `git_host` in `factory/config.json` names the host. `git_host_url` holds the base URL of a self-hosted or enterprise host and stays `""` for the public ones. `/factory:init` reads both from `git remote get-url origin` and asks when the host is not a public one.

| `git_host` | Hosts | Needs installed | Credential |
|---|---|---|---|
| `github` | github.com, GitHub Enterprise | `gh` | `gh auth login` (`--hostname` for Enterprise) |
| `gitlab` | gitlab.com, self-hosted GitLab | `glab` | `glab auth login` (`--hostname` for self-hosted) |
| `bitbucket` | Bitbucket Cloud, Bitbucket Data Center | git and Node only | the HTTPS credential git push uses, from git's credential helper |
| `azure` | Azure Repos (dev.azure.com, visualstudio.com), Azure DevOps Server | `az` with the `azure-devops` extension | `az login`, or `az devops login` with a PAT |
| `gitea` | Gitea, Forgejo | git and Node only | the HTTPS credential git push uses, from git's credential helper |

Agents and skills never call `gh`, `glab`, `az` or a host API. They call the adapter in `factory/run.sh`:

| Command | Output |
|---|---|
| `run.sh pr create --base B --head H --title T --body-file F` | The PR URL. An open PR for H answers with its URL instead of a second PR |
| `run.sh pr view <branch or PR URL>` | `{"url","state","number"}`, state `OPEN`, `MERGED` or `CLOSED`. Exit 1 and no output when there is no PR |
| `run.sh pr comments <branch or PR URL>` | One block per review comment: `[author] file:line` or `[author]`, then the text |
| `run.sh pr repo` | What the adapter read from the config and the origin URL, for checks |

Exit 2 means a usage, configuration or host error, with the reason on stderr. The merge check in `run.sh sequential`, `parallel` and `status` uses the same adapter.

Safety:

- No verb merges, closes, approves or deletes. A person merges every PR.
- In a ticket session (`FACTORY_TICKET` set), `pr create` refuses any head other than `factory/<ticket>`. In local mode it refuses every PR.
- A PR URL must sit on the configured host and name the configured repository, so a ticket file cannot send the credential elsewhere. The REST adapters refuse redirects and next pages on another origin.
- The REST adapters take the credential from `git credential fill`, never from an environment variable. Ticket sessions cannot read it: the session rules deny `Bash(git credential *)`, and the guard denies `git credential`.
- In ticket sessions the guard denies `gh`, `glab`, `tea`, `gt`, `az repos`, `az devops`, and `curl` or `wget` to a git host, and names `run.sh pr` instead. The project rules deny the merge commands of every host CLI.
- Pushes and `run.sh pr` run outside the Bash sandbox through `excludedCommands`, so the sandbox allows no git host. It allows the package registries only.

What each adapter calls, checked against the documentation on 2026-12-09:

- **github**: `gh pr create`, `gh pr view --json url,state,number`, `gh pr list --head --state all`, and `gh api repos/{owner}/{repo}/pulls/{n}/comments` for inline comments. `--repo HOST/OWNER/REPO` and `GH_HOST` select the host. Sources: https://cli.github.com/manual/gh_pr_create, https://cli.github.com/manual/gh_pr_view, https://cli.github.com/manual/gh_pr_list, https://cli.github.com/manual/gh_api, https://cli.github.com/manual/gh_help_environment, https://docs.github.com/en/rest/pulls/comments, https://docs.github.com/en/graphql/reference/pulls (`PullRequestState`).
- **gitlab**: `glab mr create --source-branch --target-branch --title --description --yes --no-editor`, then `glab api` on `projects/:id/merge_requests` and `.../discussions`. `glab mr view` takes an ID or a branch and no URL, so the adapter reads the state through the API. `GITLAB_HOST` and `--hostname` select the host. Sources: https://docs.gitlab.com/cli/mr/create/, https://docs.gitlab.com/cli/mr/view/, https://docs.gitlab.com/cli/api/, https://docs.gitlab.com/cli/connection/, https://docs.gitlab.com/api/merge_requests/, https://docs.gitlab.com/api/discussions/.
- **azure**: `az repos pr create`, `az repos pr show`, `az repos pr list --status all`, and `az devops invoke --area git --resource pullRequestThreads` for comments. `--org`, `--project` and `--repository` come from the remote. Status `active`, `completed` and `abandoned` map to `OPEN`, `MERGED` and `CLOSED`. Sources: https://learn.microsoft.com/en-us/cli/azure/repos/pr, https://learn.microsoft.com/en-us/cli/azure/devops, https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-request?view=azure-devops-rest-7.1, https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-request-threads/list?view=azure-devops-rest-7.1.
- **bitbucket, Cloud**: `https://api.bitbucket.org/2.0/repositories/{workspace}/{repo}/pullrequests` (create, list with a repeated `state`, get) and `.../pullrequests/{id}/comments`. `DECLINED` and `SUPERSEDED` map to `CLOSED`. Sources: https://dac-static.atlassian.com/cloud/bitbucket/swagger.v3.json (the developer.atlassian.com pages render only with JavaScript), https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/.
- **bitbucket, Data Center**: `{base}/rest/api/1.0/projects/{key}/repos/{slug}/pull-requests` (create with `fromRef` and `toRef`, list with `at`, `direction=OUTGOING` and `state=ALL`, get) and `.../pull-requests/{id}/activities` for comments. The base is `git_host_url`, or the https remote before `/scm/`. Sources: https://docs.atlassian.com/bitbucket-server/rest/7.21.0/bitbucket-rest.html, https://dac-static.atlassian.com/server/bitbucket/9.6.swagger.v3.json, https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html.
- **gitea**: `{base}/api/v1/repos/{owner}/{repo}/pulls` (create, list with `state=all`, get), `.../pulls/{n}/reviews`, `.../reviews/{id}/comments` and `.../issues/{n}/comments`. `merged: true` means `MERGED`. Sources: https://gitea.com/swagger.v1.json, https://docs.gitea.com/development/api-usage.
- **Credentials**: https://git-scm.com/docs/git-credential. The adapter sets `GIT_TERMINAL_PROMPT=0` and an empty `GIT_ASKPASS`, so a missing credential fails at once instead of waiting for input.

Known limits of the adapter:

- No adapter ran against a real account. The tests use fake `gh`, `glab` and `az` programs and a local server that fakes the Bitbucket and Gitea APIs.
- The `az devops invoke` area `git` and resource `pullRequestThreads` are not in the documentation. `pr comments` on Azure stays unproven until it runs against a real organization.
- `az repos pr create` takes the description one line per argument. The adapter escapes a line that starts with `-` and has no space, and shortens a description over 4000 characters. That limit comes from the Azure DevOps web form, not from the REST documentation.
- Bitbucket Cloud API tokens: git takes the Bitbucket username with the token, and the REST API takes the Atlassian account email or a Bearer token. The adapter sends Basic auth first and retries with Bearer on HTTP 401. A credential with the user `x-token-auth` or `x-bitbucket-api-token-auth` goes as Bearer at once.
- The Bitbucket Cloud spec does not list the `q` filter for the pull request list. The adapter sends it, falls back to the full list on HTTP 400, and always checks the branch itself.
- Bitbucket Data Center project and repository tokens work with Bearer. Its documentation contradicts itself on Basic auth with `x-token-auth`. Project keys go out in upper case.
- Forgejo is treated as Gitea. No Forgejo server was tested. A Gitea review comment's `position` is printed as its line number.
- `gh` and `glab` lists stop at 100 PRs per branch and 100 comments. The REST adapters read at most 50 pages.
- An ssh remote on a self-hosted host needs `git_host_url`. The REST adapters need an HTTPS credential in git's helper even when git pushes over ssh. A helper that stores credentials per path (`credential.useHttpPath`) is asked without a path.
- `tea` is archived, and its pull request aliases were not checked. The project rules deny every `tea pr`, `tea pull` and `tea pulls` command, and `gt pr merge` for its successor (https://about.gitea.com/products/tea/).

## Unattended mode (1.3.0)

`factory/run.sh watch` runs the factory on its own. It is a fixed loop in `run.sh`. No model decides what runs next, and no outside tool is needed. A person still merges every PR.

### What a tick does

A tick runs at start, then every `watch_interval_seconds` from `factory/config.json` (default 300) or `--interval <seconds>`.

1. **Merge check.** It reads every open ticket PR through the host adapter. A merged PR sets its ticket `merged` and marks every other open ticket PR `stale`.
2. **Checkout sync.** It fast-forwards the main checkout to `origin/<default branch>`. See below.
3. **Retro.** It starts one retro for a merged ticket when `auto_retro` allows it. See below.
4. **Free slots.** It starts every startable ticket that fits a free slot, with the rules of `parallel`: dependencies merged, no shared expected file, one `exclusive` ticket at a time, `slots.count`, the budgets and the 3-round limit. It never waits for a running session.
5. **Board.** It rewrites `factory/BOARD.md`.
6. **Sleep.** A session that ends wakes the loop early, so a free slot fills at once.

Each event is one line on stdout and in `factory/logs/watch.log`. A repeated wait, such as a skipped sync, is logged once until its reason changes.

Options:

- `--once` runs one tick, then waits for the sessions it started. Use it from cron and in tests.
- `--local` runs tickets in local mode and starts no retro.
- `--print-launchd` prints the launchd agent. See below.

### Checkout sync

The sync replaces the manual pull after a merge. It runs only when the main checkout is on the default branch and `origin/<default branch>` is a fast-forward of it.

1. It saves the rows of the local `factory/usage.csv`.
2. It restores `factory/BOARD.md` and `factory/usage.csv` to HEAD.
3. It fast-forwards.
4. It adds back every saved row the new `usage.csv` lacks, under the same header, with no duplicates. A row's identity is ticket, session, agent id and model. The local copy of a row wins, because the usage hook rewrites a run's rows in place.
5. It rebuilds the board.

A change to any other tracked file skips the sync, and the log names the files. The sync never stashes, resets or forces. It holds the usage hook's lock while it replaces `usage.csv`. When the fast-forward fails, it writes the saved `usage.csv` back.

### Automatic retro

`auto_retro` in `factory/config.json` is `true` by default. A tick starts a retro for the first ticket with status `merged` and no archive copy, when both hold:

- no retro runs, and `factory/.retro.lock` is free;
- no `factory/retro-*` or `factory/seed-*` branch on the remote has an open PR. The tick lists the branches with `git ls-remote` and asks the adapter for each PR. An open retro or seed PR changes `factory/memory/`, so the next retro waits for its merge.

The retro runs as `factory/run.sh retro <id>`. A person can run that command too. `run.sh` does the mechanical parts in code:

- It takes `factory/.retro.lock`, with its pid, so a dead owner's lock is taken over.
- It creates `factory/retro-<id>` from `origin/<default branch>` in `../factory-worktrees/<repository>/retro-<id>`, writes the slot env file for slot `slots.count + 1`, and runs the install command.
- It copies `factory/usage.csv` into the worktree, and writes a board there that shows the ticket done.
- It starts `claude -p "/factory:retro <id>"` in the worktree. The settings come from `session-settings.json` like a ticket session's: the same sandbox, the retro worktree as the write area, and the `retro` block, which allows `factory/memory/` and `factory/archive/` in the worktree only. The session gets `FACTORY_TICKET=retro-<id>`, so `run.sh pr create` accepts only the head `factory/retro-<id>`, and `FACTORY_RETRO=1`. Its budget is `retro_budget_usd` (default 1.00 USD).
- After the session it sets the ticket `done` in the main checkout when the retro PR exists, removes the worktree and releases the lock. The branch stays for the PR.

The session does the learning: the merge check, regression tests, memory lines, promotion drafts, the archive copy, `memcheck`, the commit, the push and `run.sh pr create`. The guard lets it write its worktree, `factory/memory/` and `factory/archive/<id>.md` there, and its own logs `retro-<id>*` and `promotion-<id>*`. Nothing else.

A retro that ends without a PR leaves the ticket `merged`. The watcher does not repeat it. A closed retro PR also stops the next try. Both need a person.

### Start it in a terminal

```
factory/run.sh watch
```

- One watcher runs per checkout. `factory/.watch.lock` holds its pid. A second watcher exits with code 1. A lock whose pid no longer runs is taken over.
- `sequential` and `parallel` refuse to start next to a live watcher, because both would start the same ready ticket.
- The first Ctrl-C or SIGTERM stops new work and waits for the running sessions. The sessions run in their own process group, so the Ctrl-C reaches only `run.sh`. A second signal ends the sessions, sets their tickets `needs-human`, releases the locks and exits.

The project rules allow `Bash(factory/run.sh watch *)` for the person. Sessions never get it: `run.sh` drops that rule from the project rules it copies into a session, `session-settings.json` denies `run.sh watch` and `run.sh retro`, and the guard denies both. `run.sh watch` and `run.sh retro` also refuse to run when `FACTORY_TICKET` is set.

### Start it with launchd (macOS)

```
factory/run.sh watch --print-launchd
```

It prints a filled copy of `templates/launchd/factory-watch.plist` on stdout and the `launchctl` commands on stderr. It writes nothing into `~/Library` and loads nothing.

- `WorkingDirectory` is the main checkout. `ProgramArguments` is `<checkout>/factory/run.sh watch`, plus `--interval` and `--local` when you print with them.
- `PATH` holds the folders of `claude`, `git`, `node` and the host CLI (`gh`, `glab` or `az`) found at print time, then the system folders. launchd does not read your shell profile.
- `RunAtLoad` and `KeepAlive` are on, with a 60-second `ThrottleInterval`. Output goes to `factory/logs/watch.stdout.log` and `factory/logs/watch.stderr.log`.

Save it and load it yourself:

```
factory/run.sh watch --print-launchd > ~/Library/LaunchAgents/com.factory.watch.<folder>.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.factory.watch.<folder>.plist
```

Stop it with `launchctl bootout gui/$(id -u)/com.factory.watch.<folder>`. Print the plist again after you move the checkout or install a tool elsewhere.

### Notifications

`notify_command` in `factory/config.json` is `""` by default. When it is set, `run.sh` runs it through `/bin/sh` in the main checkout on these events:

| `FACTORY_EVENT` | When |
|---|---|
| `needs-human` | A ticket enters `needs-human`, set by `run.sh`, the session or the usage hook |
| `pr-opened` | A ticket session opened a new PR |
| `retro-pr-opened` | A retro session opened its PR and the ticket is `done` |
| `retro-failed` | A retro stopped without a PR |

The command gets `FACTORY_EVENT`, `FACTORY_TICKET_ID`, `FACTORY_STATUS`, `FACTORY_REASON` and `FACTORY_URL` in its environment. `run.sh` never puts these values into the command text, so a reason cannot inject a command. Quote them in your command, as below. A failing or hanging command is logged and stopped after 30 seconds. It never stops the factory. The sequential and parallel runs notify too.

A macOS notification. The values go to AppleScript as arguments, never as script text:

```json
"notify_command": "osascript -e 'on run argv' -e 'display notification (item 2 of argv) with title (item 1 of argv)' -e 'end run' \"factory $FACTORY_EVENT $FACTORY_TICKET_ID\" \"$FACTORY_REASON $FACTORY_URL\""
```

A Slack message. `factory/config.json` is committed, so the webhook URL stays in your own script outside the repository:

```json
"notify_command": "$HOME/bin/factory-notify"
```

```sh
#!/bin/sh
# ~/bin/factory-notify. The webhook URL lives in a file only you can read.
webhook=$(cat "$HOME/.config/factory/slack-webhook")
node -e 'const e = process.env; process.stdout.write(JSON.stringify({ text: `factory ${e.FACTORY_EVENT} ${e.FACTORY_TICKET_ID} ${e.FACTORY_STATUS}: ${e.FACTORY_REASON} ${e.FACTORY_URL}` }))' |
  curl -sS --fail -X POST -H 'Content-Type: application/json' --data-binary @- "$webhook"
```

`node` builds the JSON, so a quote in a reason cannot break the message.

### What still needs a person

- Merging every PR: ticket PRs, retro PRs, seed PRs and promotion PRs. The watcher never merges.
- Tickets in `needs-human`. Read the reason, fix the cause and set `status: ready`. The next tick picks the ticket up.
- Seed approvals. `/factory:seed` runs in an interactive session, and its PR waits for a person. Retros wait while it is open.
- A retro that ended without a PR, or whose PR was closed. Fix the cause and run `factory/run.sh retro <id>`, or set the ticket `done`.
- Local changes to tracked files in the main checkout. They block the sync until you commit or discard them.
- A merged change to `factory/run.sh` or `factory/config.json`. The log asks for a restart of the watcher, which reads both only at start. `launchctl kickstart -k gui/$(id -u)/com.factory.watch.<folder>` restarts the agent.
- Local-mode tickets. Their PR body is a file, so no merge check sees them.
- `factory/run.sh cleanup` after retro PRs merge. The watcher removes no ticket worktree.

### Limits

- A watcher killed with SIGKILL, or a crash of the machine, can leave tickets in `running` or `qc-gate` with no session. The next watcher does not restart them. Set them back to `ready`.
- A pid that the system reuses for another process keeps a dead watcher's lock alive. Delete `factory/.watch.lock` when no watcher runs.
- `launchctl bootout` sends SIGTERM and kills the watcher 20 seconds later, launchd's default `ExitTimeOut`. The sessions it started run on alone, without the follow-up of `run.sh`: no `needs-human` on a session that ends mid-line, and no notification. Stop the agent while the board shows no running ticket.
- The loop ran only against the fake `claude` and the fake `gh` of the tests. See the CHANGELOG for what a live run must still prove.

## Watching the agents

Three commands show a person that the agents work: `top`, `follow` and `monitor`. They live in `factory/monitor.mjs`, and `run.sh` hands them over. They read the ticket files, the ticket logs, `factory/usage.csv` and the lock files. They write nothing and start no session. They refuse to run inside a factory session.

### top

```
factory/run.sh top
```

A full-screen dashboard. It redraws every 2 seconds and fits the terminal width. It restores the terminal when it exits, also on Ctrl-C.

- The header shows the project, the time, whether the watcher in `factory/.watch.lock` runs, today's spend from `factory/usage.csv`, and the tickets per status.
- One row per ticket that is not `done` or `merged`, running tickets first. A row shows the line, the status, the agent at work, its latest action in plain words, how long ago that was, the elapsed time, the gate round, the cost so far and the PR.
- The agent at work is the newest agent the main session launched whose report has not arrived, else `main`. `qa +2` means two more agents work next to it, as in the gate.
- The latest action reads like `Bash: npm test`, `Read src/routes.js` or `running tests: npm test`. The last one is a test command that has not returned yet.
- `●` marks a ticket whose log changed in the last minute. `!` marks a `running` or `qc-gate` ticket whose log has been silent for over 10 minutes, or that has no log.
- A `needs-human` row shows the first line of its reason. A `pr-open` row shows how its last session ended.
- The last 8 lines of `factory/logs/watch.log` follow the table, when a watcher has run.
- `q` quits. A number opens that ticket in `follow`. `q` there comes back to `top`.

`factory/run.sh top --once` prints one frame and exits. So does `top` when its output goes to a pipe. `--width <columns>` sets the width of that frame. Narrow terminals drop the PR column first, then the line, the gate round, the elapsed time, the cost and the time since the action.

### follow

```
factory/run.sh follow T-013
factory/run.sh follow T-013 --from-start
```

A live stream of one ticket log, like `tail -f`. Each event is one line: the time, the agent in its own color, and what happened. The agent launches with its task, each tool call, the agent reports with their first line, the gate verdicts and the session result with its cost:

```
23:34:29  reviewer   launched: Review T-013 round 1
23:34:31  security   launched: Security check T-013 round 1
23:34:32  qa         launched: QA T-013 round 1
23:34:35  qa         Bash: npm test
23:34:36  security   finished: security: PASS
23:34:43  qa         finished: qa: PASS
23:34:45  reviewer   finished: reviewer: PASS
23:34:53  po         launched: PO acceptance T-013
23:35:01  po         finished: po: ACCEPT
```

- Without `--from-start` it prints the last 30 events, then follows.
- It stops at the session's result line, so it also prints a finished log and exits. `--follow` keeps watching for the next session of the ticket, as after a rerun.
- It also stops when the ticket no longer runs and its log has been quiet for a minute.
- A failed tool call or a denied one prints its first line. Tool results never print.
- `follow retro-T-012` follows a retro session.

### monitor

```
factory/run.sh monitor
```

With tmux, `monitor` opens the tmux session `factory-<project folder>`, or attaches to it when it runs. The first pane runs `top`. Each `running` or `qc-gate` ticket gets a `follow` pane. A small loop in the session's second window, `panes`, reads the tickets every 3 seconds. It opens a pane when a ticket starts and closes it when the ticket leaves `running` and `qc-gate`. A pane you close stays closed while its ticket runs. `q` in `top` ends the session. Detach with Ctrl-b d, and run `monitor` again to come back.

Without tmux, `monitor` prints one line with the install command and runs `top`. Install tmux:

- macOS: `brew install tmux`
- Debian and Ubuntu: `sudo apt install tmux`
- Fedora: `sudo dnf install tmux`

### How it reads the logs

- A ticket log is the `stream-json` output of `claude -p`. Each run appends a session to it.
- The main session launches agents with the Agent tool. A subagent's events carry `parent_tool_use_id`, the id of that Agent call. Its report is the tool result of the same call.
- `top` keeps a file offset per log and reads only the new bytes, so a redraw stays cheap with many tickets.
- A partial last line waits for its newline. A line that is no JSON, such as a warning on stderr, prints as `stderr`. Unknown event types print nothing. A line over 16 MiB is skipped.
- Logs from older plugin versions work: the `Task` tool name, subagent events without a launch line, and several sessions in one log.

### Limits

- The cost column is `cost_usd` of the ticket. The usage hook updates it when an agent finishes, so the main session's share arrives at its end.
- Today's spend counts the `usage.csv` rows that finished today, local time.
- The tests ran `top`, `follow` and `monitor` against recorded logs and a fake `tmux`. See the CHANGELOG for what a live run must still prove.

## Models

| Tier | Model | Agents |
|---|---|---|
| Large | `claude-opus-5-5` | architect, planner, coder |
| Small | `claude-sonnet-5-5` | reviewer, security, qa, po |

## Assumptions

- The marketplace lives at `artefacttech/artefactsea`. Its name is `artefactsea`, so the install ID is `factory@artefactsea`.
- The version lives only in `plugins/factory/.claude-plugin/plugin.json`. The marketplace entry has no version, because two copies produce a mismatch warning.
- The pilot project is `artefacttech/pilot-repo`, a receipts API built for this purpose.
- Third-party skills come only from the source repositories in `SOURCES.md`, never from copies installed on a developer machine.
- Factory headless sessions load project settings only (`--setting-sources project,local`). A developer's own plugins and hooks stay out of ticket runs.
- Sequential runs also use a worktree, one ticket at a time. In the main checkout, a coder's `git add -A` would sweep `factory/usage.csv` and `factory/BOARD.md` into the ticket branch.
- The ticket main session runs on `claude-sonnet-5-5` (`main_model` in `factory/config.json`). It coordinates and copies verdicts. The coding and judgment happen in the agents.
- Permissions are split. `templates/settings.json` holds the project-wide rules from B4. `templates/session-settings.json` holds the rules that apply only during ticket runs, because they would otherwise block `/factory:init --upgrade` and `/factory:retro` in interactive sessions.
- Force pushes are allowed only as `git push --force-with-lease origin factory/*`, so a stale ticket can update its PR after a rebase. Pushes to the default branch and `+refspec` pushes are denied.
- Plugin agents preload skills by their `factory:` names. A probe on Claude Code 2.1.339 showed that plain names load as well.
- The usage hook reads the token counts in transcript files, which the Claude Code docs call internal. `factory/run.sh report` compares its totals with the `total_cost_usd` each session reports, so a format change shows up as a difference.

## Differences from FACTORY_BUILD.md

Each one follows the current Claude Code documentation or a fault the proof runs found.

| Area | Guide | This plugin | Why |
|---|---|---|---|
| Manifest | `owner` in plugin.json | `author`; `owner` only in marketplace.json | The manifest has no `owner` field |
| Permissions | One list in `templates/settings.json` | Project rules in `templates/settings.json`, ticket-run rules in `templates/session-settings.json` | "During ticket runs" rules would block `/factory:init --upgrade` and `/factory:retro` |
| Trust | Not covered | `run.sh` copies the project's rules into each session's `--settings` | Headless sessions in an untrusted folder ignore project allow rules |
| Force push | All force pushes denied | `git push --force-with-lease origin factory/*` allowed | A stale ticket must update its PR after a rebase |
| Gate agents | Review the diff | Read `factory/logs/<id>-round<N>.diff` | They have no Bash, so they cannot run `git diff` |
| qa | "Run the test command" | Bash, limited by `guard.sh` to the test and lint commands and read-only commands | Agent tool lists cannot narrow Bash |
| Project files | B2.2 | Adds `factory/config.json`, `factory/session-settings.json`, `factory/audits/` | Scripts need the commands; B7.6 writes audits |
| Hooks | `guard.sh`, `usage.sh` | Same entry points, logic in `guard.mjs` and `usage.mjs` | Hook input is JSON; Node is already required |
| usage.csv | 10 columns | Adds `agent_id`, `cache_create_1h`, `cost_usd` | Reruns replace their row; 1-hour cache writes cost more |
| Usage source | Transcripts | Transcripts, plus a sweep of killed subagents and a cross-check with `total_cost_usd` | The transcript format is undocumented; a budget stop kills subagents before they report |
| Worktrees | `../factory-worktrees/<id>` | `../factory-worktrees/<repository>/<id>` | Projects in the same parent folder collided on T-001 |
| Sequential runs | Main checkout | A worktree, one ticket at a time | `git add -A` would commit factory state into the ticket |
| Retro | Main checkout | Its own worktree | The main checkout keeps its runtime files |
| Commands in skills | Variables | Literal values | Permission rules match the literal text; `$VAR` commands are denied |
| Main session model | Not set | `claude-sonnet-5-5` | It coordinates; the agents do the work |
| /factory:init | Runs anywhere | Interactive session only | Headless sessions cannot approve writes under `.claude/` |
| Vendor mode | Relative marketplace path | Relative path written by hand | `claude plugin marketplace add` stores an absolute path |
| ticket-splitting source | `to-issues` | `to-tickets` | Upstream merged `to-issues` into `to-tickets` |
| Timestamps | Each agent records its start and end | `usage.sh` writes agent rows on SubagentStart and SubagentStop; the main session writes only `rebase` and `pr` | A budget stop left T-001 without gate end times and a po row |
| Slot databases | Create and remove a database per slot | `slot_setup_command` and `slot_teardown_command` in `factory/config.json`, with `{slot}` and `{port}` | One mechanism for any database; file databases inside the worktree need neither |
| CodeGraph tools in agents | Tool names | `mcp__codegraph__*` | One rule covers all 8 tools and survives renames between versions |
| Secret files | `.env*` denied except the worktree's own env file | That env file is denied too | Agents never need it; tests load it through the test command |
| Bash write leaks | Scope guard on edits and writes (B4) | Ticket sessions also run Bash in Claude Code's OS sandbox, the `sandbox` block of `templates/session-settings.json`. Commands and the programs they start write only in the worktree, the ticket file, `factory/logs` and the temp folders, reach only the npm, PyPI and Go registries, and cannot retry outside the sandbox. `"sandbox": false` in `factory/config.json` turns it off | The guard and the permission rules read only the command text, so `sed -i`, `node -e` or a test could write anywhere and read secret files |
| Git host | `gh` or `glab` (B4, B8) | One adapter, `factory/run.sh pr`, for GitHub, GitLab, Bitbucket, Azure DevOps and Gitea. Agents and skills never call a host CLI or API | Projects live on more hosts than GitHub and GitLab, and one adapter keeps the no-merge rule in one place |
| Gate round limit | The main session sets `needs-human` when `loop_count` reaches 3 (B6) | Also enforced in code: the guard hook denies a fourth coder launch, and `run.sh` stops a session that ends at `loop_count` 3 and refuses to restart such a ticket | The model counted the rounds itself, and no proof run reached 3, because the coder stops early on a failure it cannot fix |
| /factory:init check | Check that the plugin is enabled | No separate check | The command exists only while the plugin is enabled |
| Promotion | A5: the retro opens a promotion PR | The retro prints the commands (B6.7) | B6.7 step 4: a person checks the draft for client data first |
| Orchestration | A person runs `run.sh` and `/factory:retro` after each merge (B8) | `run.sh watch`: a fixed loop that checks merges, pulls the main checkout, starts retros through `run.sh retro` and fills free slots | `run.sh` stopped at "no startable ticket left", and every merge needed a person to rerun it, run the retro and pull |

## Known limits

The Bash sandbox in ticket sessions (`"sandbox": true`, the default):

- It covers Bash commands and the programs they start. Claude's file tools follow the permission rules. Hooks run outside it, the commit guard's test run included.
- It blocks only the secret files that a `Read` deny rule names. The project rules name `.env*`, `*.pem`, `*.key`, `~/.ssh`, `~/.aws`, `~/.azure`, `~/.git-credentials`, `~/.config/gh`, `~/.config/glab-cli` and `~/.config/tea`. Other credential files, such as `~/.npmrc` or `~/.netrc`, stay readable. A test that loads the slot's `.env` reads nothing inside the sandbox.
- `git push` to `factory/*` and `<FACTORY_HOME>/factory/run.sh pr ...` run outside the sandbox, through `excludedCommands`. Only the bare command with the absolute path matches: a compound such as `run.sh pr view ...; echo $?`, a relative path or a `$FACTORY_HOME` path stays sandboxed and fails. The guard hook denies such a command before it runs and tells the session to run it alone. Inside the sandbox, git's credential helpers cannot read the credentials. A git hook that a project keeps in the worktree, for example through husky's `core.hooksPath`, runs unsandboxed during that push.
- A `git fetch` inside the session cannot authenticate to a private repository, and a rebase inside it cannot write `.claude/`. So sessions never fetch or rebase. `run.sh` fetches before each session and rebases a stale ticket before its session starts. A rebase that stops on conflicts stays in progress for the coder to finish. When the base moves during a session, the session marks the ticket stale and `run.sh` rebases it on the next run.
- Claude Code keeps a command with a quoted name sandboxed even when `excludedCommands` lists it. The ticket skill writes the board command without quotes. `run.sh` also refreshes `BOARD.md` every `FACTORY_WATCH_SECONDS` while a session runs.
- `sandbox_env` moves the npm, uv and Go build caches to the temp folder. Tools that keep other state in the home folder, such as Gradle, fail. On macOS, `run.sh` sets `"allowLocalBinding": true` so tests can start a server on localhost. That also lets sandboxed commands reach any service listening on localhost, and an unauthenticated one, such as a debugger, can act for them outside the sandbox. Set `"sandbox_local_binding": false` in `factory/config.json` when the tests need no port.
- Only the hosts in `allowedDomains` answer: the npm, PyPI and Go registries. No git host is among them, so a dependency fetched from a git URL fails inside the sandbox. A private registry or a test that calls another host needs its host in `factory/session-settings.json`. Repository settings cannot widen the sandbox, because `"allowUnsandboxedCommands": false` passed with `--settings` makes it admin-required. `/factory:init --upgrade` replaces that file, so record such changes.
- The proxy checks host names only. A script can still send data to an allowed registry host.
- On Linux and WSL2 the sandbox needs `bubblewrap` and `socat`. With `failIfUnavailable`, a session that cannot start the sandbox exits at once, and the ticket goes to `needs-human`.
