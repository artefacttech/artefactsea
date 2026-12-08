# Changelog

## Unreleased

A person answers the factory with commands. Before, continuing a needs-human ticket meant hand-editing its YAML, a local merge was never seen, and a session could read other projects on the machine.

- New `factory/run.sh inbox [--json]`: needs-human tickets with their reason split into question, recommended action and options, open PRs to review, tickets that wait for a merge, and the daily cap, each with the commands that answer it. `--json` prints `{"items":[...],"health":{...}}`, the contract `/factory:inbox` reads. The README section "Answering the factory" lists the keys.
- New `factory/run.sh resume <id> [--budget <usd>] [--add-budget <usd>] [--note <text>] [--reset-loops]`. It sets `ready`, or `stale` when the PR's base moved, applies the budget, resets `lost_sessions`, writes the note to the Work log as `- person <time>: <note>` and marks the reason resolved. It refuses a budget at or under the cost and `loop_count` 3 without `--reset-loops`. A `pr-open` ticket with a note goes back for changes, which gives local mode a review path. The same call twice changes nothing. It only reads git.
- New `factory/run.sh split <id> --criteria AC2[,AC3]`: moves criteria into a new ticket that depends on the source and prints its id.
- New `factory/run.sh review <id>`: the PR description, the gate per round, the diffstat, and the diff, worktree and merge commands a person runs. `run.sh` never merges.
- The merge check sees local-mode merges: `factory/<id>` in `origin/<base>` after a fetch, or in the local base branch without an origin. Dependents start and other open PRs go stale, as for a host PR. Quoted `pr:` values work everywhere.
- While the default branch has no `factory/run.sh` and the local `factory/init` branch has it, tickets start from `factory/init`. `run.sh status` shows the base. Nobody needs `FACTORY_BASE_BRANCH`.
- New config keys `commands.test_fast` (default `commands.test`), `commands.test_targeted` (permission patterns, default `[]`) and `commands.typecheck` (a string or a list). The coder and the commit guard use the fast command, qa and the gate the full one. Sessions and qa may run all of them.
- Read guard. A new `Read|Grep|Glob` hook and the Bash guard deny reads outside the worktree, `factory/` of the main checkout, the plugin, the temp folder, toolchain caches and system folders. New config key `read_roots` adds folders.
- Every needs-human reason `run.sh` and the usage hook write names the `resume` or `split` command. The `ticket` skill asks for the same, reads a person's note first, and names the fast test command to the coder.
- `run.sh top` shows `local` in the PR column for a local PR, and calls an agent whose launch it cannot see `agent?`, never `general-purpose`.
- `resume` and `split` are for a person: the session rules and the guard deny them in sessions.
- New `/factory:inbox`: one conversation for everything that waits on a person. Before, a person read the ticket's YAML, decided, edited it by hand, rebased the branch and reran a script. The inbox reads `factory/run.sh inbox --json` and takes the items most urgent first: needs-human, review, blocked, cap. For each it shows at most five plain lines with the cost against the budget, asks with AskUserQuestion with the advice first, and carries out the answer only through `run.sh doctor --fix`, `split`, `resume` and `review`. It never merges, pushes, rebases or commits, and never edits a ticket file. The README section "The inbox" has an example from the T-002 proof run.
- `/factory:new` and `ticket-splitting` check every acceptance criterion against what the environment can test, from the commands in `factory/config.json` and `factory/logs/doctor.json`. A criterion that needs a browser, a device, a manual sign-off, an external system or a service the test command does not start is flagged before any ticket is written. The user keeps it with a named command, moves it to a follow-up ticket marked `needs-human`, or drops it. `/factory:new` now confirms the split before it writes the files.
- New `tests/skills.test.mjs`: static checks of every skill's frontmatter, the inbox's runner verbs and flags, its pre-approved tools, the commands it must never give, and the intake check.

The factory adapts to any repository and code host. Before, `/factory:init` was a long question and answer with a permission prompt per step, it assumed one test command, one branch and a known host, and on the first real monorepo it committed nothing under an ignored `.claude/`, baked a platform package into the shared install command, hid a committed test key, and wandered off to repair a red baseline.

- New `templates/doctor.mjs`, copied to `factory/doctor.mjs` and run as `factory/run.sh doctor`. It detects stacks, workspaces, scripts, CI files, versions, env examples, compose services, the integration branch, the code host, `.gitignore` effects and secret files; verifies install, typecheck, lint and tests per workspace in a fresh worktree with timings; diagnoses failures from a table of known patterns and asks Sonnet (at most 0.30 USD) only about the rest; applies safe local fixes with `--fix` and writes repository changes as `factory/logs/doctor-proposed.patch`; proposes commands, slots, timeout and budgets; and decides host or local mode with the reason. `--quick` runs only the cheap checks. `--json` holds every fact, measurement, proposal and question. The README section "Doctor" describes it.
- A self-hosted host with an unknown name is found by probing the unauthenticated version endpoints of GitLab, Gitea and Forgejo, Bitbucket Data Center, GitHub Enterprise and Azure DevOps Server.
- `/factory:init` runs in one pass: the doctor first, one confirmation screen with every fact, measurement, proposed command, the mode, the proposed repository changes and the few real questions, one answer, then render and one commit on `factory/init` from the integration branch. The skill pre-approves its own commands. It never edits `package.json`, lockfiles, CI or source, and lists every repository change it made or proposes.
- `render.mjs --doctor <doctor.json>` takes the doctor's proposals and the person's answers. It writes `commands.test_fast` (the template leaves it empty, so `run.sh` uses `commands.test`), allow rules for the fast and targeted test commands, deny rules for untracked secret files, the accepted `.gitignore` negations before the runtime lines, `factory/.machine.json` with this machine's fixes (git-ignored), and the code standard baseline on an existing repository.
- A template deny rule that would hide a tracked file, such as `Read(**/*.key)` over a committed TLS fixture, is dropped at init and never added back by `--upgrade`.
- New config key `context7` (`enabled: false`, `api_key_env: ""`). When Context7 is on, `.mcp.json` gets its server pinned to `@upstash/context7-mcp@4.9.8`, with the key only from the named environment variable. Each query's text leaves the machine.
- `factory/run.sh` hands the verb `doctor` to `factory/doctor.mjs`.

What a live run must still prove: a real session that reads a person note and answers the findings of the previous round; `run.sh resume` and `split` on a real bmmb ticket; a local merge on bmmb seen by `run.sh watch --local`; the read guard against a real session that tries `grep -r` outside its worktree, and no false denial during a full ticket run on a TypeScript monorepo; the targeted test rules accepted by Claude Code's permission matcher; `/factory:inbox` in a real terminal against the real `run.sh inbox`, `resume`, `split`, `review` and `doctor` output, on a case like T-002; the skill's `allowed-tools` letting those commands run without a permission prompt; and `/factory:new` flagging a browser criterion on a real request.

## 1.3.0 (2026-12-09)

The factory runs unattended. Before, `run.sh` stopped at "no startable ticket left", and after each merge a person reran it, ran `/factory:retro` with hand-made permissions, and pulled the main checkout past the modified `BOARD.md` and `usage.csv`.

- New `factory/run.sh watch [--interval <seconds>] [--local] [--once]`: a fixed loop, no model and no outside tool. Each tick checks merges through the host adapter, syncs the main checkout, starts one retro, fills free slots with the `parallel` rules without waiting for running sessions, and rewrites the board. One line per event on stdout and in `factory/logs/watch.log`. The README section "Unattended mode" describes it.
- One watcher per checkout through `factory/.watch.lock`, which holds the pid. A dead owner's lock is taken over. The first SIGINT or SIGTERM stops new work and waits for the sessions. The second ends them. `sequential` and `parallel` refuse to start next to a live watcher.
- Checkout sync: only a fast-forward of the default branch, only with `BOARD.md` and `usage.csv` as the changed tracked files. It saves the local usage rows, restores both files, fast-forwards, adds back the rows the new file lacks and rebuilds the board. It never stashes, resets or forces.
- New `factory/run.sh retro <id>`. `run.sh` takes the retro lock, creates and removes the retro worktree, runs the install command, copies `usage.csv` and the board, and starts `/factory:retro` headless with `FACTORY_TICKET=retro-<id>` and `FACTORY_RETRO=1`. It sets the ticket `done` only when the retro PR exists. The `retro` skill has a section for this mode. The session settings get a `retro` block, and the guard lets a retro session write its worktree, `factory/memory/` and `factory/archive/<id>.md` there, and its own logs.
- `auto_retro` (default `true`) starts a retro for a merged ticket without an archive copy while no `factory/retro-*` or `factory/seed-*` PR is open. A retro that ends without a PR is not repeated.
- `notify_command` (default `""`) runs through `/bin/sh` on `needs-human`, `pr-opened`, `retro-pr-opened` and `retro-failed`, with the values in `FACTORY_EVENT`, `FACTORY_TICKET_ID`, `FACTORY_STATUS`, `FACTORY_REASON` and `FACTORY_URL`, never in the command text. A failure is logged.
- `factory/run.sh watch --print-launchd` prints the launchd agent from the new `templates/launchd/factory-watch.plist`, with a `PATH` built from the tools found at print time, and the two `launchctl` commands. It writes nothing into `~/Library`.
- New config keys `watch_interval_seconds` (300), `auto_retro` (true), `retro_budget_usd` (1.00) and `notify_command` (""). `/factory:init --upgrade` adds them. Init copies the launchd template and ignores `factory/.watch.lock`.
- The project rules allow `factory/run.sh watch` for the person. Sessions never get it: `run.sh` drops it from the copied project rules, the session rules deny `run.sh watch` and `run.sh retro`, and the guard denies both.
- A person can watch the agents work. Before, the only signs were the board and raw `stream-json` logs. New `factory/run.sh top`: a full-screen dashboard that redraws every 2 seconds. It shows the watcher, today's spend and the tickets per status, then one row per open ticket with the agent at work, its latest action in plain words, how long ago, the elapsed time, the gate round, the cost and the PR. A live marker flags a log that changed in the last minute, and a warning flags a running ticket whose log has been silent for over 10 minutes. `q` quits, and a number follows that ticket. `--once` prints one frame.
- New `factory/run.sh follow <id> [--from-start] [--follow]`: one line per event of a ticket log, like `tail -f`. Agent launches, tool calls, agent reports, gate verdicts and the session result with its cost, each agent in its own color. It exits at the result line unless `--follow` is given.
- New `factory/run.sh monitor`: with tmux, a session `factory-<project folder>` with `top` and one `follow` pane per `running` or `qc-gate` ticket. A loop in the session opens and closes the panes as tickets start and stop. Without tmux it names the install command and runs `top`.
- The three live in the new `factory/monitor.mjs`, which init copies and `--upgrade` refreshes. `run.sh` hands them over before its own code, so `top` keeps the terminal. They read logs incrementally with a file offset per log, wait for a partial last line, skip unknown events, never print a tool result whole, and read logs of older plugin versions. They write nothing and refuse to run inside a factory session.

Production hardening of the watcher. Each item has code, a test and a README section:

- Crash recovery. `run.sh` writes `factory/.sessions/<id>.json` for every ticket and retro session: session id, log path, pid and process start time, and the `run.sh` that follows it. On watcher start and every tick, `reconcile` compares tickets in `running` or `qc-gate` and the records with the live processes. A session whose `run.sh` died is adopted and finished when it ends. A session that ended with its result line gets the normal end-of-session handling. A lost session restarts once (`lost_sessions`, Work log line `session lost at <time>, restarted`) and needs a person on the second loss. A dead retro releases its lock and worktree and gets one more try (`retro_lost`).
- Locks. `factory/.watch.lock` and `factory/.retro.lock` hold JSON with the pid and the process start time, so a reused pid no longer keeps a dead lock alive.
- Host outages. A host failure (exit 2, network errors included) is no longer read as "not merged" or "no PR" (exit 1). The watcher skips the rest of the host work for the tick, backs off (the interval doubled per failure in a row, at most 30 minutes), keeps local work running, and notifies `host-down` once after 3 failures and `host-up` once on recovery.
- PR feedback for every host. New adapter verb `run.sh pr checks` prints `{"state","failed":[{"name","url"}]}` for the PR head, and `pr view` gains `mergeable`. Each tick, failing checks, new unresolved review comments and conflicts of a `pr-open` ticket go into the ticket under "PR feedback" as a numbered round, and the ticket goes back to `ready`, or `stale` on a conflict. `feedback_fp` keeps a fingerprint per delivered item, so nothing is sent twice. Rounds count toward `loop_count` and its limit of 3, and run inside the ticket budget. The `ticket` skill's section 9 answers them, and `receiving-code-review` reads them.
- Ready means green. New ticket field `ci` (`pending`, `green`, `red`, `none`). The board has an "Awaiting CI" column, and the new event `pr-ready` fires once, only when checks are green or the PR has none.
- Spending limits. New key `daily_budget_usd` (default 25). Nothing starts at or over today's spend (UTC day, from `usage.csv`), the cap notifies `budget-cap` once a day, and each session's `--max-budget-usd` is the smaller of the ticket's and the day's remainder.
- Attention items. Every needs-human reason `run.sh` and the usage hook write reads `Question: ... Recommended: ... Other options: ...`, and the `ticket` skill asks the main session for the same form. `FACTORY_REASON` carries that line.
- Observability. `factory/logs/events.jsonl` holds one JSON object per event. New `run.sh events [--ticket <id>] [--since <ISO time>] [--json]`. `run.sh status` starts with a health block.
- Telemetry. New `telemetry` block, off by default. When on, ticket and retro sessions get the documented Claude Code OpenTelemetry variables, with `factory.project`, `factory.ticket`, `factory.line` and `factory.kind` in `OTEL_RESOURCE_ATTRIBUTES`. Auth headers come only from the environment variable `headers_env` names. New `templates/monitoring/`: a collector, Prometheus and Grafana with a factory dashboard.
- Operations. The launchd plist sets `ExitTimeOut` to 900 seconds. The watcher re-reads `factory/config.json` at every tick. `/factory:init --upgrade` appends the missing `.gitignore` lines and adds the new config keys.
- Tests: every spawned watcher and `run.sh` call in the tests has a hard timeout, and an after-hook kills what is left.

What a live run must still prove: a real `claude -p "/factory:retro <id>"` session in the sandbox writes its tests, memory and archive copy, commits, pushes and opens the retro PR within 1.00 USD; the checkout sync after a real retro PR merge; the launchd agent loaded with `launchctl bootstrap`, with `claude` and the host CLI on its `PATH` and the keychain credential helper working; a `notify_command` that reaches Slack; `pr checks`, `mergeable` and resolved comments against a real account on each of the five hosts; a real CI failure and a real review comment answered by a ticket session and pushed; a launchd stop past `ExitTimeOut` and the adoption of the surviving session by the restarted agent; a real usage hook row stopping work at the daily cap; and real sessions exporting to the monitoring stack, with the dashboard panels filled. Also `run.sh monitor` in a real terminal with tmux installed, with panes that open and close as live tickets start and stop, and the keys of `top`, while a watcher runs real sessions.

## 1.2.0 (2026-12-09)

The factory works with GitHub, GitLab, Bitbucket, Azure DevOps and Gitea. Before, only GitHub and GitLab worked.

- New host adapter in `factory/run.sh`: `pr create`, `pr view`, `pr comments` and `pr repo`. One result shape for every host. `git_host` is `github`, `gitlab`, `bitbucket`, `azure` or `gitea`. The new key `git_host_url` holds the base URL of a self-hosted or enterprise host. The README section "Git hosts" lists what each host needs.
- github goes through `gh`, gitlab through `glab`, azure through `az` with the azure-devops extension. Bitbucket Cloud, Bitbucket Data Center and Gitea go through their REST APIs with the credential git push uses.
- No verb can merge, close, approve or delete. In a ticket session `pr create` refuses a head other than `factory/<ticket>`, and an open PR for the branch answers with its URL instead of a second PR.
- Skills and agents call `factory/run.sh pr` instead of `gh` or `glab`. The guard denies `gh`, `glab`, `tea`, `az repos`, `az devops`, `curl` to a git host and `git credential` in ticket sessions. Session rules deny `Bash(git credential *)`.
- The Bash sandbox runs `<FACTORY_HOME>/factory/run.sh pr *` outside it instead of `gh pr create` and `gh pr view`, and no longer allows github.com or api.github.com.
- The merge check in `sequential`, `parallel` and `status` uses the adapter. Before, a GitLab merge request passed as a URL was never found, because `glab mr view` takes no URL.
- A ticket that a person sends back to `ready` after review comments reads them with `run.sh pr comments`, and the coder answers them with `receiving-code-review`.
- `/factory:init` detects the host from the remote, asks for any other host, and records `git_host_url`. `--upgrade` adds `git_host_url` to an older `factory/config.json`. The project rules deny the merge commands of `az repos`, `tea` and `gt`, `glab api` and `az devops invoke`, and reads of `~/.azure`, `~/.git-credentials`, `~/.config/glab-cli` and `~/.config/tea`.

## 1.1.3 (2026-12-08)

Fixes from the first real retros, on the pilot's T-003 and T-002, and the round limit of proof run 5.

- The QC gate's 3-round limit is enforced in code. The guard hook denies launching the coder when `loop_count` is 3, and `run.sh` stops a session that ends there and refuses to restart such a ticket. Before, only the main session counted the rounds.
- `memcheck` accepts links in `BOARD.md` to runtime tickets. A retro worktree is a fresh checkout without the git-ignored ticket files, so the board's links failed there.
- The retro commit title is `chore(retro): lessons and regression tests for <id>`. The old `retro(<id>): ...` broke the code standard's commit rule: no `retro` type and no upper-case scope.
- `retro-notes` keeps only lessons an agent can act on during a ticket. Advice for the person, such as merge order, goes in the retro PR body. A cost line needs a cause inside the ticket.

## 1.1.2 (2026-12-08)

Fixes from the first real post-merge run on the pilot, where both tickets stopped for a human.

- `run.sh` rebases a stale ticket onto the base branch before its session, outside the sandbox. Inside the sandbox the rebase could not write the `.claude/` files the base changed, and `git fetch` could not reach a private repository. A rebase that stops on conflicts stays in progress, and the Work log names the files for the coder. Sessions no longer fetch or rebase: when the base moves during a session, the session marks the ticket stale.
- Ticket sessions may listen on localhost (`allowLocalBinding`), so tests that start a server no longer hang on macOS. `"sandbox_local_binding": false` in `factory/config.json` turns it off.
- Sessions run with `GIT_EDITOR=true`, so `git rebase --continue` never waits for an editor.

## 1.1.1 (2026-12-08)

Fixes from the first post-merge proof run (dependency release, stale rebase, gate limit) in a throwaway repository.

- The guard denies a `git push` or `gh` command that is joined to another command, prefixed with a variable or wrapped in `$(...)` while the sandbox is on. Only the bare command leaves the sandbox, so a compound one failed: a ticket could not open its PR and went to `needs-human` with a wrong diagnosis.
- `run.sh` raises a stale ticket's `budget_usd` by `stale_rework_usd` (default 1.50 USD) when it marks the ticket stale. The measured rebase and gate rerun cost 1.09 USD, which a ticket near its budget could not pay.
- qa may run the configured lint command, so it no longer reports "lint not checked" on every ticket.
- The project rules allow `make check-standard`, the scaffold's target for the standard check.

## 1.1.0 (2026-12-08)

- Code standard: the factory edition in `standards/code-standard.md`, a `code-standard` skill preloaded by the architect, planner, coder and reviewer, and a rules file `/factory:init` copies into `.claude/rules/`.
- `factory/standard-check.mjs`: the mechanical checks, with `off`, `report` and `gate` modes and a baseline for existing repositories. Each QC gate round writes its report for the reviewer.
- `/factory:scaffold`: the standard's repository layout for TypeScript and Python, with Java and Go as drafts.
- The reviewer gains `standard-review` for the judgement checks.
- In `gate` mode the commit guard checks commit titles against the standard.
- Default budgets rise to small 2.00, bug 2.50 and feature 5.00 USD. On the pilot, small tickets cost 0.90 to 1.50 USD, and the 1.00 USD default stopped one while it opened its PR.
- Projects and ticket sessions set `attribution` to empty, so commits and PRs carry no Claude attribution line.
- `/factory:init` now requires the trust step: untrusted folders load neither `CLAUDE.md` nor `.claude/rules/` in headless sessions.
- Ticket sessions run Bash in Claude Code's sandbox. Commands and the programs they start write only in the worktree, the ticket file, `factory/logs` and the temp folders, reach only GitHub and the npm, PyPI and Go registries, and cannot retry outside the sandbox. Push and PR commands run outside it. `"sandbox": false` in `factory/config.json` turns it off. While it is on, the tickets folder is no longer a working directory of the session, and the npm, uv and Go build caches move to the temp folder.
- `factory/run.sh sequential` refreshes `BOARD.md` while a session runs, because a sandboxed session cannot.

## 1.0.0 (2026-12-08)

- First release: 7 agents, 22 skills, the guard and usage hooks, the dispatcher, and the templates `/factory:init` copies into each project.
- Third-party skills from mattpocock/skills, obra/superpowers, getsentry/skills, cloudflare/security-audit-skill and anthropics/skills, listed in SOURCES.md.
- Proof runs on artefacttech/pilot-repo, a Python test repository and a vendor-mode test repository. Results are in the pilot's factory/README.md.
