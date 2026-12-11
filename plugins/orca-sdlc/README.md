# orca-sdlc

Claude Code plugin that standardises skills, twelve agents and a code standard for stories run through the Orca app: two for the discover stage and three for the spec stage before the build, and seven for the build. Version 1.6.0.

A coordinator chat in the main checkout takes one story through design, test-first coding and a QC gate (reviewer, security and QA in parallel, then PO) to a pull request. A person merges it. Ready stories can start on a schedule, a watchdog wakes stalled runs, and a finished story removes its own worktrees.

## What Orca provides

Orca owns the following. The plugin builds nothing for them.

| Orca owns | How the plugin uses it |
|---|---|
| Workers and worktrees | The coordinator starts `design-<KEY>`, `qa-<KEY>-write`, `agent-<KEY>` and `gate-<KEY>-<n>` with `orca orchestration` |
| Gates, questions and replies | Plan gate, merge gate and worker questions go through Orca |
| `worker_done` and escalations | Workers report through them, and the coordinator reads them |
| Jira and Linear | The coordinator reads stories and posts the summary with Orca's `orca-jira` skill |
| Embedded browser and viewport | UI stories are checked in Orca's browser |
| Setup scripts and environments | A missing service goes to the user as a question; the plugin writes no setup script or env file |
| Schedules (`orca automations`) | The `dispatch` and `watchdog` skills each create one automation with a precheck; the plugin has no scheduler |
| Messages to a coordinator (`orca orchestration send --to run:<id>`) | The watchdog sends its wake messages with it |
| Worker liveness (`orca orchestration worker-list --json`) | `story-next.mjs --workers` reads `state` and `liveness` from it |
| Worktree removal (`orca worktree rm`) | The `cleanup` step runs it per worktree of a done story; the plugin deletes no folder and no branch itself |
| Cleanup rules (`orca workspace cleanup preview|run`) | Orca's own rules, set in its settings, cover worktrees of any origin. The plugin's step covers one story's worktrees right after its merge |

Orca 1.4.268 has no command that reports tokens, cost or usage. See "Cost and tokens".

## Install

```
gh auth setup-git
claude plugin marketplace add artefacttech/artefactsea
claude plugin install orca-sdlc@artefactsea
```

Then run `/orca-sdlc:init` once per project, in the project root. It runs the doctor, shows one screen, asks once and writes `AGENTS.md`, the ignore lines, the code standard files and the project memory folder `docs/agent-memory/` with `INDEX.md`. Run `/orca-sdlc:init --upgrade` after a new plugin version.

## Discover: the optional design stage

`/orca-sdlc:discover <brief>` runs in a normal Claude chat. It decides the look once, before `specify`:

| Step | Who | Output |
|---|---|---|
| Questions | the user, once | who uses it, platforms, brand, references, client work or not |
| Research | `discover-research` (web) | products and patterns, personas, journeys with friction, states, key screens, three angles |
| Directions | three `discover-directions` at once, each checking its screens with `design-critique` | the same 3 to 4 key screens per direction, as HTML with PNG previews |
| Publish | the chat, the only writer | a Claude Design canvas, page Directions (when the chat has the claude-artifacts tools and the work is no client's), else the local previews |
| Pick | the user, once | `docs/discovery/<slug>.md` and the chosen screens |

`templates/screens.mjs` renders previews with a local Chrome and turns screens into canvas artboards. `screens.mjs check` runs Impeccable's detector (`impeccable detect`) on the screens when Impeccable is installed in the project, in `~/.claude/skills/impeccable/` or on PATH, and prints `skipped` otherwise. `specify` runs `discover` first under `Discover: on`, skips it under `off`, and under `auto` (the default) asks once when the work has UI and the project has no `DESIGN.md` and no `docs/discovery/`. The canvas tools exist only in a chat connected to claude.ai: Orca workers and `claude -p` sessions have none, so the build reads the exported screens in the repository.

## Specify: the stage before the build

`/orca-sdlc:specify <request | ticket files | rebuild <path>>` runs in a normal Claude chat, with no Orca run. People decide here; the agents build afterwards from what it writes.

```
/orca-sdlc:specify  ->  product spec + DESIGN.md + tickets  ->  batch / dispatch  ->  merged code
```

| Step | Who | Output |
|---|---|---|
| Product spec and open questions | `spec-requirements` with `spec-clarify` | problem, users, scope, requirements R1..Rn; at most 5 questions with a recommended answer each, and every other gap as an assumption with its default |
| Answers | the user, once | decisions, marked user, recommended, discover or assumed, written into the requirements they change |
| Design, when there is UI | `spec-ux` with `ui-ux-pro-max` and `design-critique` | one `DESIGN.md` for the app, with testable values, and final screens checked with the heuristics, the craft floor and Impeccable's detector |
| Tickets | `spec-requirements` with `story-splitting` and `waves.mjs` | tickets with criteria, contracts, files and waves; a prefactor ticket for a hot file |
| Review | `spec-review`, never the writer | PASS or FAIL per check: coverage, testable criteria, decisions, design, contracts, split, format, consistency across the files (`spec-analyze`) and design quality (`design-critique`) |
| Approval | the user, once | `docs/specs/<slug>.md`, `DESIGN.md`, `docs/tickets/*.md`, and the batch prompt to run them |

The agents write drafts only under `.agent-out/specify/`; the chat writes the final files after the approval. The build then skips the split (one story per ticket), and each story's UI note follows `DESIGN.md`.

## Workflow

The skill `sdlc-coordinator` runs these steps in an Orca chat in the main checkout. The sequence script `templates/story-next.mjs` decides on every turn which of them may run now.

1. Read the story and the matching notes of `docs/agent-memory/`, pick the line (feature, small or bug) and write `.agent-out/<KEY>/story.md` with the matching rules under "Knowledge used".
2. Create an Orca run for the story.
3. Feature line: start `design-<KEY>` (architect, then planner) and `qa-<KEY>-write` (held-out acceptance tests) together, as soon as the run exists and the criteria have text. On a story with `ui: true` the design worker first writes the UI note with `ui-ux-pro-max`, from the project's design file and screens, and the coder waits for it.
4. Feature line: plan gate. The user approves the plan unless it ends with `Open decisions: none`.
5. Start `agent-<KEY>`, the coder. It works test first and opens the PR. The coordinator writes the gate spec while the coder's last verification runs and starts the gate worker in the turn the PR is reported.
6. When the base moved, the coder rebases first. Start `gate-<KEY>-<n>` at the PR head. It checks first that the PR is mergeable and CI is green; on a conflict or a red check it launches no agent and returns a round with `ci: FAIL` and the other verdicts `SKIPPED`. Otherwise it runs reviewer, security and QA in parallel, then PO, and posts the round as one PR comment. The round block names the head commit it checked and the ci verdict.
7. On FAIL or REJECT, raise `loop_count`, send the findings to the coder and run a new round. Three failed rounds set `needs-human`, and the state check refuses a fourth round.
8. After a full pass with a moved base, the coder rebases, and the new head gets one more round.
9. Merge gate. The state check allows it only on a full pass of the last round at the PR's current head. After the answer "merge", the coordinator tells the user to merge the PR on the host and continues when the host reports it merged. The coordinator never merges and never asks a worker to merge.
10. After every merge, start a retro worker. It writes a regression test per defect the gate caught and the story's lessons as rule lines in `docs/agent-memory/`, where step 1 of the next story reads them. Then record the story in `.agent-out/track-log.csv`, in `.agent-out/<KEY>/cost.md` and in a Jira comment.
11. Cleanup. Once the story is `done`, remove its worktrees with `orca worktree rm`. A worktree with uncommitted files or unpushed commits is printed and left.

Before every status change, every gate round and the merge gate, the coordinator runs the state check and proceeds only on exit 0.

Every worker writes its full report to `<worktree>/.agent-out/<KEY>/<worker name>.md` and returns at most 300 words plus that path. A gate worker returns the round block in full. The coordinator copies the note, the plan and each round block into the story and refers to the rest by path.

## How the sequence is decided

The script decides, the coordinator acts, and Orca runs the workers.

- `templates/story-next.mjs` holds the procedure as a dependency graph. It reads one story file and the facts passed in flags, and prints the steps that may run now. It calls no network and no Orca command, and it writes no file.
- The coordinator runs it on every turn and every wake, carries out each printed step with Orca commands, and appends one line per step event to the story's `## Steps` section. It starts no step the script does not print.
- Orca starts the workers, wakes the coordinator and holds the gates.

```
node story-next.mjs <story.md> [--json] [--pr-state open|merged|closed] [--pr-head <sha>] [--base-moved true|false] [--alive <name,name> | --workers <file|->]
node story-next.mjs --batch <stories-dir> [--among <KEY,KEY>] [--limit <N>] [--alive <name,name>] [--json]
node story-next.mjs --stalls <stories-dir> --workers <file|-> [--among <KEY,KEY>] [--idle-minutes <N>] [--now <UTC time>] [--precheck] [--json]
```

| Step | May run when |
|---|---|
| `run` | the run id is empty |
| `design`, `qa-write` | feature line and the run exists; both are offered in one call. `qa-write` needs criteria with text. On a story with `ui: true`, `design` is complete only when the story holds both the UI note and the Plan |
| `plan-gate` | the Plan ends with open decisions |
| `code` | small and bug: the run exists. feature: `design` and `qa-write` are completed and the plan gate is approved or skipped |
| `rebase-<k>` | the PR exists and `--base-moved true`, or the status is `stale` |
| `gate-round-<N>` | `pr` and `head` are recorded, the base stands and `story-check --action gate-round` allows it. A recorded PR is enough: the coder's `completed` line can follow |
| `fix-<N>` | round N failed and `loop_count` is below 3, or the user answered "revise" at the merge gate |
| `needs-human` | `loop_count` is 3 and the last round failed, or the PR is closed |
| `merge-gate` | `story-check --action merge-gate --head <--pr-head>` allows it: a full pass on the current head with ci PASS or NONE |
| `wait-merge` | the user answered "merge" |
| `retro`, then `record` | `--pr-state merged`; `record` follows the completed retro |
| `cleanup` | the status is `done` and `record` is completed |

- Output per step: its id, why it may run, the action text (worker name, skills or agents, spec file, command) and the `## Steps` line to append. Running steps are listed with what to do on their report. With `--workers` (the output of `orca orchestration worker-list --json`) or `--alive`, a running step whose worker is gone is listed as stalled with its restart command, and a step whose worker reported without a `completed` line is listed with the command that reads the report. A step that waits names its reasons, including a fact flag that is missing.
- A completed step never appears again, and two calls on the same file print the same view. A new chat continues with the same command.
- A story file without `## Steps` still works: the script reads the fields, the `dispatches` map and the sections.
- Exit 0: the view was printed. Exit 1: the story file breaks a state check rule. Exit 2: usage or parse error.
- `--stalls` is the watchdog view. See "When a run stalls".
- `--batch` prints which stories may start now (the rules of `story-check --action start`, plus the stories started in the same call), which wait and why, which are stalled, each overlap in `files_changed`, and one summary line per story: key, line, status, PR, rounds, and what waits for the user.

## Agents

| Agent | Role | Tools | Model | Skills |
|---|---|---|---|---|
| architect | Architecture note for feature stories | Read, Grep, Glob, mcp__codegraph__* | claude-opus-5-5 | architecture-note, code-standard, story-format |
| planner | Ordered plan with files and a proving test per step | Read, Grep, Glob, mcp__codegraph__* | claude-opus-5-5 | task-planning, code-standard, story-format |
| coder | The only agent that changes code, commits and pushes | Read, Edit, Write, Bash, Grep, Glob, mcp__codegraph__* | claude-opus-5-5 | test-first-coding, ponytail, code-standard, systematic-debugging, verification-before-completion, receiving-code-review, pr-writing, story-format |
| reviewer | Gate review of the round diff | Read, Grep, Glob, mcp__codegraph__* | claude-sonnet-5-5 | code-review, standard-review, code-standard, story-format |
| spec-requirements | Spec stage: product spec, open questions, tickets with contracts and waves | Read, Grep, Glob, Write (drafts only), Bash | claude-opus-5-5 | story-splitting, code-standard, spec-clarify |
| spec-ux | Spec stage: one DESIGN.md for the app | Read, Grep, Glob, Write (drafts only), Bash | claude-opus-5-5 | ui-ux-pro-max, design-critique |
| spec-review | Spec stage: independent readiness check | Read, Grep, Glob, Bash | claude-sonnet-5-5 | story-format, spec-analyze, design-critique |
| discover-research | Discover stage: products, patterns, personas, journeys, states, three angles | Read, Grep, Glob, Write (drafts only), WebSearch, WebFetch | claude-sonnet-5-5 | ui-ux-pro-max |
| discover-directions | Discover stage: one design direction as screens; three run at once | Read, Grep, Glob, Write (drafts only), Bash | claude-opus-5-5 | ui-ux-pro-max, design-critique |
| security | Gate security check | Read, Grep, Glob, Bash, mcp__codegraph__* | claude-sonnet-5-5 | security-scan, story-format |
| qa | Held-out tests, then the run phase at the PR head | Read, Write, Bash, Grep, Glob | claude-sonnet-5-5 | criteria-testing, story-format |
| po | Accepts or rejects per acceptance criterion | Read | claude-sonnet-5-5 | acceptance-check, story-format |

Agents never call other agents. The main session of a worker launches them. CodeGraph tools apply when the project has them.

## Skills

| Skill | Used by | Origin |
|---|---|---|
| sdlc-coordinator | The Orca chat in the main checkout | Team |
| batch | The Orca chat in the main checkout, for several stories | Team |
| dispatch | The user once, then its Orca automation | Team |
| watchdog | The user once, then its Orca automation | Team |
| init | The user, once per project | Team |
| story-format | Coordinator and all agents | Team |
| story-splitting | Coordinator | Third party (mattpocock/skills) |
| grill-me | Coordinator | Third party (mattpocock/skills) |
| task-planning | planner | Third party (obra/superpowers) |
| architecture-note | architect | Team |
| test-first-coding | coder | Third party (obra/superpowers) |
| ponytail | coder, every code change and fix round | Third party (DietrichGebert/ponytail) |
| systematic-debugging | coder | Third party (obra/superpowers) |
| verification-before-completion | coder | Third party (obra/superpowers) |
| receiving-code-review | coder | Third party (obra/superpowers) |
| pr-writing | coder | Third party (obra/superpowers) |
| criteria-testing | qa | Team |
| code-review | reviewer | Third party (obra/superpowers, getsentry/skills) |
| standard-review | reviewer | Team |
| security-scan | security | Third party (cloudflare/security-audit-skill) |
| acceptance-check | po | Team |
| code-standard | architect, planner, coder, reviewer | Team |
| retro-notes | Retro worker | Team |
| scaffold | init, new repositories | Team |
| audit | The user, on request | Third party (cloudflare/security-audit-skill) |
| discover | The user, before specify, for a new product or a redesign | Team |
| specify | The user, before the build | Team |
| ui-ux-pro-max | spec-ux (DESIGN.md), design worker (the UI note) and coder, on stories with `ui: true` | Third party (nextlevelbuilder/ui-ux-pro-max-skill) |
| design-critique | discover-directions and spec-ux (self-check), spec-review (independent check) | Third party (pbakaus/impeccable, method only) |
| spec-clarify | spec-requirements, specify (the questions) | Third party (github/spec-kit, method only) |
| spec-analyze | spec-review | Third party (github/spec-kit, method only) |

`SOURCES.md` lists the repository, path, commit, licence and changes of each third-party skill.

## Several stories at once

The `batch` skill runs a list of stories with a limit of 3 running at once (the user can name another number). It writes each story file, orders the stories by `depends_on`, shared files and the `exclusive` flag, and shows the order for a yes. On each wake it runs `story-next.mjs --batch`, starts the stories the view prints, writes the view to `.agent-out/batch-<run>.md`, shows the summary and ends its turn. A story starts only when `story-check.mjs --action start` exits 0. It starts one story coordinator per story as a nested Orca coordinator. A story stops counting as running at `pr-open`, `needs-human` or `done`, and the next story starts. It never merges.

### Waves

`templates/waves.mjs <folder|files> [--limit N]` reads the frontmatter of tickets or story files (`key`, `depends_on`, `files_expected`, `exclusive`) and prints which of them run together. Two stories share a wave when neither waits for the other and they name no common file. It also prints why a story is held back and each hot file, a file 3 or more stories name. `story-splitting` runs it before the user confirms a split and proposes a prefactor story that splits a hot file by area; `batch` shows the wave of each story in its start table. On the pilot's tickets it found the two hot files (`app/main.py`, `app/static/index.html`) that made six tickets run one after another; after the split by area they run in four waves.

## Automatic dispatch

The `dispatch` skill starts ready work without a person. Say "set up automatic dispatch" in an Orca chat in the main checkout. It creates one Orca automation:

```
orca automations create --name "orca-sdlc dispatch" --trigger "*/30 * * * *" --provider claude --workspace "path:<main checkout>" --reuse-session --precheck "gh issue list -R <owner>/<repo> --label ready --state open --json number --jq '.[0].number' | grep -q ." --prompt "Follow orca-sdlc:dispatch, section Run. ..." --disabled --json
```

- The precheck skips a tick with no ready issue, so no chat starts for it.
- A run lists the issues with the label (GitHub `gh issue list`, GitLab `glab issue list`, Jira `orca jira search`), drops every story whose story file has a status other than `ready`, checks the Definition of Ready, and hands the rest to `batch` with its limit.
- The batch order confirmation is skipped only for these stories: they carry the ready label and passed the Definition of Ready. A story that fails it stays out and gets its question as an issue comment.
- The merge gate stays with the person. Dispatch never merges.
- Control: `orca automations list`, `orca automations runs --id <id>`, `orca automations edit <id> --enabled|--disabled`, `orca automations remove <id>`.

## Autonomous runs

Add `Autonomous: on` to the batch prompt, and optionally `Max stories: <N>`. The batch writes `autonomous: on` in every story file, and the run needs no person until it ends:

| Stop | Flag off (default) | `Autonomous: on` |
|---|---|---|
| Story order | the user says yes | shown, then started |
| Plan gate | the user answers | the story's words decide, else the recommended option; a risky option parks the story; each pick is an `[auto]` assumption |
| Merge gate and merge | the user answers and merges | after a passed gate the coordinator merges into the working branch (`gh pr merge --squash --match-head-commit`) |
| Retro PR | the user merges | the coordinator merges it before the next dependent story starts |
| needs-human | the user answers | the story is parked; independent stories go on |
| Dead worker | the user types `continue` | the watchdog automation sends the wake |
| End | — | `.agent-out/autonomous-report.md` and one PR from the working branch to the default branch for a person |

`Autonomous: full` takes the recommended option of every plan decision and parks only on failed rounds, rebases or a refused merge. Guards: `story-check --action auto-merge` refuses a merge into the repository's default branch; `hooks/orca-merge-guard.sh` denies `gh pr merge` in every worker worktree and `--admin` in the repository; the gate runs every round with its 3-round limit. Keep a branch rule on the default branch that requires a review, so a person merges there.

## When a run stalls

Orca wakes a coordinator on `worker_done`, an escalation or a question. It sends nothing when a worker dies or when a coordinator ends its turn with work open.

What a stall looks like:

| Case | What you see | Manual recovery |
|---|---|---|
| A worker died | The story stays `running` or `qc-gate`, its last `## Steps` line is a `started` line, and `orca orchestration worker-list` shows the worker as `exited` or `lost` | In the story's chat: "run story-next". It lists the step under "stalled" with the `orca orchestration worker-start ...` command that restarts it |
| A worker reported and nobody handled it | The worker's state is `succeeded` or `failed` and the step has no `completed` line | In the story's chat: `orca orchestration inbox --terminal run:<run id> --limit 50`, then "run story-next" |
| The coordinator stopped with work open | No worker runs, nothing waits for you, and the last `## Steps` line is older than 15 minutes | In the story's chat: "run story-next" |
| The PR is merged and the story still waits | The last line is `wait-merge started` | In the story's chat: "the PR is merged" |
| The coordinator chat is gone | A message to the run gets no reader | Open a chat in the main checkout and say "continue <KEY>" |
| A batch story's coordinator died | `story-next.mjs --batch ... --alive` lists the story under "stalled" | In the batch chat: "run the batch view". It prints the restart of `story-<KEY>` |

See every stall of the repository with one read-only command, from the main checkout:

```
orca orchestration worker-list --json --limit 100 | node <plugin>/templates/story-next.mjs --stalls .agent-out --workers -
```

It prints a `send` list with one `orca orchestration send --to run:<run id> --subject "Stalled <KEY> <step>" --body "..."` command per stalled story, a `tell the person` list for a gone coordinator, and a `check` list with `gh pr view <number> --json state,mergedAt` for each story that waits for a merge. Only `exited` and `lost` count as gone. `unverifiable` proves nothing and lists nothing.

The watchdog runs that view on an interval. Say "set up the watchdog" in an Orca chat in the main checkout. The `watchdog` skill creates one Orca automation whose precheck is the view with `--precheck` (exit 0 when something is listed, 4 when nothing is stalled), so a quiet tick starts no chat. A run sends the printed messages, and each coordinator does its own recovery.

How a new chat continues a story: the story file holds the status, the PR, the head, the rounds, the dispatch ids and the step lines. Open a chat in the main checkout, say "continue <KEY>", and the coordinator runs `orca orchestration run-use --id <run id>` (the `run` field of the story file) and `story-next.mjs` on the file. The script prints the same steps in any chat. A batch continues the same way from `.agent-out/batch-<run>.md`.

## Cleanup after the merge

The `cleanup` step runs once a story is `done`. `templates/story-cleanup.mjs` is read-only: it takes the output of `orca worktree list --json`, keeps only the worktrees named `design-<KEY>`, `qa-<KEY>-write`, `agent-<KEY>`, `agent-<KEY>-fix-<n>`, `gate-<KEY>-<n>`, `retro-<KEY>` and `story-<KEY>`, never the main checkout, and reads each one's git state.

```
orca worktree list --json | node story-cleanup.mjs <story.md> --worktrees - [--json]
```

- "remove" holds one `orca worktree rm --worktree "path:<path>" --json` command per clean, pushed worktree. The coordinator runs them. Orca keeps the local branch.
- "kept" holds every worktree with uncommitted files or commits no remote branch has. Nobody removes those.
- A `qa-` or `gate-` worktree whose only untracked files are byte-equal copies of the held-out tests saved in `.agent-out/<KEY>/` gets `--force`.
- Exit 1: the story is not `done`. The retro worktree stays until its branch is pushed.
- After a squash merge with the remote branch deleted and pruned, the coder's commits are on no remote ref, and its worktree is listed as kept. Remove it by hand with the same command.
- A gate worktree of a round before a rebase holds the commits the rebase replaced. No remote ref has them, so it is listed as kept.

## Cost and tokens

`templates/story-cost.mjs` is read-only and prints one story or one batch.

```
node story-cost.mjs <story.md> [--track-log <csv>] [--transcripts <Claude Code projects dir>] [--json]
node story-cost.mjs --batch <stories-dir> [--among <KEY,KEY>] [--track-log <csv>] [--transcripts <dir>] [--json]
```

| Figure | Source |
|---|---|
| Wall time per step and per story | the `started` and `completed` lines of `## Steps` |
| Gate rounds, failed rounds | the round blocks and `loop_count` |
| Lines, fix rounds, blocking findings, minutes | the story's row in `.agent-out/track-log.csv` |
| Tokens per worker (input, cache write, cache read, output) | Claude Code's session transcripts of the worker's worktree, under `<Claude Code config dir>/projects/`, each message id once, sub-agents included |

The `record` step writes the view to `.agent-out/<KEY>/cost.md`, and `batch` prints the batch view when it finishes.

Missing figures, and why:

- Cost in money. Orca 1.4.268 has no usage or cost command, and the transcripts carry token counts without a price. The script prints "cost: no source" and no amount.
- Tokens of the coordinator chat. It runs in the main checkout, whose transcripts mix every story and every other chat of that folder.
- Tokens of workers on another agent than Claude Code, and of a worker whose step has no `completed` line with a report path.
- Tokens on another machine. The script reads the transcripts of the machine it runs on.

## Code standard

The standard is `standards/code-standard.md`. It covers layout, naming, contracts, migrations, errors, logs, commits and tests. `templates/standard-check.mjs` checks it, and the coordinator runs it in each gate round. Settings live in `.orca-sdlc/standard.json`.

| Mode | Effect |
|---|---|
| gate | A new violation fails the check |
| report | The check lists violations and exits 0 |
| off | The check prints "standard checks off" |

- A new or empty repository starts in `gate` with the layout from the `scaffold` skill.
- An existing repository starts in `report`. `--write-baseline` records today's findings in `.orca-sdlc/standard-baseline.json`, so the standard applies to new and changed code. Nobody moves existing code.
- Committed mode commits the standard files on a branch `orca-sdlc/init`. Local mode writes the same files and lists them in `.git/info/exclude`. Init asks once.

## Doctor

`templates/doctor.mjs` is read-only. `node doctor.mjs [--root <dir>] [--json] [--out <file>]` prints facts, agents, standard, checks and questions. Exit 1 means a check failed. Only `--out` writes a file.

## State check

`templates/story-check.mjs` holds the rules of the story file as code. It reads the story and exits 0 (allowed), 1 (refused, one `refused:` line per broken rule) or 2 (usage or parse error). Only `--record <file>` writes: it appends one JSON line per check (time, key, status, move, action, head, allowed, reasons) to that file.

```
node story-check.mjs <story.md> [--to <status>] [--action merge-gate|gate-round|start] [--head <sha>] [--json]
node story-check.mjs <story.md> --to running|qc-gate --reset-loops
node story-check.mjs <story.md> --action start --stories-dir .agent-out [--limit <N>]
node story-check.mjs --action memcheck --memory-dir docs/agent-memory
```

| Call | Refused when |
|---|---|
| any | `key`, `line`, `status`, `loop_count` (0 to 3) or `branch` (`agent/<key>-<slug>`) is invalid |
| `--to <status>` | the move is outside the table in `story-format` |
| `--action gate-round` | `loop_count` is 3, `pr` or `head` is empty, the story has fewer than 2 criteria (a bug story: fewer than 1) or more than 30, or a feature story has no plan |
| `--reset-loops` | the move differs from `needs-human` to `running` or `qc-gate`. It opens a new round at `loop_count` 3, and the coordinator uses it only after the user's own answer |
| `--action merge-gate`, `--to pr-open` | the last round lacks reviewer PASS, security PASS, qa PASS, po ACCEPT or ci PASS or NONE, has a blocker or major finding, or its `Head:` line differs from the story's `head` or from `--head` |
| `--action start` | the status differs from `ready`, a `depends_on` story is unmerged, a running story shares a file, another exclusive story runs, or N stories run |
| `--action memcheck` | `INDEX.md` misses a note or lists a missing one, or a rule line ends without its source story key |

## Project memory

`docs/agent-memory/` holds one note per topic and `INDEX.md` with one line per note. Init creates it in every project. The retro worker of each merged story adds at most 5 rule lines, each ending with the story key that taught it. The coordinator reads `INDEX.md` and at most 5 matching notes at step 1 of the next story and copies the matching rules into "Knowledge used". The agents read memory only through that section.

## Hook

`hooks/orca-readonly.sh` runs before every Bash call. In an Orca worktree named `design-*`, `qa-*` or `gate-*` it denies `git commit` and `git push` as git subcommands. It does nothing elsewhere. It needs `jq`.

`hooks/orca-merge-guard.sh` runs before every Bash call too. In every Orca worktree it denies `gh pr merge`: workers never merge. In a repository with `.orca-sdlc/` it denies `gh pr merge --admin`, which would bypass the protection of the default branch. It does nothing elsewhere. It needs `jq`.

`hooks/orca-no-attribution.sh` runs before every Bash call too. In any Orca worktree it denies a `git commit`, `gh pr create` or `gh pr edit` whose message, body, or message file named with `-F`, `--file` or `--body-file`, carries a Co-Authored-By trailer or a Generated with Claude Code line. The agent then runs the command again without it. It does nothing outside Orca worktrees. It needs `jq`. `init` also turns attribution off in the project's Claude settings, so the lines are not written in the first place.

## Release a version

1. Run `node --test "plugins/orca-sdlc/tests/*.test.mjs"` from the repository root.
2. Run `claude plugin validate plugins/orca-sdlc` and `claude plugin validate .`.
3. Raise `version` in `.claude-plugin/plugin.json`.
4. Add a CHANGELOG entry.
5. Never set a version in `marketplace.json`.

## Limits

- The state check is code: allowed status moves, the round limit, the merge gate and the batch start rules live in `story-check.mjs`. The sequence is decided by code too: `story-next.mjs` prints the steps that may run. The coordinator still executes them: it runs the Orca commands, writes the specs, copies the results and appends the `## Steps` lines, and no hook stops a coordinator that skips the script. The story file holds the status, the PR, the head, the rounds, the dispatch ids and the step lines, so a new coordinator chat continues from it.
- The sequence script sees only the story file and its flags. The coordinator reads the PR state, the PR head, the base and the live workers and passes them in. A failed rebase and the first story-writing step stay with the coordinator.
- The plugin reports time, rounds and tokens per story and sets no budget. It reports no cost in money: no source gives one.
- The watchdog and dispatch automations were written against the help output of Orca 1.4.268. Their schedule, precheck and message delivery need one live run per project before you rely on them: `orca automations run <id>`, then `orca automations runs --id <id>`.
- Project memory is standard: init creates `docs/agent-memory/` and every merge runs the retro. A repository set up before this step gets the folder from `/orca-sdlc:init --upgrade`.
- The state check and the sequence script trust the story file. It reads no PR, no CI result and no git history: the coordinator passes the PR head with `--head`.
