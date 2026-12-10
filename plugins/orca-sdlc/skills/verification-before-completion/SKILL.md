---
name: verification-before-completion
description: Requires fresh evidence before any success claim. Runs the test, lint and build commands, reads the full output, checks each acceptance criterion and the branch diff, and records the evidence in the story's Work log. Use as the agent-<KEY> coder worker before every commit, every Work log entry that claims success, and every report through worker_done.
user-invocable: false
---

# Verification Before Completion

**Core principle:** evidence before claims, always.

Breaking the letter of this rule breaks its spirit.

## The Iron Law

```
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE
```

A command you did not run in this step proves nothing about this step.

## The commands

- Test, lint and build: the test, lint and build commands in the Commands section of the repository's `AGENTS.md`. The `repo-conventions` skill, when the project has one, lists the same commands. Skip a command only when `AGENTS.md` leaves it empty, and write `not configured` for it.
- Changed files: `git diff --name-only <base ref>...HEAD`. The base ref is the `base` field of the story (a remote ref such as `origin/<branch>`).
- Uncommitted work: `git status --short`.
- The last commit: `git log -1 --oneline`.

## The gate function

```
BEFORE you claim any status or express satisfaction:

1. IDENTIFY: which command proves this claim?
2. RUN: the full command, fresh and complete.
3. READ: the full output. Check the exit code. Count the failures.
4. VERIFY: does the output confirm the claim?
   - No: state the actual status, with the evidence.
   - Yes: state the claim, with the evidence.
5. ONLY THEN: make the claim.

Skipping a step is lying, not verifying.
```

## What each claim requires

| Claim | Requires | Not sufficient |
|---|---|---|
| Tests pass | Test command output: 0 failures, exit 0 | An earlier run. "Should pass". |
| Lint is clean | Lint command output: 0 errors | A partial check. Extrapolation. |
| Build succeeds | Build command: exit 0 | Lint passing. Logs that look good. |
| Bug fixed | The test that reproduces the original symptom passes | Changed code. An assumption. |
| Regression test works | Red, then green, verified | One passing run. |
| Gate finding fixed | A test for the finding failed before the fix and passes after it | Code changed where the finding pointed. |
| Criteria met | A line-by-line check of each acceptance criterion | A green suite. |
| Commit made | `git log -1 --oneline` shows it | A `git commit` call. The commit may have failed. |
| `files_changed` is correct | `git diff --name-only` output | Memory of what you edited. |
| Nothing left over | `git status --short` is empty | "I committed everything". |

## Red flags: stop

- Words such as "should", "probably", "seems to".
- Satisfaction before verification: "Great!", "Perfect!", "Done!".
- About to commit or report without verification.
- Trusting a claim you did not check: your own earlier Work log line, a hook message, an earlier test run.
- Relying on partial verification.
- Thinking "just this once".
- Wanting the work to be over.
- **Any wording that implies success without a run behind it.**

## Rationalization prevention

| Excuse | Reality |
|---|---|
| "Should work now" | Run the verification. |
| "I'm confident" | Confidence is not evidence. |
| "Just this once" | No exceptions. |
| "Lint passed" | Lint is not the compiler. |
| "The fast test run passed" | It runs only the fast test command. The full test command, lint and build need their own runs. |
| "My earlier log line says done" | Verify again. The code changed since. |
| "The session is long, I want to finish" | Length is not evidence. |
| "A partial check is enough" | A partial check proves nothing about the rest. |
| "Different words, so the rule does not apply" | Spirit over letter. |

## Key patterns

**Tests:**

```
Good: run the test command, see "34/34 pass", then write "All tests pass".
Bad:  "Should pass now". "Looks correct".
```

**Regression tests (red, then green):**

```
Good: write the test, run it (pass), revert the fix, run it (MUST FAIL),
      restore the fix, run it (pass).
Bad:  "I wrote a regression test" without the red and green runs.
```

On the bug line, the `test(red):` commit holds the red run. Record its failure message in the Work log.

**Build:**

```
Good: run the build, see exit 0, then write "Build passes".
Bad:  "Lint passed", because lint does not check compilation.
```

**Requirements:**

```
Good: reread the Acceptance criteria and the Plan, make a checklist,
      verify each item, report the gaps or the completion.
Bad:  "Tests pass, step complete".
```

**Earlier claims:**

```
Good: an earlier Work log line says "done". Check the diff, rerun the
      commands, report the actual state.
Bad:  copy the earlier claim.
```

## Before you report through worker_done

1. Run the test, lint and build commands. Read each output in full.
2. Map each acceptance criterion to the test that proves it. A criterion without a test is a gap. Write its test first, with `test-first-coding`. A criterion whose test needs a service nobody could provide gets the Work log line `- coder <time>: untested AC<n>: no <kind>. <why>`.
3. On the feature line, check each Plan step: done, and its test passes.
4. Run `git status --short`. Commit or remove leftover changes. Remove diagnostic logging.
5. Update `files_changed` from `git diff --name-only <base ref>...HEAD`, in flow style.
6. Append a verification block to the Work log. Take the time from `date -u +%Y-%m-%dT%H:%M:%SZ`.

   ```markdown
   Verification 2026-12-08T10:09:40Z
   - test: `npm test` exit 0, 142 passed, 0 failed
   - lint: `npm run lint` exit 0, 0 errors
   - build: `npm run build` exit 0
   - AC1: tests/form.test.ts "rejects empty email"
   - AC2: tests/form.test.ts "accepts a trimmed email"
   - files_changed: 4 files, from git diff
   - uncommitted changes: none
   ```

7. Report the same facts through `worker_done`. When a check failed, report the actual status and its evidence, not success.

## When to apply

Always before:

- any claim of success or completion, in any words,
- any expression of satisfaction,
- any positive statement about the state of the work,
- a commit, a Work log entry, a report through `worker_done`,
- moving to the next Plan step.

The rule covers exact phrases, paraphrases and synonyms, implied success, and any message that suggests the work is complete or correct.

## Provenance

- Source repository: https://github.com/obra/superpowers
- Source path: `skills/verification-before-completion/SKILL.md`
- Commit: `22f0b463e7a5e579904dd6211a520321035526f7` (default branch `main`)
- Licence: MIT, copyright 2025 Jesse Vincent. Full text in the plugin's `licenses/obra-superpowers-LICENSE`.
- Date copied: 2026-12-08
- Changes: Input is the Orca story file and the test, lint and build commands in `AGENTS.md`. Output is a verification block in the story's Work log, an updated `files_changed`, and the report through `worker_done`. Kept the Iron Law, the gate function, the claims table, red flags, rationalizations, key patterns and the "when to apply" list. Added claims for gate findings, commits that failed, `files_changed` and leftover changes, and a step-by-step pre-report check. Replaced the agent delegation pattern (the coder dispatches no agents) with a check of the coder's own earlier claims. Removed emoji. Rewritten in short declarative sentences.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
