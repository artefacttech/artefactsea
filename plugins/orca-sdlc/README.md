# orca-sdlc

Claude Code plugin that standardises skills, seven agents and a code standard for stories run through the Orca app. Version 1.0.0.

A coordinator chat in the main checkout takes one story through design, test-first coding and a QC gate (reviewer, security and QA in parallel, then PO) to a pull request. A person merges it.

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

## Install

```
gh auth setup-git
claude plugin marketplace add artefacttech/artefactsea
claude plugin install orca-sdlc@artefactsea
```

Then run `/orca-sdlc:init` once per project, in the project root. It runs the doctor, shows one screen, asks once and writes `AGENTS.md`, the ignore lines, the code standard files and the project memory folder `docs/agent-memory/` with `INDEX.md`. Run `/orca-sdlc:init --upgrade` after a new plugin version.

## Workflow

The skill `sdlc-coordinator` runs these steps in an Orca chat in the main checkout. The sequence script `templates/story-next.mjs` decides on every turn which of them may run now.

1. Read the story and the matching notes of `docs/agent-memory/`, pick the line (feature, small or bug) and write `.agent-out/<KEY>/story.md` with the matching rules under "Knowledge used".
2. Create an Orca run for the story.
3. Feature line: start `design-<KEY>` (architect, then planner) and `qa-<KEY>-write` (held-out acceptance tests) together, as soon as the run exists and the criteria have text.
4. Feature line: plan gate. The user approves the plan unless it ends with `Open decisions: none`.
5. Start `agent-<KEY>`, the coder. It works test first and opens the PR. The coordinator writes the gate spec while the coder's last verification runs and starts the gate worker in the turn the PR is reported.
6. When the base moved, the coder rebases first. Start `gate-<KEY>-<n>` at the PR head. It checks first that the PR is mergeable and CI is green; on a conflict or a red check it launches no agent and returns a round with `ci: FAIL` and the other verdicts `SKIPPED`. Otherwise it runs reviewer, security and QA in parallel, then PO, and posts the round as one PR comment. The round block names the head commit it checked and the ci verdict.
7. On FAIL or REJECT, raise `loop_count`, send the findings to the coder and run a new round. Three failed rounds set `needs-human`, and the state check refuses a fourth round.
8. After a full pass with a moved base, the coder rebases, and the new head gets one more round.
9. Merge gate. The state check allows it only on a full pass of the last round at the PR's current head. After the answer "merge", the coordinator tells the user to merge the PR on the host and continues when the host reports it merged. The coordinator never merges and never asks a worker to merge.
10. After every merge, start a retro worker. It writes a regression test per defect the gate caught and the story's lessons as rule lines in `docs/agent-memory/`, where step 1 of the next story reads them. Then record the story in `.agent-out/track-log.csv` and in a Jira comment.

Before every status change, every gate round and the merge gate, the coordinator runs the state check and proceeds only on exit 0.

Every worker writes its full report to `<worktree>/.agent-out/<KEY>/<worker name>.md` and returns at most 300 words plus that path. A gate worker returns the round block in full. The coordinator copies the note, the plan and each round block into the story and refers to the rest by path.

## How the sequence is decided

The script decides, the coordinator acts, and Orca runs the workers.

- `templates/story-next.mjs` holds the procedure as a dependency graph. It reads one story file and the facts passed in flags, and prints the steps that may run now. It calls no network and no Orca command, and it writes no file.
- The coordinator runs it on every turn and every wake, carries out each printed step with Orca commands, and appends one line per step event to the story's `## Steps` section. It starts no step the script does not print.
- Orca starts the workers, wakes the coordinator and holds the gates.

```
node story-next.mjs <story.md> [--json] [--pr-state open|merged|closed] [--pr-head <sha>] [--base-moved true|false] [--alive <name,name>]
node story-next.mjs --batch <stories-dir> [--among <KEY,KEY>] [--limit <N>] [--alive <name,name>] [--json]
```

| Step | May run when |
|---|---|
| `run` | the run id is empty |
| `design`, `qa-write` | feature line and the run exists; both are offered in one call. `qa-write` needs criteria with text |
| `plan-gate` | the Plan ends with open decisions |
| `code` | small and bug: the run exists. feature: `design` and `qa-write` are completed and the plan gate is approved or skipped |
| `rebase-<k>` | the PR exists and `--base-moved true`, or the status is `stale` |
| `gate-round-<N>` | `pr` and `head` are recorded, the base stands and `story-check --action gate-round` allows it. A recorded PR is enough: the coder's `completed` line can follow |
| `fix-<N>` | round N failed and `loop_count` is below 3, or the user answered "revise" at the merge gate |
| `needs-human` | `loop_count` is 3 and the last round failed, or the PR is closed |
| `merge-gate` | `story-check --action merge-gate --head <--pr-head>` allows it: a full pass on the current head with ci PASS or NONE |
| `wait-merge` | the user answered "merge" |
| `retro`, then `record` | `--pr-state merged`; `record` follows the completed retro |

- Output per step: its id, why it may run, the action text (worker name, skills or agents, spec file, command) and the `## Steps` line to append. Running steps are listed with what to do on their report. With `--alive`, a running step whose worker is gone is listed as stalled with its restart command. A step that waits names its reasons, including a fact flag that is missing.
- A completed step never appears again, and two calls on the same file print the same view. A new chat continues with the same command.
- A story file without `## Steps` still works: the script reads the fields, the `dispatches` map and the sections.
- Exit 0: the view was printed. Exit 1: the story file breaks a state check rule. Exit 2: usage or parse error.
- `--batch` prints which stories may start now (the rules of `story-check --action start`, plus the stories started in the same call), which wait and why, which are stalled, each overlap in `files_changed`, and one summary line per story: key, line, status, PR, rounds, and what waits for the user.

## Agents

| Agent | Role | Tools | Model | Skills |
|---|---|---|---|---|
| architect | Architecture note for feature stories | Read, Grep, Glob, mcp__codegraph__* | claude-opus-5-5 | architecture-note, code-standard, story-format |
| planner | Ordered plan with files and a proving test per step | Read, Grep, Glob, mcp__codegraph__* | claude-opus-5-5 | task-planning, code-standard, story-format |
| coder | The only agent that changes code, commits and pushes | Read, Edit, Write, Bash, Grep, Glob, mcp__codegraph__* | claude-opus-5-5 | test-first-coding, code-standard, systematic-debugging, verification-before-completion, receiving-code-review, pr-writing, story-format |
| reviewer | Gate review of the round diff | Read, Grep, Glob, mcp__codegraph__* | claude-sonnet-5-5 | code-review, standard-review, code-standard, story-format |
| security | Gate security check | Read, Grep, Glob, Bash, mcp__codegraph__* | claude-sonnet-5-5 | security-scan, story-format |
| qa | Held-out tests, then the run phase at the PR head | Read, Write, Bash, Grep, Glob | claude-sonnet-5-5 | criteria-testing, story-format |
| po | Accepts or rejects per acceptance criterion | Read | claude-sonnet-5-5 | acceptance-check, story-format |

Agents never call other agents. The main session of a worker launches them. CodeGraph tools apply when the project has them.

## Skills

| Skill | Used by | Origin |
|---|---|---|
| sdlc-coordinator | The Orca chat in the main checkout | Team |
| batch | The Orca chat in the main checkout, for several stories | Team |
| init | The user, once per project | Team |
| story-format | Coordinator and all agents | Team |
| story-splitting | Coordinator | Third party (mattpocock/skills) |
| grill-me | Coordinator | Third party (mattpocock/skills) |
| task-planning | planner | Third party (obra/superpowers) |
| architecture-note | architect | Team |
| test-first-coding | coder | Third party (obra/superpowers) |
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
| ui-ux-pro-max | coder, on stories with `ui: true` | Third party (nextlevelbuilder/ui-ux-pro-max-skill) |

`SOURCES.md` lists the repository, path, commit, licence and changes of each third-party skill.

## Several stories at once

The `batch` skill runs a list of stories with a limit of 3 running at once (the user can name another number). It writes each story file, orders the stories by `depends_on`, shared files and the `exclusive` flag, and shows the order for a yes. On each wake it runs `story-next.mjs --batch`, starts the stories the view prints, writes the view to `.agent-out/batch-<run>.md`, shows the summary and ends its turn. A story starts only when `story-check.mjs --action start` exits 0. It starts one story coordinator per story as a nested Orca coordinator. A story stops counting as running at `pr-open`, `needs-human` or `done`, and the next story starts. It never merges.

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
| `--action gate-round` | `loop_count` is 3, `pr` or `head` is empty, the story has fewer than 2 criteria (a bug story: fewer than 1) or more than 5, or a feature story has no plan |
| `--reset-loops` | the move differs from `needs-human` to `running` or `qc-gate`. It opens a new round at `loop_count` 3, and the coordinator uses it only after the user's own answer |
| `--action merge-gate`, `--to pr-open` | the last round lacks reviewer PASS, security PASS, qa PASS, po ACCEPT or ci PASS or NONE, has a blocker or major finding, or its `Head:` line differs from the story's `head` or from `--head` |
| `--action start` | the status differs from `ready`, a `depends_on` story is unmerged, a running story shares a file, another exclusive story runs, or N stories run |
| `--action memcheck` | `INDEX.md` misses a note or lists a missing one, or a rule line ends without its source story key |

## Project memory

`docs/agent-memory/` holds one note per topic and `INDEX.md` with one line per note. Init creates it in every project. The retro worker of each merged story adds at most 5 rule lines, each ending with the story key that taught it. The coordinator reads `INDEX.md` and at most 5 matching notes at step 1 of the next story and copies the matching rules into "Knowledge used". The agents read memory only through that section.

## Hook

`hooks/orca-readonly.sh` runs before every Bash call. In an Orca worktree named `design-*`, `qa-*` or `gate-*` it denies `git commit` and `git push` as git subcommands. It does nothing elsewhere. It needs `jq`.

## Release a version

1. Run `node --test "plugins/orca-sdlc/tests/*.test.mjs"` from the repository root.
2. Run `claude plugin validate plugins/orca-sdlc` and `claude plugin validate .`.
3. Raise `version` in `.claude-plugin/plugin.json`.
4. Add a CHANGELOG entry.
5. Never set a version in `marketplace.json`.

## Limits

- The state check is code: allowed status moves, the round limit, the merge gate and the batch start rules live in `story-check.mjs`. The sequence is decided by code too: `story-next.mjs` prints the steps that may run. The coordinator still executes them: it runs the Orca commands, writes the specs, copies the results and appends the `## Steps` lines, and no hook stops a coordinator that skips the script. The story file holds the status, the PR, the head, the rounds, the dispatch ids and the step lines, so a new coordinator chat continues from it.
- The sequence script sees only the story file and its flags. The coordinator reads the PR state, the PR head, the base and the live workers and passes them in. A failed rebase and the first story-writing step stay with the coordinator.
- The plugin tracks no usage or budget. The budget rule of the guide is dropped.
- Project memory is standard: init creates `docs/agent-memory/` and every merge runs the retro. A repository set up before this step gets the folder from `/orca-sdlc:init --upgrade`.
- The state check and the sequence script trust the story file. It reads no PR, no CI result and no git history: the coordinator passes the PR head with `--head`.
