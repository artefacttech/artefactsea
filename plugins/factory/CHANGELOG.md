# Changelog

## 1.1.0 (2026-12-08)

- Code standard: the factory edition in `standards/code-standard.md`, a `code-standard` skill preloaded by the architect, planner, coder and reviewer, and a rules file `/factory:init` copies into `.claude/rules/`.
- `factory/standard-check.mjs`: the mechanical checks, with `off`, `report` and `gate` modes and a baseline for existing repositories. Each QC gate round writes its report for the reviewer.
- `/factory:scaffold`: the standard's repository layout for TypeScript and Python, with Java and Go as drafts.
- The reviewer gains `standard-review` for the judgement checks.
- In `gate` mode the commit guard checks commit titles against the standard.
- Default budgets rise to small 2.00, bug 2.50 and feature 5.00 USD. On the pilot, small tickets cost 0.90 to 1.50 USD, and the 1.00 USD default stopped one while it opened its PR.
- Projects and ticket sessions set `attribution` to empty, so commits and PRs carry no Claude attribution line.
- `/factory:init` now requires the trust step: untrusted folders load neither `CLAUDE.md` nor `.claude/rules/` in headless sessions.

## 1.0.0 (2026-12-08)

- First release: 7 agents, 22 skills, the guard and usage hooks, the dispatcher, and the templates `/factory:init` copies into each project.
- Third-party skills from mattpocock/skills, obra/superpowers, getsentry/skills, cloudflare/security-audit-skill and anthropics/skills, listed in SOURCES.md.
- Proof runs on artefacttech/pilot-repo, a Python test repository and a vendor-mode test repository. Results are in the pilot's factory/README.md.
