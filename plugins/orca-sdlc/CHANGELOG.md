# Changelog

## 1.6.0 (2026-12-12)

- Autonomous runs: `Autonomous: on|full|off` and `Max stories: <N>` in the batch prompt, story field `autonomous`. With the flag the batch starts without the yes and turns the watchdog on; each coordinator answers its plan gate by rule (`[auto]` assumptions), merges its PR into the working branch after a passed gate and merges its retro PR before record; a story that needs a person is parked while independent stories go on; the batch ends with `.agent-out/autonomous-report.md` and one PR from the working branch to the default branch. In the pilot dry run the person's merge waits added up to more than 6 hours.
- `story-check --action auto-merge --default-branch <branch>`: allows an autonomous merge only at `pr-open` with a passed round on the current head (or for the retro PR of a merged story), and never into the default branch. A story that depends on an autonomous story starts when that story is `done`.
- Hook `orca-merge-guard.sh`: denies `gh pr merge` in every Orca worker worktree and `--admin` in a repository with `.orca-sdlc/`.
- Flag off: unchanged.

## 1.5.0 (2026-12-11)

- Discover stage: skill `discover` and the agents `discover-research` and `discover-directions`. Research of products, patterns, personas, journeys, friction and states; three design directions drawn at once as screens; published to a Claude Design canvas when the chat has the claude-artifacts tools, else local previews; the user picks once and the stage writes `docs/discovery/<slug>.md` and the chosen screens.
- `templates/screens.mjs`: `render` makes PNG previews with a local Chrome; `dc` turns screens into canvas artboards and `canvas.json`, merging a new page into an existing canvas.
- Desktop screens by default: `discover` and `spec-ux` draw phone screens only when the user asks for a phone view; `DESIGN.md`'s responsive rules cover the other widths.
- `screens.mjs render` draws a screen narrower than 500px (a phone) in an iframe of its own width. Headless Chrome lays a page out at least 500px wide, so the first live run's 390px previews were drawn at 500px and cut, and all three directions looked as if they overflowed sideways.
- Design and spec checks from the most-starred skill repositories, written in our words with provenance and licences: `design-critique` (pbakaus/impeccable: heuristics, craft floor, refuse list, detector), `spec-clarify` and `spec-analyze` (github/spec-kit: clarify and analyze). `discover-directions` and `spec-ux` check their screens before they return; `spec-review` adds a consistency pass across the product spec, `DESIGN.md`, screens and tickets, and a design-quality pass. `specify` asks at most 5 questions and shows every other gap as an assumption marked `assumed`. In the first live run `spec-review` passed final screens on which Impeccable's detector found 20 findings, low-contrast text among them, and the product spec asked 9 questions.
- `screens.mjs check`: runs Impeccable's detector on the screens when it is installed and prints one line per distinct finding per screen and a total; prints `skipped` when it is not installed.
- `specify`: switch `Discover: auto|on|off`; never asks again what discovery decided; `spec-ux` builds the final screens from the chosen direction and publishes them on the canvas page Final; approval writes `docs/design/screens/`; UI tickets name their screens; `spec-review` checks no rework and that every named screen exists.

## 1.4.0 (2026-12-11)

- Spec stage before the build: skill `specify` and the agents `spec-requirements`, `spec-ux` and `spec-review`. In a normal Claude chat it turns a request, rough tickets or a rebuild target into a product spec, one `DESIGN.md` and tickets split into waves with contracts. The user answers the open questions once and approves once; an independent reviewer checks coverage, testable criteria, decisions, design, contracts, split and format. It writes `docs/specs/`, `DESIGN.md` and `docs/tickets/` after the approval and prints the batch prompt. In the pilot dry run, gaps such as missing width rules and font and colour conflicts surfaced at plan gates in the middle of the run.

## 1.3.0 (2026-12-11)

- Wave preview `templates/waves.mjs`: reads the frontmatter of tickets or story files and prints the waves (stories that run together), each held-back reason and each hot file. Works on plain ticket files, with no Orca run.
- `story-splitting` step 9a: runs the preview, proposes a prefactor story that splits a hot file by area, and drops files a story does not need; tickets that arrive written get the preview and a proposal, unchanged. New rule: split at the contract when an endpoint and its page would chain several stories.
- `batch` shows the wave of each story and the hot files in its start table.
- In the pilot, two hot files made six tickets run one after another; split by area they run in four waves.

## 1.2.1 (2026-12-11)

- No AI attribution in commits and pull requests. New hook `orca-no-attribution.sh`: in any Orca worktree it denies a `git commit`, `gh pr create` or `gh pr edit` whose message, body or message file carries a Co-Authored-By trailer or a Generated with Claude Code line, and the agent retries without it. `init` (and `init --upgrade`) merges `"attribution": {"commit": "", "pr": ""}` into the project's Claude settings, so the lines are not written in the first place. In the pilot dry run, 71 of 82 commits on the working branch carried the trailer.

## 1.2.0 (2026-12-11)

- New skill `ponytail` (DietrichGebert/ponytail 5.3.3, MIT): the coder makes every change, fix rounds included, the smallest complete one, and names what it skipped and any risk in the Work log and `worker_done`. It is in the coder's skills, the coordinator's code spec and the code action of `story-next.mjs`. The story's criteria, the Plan and test-first-coding still decide what must exist and be tested. In the pilot dry run the coder's pull requests ran to 1,343 added lines for one ticket.
- Update an installed copy with `claude plugin update orca-sdlc`.

## 1.1.1 (2026-12-11)

- Browser pass: on a story with `ui: true` the gate worker launches qa for the embedded-browser checks only after reviewer, security and qa's test checks returned PASS in that round. A round that fails earlier runs no browser check and marks the UI criterion lines `browser pending`. The first UI story of the pilot spent 74 minutes in a failed round that ran 20 browser checks.

## 1.1.0 (2026-12-10)

- Automatic dispatch: skill `dispatch` creates one Orca automation (`orca automations create` with a precheck) that lists the stories marked ready on the code host and hands them to `batch`. A story with a story file in any status but `ready` is never started again. The batch order confirmation is skipped only for labelled stories that pass the Definition of Ready. The merge gate stays with the person.
- Wake signal for stalled runs: `story-next.mjs --stalls <stories-dir> --workers <file|->` reads the output of `orca orchestration worker-list --json` and prints one `orca orchestration send --to run:<id>` command per stalled story (a worker `exited` or `lost`, a report nobody handled, no step event for `--idle-minutes`), a line for the person when a story coordinator is gone, and a merge check for a story that waits for its merge. Skill `watchdog` runs it from an Orca automation; `--precheck` makes a quiet tick start no chat.
- `story-next.mjs <story.md> --workers <file|->` reads worker state and liveness from the same list, beside `--alive`.
- Worktree cleanup: new step `cleanup` after `record`, once the story is `done`. `templates/story-cleanup.mjs` prints one `orca worktree rm --worktree "path:<path>" --json` command per worktree of that story and keeps every worktree with uncommitted files or unpushed commits.
- Cost and tokens: `templates/story-cost.mjs` prints wall time per step, gate rounds, the track log row and tokens per worker from Claude Code's session transcripts, per story and per batch. The `record` step writes it to `.agent-out/<KEY>/cost.md`. No source gives a cost in money, and the script prints none.
- UI design step: a feature story with `ui: true` gets a `## UI note` (layout, components, states, tokens, accessibility checks) from the design worker with `ui-ux-pro-max`, following the project's design file and screens. `story-next.mjs` counts the design step as complete only with the note. The QA run phase checks the UI criteria and the note in Orca's embedded browser and records a screenshot path per criterion.
- README sections "When a run stalls", "Automatic dispatch", "Cleanup after the merge" and "Cost and tokens".
- Upgrade: a feature story with `ui: true` that has no code step yet needs its `## UI note` section before `code` is offered. A story that was `done` before 1.1.0 gets no cleanup step.

## 1.0.1 (2026-12-10)

- A gate round accepts a story with up to 30 acceptance criteria (before: 5). A split story still gets 2 to 5; a ticket run whole keeps its own criteria.

## 1.0.0 (2026-12-10)

- Coordinator skill `sdlc-coordinator` runs one story through design, test-first coding, a QC gate and a merge gate with Orca workers, and never merges.
- Story file format (`story-format`) and template, kept in `.agent-out/<KEY>/story.md` and git-ignored.
- Seven agents: architect, planner, coder, reviewer, security, qa and po, with least-privilege tools; only the coder has Edit.
- Role skills for splitting, planning, test-first coding, debugging, verification, review handling, PR writing, code review, security scanning and acceptance checks.
- `audit` skill with the Cloudflare security-audit files for a full repository audit on request.
- `ui-ux-pro-max` reference data for stories with `ui: true`.
- Code standard, its `code-standard` and `standard-review` skills and the `standard-check.mjs` checker with modes gate, report and off and a baseline for existing repositories.
- `scaffold` skill and templates for TypeScript, Python, Go and Java layouts.
- `init` skill and a read-only `doctor.mjs` that detects the stack, commands, branch and host before it writes `AGENTS.md` and the standard files.
- Hook `orca-readonly.sh` denies git commit and git push in design, qa and gate worktrees.
- `retro-notes` skill runs after every merge: regression tests for defects the gate caught, and at most 5 rule lines per story in `docs/agent-memory/`.
- State check `templates/story-check.mjs`: allowed status moves, the limit of 3 gate rounds, the merge gate (full pass of the last round at the current head, with ci PASS or NONE) and the batch start rules as code. The coordinator and `batch` run it before every move and proceed only on exit 0.
- Project memory is standard: `init` creates `docs/agent-memory/INDEX.md`, the coordinator copies matching rules into "Knowledge used" at step 1, and `story-check.mjs --action memcheck` checks the index and the source key of every rule line.
- `batch` skill runs several stories at once, with a limit on running stories, under nested story coordinators.
- Sequence script `templates/story-next.mjs`: the coordinator's procedure as a dependency graph. It reads the story file and the facts in its flags (PR state, PR head, base moved, live workers) and prints the steps that may run now, each with its reason, its action text and its `## Steps` line. The coordinator runs it on every turn and wake and executes what it prints. `--batch` prints which stories may start, wait or are stalled, and one summary line per story.
- Story file section `## Steps`: one appended line per step start and completion. A step with `started` and no `completed` is running, and with `--alive` a running step without a live worker is reported as stalled with its restart. Story files without the section still work.
- Short reports: every worker writes its full report to `<worktree>/.agent-out/<KEY>/<worker name>.md` and returns at most 300 words plus the path. Gate rounds return the round block in full.
- Early starts: `design` and `qa-write` start together, and the gate round starts in the turn the PR is reported, with the fail-fast check as the gate worker's first act.
- A failed round raises `loop_count` in the edit that records its block.
- Tests for the doctor, the checker, the state check, the sequence script, the hook and the plugin files.
