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
| `factory/run.sh status` | Step, loop count, time, cost and PR per ticket |
| `factory/run.sh board` | Regenerates `factory/BOARD.md` |
| `factory/run.sh report` | Tokens and cost per ticket, agent and line |
| `factory/run.sh memcheck` | Checks memory links and `factory/memory/INDEX.md` |
| `factory/run.sh pr view <branch or URL>` | URL, state and number of a PR on the git host |
| `factory/run.sh pr comments <branch or URL>` | Review comments of a PR |
| `factory/run.sh pr repo` | What the factory read from `git_host`, `git_host_url` and the origin remote |
| `/factory:retro T-001` | Learns from T-001 after you merge its PR |
| `/factory:audit` | Full security audit, for example before a release |
| `factory/run.sh cleanup` | Removes worktrees and branches of merged tickets |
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
7. After you merge, `run.sh` marks the ticket `merged` and marks other open PRs `stale`.
8. `/factory:retro <id>` adds tests and memory notes and archives the ticket.

## Git host

`git_host` in `factory/config.json` is `github`, `gitlab`, `bitbucket`, `azure` or `gitea`. `git_host_url` holds the base URL of a self-hosted or enterprise host. Agents and skills reach the host only through `factory/run.sh pr create`, `pr view` and `pr comments`. None of them can merge, close, approve or delete. You merge every PR.

## Status values

| Status | Meaning |
|---|---|
| `ready` | Waiting for `run.sh` |
| `running` | A production line step is working |
| `qc-gate` | The QC gate is checking |
| `pr-open` | The PR is open (or written to `factory/logs/<id>-pr.md` in local mode) |
| `stale` | Another PR merged after this PR opened. `run.sh` rebases it and reruns the gate |
| `needs-human` | The factory stopped. The ticket's "Needs human" section says why |
| `merged` | You merged the PR |
| `done` | The retro finished |

## Isolation

- Each running ticket gets a slot from 1 to 3, with its own worktree, port and env file.
- `slot_setup_command` and `slot_teardown_command` in `factory/config.json` create and drop a slot's database when tests need a database server.
- Slot ports start at {{BASE_PORT}}.
- Slot env file `{{ENV_FILE}}`: {{SLOT_ENV}}.
- Tests: {{TEST_ISOLATION}}.
- `run.sh` keeps tickets that share an expected file apart, and runs only one `exclusive` ticket at a time.

## Models per agent

| Agent | Model |
|---|---|
| architect, planner, coder | `claude-opus-5-5` |
| reviewer, security, qa, po | `claude-sonnet-5-5` |
| ticket main session | `main_model` in `factory/config.json` |

## Budgets

The default budget per ticket is feature {{BUDGET_FEATURE}} USD, small {{BUDGET_SMALL}} USD and bug {{BUDGET_BUG}} USD. Change the defaults in `factory/config.json` and a single ticket in its `budget_usd`.

A ticket over its budget stops with `needs-human` and the reason "budget reached". Raise `budget_usd` and set `status: ready` to continue.

## Token use and prices

`factory/usage.csv` holds one row per agent run. `factory/run.sh report` sums it and compares each session with the total Claude Code reported. Cross-checks:

- `npx ccusage session`
- `npx ccost --per session --per subagent`
- `npx cc-token-usage --format html`

`factory/prices.json` comes from the plugin. When prices change, the plugin owner releases a new version, and `/factory:init --upgrade` refreshes the file.

## Memory

- `factory/memory/` holds one note per topic. `factory/memory/INDEX.md` lists them.
- `/factory:new` copies matching rules into each ticket.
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

- **`needs-human`.** Read the ticket's "Needs human" section and `factory/logs/<id>.log`. Fix the cause, then set `status: ready`.
  - Red baseline: fix the default branch first.
  - Budget reached: raise `budget_usd`.
  - Gate failed 3 rounds: split the ticket or correct its criteria.
- **`stale`.** Run `factory/run.sh sequential`. It rebases the ticket, reruns the gate and updates the PR.
- **Changes after review.** Leave comments on the PR, set `status: ready` in the ticket, and run `factory/run.sh sequential`. The coder answers the comments, the gate runs again, and the same PR updates.
- **`factory/run.sh pr` exits 2.** It prints the cause: a missing CLI, a missing sign-in, or no git credential for the host. Fix it, then run `factory/run.sh pr view <default branch>` until it exits 0 or 1.
- **A permission prompt or denial in a headless run.** Open `claude` once in the project root and accept the trust prompt. Headless sessions in an untrusted folder ignore the project's allow rules.
- **Pulling after a retro.** `factory/usage.csv` and `factory/BOARD.md` change during runs. Pull with `git pull --autostash`.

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
