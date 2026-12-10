# Changelog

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
