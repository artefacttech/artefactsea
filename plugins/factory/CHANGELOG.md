# Changelog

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
