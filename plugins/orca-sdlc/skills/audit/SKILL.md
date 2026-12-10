---
name: audit
description: Runs Cloudflare's security-audit skill in full audit mode on the whole repository, copies the report to .agent-out/audits/<YYYY-MM-DD>/, and offers each confirmed finding as a bug story for sdlc-coordinator. Use from an Orca chat in the main checkout, before a release or on a schedule. Never use it inside a story worker.
disable-model-invocation: true
---

# audit

This command runs the Cloudflare `security-audit` skill whole. The source skill lives unchanged in `${CLAUDE_SKILL_DIR}/security-audit/`. This file adds three things only: the run settings, the copy of the report to `.agent-out/audits/<YYYY-MM-DD>/`, and the offer to turn confirmed findings into bug stories.

## 1. Check the session

1. When this session is an Orca worker of a story (`design-<KEY>`, `qa-<KEY>-write`, `agent-<KEY>`, `gate-<KEY>-<n>`, `retro-<KEY>` or `story-<KEY>`), stop. A story worker never starts an audit.
2. Compare `git rev-parse --git-dir` with `git rev-parse --git-common-dir`. When they differ, the session is in a linked worktree. Stop and tell the user to run `orca-sdlc:audit` from the main checkout.
3. Tell the user what the run does before it starts: it launches many subagents (reconnaissance, hunters, coverage critics, verifiers), runs two Node validators from the skill folder, and writes a run directory outside the repository. It changes no source file.

## 2. Run the source skill

1. Read `${CLAUDE_SKILL_DIR}/security-audit/SKILL.md` in full. Read each file it links when its phase starts.
2. Use full audit mode. `orca-sdlc:audit` is an explicit request to audit the codebase. Pass the user's words after the skill name (`$ARGUMENTS`) to the source skill as the request. They may name a profile (`quick`, `standard`, `deep`), a scope or an agent budget.
3. Resolve the source's "Full audit setup" values as follows:
   - Skill directory: `${CLAUDE_SKILL_DIR}/security-audit`.
   - Target: the output of `git rev-parse --show-toplevel`.
   - Repo name: the name of the target directory.
   - Output directory: the source default, `~/security-audit-skill/<repo-name>/run-<N>`, outside the repository. Do not use `.agent-out/audits/` as the output directory. The source forbids an output directory inside the target unless git ignores the whole directory, and agent scratch folders must stay outside the repository.
   - Prior runs: read the earlier runs under `~/security-audit-skill/<repo-name>/` and the copies under `.agent-out/audits/*/` (`coverage-ledger.json`, `findings.json`, `run-metadata.json`).
4. Map the source's agent roles to Claude Code subagents. A `research` agent is a `general-purpose` subagent told to read source and write nothing. A `general` agent is a `general-purpose` subagent. Never use the orca-sdlc agents (architect, planner, reviewer, security, qa, po) for audit roles.
5. Run the validators as the source says: `node "${CLAUDE_SKILL_DIR}/security-audit/validate-coverage-ledger.cjs" <output-dir>/coverage-ledger.json` and `node "${CLAUDE_SKILL_DIR}/security-audit/validate-findings.cjs" <output-dir>/findings.json`.
6. Follow all six phases. Stop only in one of the source's two terminal states: all Phase 6 files written with both validators passing, or `run_status: "incomplete"` recorded with its reason.

## 3. Write the report to .agent-out/audits

1. Take the date from `date -u +%Y-%m-%d`. The report folder is `.agent-out/audits/<YYYY-MM-DD>/`. When that folder exists, add a suffix: `<YYYY-MM-DD>-2`, then `-3`.
2. Copy these parent-owned files from the run directory into the report folder: `REPORT.md`, `FINDINGS-DETAIL.md`, `NEEDS-VALIDATION.md`, `findings.json`, `coverage-ledger.json`, `architecture.md`, `run-metadata.json`.
3. Copy nothing from the run directory's `agents/` folder. Scratch and artifacts stay in the run directory.
4. Copy the files of an incomplete run as well. Its `REPORT.md` states the gap.
5. Tell the user the report folder path and the run directory path.
6. Tell the user that `.agent-out/` is git-ignored, and that `FINDINGS-DETAIL.md` holds reproduction steps for real vulnerabilities. Copy the folder anywhere git tracks only after the user approves.

## 4. Offer bug stories

1. List every record in `findings.json` with `verdict: "confirmed"`: fingerprint, `severity.overall_severity`, title, and the first trace entry as `file:line`. Sort by severity, critical first.
2. Ask the user which findings to turn into bug stories. Offer only `confirmed` records. `needs_validation` records stay in `NEEDS-VALIDATION.md` for owners to check. `rejected` records are not findings.
3. `sdlc-coordinator` starts only when the user asks for it. For each finding the user picks, print one request ready to paste to it:

   ```
   Bug: <title>. Security audit finding <fingerprint> (<overall_severity>) in .agent-out/audits/<YYYY-MM-DD>/FINDINGS-DETAIL.md. Wrong behaviour: <execution.observed_result>. Intended behaviour: <intended_behavior>. Fix: <remediation.strategy>. Prove the fix with a failing regression test written first.
   ```

4. Never write story files yourself. `sdlc-coordinator` assigns the key, sets the line and writes the story.

## Limits

- The audit describes fixes. It never edits target source.
- The source's execution rules hold: no deployed endpoints, no dependency installs, no target code outside an OS-enforced sandbox. Without the sandbox, a lead stays `needs_validation`.
- Run one audit at a time per repository.

## Provenance

- Source repository: https://github.com/cloudflare/security-audit-skill (default branch `main`)
- Source path: `skills/security-audit/` (all 20 files)
- Commit: `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`
- Licence: MIT, Copyright (c) 2025-2026 Cloudflare, Inc. Full text in the plugin's `licenses/cloudflare-security-audit-skill-LICENSE`.
- Date copied: 2026-12-08
- Changes: The source folder is copied byte for byte into `security-audit/`, including its validators and their tests. This `SKILL.md` is new. It sets the target, the default output directory outside the repository and the agent role mapping, copies the final report files to `.agent-out/audits/<YYYY-MM-DD>/`, and prints bug-story requests for `sdlc-coordinator` for confirmed findings the user picks. It removes nothing from the source workflow.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
