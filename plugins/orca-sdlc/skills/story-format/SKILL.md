---
name: story-format
description: Defines the Orca story file. Covers its location, who writes each field and section, the frontmatter rules, the status values and who sets each one, the Steps section, worker reports, the gate verdict format, assumptions and untested criteria. Use whenever you read or write a story file at .agent-out/<KEY>/story.md.
user-invocable: false
---

# Story format

A story is one markdown file with YAML frontmatter. The empty template is `${CLAUDE_PLUGIN_ROOT}/templates/story.md`.

## Location

- The story file lives in the main checkout at `.agent-out/<KEY>/story.md`. The folder is git-ignored.
- A worker gets the absolute path of its story file in its spec. Read it there. A worker in its own worktree never looks for the story inside the worktree.
- `<KEY>` is the Jira or Linear key (`PROJ-123`), or the key the coordinator gave a story that has no tracker entry.
- The coordinator writes the round diff of each gate round to `.agent-out/<KEY>/round<N>.diff` next to the story file and names its absolute path in the gate spec.
- In Bash commands, write literal paths and values. Permission rules match the literal command text, so a command that contains a variable can be denied.

## Writers

The coordinator writes everything except the Work log and `files_changed`, which the coder writes. Every other worker and agent is read-only on the story. They return text, and the coordinator writes it into the story.

| Field or section | Written by |
|---|---|
| `key`, `title`, `line`, `architecture`, `ui`, `depends_on`, `exclusive`, `files_expected`, `base`, `created` | coordinator |
| `autonomous` | batch, from the prompt's `Autonomous:` words; the user may change it on one story |
| Request, Acceptance criteria, Knowledge used | coordinator, from the `story-splitting` output |
| `branch`, `pr`, `head`, `run`, `dispatches` | coordinator |
| Architecture note | coordinator, from the `design-<KEY>` worker's report file |
| UI note | coordinator, from the `design-<KEY>` worker's report file, on a feature story with `ui: true` |
| Plan | coordinator, from the `design-<KEY>` worker's report file |
| Acceptance tests | coordinator, from the `qa-<KEY>-write` worker's reply |
| Work log, `files_changed` | coder (`agent-<KEY>`) |
| Gate results, `loop_count` | coordinator, from the gate worker's reply. A failed round raises `loop_count` in the same edit that adds its block |
| Assumptions | coordinator |
| Needs human | coordinator |
| `status` | coordinator, per the table below |
| Steps | coordinator, one appended line per step event |

The story file grows by appending, section by section. Nobody rewrites an earlier line of a section. The frontmatter fields are the one place where a value changes.

## Frontmatter rules

- Keep the YAML valid. Write lists in flow style: `depends_on: [PROJ-101, PROJ-103]`.
- `line` is one of `feature`, `small`, `bug`.
- `architecture` is `true` when the story changes module boundaries, the data model or public interfaces. The `design-<KEY>` worker runs the architect agent only then.
- `autonomous` is `off` (default), `on` or `full`. With `on` or `full` the coordinator answers the plan gate by rule, merges the story's PR and its retro PR into the working branch after a passed gate, and parks what needs a person. `full` takes the recommended option of every plan decision and parks only on failed rounds, rebases or a refused merge. `story-check --action auto-merge` refuses a merge into the repository's default branch.
- `ui` is `true` when the story changes what a user sees. On the feature line the design worker writes the UI note before the plan. qa checks each UI criterion and the UI note in Orca's embedded browser and records a screenshot path per criterion, in the browser pass of a round where reviewer, security and the test checks pass.
- `files_expected` and `files_changed` hold repository-relative paths.
- `base` is the ref the diff is taken against, for example `origin/main`.
- `branch` is `agent/<KEY>-<slug>`.
- `loop_count` is a whole number from 0 to 3: the count of failed gate rounds.
- `created` is a UTC timestamp.

## Status values

| Status | Meaning | Set by |
|---|---|---|
| `ready` | The story waits for the coordinator to start a worker | coordinator at creation, and when the user answers a `needs-human` story |
| `running` | A worker is working: design, qa write, coder | coordinator when it starts a worker, and when the coder resumes after a failed gate |
| `qc-gate` | A `gate-<KEY>-<n>` worker is checking the PR head | coordinator |
| `pr-open` | The PR is open and the gate passed | coordinator |
| `stale` | Another PR merged since this PR opened, or the host reports a conflict | coordinator, after each merge and on a conflict |
| `needs-human` | The work stopped and the user must decide | coordinator, from a worker's `worker_done` with outcome failed or from an `orca orchestration ask` |
| `merged` | The user merged the PR | coordinator, after the user's merge |
| `done` | The retro finished | coordinator |

Before every step, read `status`. Stop when it is `needs-human`.

## State check

`${CLAUDE_PLUGIN_ROOT}/templates/story-check.mjs` is the judge of allowed moves. The coordinator runs it before every status change, every gate round and the merge gate, and proceeds only on exit 0. Exit 1 prints one `refused:` line per broken rule. Exit 2 is a usage or parse error. The script only reads the story; `--record <file>` appends one JSON line per check to that file.

```
node "${CLAUDE_PLUGIN_ROOT}/templates/story-check.mjs" <story.md> [--to <status>] [--action merge-gate|gate-round|start] [--head <sha>] [--reset-loops] [--json]
```

Every call checks the frontmatter: `key`, `line`, `status`, `loop_count` and `branch`.

| From | `--to` allows |
|---|---|
| `ready` | `running` |
| `running` | `qc-gate`, `needs-human` |
| `qc-gate` | `running`, `pr-open`, `needs-human` |
| `pr-open` | `merged`, `stale`, `running`, `needs-human` |
| `stale` | `running`, `qc-gate`, `needs-human`, `merged` (the user merged the stale PR on the host) |
| `needs-human` | `ready`, `running`, `qc-gate` |
| `merged` | `done` |

A move to the same status is allowed.

- `--action gate-round` needs `pr` and `head`, 2 to 30 acceptance criteria with text (a bug story: 1 to 30), `loop_count` below 3, and on the feature line a written Plan.
- `--reset-loops` opens a new round for a story at `loop_count` 3. It applies only to the move from `needs-human` to `running` or `qc-gate`, and the coordinator uses it only after the user's own answer to continue. The coordinator then sets `loop_count` to 0 and writes the Work log line `- user <time>: continue after 3 rounds: <the user's words>`. That line is the one Work log line the coordinator writes. Without the flag, the gate round stays refused.
- `--action merge-gate`, and every `--to pr-open`, reads the last round block: reviewer PASS, security PASS, qa PASS, po ACCEPT, ci PASS or NONE, no `blocker` or `major` finding, and a `Head:` line that matches the story's `head` and `--head`.
- `--action start --stories-dir .agent-out --limit <N>` is the batch start: status `ready`, every `depends_on` story `merged` or `done`, no shared file with a `running` or `qc-gate` story, one `exclusive` story at a time, and fewer than N stories at `running` or `qc-gate`.
- `--action memcheck --memory-dir docs/agent-memory` checks project memory and takes no story file.

When the status becomes `needs-human`, the coordinator writes the reason under "Needs human" as one line: `Question: <what the user must decide, with the step and the last error>. Recommended: <the action you advise>. Other options: <the alternatives>.` The coordinator then asks the user, through a gate or a plain question. A worker that needs a decision reports `worker_done` with outcome failed and that line, or asks through `orca orchestration ask`.

## Steps

`## Steps` is the last section of the story file. The coordinator appends one line when a step starts and one when it completes:

```markdown
- design started 2026-12-09T10:02:11Z dispatch ctx_cd11c31b78a8
- design completed 2026-12-09T10:09:40Z /abs/worktree/.agent-out/PROJ-123/design-PROJ-123.md
- plan-gate started 2026-12-09T10:10:02Z
- plan-gate completed 2026-12-09T10:14:30Z approve
```

- The line format is `- <step id> started <UTC time> [dispatch <id>]` and `- <step id> completed <UTC time> [<result path>]`. The time comes from `date -u +%Y-%m-%dT%H:%M:%SZ`.
- Step ids: `run`, `design`, `qa-write`, `plan-gate`, `code`, `rebase-<k>`, `gate-round-<N>`, `fix-<N>`, `needs-human`, `merge-gate`, `wait-merge`, `retro`, `record`, `cleanup`.
- The result of `plan-gate` is the user's answer `approve` or `revise`. The result of `merge-gate` is `merge` or `revise`. Every other result is the path of the worker's report file.
- A step with a `started` line and no later `completed` line is running. A `started` line after a `completed` line runs the step again (the design after a "revise" answer).
- The coordinator appends lines and never rewrites or removes an earlier one.
- `${CLAUDE_PLUGIN_ROOT}/templates/story-next.mjs` reads this section, the frontmatter and the other sections, and prints the steps that may run now. A story file without the section still works: the script then reads the fields, the `dispatches` map and the sections alone.

## UI note

A feature story with `ui: true` has a `## UI note` section between the Architecture note and the Plan. The `design-<KEY>` worker writes it with `orca-sdlc:ui-ux-pro-max` before the planner runs, and the coordinator copies it in. At most 40 lines:

```markdown
Sources: DESIGN.md, src/screens/receipts/List.tsx
Layout: one table under the page header, filters in the existing toolbar
Components: DataTable, FilterChip, EmptyState (all existing)
States: loading skeleton rows, empty with EmptyState, error banner with retry, success toast
Tokens: color.surface, color.danger, space.4, type.body
Accessibility checks: contrast 4.5:1 on the banner text; Tab reaches every filter in visual order; every input has a label
```

- When the project has a design file or existing screens, the note follows them and proposes nothing that departs from them. Tokens carry the names the design file uses.
- A project with neither names the `ui-ux-pro-max` design system output under Sources.
- The planner plans to the note, the coder builds to it, and qa checks it in the browser.
- `story-next.mjs` counts the design step of such a story as complete only when this section has text.

## Reports

Every worker writes its full report to `<worktree>/.agent-out/<KEY>/<worker name>.md` and returns at most 300 words plus that path in `worker_done`. A gate worker returns the round block in full, because the block is the record. The coordinator copies into the story only the Architecture note, the Plan, the acceptance test path with its result, and each round block. Everything else stays in the report file, and the `completed` line of the step names its path.

## Gate verdicts

Each gate round adds one block under "Gate results":

```markdown
### Round 1
Head: 4c1e9a7d02b35f6e8a1c9d7b3e5f0a2c4d6e8f01
- reviewer: PASS | FAIL
- security: PASS | FAIL
- qa: PASS | FAIL
- po: ACCEPT | REJECT
- ci: PASS | FAIL | NONE
Findings:
- [reviewer] major src/routes.js:31, the handler ignores the date filter, apply the filter before the query
```

- `Head:` names the PR head commit the round checked, in full or as its first 7 or more characters. Two full 40-character commits must be equal. The gate worker writes it from `git rev-parse HEAD`. The merge gate needs it to match the story's `head`.
- A finding is one line: `[agent] severity file:line, issue, suggested fix`.
- Severity is `blocker`, `major` or `minor`.
- A verdict is FAIL when at least one of the agent's findings is `blocker` or `major`. Only `minor` findings give PASS.
- `ci` is the gate worker's verdict on the host. `PASS`: every check is green on the round's head. `FAIL`: a check failed, a check did not run, or the PR is not mergeable. `NONE`: the repository has no CI. Its findings carry the tag `[ci]`.
- `SKIPPED` is a verdict of reviewer, security, qa and po, allowed only together with `ci: FAIL`: the gate worker found the PR unmergeable or its checks red before it launched an agent. The state check treats such a round as a failed round.
- po runs only after reviewer, security and qa pass and ci is PASS or NONE. po gives ACCEPT only when every acceptance criterion is met.
- A gate agent returns its verdict and findings in exactly this format to the gate worker's main session. The gate worker assembles the round, posts it as one PR comment and returns it in `worker_done`. The coordinator copies it into the story unchanged.
- With no findings, an agent writes the line `Findings: none`.
- qa and po add a `Criteria:` list after their verdict line: one line per criterion with its test or its evidence. The coordinator copies it with the rest of the reply.
- On a story with `ui: true`, each qa line of a UI criterion ends with `screenshot <absolute path>`, the file `orca screenshot` saved for that criterion. A round that failed before its browser pass shows `browser pending` on those lines; a passed round never does.

## Assumptions

A choice the coordinator made on its own, instead of asking, is one line under "Assumptions":

```markdown
- A1 2026-12-09T10:02:11Z: Which page size does the export list use? The story names none. Assumed: 20 rows. Why: the other lists use 20. If wrong: change PAGE_SIZE in src/export.js. State: open
```

- The first line replaces the template's placeholder. Write nothing else in the section.
- In an autonomous story the coordinator's own picks carry the tag `[auto]` after the time: `- A3 <time>: [auto] plan decision 1: ...`. The batch report lists every such line.
- Ids run A1, A2, ... in the story. The time is UTC, from `date -u +%Y-%m-%dT%H:%M:%SZ`.
- The question holds the facts a person needs to answer it without the code.
- `State:` is one of:
  - `open`: written by the coordinator.
  - `rejected <time>: <the user's answer>`: the user's note named the id. The coordinator sets it.

### May assume

The coordinator may assume only when every row holds. Otherwise it asks the user and sets `needs-human`.

| Check | Holds when |
|---|---|
| Reversible | A later small change undoes a wrong choice |
| Inside the story | It stays within the acceptance criteria and `files_expected`, and changes the meaning of no criterion |
| Not sensitive | It touches no protected path, no data migration or deletion, no auth or permission rule, no money or pricing, no public API or contract shape, no new dependency or external service |
| Honest | A wrong choice would not mislead a user about their data |
| Few | It would be at most the fifth open assumption of the story. A sixth means the story is underspecified |

## Untested criteria

When a criterion needs a service nobody could provide (a database, a cache, a device), the coder writes one Work log line for it:

```markdown
- coder 2026-12-09T10:02:11Z: untested AC2: no postgres. The export query test needs a postgres server.
```

- The line format is `- coder <time>: untested AC<n>: no <kind>. <why>`.
- qa and po report such a criterion as untested, never as passed or met.

## Knowledge used

- One line per item.
- A memory note: `[[note]]` and the rule copied from it. The project's notes live in `docs/agent-memory/`, which `init` creates.
- An ADR or document: its repository path and a one-line summary.
- The architect, planner, coder and gate agents read memory only through this section.
