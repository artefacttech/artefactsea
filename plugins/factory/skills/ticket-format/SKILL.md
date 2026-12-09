---
name: ticket-format
description: Defines the factory ticket file. Covers its fields, the status values and who sets each one, the gate verdict format, timestamps, and the rule that only usage.sh writes usage. Use whenever you read or write a file in factory/tickets/.
user-invocable: false
---

# Ticket format

A ticket is one markdown file with YAML frontmatter. The empty template is `factory/tickets/_TEMPLATE.md` in the project. `/factory:init` copies it from the plugin's `templates/ticket.md`.

## Location

- Ticket files live in the main checkout at `$FACTORY_HOME/factory/tickets/<id>.md`.
- A session in a worktree reaches its ticket through the absolute path in `FACTORY_HOME`.
- Ids are `T-` plus three digits: `T-001`, `T-002`. The next id is one above the highest id in `factory/tickets/` and `factory/archive/`.
- `/factory:retro` moves a finished ticket to `factory/archive/<id>.md`.
- In Bash commands, write literal paths and values. Permission rules match the literal command text, so a command that contains `$FACTORY_HOME` or any other variable is denied. Run `printenv | grep ^FACTORY_` to read the values.

## Writers

Each session writes only its own ticket file. Inside a ticket session, the main session and the coder write. The architect, planner and gate agents are read-only. They return text, and the main session writes it into the ticket.

| Field or section | Written by |
|---|---|
| `id`, `title`, `line`, `depends_on`, `exclusive`, `files_expected`, `budget_usd`, `created` | `/factory:new` |
| Request, Acceptance criteria, Knowledge used | `/factory:new` |
| `branch`, `worktree`, `port`, `database`, `local_mode` | `factory/run.sh` |
| `ci`, `feedback_fp`, `lost_sessions`, `retro_lost`, PR feedback | `factory/run.sh` only |
| `session_id` | `/factory:ticket`, from `FACTORY_SESSION_ID` |
| Architecture note | Main session, from the architect's reply |
| Plan | Main session, from the planner's reply |
| Work log, `files_changed` | coder |
| Gate results, `loop_count` | Main session, from the gate agents' replies |
| `pr` | `/factory:ticket` |
| Timestamps | `usage.sh` for agent steps; the main session for `pr` |
| Assumptions | Main session writes each line and sets `rejected`; `factory/run.sh` sets `confirmed` and `unreviewed` |
| Needs human | Whoever sets status `needs-human` |
| Usage table, `tokens_total`, `cost_usd` | `usage.sh` only |

Never edit the Usage table, `tokens_total` or `cost_usd`. The `usage.sh` hook owns them. Never edit `ci`, `feedback_fp`, `lost_sessions`, `retro_lost` or the "PR feedback" section: `factory/run.sh` owns them.

- `ci` is the state of the PR's checks: `pending`, `green`, `red` or `none` (the repository has no CI).
- `feedback_fp` holds one fingerprint per PR feedback item `run.sh` delivered, so it never sends one twice.
- `lost_sessions` counts sessions that stopped without a result. The first loss restarts the ticket once. The second needs a person.
- "PR feedback" holds one `### Feedback round N` block per round of failed checks, unresolved review comments or conflicts.

## Frontmatter rules

- Keep the YAML valid. Write lists in flow style: `depends_on: [T-001, T-003]`.
- `line` is one of `feature`, `small`, `bug`.
- `files_expected` and `files_changed` hold repository-relative paths.
- `created` is a UTC timestamp.

## Status values

| Status | Meaning | Set by |
|---|---|---|
| `ready` | Waiting for the dispatcher | `/factory:new`, `factory/run.sh split` for a follow-up ticket, and `factory/run.sh resume` when a person answers a `needs-human` ticket |
| `running` | A production line step is working | `/factory:ticket` at start and when the coder resumes after a failed gate |
| `qc-gate` | The QC gate is checking | `/factory:ticket` |
| `pr-open` | The PR is open, or written to `factory/logs/<id>-pr.md` in local mode | `/factory:ticket`, and `factory/run.sh` after a stale ticket passes again |
| `stale` | Another PR merged since this PR opened, or the host reports a conflict | `factory/run.sh` after each merge and on a conflict |
| `needs-human` | The factory stopped and needs a person | `/factory:ticket`, `usage.sh` on budget, `factory/run.sh` on a red baseline |
| `merged` | The user merged the PR | `factory/run.sh` |
| `done` | The retro finished and the ticket is archived | `/factory:retro` |

Before every step, read `status`. Stop when it is `needs-human`.

When you set `needs-human`, write the reason under "Needs human" as one line: `Question: <what a person must decide, with the step and the last error>. Recommended: <the action you advise>. Other options: <the alternatives>.` `run.sh` and the usage hook write their reasons the same way.

## Gate verdicts

Each gate round adds one block under "Gate results":

```markdown
### Round 1
- reviewer: PASS | FAIL
- security: PASS | FAIL
- qa: PASS | FAIL
- po: ACCEPT | REJECT
Findings:
- [reviewer] major src/routes.js:31, the handler ignores the date filter, apply the filter before the query
```

- A finding is one line: `[agent] severity file:line, issue, suggested fix`.
- Severity is `blocker`, `major` or `minor`.
- A verdict is FAIL when at least one of the agent's findings is `blocker` or `major`. Only `minor` findings give PASS.
- po runs only after reviewer, security and qa pass. po gives ACCEPT only when every acceptance criterion is met.
- A gate agent returns its verdict and findings in exactly this format. The main session copies them into the ticket unchanged.
- With no findings, an agent writes the line `Findings: none`.
- qa and po add a `Criteria:` list after their verdict line: one line per criterion with its test or its evidence. The main session copies it with the rest of the reply.

## Assumptions

A choice the main session made on its own, instead of asking, is one line under "Assumptions":

```markdown
- A1 2026-12-09T10:02:11Z: Which page size does the export list use? The ticket names none. Assumed: 20 rows. Why: the other lists use 20. If wrong: change PAGE_SIZE in src/export.js. State: open
```

- The first line replaces the template's placeholder. Write nothing else in the section.
- Ids run A1, A2, ... in the ticket. The time is UTC, from `date -u +%Y-%m-%dT%H:%M:%SZ`.
- The question holds the facts a person needs to answer it without the code.
- `State:` is one of:
  - `open`: written by the main session.
  - `confirmed <who> <time>`: a person approved the PR with `factory/run.sh approve`.
  - `unreviewed <time>`: the merge policy merged it without a person.
  - `rejected <time>: <the person's answer>`: a person's note named the id. The main session sets it.
- Only `run.sh` sets `confirmed` and `unreviewed`.
- A line `run.sh` cannot read counts as open, and holds the merge for a person.

### May assume

The main session may assume only when every row holds. Otherwise it asks with needs-human.

| Check | Holds when |
|---|---|
| Reversible | A later small change undoes a wrong choice |
| Inside the ticket | It stays within the acceptance criteria and `files_expected`, and changes the meaning of no criterion |
| Not sensitive | It touches no protected path, no data migration or deletion, no auth or permission rule, no money or pricing, no public API or contract shape, no new dependency or external service |
| Honest | A wrong choice would not mislead a user about their data |
| Few | It would be at most the fifth open assumption of the ticket. A sixth means the ticket is underspecified |

## Untested criteria

When a person answers a missing service with `cannot test here`, the main session writes one Work log line per criterion whose test needs that service:

```markdown
- main 2026-12-09T10:02:11Z: untested AC2: no postgres. The export query test needs a postgres server.
```

- The kind is the one `run.sh env need` asked for: `postgres`, `mysql`, `redis` or `mongo`.
- qa and po report such a criterion as untested, never as passed or met.
- While such a line exists, the merge waits for a person's `factory/run.sh approve`.

## Timestamps

- The Timestamps table has one row per step: `| coder | 2026-12-08T10:02:11Z | 2026-12-08T10:09:40Z |`.
- The usage hook writes the agent rows: the start when an agent launches, the end when it returns. Agents and the main session never write agent rows.
- The main session writes rows only for its own step, `pr`, with times from `date -u +%Y-%m-%dT%H:%M:%SZ`.
- The row without an end time is the current step. `factory/run.sh status` and the board read it from there.
- Step names: `architect`, `planner`, `coder`, `reviewer`, `security`, `qa`, `po`, `pr`. Gate rounds follow each other in the table.

## Knowledge used

- One line per item.
- A memory note: `[[note]]` and the rule copied from it. A decision from `[[decisions]]` keeps its marking, such as `Unreviewed`.
- An ADR or document: its repository path and a one-line summary.
- The architect, planner, coder and gate agents read memory only through this section.
