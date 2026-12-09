# Factory

This project runs the factory plugin {{VERSION}}. The factory splits a request into tickets, runs each ticket through a production line and a QC gate, and opens a PR. A person merges every PR.

## Commands

| Command | What it does |
|---|---|
| `/factory:grill-me` | Sharpens a request with questions, before `/factory:new` |
| `/factory:new "<request>"` | Splits a request into tickets in `factory/tickets/` |
| `/factory:seed <file>` | Turns a document in `factory/seeds/` into memory notes |
| `factory/run.sh sequential` | Runs ready tickets one by one |
| `factory/run.sh parallel` | Runs up to 3 ready tickets at once |
| `factory/run.sh sequential --local` | Runs without push or PR |
| `factory/run.sh watch` | Runs the factory unattended: merge check, pull, retro and free slots, every 5 minutes by default |
| `factory/run.sh watch --print-launchd` | Prints a launchd agent that keeps the watcher running on macOS |
| `factory/run.sh status` | Step, loop count, time, cost and PR per ticket |
| `factory/run.sh top` | Live dashboard: the agent at work in each open ticket, its latest action, times and cost |
| `factory/run.sh follow T-001` | Prints the events of T-001 as they happen, like `tail -f` |
| `factory/run.sh monitor` | `top` and one `follow` pane per running ticket, in tmux |
| `factory/run.sh board` | Regenerates `factory/BOARD.md` |
| `factory/run.sh report` | Tokens and cost per ticket, agent and line |
| `factory/run.sh memcheck` | Checks memory links and `factory/memory/INDEX.md` |
| `factory/run.sh pr view <branch or URL>` | URL, state and number of a PR on the git host |
| `factory/run.sh pr comments <branch or URL>` | Review comments of a PR |
| `factory/run.sh pr repo` | What the factory read from `git_host`, `git_host_url` and the origin remote |
| `/factory:retro T-001` | Learns from T-001 after you merge its PR |
| `factory/run.sh retro T-001` | The same retro in a headless session, as the watcher runs it |
| `/factory:audit` | Full security audit, for example before a release |
| `factory/run.sh cleanup` | Removes worktrees and branches of merged tickets, and stops the services `run.sh` started for them |
| `factory/run.sh env status [<id>]` | What each slot has running from `env need`, for which ticket, and what each slot start provisions |
| `/factory:init --upgrade` | Brings this project to a new plugin version |

## Ticket lifecycle

1. `/factory:new` writes tickets with status `ready`.
2. `run.sh` creates a worktree in `../factory-worktrees/<repository folder name>/<id>` on branch `factory/<id>`, installs dependencies, writes the slot env file and runs the tests once.
3. A headless session runs `/factory:ticket <id>`:
   - feature: architect when the design changes, then planner, then coder;
   - small: coder;
   - bug: coder writes a failing `test(red):` commit, then the fix.
4. The QC gate runs reviewer, security and qa in parallel, then po.
5. A failed gate sends the findings back to the coder. After 3 failed rounds the ticket stops with `needs-human`.
6. On a pass the branch is rebased, pushed, and a PR opens.
7. After you merge, `run.sh` marks the ticket `merged` and marks other open PRs `stale`. With `"merge": {"mode": "auto"}` only the open PRs that change a file the merge changed, or that conflict with it, go `stale`. The others stay open, and the merge-result test checks them against the new base.
8. `/factory:retro <id>` adds tests and memory notes and archives the ticket. The watcher starts it on its own.

## Unattended mode

`factory/run.sh watch` runs the factory on its own. Each tick, every `watch_interval_seconds` in `factory/config.json` (default 300):

1. It re-reads `factory/config.json` and checks its sessions. A session whose `run.sh` stopped is adopted while it runs. A session that stopped without a result restarts once; the second loss sets `needs-human`.
2. It checks the open PRs. A merge sets the ticket `merged` and marks the other open PRs `stale`. A failed check, a new unresolved review comment or a conflict writes a "PR feedback" round into the ticket and sends it back to work. The board shows a PR in "Awaiting CI" until its checks are green.
3. It pulls the default branch into this checkout, when that is a fast-forward and only `factory/BOARD.md` and `factory/usage.csv` changed here. It keeps the local usage rows. Any other local change to a tracked file skips the pull, and `factory/logs/watch.log` says why.
4. It starts one retro for a merged ticket, when `auto_retro` is `true` and no retro or seed PR is open. The retro opens a PR. Its budget is `retro_budget_usd`.
5. It starts every ready ticket that fits a free slot, with the same rules as `parallel`, until today's spend reaches `daily_budget_usd` (default 25 USD, UTC day).
6. It rewrites `factory/BOARD.md`, then sleeps. When the git host fails, its PR checks back off up to 30 minutes, and local work goes on.

`factory/run.sh status` starts with a health block: the watcher, its last tick, host failures, today's spend, slots and sessions. `factory/run.sh events [--ticket <id>] [--since <ISO time>]` reads `factory/logs/events.jsonl`.

Start it in a terminal with `factory/run.sh watch`. The first Ctrl-C stops new work and waits for the running sessions. The second ends them. One watcher runs per checkout: `factory/.watch.lock` holds its pid. While it runs, `sequential` and `parallel` refuse to start.

To keep it running on macOS, run `factory/run.sh watch --print-launchd`. It prints the agent and the two `launchctl` commands. It writes nothing itself.

`run.sh` shows a desktop notification on this machine when a ticket needs you, the merge policy holds a PR, the daily budget is reached, the git host is down or a retro failed. Answer with `factory/run.sh inbox` or `/factory:inbox`. `desktop_notify` in `factory/config.json` is `"attention"`, `"all"` or `"off"`.

`notify_command` in `factory/config.json` runs on `needs-human`, `pr-opened`, `pr-ready`, `retro-pr-opened`, `retro-failed`, `host-down`, `host-up`, `budget-cap`, `merged`, `auto-merged` and `merge-held`, with `FACTORY_EVENT`, `FACTORY_TICKET_ID`, `FACTORY_STATUS`, `FACTORY_REASON` and `FACTORY_URL` in its environment. The plugin README has a macOS and a Slack example. Keep secrets such as a webhook URL out of `factory/config.json`: it is committed.

A person merges what the merge policy leaves, handles `needs-human` tickets and approves seed PRs.

## Merging

- `factory/run.sh approve <id>` merges a local PR with one command. It rebases the branch when the base moved, builds the merge commit with `git merge-tree`, runs the install and the full test command on it in a temporary worktree, pushes that commit to the base when an origin exists, and marks the ticket merged. A failing test run stops it, changes nothing and leaves the output in the ticket's Work log. A host PR gets the same test, then the host's own merge with the tested head. `approve` sets aside missing gate evidence, the protected paths, the budget, the gate round limit, criteria not tested here, a test run without a sandbox and tests that changed factory files, never a failed gate, CI or the test. A click on the host counts too.
- The merge policy in `factory/config.json`: `"merge": {"mode": "manual", "method": "merge", "protected_paths": [], "require_ci": true, "gate_evidence": "recorded"}`. With `"mode": "auto"` the watcher merges every open PR whose gate passed for its head commit, whose CI is green or none, whose budget and gate rounds hold, and which changes no protected path. It merges local PRs like `approve`, and host PRs, after the same merge-result test, with the host's own merge on any git host, naming the head it checked so the host refuses a branch that moved. `"method": "squash"` squashes host PRs. A host that refuses waits in the inbox with its reason, and the same head is not tried again. The rest waits in the inbox with the reason.
- The gate that counts for a merge is not the "Gate results" the session writes. The hooks record each gate agent's own verdict and the worktree's head commit in `factory/.sessions/gate-<id>.jsonl`, which no session can write. A commit made after the gate has no verdicts: the inbox says so and names the answer, `factory/run.sh resume <id> --note "rerun the gate"` or `approve` after your review. `"gate_evidence": "ticket"` reads "Gate results" instead, the rule of earlier versions, which `--upgrade` keeps for an existing project. `review` shows both.
- The tests of a ticket's code run in a sandbox, `factory/confine.mjs`, wherever they run outside a session: the commit guard's test run, and the install and the test command on a merge result. They write only in their own worktree and the temp folders, never in this checkout or the git folder. Tests reach localhost, installs any host. macOS uses `sandbox-exec`, Linux `bwrap`. `"confine_tests"` in `factory/config.json` decides what happens on a machine without either: `"prefer"`, the default, runs the tests as before, except that merge mode `auto` holds every merge for you. `"require"` refuses to run them. `"off"` never uses a sandbox. A test that changes the gate evidence, `factory/config.json` or `factory/run.sh` blocks the commit or the merge, and the ticket waits for your `approve`.
- `factory/run.sh digest [--since <ISO time>]` lists the automatic merges of the last 24 hours, each with its `git revert -m 1 <merge commit>` command.
- `factory/run.sh autonomy [--since <ISO time>]` says how many tickets of the last 7 days merged without a person, why the others stopped for one, and how long an answer took.
- No agent and no session can merge.

## Assume and flag

A session that meets a small open question, such as a label text or a default page size, picks an answer and finishes the ticket. It writes one line per answer under "Assumptions" in the ticket: the question, the choice, why, what must change if it is wrong, and the state. It still asks with `needs-human` when a wrong choice is hard to undo, leaves the ticket's criteria or files, or touches a protected path, a migration or deletion, auth or permissions, money, a public API, a new dependency or a service, or could mislead a user about their data. Five open assumptions in one ticket are the limit.

- `"assumptions"` in `factory/config.json` is `"ask"` (every question stops the ticket, as before), `"hold"` (the default of a new install: the merge policy holds a PR with an open assumption until you approve it) or `"merge"` (the merge policy merges it and marks the assumptions `unreviewed`).
- `factory/run.sh review <id>`, the inbox and the PR body list them. `factory/run.sh approve <id>` confirms them and merges.
- Correct one with `factory/run.sh resume <id> --note "A2: <the right choice>"`. The next session changes the code and reruns the gate.
- `factory/run.sh digest` lists the unreviewed assumptions the merge policy merged.
- The retro writes each answer to `factory/memory/decisions.md`, and `/factory:new` copies the matching ones into new tickets, so a question is not asked or assumed twice.

## Sessions for you

- `factory/run.sh console` opens the tmux session `factory-<project folder>`: the board, the inbox and one window per ticket that waits for you. Without tmux it prints the commands to run in separate terminals.
- `factory/run.sh open <id>` resumes a ticket's last session in its worktree, so you can talk to the agent that did the work. Inside tmux it opens a new window.

## Watching the agents

- `factory/run.sh top` redraws the open tickets every 2 seconds: the agent at work, its latest action, how long ago, the elapsed time, the gate round, the cost and the PR. `●` means the ticket's log changed in the last minute. `!` means a `running` or `qc-gate` ticket's log has been silent for over 10 minutes: follow it, or read its log. `q` quits. A number follows that ticket.
- `factory/run.sh follow <id>` prints one line per event of `factory/logs/<id>.log`: agent launches, tool calls, agent reports, gate verdicts and the session result with its cost. It starts with the last 30 events. `--from-start` prints them all. It exits at the session's result line. `--follow` keeps watching.
- `factory/run.sh monitor` opens the tmux session `factory-monitor-<project folder>` with `top` and one `follow` pane per running ticket. Panes open and close as tickets start and stop. Detach with Ctrl-b d. Without tmux it runs `top`. Install tmux with `brew install tmux` on macOS or `sudo apt install tmux` on Debian and Ubuntu.

They only read files. They do not run inside a factory session.

## Git host

`git_host` in `factory/config.json` is `github`, `gitlab`, `bitbucket`, `azure` or `gitea`. `git_host_url` holds the base URL of a self-hosted or enterprise host. Agents and skills reach the host only through `factory/run.sh pr create`, `pr view`, `pr checks` and `pr comments`. None of them can merge, close, approve or delete. You merge, or the merge policy of the watcher does.

## Status values

| Status | Meaning |
|---|---|
| `ready` | Waiting for `run.sh` |
| `running` | A production line step is working |
| `qc-gate` | The QC gate is checking |
| `pr-open` | The PR is open (or written to `factory/logs/<id>-pr.md` in local mode) |
| `stale` | Another PR merged after this PR opened (in merge mode `auto` only when both change a file or they conflict), or a conflict showed at merge time or on the host. `run.sh` rebases it and reruns the gate |
| `needs-human` | The factory stopped. The ticket's "Needs human" section says why, as one line: Question, Recommended, Other options |
| `merged` | The PR is merged, by you or by the merge policy |
| `done` | The retro finished |

## Isolation

- Each running ticket gets a slot from 1 to 3, with its own worktree, port and env file.
- `slot_setup_command` and `slot_teardown_command` in `factory/config.json` create and drop a slot's database when tests need a database server.
- Slot ports start at {{BASE_PORT}}.
- Slot env file `{{ENV_FILE}}`: {{SLOT_ENV}}.
- Tests: {{TEST_ISOLATION}}.
- `run.sh` keeps tickets that share an expected file apart, and runs only one `exclusive` ticket at a time.
- When a session's tests need a service nobody set up, it runs `factory/run.sh env need postgres` (or `mysql`, `redis`, `mongo`). `run.sh` uses a server the slot or this machine already has, else starts the service of a compose file of this checkout, else the plain image in Docker, else a local postgres or redis, each per slot on its own port on 127.0.0.1. It writes the connection line into the slot env file and gives it to the commit guard and the merge-result test. It never installs anything: when nothing works, the ticket stops with `needs-human` and the command for you, such as `open -a Docker`.
- A merge, the merge-result test's end, the next ticket in the same slot and `factory/run.sh cleanup` stop what it started. A kind it started once is provisioned at each later slot start on this machine. `"services": ["postgres"]` in `factory/config.json` makes that permanent.
- `factory/run.sh resume <id> --note "cannot test here"` lets the session go on without the service. It names each criterion it could not test in the Work log, and the merge waits for your `approve`.

## Models per agent

| Agent | Model |
|---|---|
| architect, planner, coder | `claude-opus-5-5` |
| reviewer, security, qa, po | `claude-sonnet-5-5` |
| ticket main session | `main_model` in `factory/config.json` |

## Budgets

The default budget per ticket is feature {{BUDGET_FEATURE}} USD, small {{BUDGET_SMALL}} USD and bug {{BUDGET_BUG}} USD. Change the defaults in `factory/config.json` and a single ticket in its `budget_usd`.

A ticket over its budget stops with `needs-human` and the reason "budget reached". Run `factory/run.sh resume <id> --budget <usd>` to continue.

## Token use and prices

`factory/usage.csv` holds one row per agent run. `factory/run.sh report` sums it and compares each session with the total Claude Code reported. Cross-checks:

- `npx ccusage session`
- `npx ccost --per session --per subagent`
- `npx cc-token-usage --format html`

`factory/prices.json` comes from the plugin. When prices change, the plugin owner releases a new version, and `/factory:init --upgrade` refreshes the file.

## Memory

- `factory/memory/` holds one note per topic. `factory/memory/INDEX.md` lists them.
- `/factory:new` copies matching rules into each ticket.
- `factory/memory/decisions.md` holds the answers to questions earlier tickets met: confirmed, decided by a person, or merged unreviewed.
- Only `/factory:retro` and `/factory:seed` write memory, through a PR.
- To seed lessons from an old project, put the document in `factory/seeds/` and run `/factory:seed <file>`.

## Propose a skill change to the plugin

A retro tags each lesson `project` or `general`. For a general lesson, it writes a draft to `factory/logs/promotion-<id>.md` and prints the commands for a PR on the plugin repository, `artefacttech/artefactsea`.

Check the draft for client names and project details before you open that PR. The plugin owner merges it and releases a new version.

## Browse in Obsidian

1. Install the Obsidian desktop app.
2. Choose "Open folder as vault" and select `factory/`.
3. Obsidian creates `factory/.obsidian/`. Git ignores it.
4. Keep "Use `[[Wikilinks]]`" on under Settings, Files and links. It is on by default.
5. Open the graph view. Memory notes link to the archived tickets that taught them.

## Troubleshooting

- **`needs-human`.** Run `factory/run.sh inbox`. It shows the question and the commands that answer it. `factory/run.sh resume <id> --note "<your answer>"` sends the ticket back, and `factory/run.sh split <id> --criteria AC<n>` moves criteria to a new ticket.
  - Red baseline: fix the default branch first.
  - Budget reached: raise `budget_usd`.
  - Gate failed 3 rounds: split the ticket or correct its criteria.
- **`stale`.** Run `factory/run.sh sequential`. It rebases the ticket, reruns the gate and updates the PR.
- **Changes after review.** Leave comments on the PR, or run `factory/run.sh resume <id> --note "<what to change>"`, which also works in local mode. The coder answers them, the gate runs again, and the same PR updates. `factory/run.sh review <id>` shows a PR with its gate and, in local mode, the merge commands you run.
- **`factory/run.sh pr` exits 2.** It prints the cause: a missing CLI, a missing sign-in, or no git credential for the host. Fix it, then run `factory/run.sh pr view <default branch>` until it exits 0 or 1.
- **A permission prompt or denial in a headless run.** Open `claude` once in the project root and accept the trust prompt. Headless sessions in an untrusted folder ignore the project's allow rules.
- **Pulling after a retro.** A running watcher pulls on its own. Without one, `factory/usage.csv` and `factory/BOARD.md` change during runs: pull with `git pull --autostash`.
- **The watcher does not pull.** `factory/logs/watch.log` names the reason: another branch, a local change to a tracked file, or a default branch that is not a fast-forward. Fix it, and the next tick pulls.
- **A retro stopped without a PR.** Read `factory/logs/retro-<id>.log`, fix the cause, then run `factory/run.sh retro <id>`. The watcher tries each ticket once.

## Code standard

The factory edition of the code standard is in `docs/conventions/code-standard.md`. Agents load it as a skill. People get it through `.claude/rules/code-standard.md`.

- `node factory/standard-check.mjs` runs the mechanical checks. `standard.mode` in `factory/config.json` decides what a failure does:
  - `off`: nothing runs.
  - `report`: failures are listed. Nothing blocks.
  - `gate`: a new failure fails the QC gate, and the commit guard checks commit titles.
- Each QC gate round writes the check report to `factory/logs/<id>-round<N>-standard.md`. The reviewer turns its failures into `standard:` findings.
- To gate an existing repository: run `node factory/standard-check.mjs --write-baseline`, commit `factory/standard-baseline.json`, then set the mode to `gate`. Only new violations fail.

{{STANDARD}}

## Project facts

{{FACTS}}

## Assumptions

{{ASSUMPTIONS}}

## CodeGraph

{{CODEGRAPH}}

## Proof runs

{{PROOF_RUNS}}
