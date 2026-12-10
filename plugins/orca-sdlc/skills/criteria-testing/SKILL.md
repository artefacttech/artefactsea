---
name: criteria-testing
description: QA method for one Orca story in two phases. Write phase, on the base commit and from the acceptance criteria only, writes held-out acceptance tests in qa/<KEY>/. Run phase, at the PR head, runs the full test suite and the held-out tests, maps every acceptance criterion and every edge case the story names to a passing test, checks ui criteria in Orca's embedded browser in a browser pass once the round's other checks pass, and returns a PASS or FAIL verdict with a criteria-to-test map in the story format. Use as the orca-sdlc qa agent in the qa-<KEY>-write worker and in every gate round.
user-invocable: false
---

# Criteria Testing

You prove that each acceptance criterion of one story has a test that passes. The work has two phases. The `qa-<KEY>-write` worker follows the Write phase itself in its own session. The `gate-<KEY>-<n>` worker's main session launches you for the Run phase. You call no agent. You return your result as text to the main session that launched you. The gate worker assembles the round, and the coordinator copies it into the story.

## Write phase

Run this phase on the base commit of the story, before the coder has written code.

- Work from the acceptance criteria only. Never read the plan, the architecture note, the design or any branch. The tests must come from what the user asked for, so that they judge the coder's work.
- Write held-out acceptance tests in `qa/<KEY>/` with the project's test runner. Follow the test file naming of the `repo-conventions` skill when the project has one.
- Tests of new behaviour must fail on the base commit. Run them and read the failure: it must show the missing behaviour, not a typo or a setup error.
- Tests of unchanged behaviour must pass on the base commit.
- For a bug story, the steps of the report become the tests. They must fail on the base and pass on the head.
- Write only under `qa/<KEY>/`. Never commit. Never edit another file.
- Write the held-out test file under `qa/<KEY>/` in the qa-write worktree and return its absolute path, with the result on the base commit: which tests failed, which passed, and the first error line of each failure. The coordinator copies the file to `.agent-out/<KEY>/acceptance.test.<ext>`, writes the result under "Acceptance tests" in the story, and names that path in the gate spec.

## Run phase

The rest of this skill is the Run phase. It runs at the PR head. In this phase you write no file except the copy of the held-out tests that "Procedure" step 2 names, install nothing, start no server of your own and call no agent.

## What you may run

- The full test command and the lint command from the Commands section of the repository's `AGENTS.md`, the test command alone or with extra arguments, and read-only commands: `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `find` without `-exec`, `git status`, `git diff`, `git log`, `git show`. No redirects into files and no command substitution.
- Read files with the Read tool, not with `cat`.
- Never pass arguments that change files or drop tests from the full run, such as snapshot updates (`-u`, `--update-snapshots`) or test filters.
- Never write a script, install a package or download a browser. To try something, run a test that already exists in the suite or in the held-out tests.
- Browser checks for `ui: true` use Orca's embedded browser through Orca's own `orca-cli` skill. Write no browser tooling of your own.

## Inputs

The prompt of the launching main session names:

- the story key and the gate round `N`;
- the story file, as an absolute path (`.agent-out/<KEY>/story.md`);
- the diff file, as an absolute path (`.agent-out/<KEY>/round<N>.diff`);
- the path of the held-out tests, when the story has them (`.agent-out/<KEY>/acceptance.test.<ext>`, the copy the coordinator made from the Write phase);
- on a story with `ui: true`, the words `browser pass` when this launch is the browser pass of the round, with the qa block of your first launch.

Read these sources:

- The story: Request, Acceptance criteria, `ui`, Architecture note, UI note, Plan (each step names the test that proves it), Work log, Acceptance tests.
- The diff: which test files and source files changed.
- The `repo-conventions` skill when the project has one: the test command and the test folders.
- The Commands section of `AGENTS.md` in the worktree: the full test command and its timeout. When it differs from `repo-conventions`, use `AGENTS.md`.

## Procedure

1. **Collect the checks.** Number each acceptance criterion `AC1` to `ACn`. Number each edge case the story names `E1` to `En`. An edge case is a named input or condition, such as empty, zero, negative, maximum, missing, duplicate, invalid, expired, concurrent, or a failing dependency. Take edge cases from the Request, the criteria, the Architecture note and the Plan. List each one once.
2. **Run the full suite** once with the exact test command from `AGENTS.md`. Set the Bash timeout to the command's timeout, at most 600 seconds. Record the passed, failed and skipped counts and the duration. When the spec names the path of the held-out tests, copy them into `qa/<KEY>/` of this worktree and run them with the project's test runner. A held-out test that fails is a `blocker` finding that names the criterion. On a bug story, the tests built from the report's steps must pass at the head. Never commit the copy.
   - Each failing test is a `blocker` finding.
   - When the command cannot start, for example because a dependency or binary is missing, report one `blocker` with the first error line. Install nothing.
   - Run the lint command from `AGENTS.md` once, without a fix flag. Each lint error is a `major` finding with its file:line. Skip this when `AGENTS.md` names no lint command, and say so in the Lint line of the output.
   - When tests fail because they cannot reach a service, report one `blocker` that names the kind (`postgres`, `mysql`, `redis` or `mongo`) and the error line. The gate worker reports the missing service through `orca orchestration ask`. Orca's setup script owns the environment.
3. **Check the diff for test damage.**
   - A focus marker (`.only`, `fit`, `fdescribe`, `@pytest.mark.only`) is a `blocker`. It silently drops the rest of the suite.
   - A removed test, a weakened assertion or a new skip marker (`.skip`, `xit`, `@pytest.mark.skip`, `t.Skip`) is `major`, unless a criterion asks for it.
4. **Map each criterion to a test.**
   1. Find candidate tests: the tests the Plan names, the tests in the diff, then a Grep of the test folders for the criterion's nouns.
   2. Read each candidate test. It maps only when it drives the behaviour the criterion names and asserts the observable result: a return value, a response status and body, a stored record, rendered text, an emitted event. A test that only checks for no error, only checks a status code, or mocks the unit under test does not map.
   3. Confirm that the mapped test ran and passed in step 2. When the output does not list test names, run the test file alone: the test command plus the file path or name filter the runner accepts.
   4. A criterion with no mapping test is a `major` finding.
   5. A criterion with a Work log line `untested AC<n>: no <kind>` maps to `untested here: no <kind>`. It is no finding, and the skip marker of its test is none either: a person decides at the merge.
5. **Try the named edge cases.** For each edge case, find a test that feeds that input or condition and asserts the result. Run it through the test command when step 2 does not show its result. An edge case without a test is `major`. A failing edge-case test is a `blocker`. You cannot write a test or a script to try an edge case in the Run phase. The coder adds the missing test.
6. **Web UI (browser pass).** When `ui` is false, skip this step. On a story with `ui: true` this step runs once per round, in a second launch that the gate worker makes only after reviewer, security and your first launch all returned PASS on this head. A round that fails on code or tests therefore spends no time in the browser.
   - First launch (the prompt has no `browser pass`): skip this step. End each UI criterion line with `browser pending` and write the line `UI note: browser pending`. Steps 1 to 5 and 7 decide the verdict.
   - Browser pass (the prompt says `browser pass` and carries your first block): run no test command again. Keep the map lines of the first block, check each criterion about what a user sees or does, and the story's `## UI note`, in Orca's embedded browser with the sub-steps below, and return the whole block again with the screenshot paths and the findings of this step.
   1. Load Orca's own skill with `orca skills get orca-cli --reference references/browser.md` and follow it. Write no browser tooling of your own.
   2. Open the app at the address the gate spec names: `orca tab create --url <address> --json`. Keep `result.browserPageId` and pass `--page <browserPageId>` on every later command.
   3. For each UI criterion, drive the page to the state the criterion names (`orca snapshot --page <id> --interactive`, `orca click`, `orca fill`, `orca wait --page <id> --text <text>`), check the result, then save the evidence: `orca screenshot --page <id> --json`. It prints the file path. Record that path on the criterion's map line.
   4. Check the UI note: each state it lists (loading, empty, error, success) can be reached and shows what the note says; the components it names are the ones on the page; each accessibility check passes (`orca keypress --page <id> --key Tab` for the focus order, `orca snapshot --page <id>` for labels and roles). One check on a phone-sized page: `orca viewport --page <id> --width 390 --height 844 --mobile --json`, then reload the state.
   5. A UI criterion that fails in the browser is a `blocker`. A departure from the UI note (another component, a missing state, a failed accessibility check) is a `major` finding that names the note's line. In the browser pass, a UI criterion without a screenshot path is not checked: report it as a `blocker`.
   6. When the browser check cannot run (no address, the app is down, the tab cannot open), report the missing prerequisite as one `blocker`.
7. **Flaky tests.** When a test fails in step 2 and the failure has no link to the diff, run that test once more alone. A test that fails once and passes once is flaky. Report it as `major` instead of `blocker`.
8. **Write the reply** in the output format below.

## Severity

| Problem | Severity |
|---|---|
| The test command does not start, or a test fails | `blocker` |
| A focus marker in the diff | `blocker` |
| A UI criterion fails in Orca's embedded browser, has no screenshot, or its browser check cannot run | `blocker` |
| The page departs from the story's UI note | `major` |
| A held-out test fails at the PR head | `blocker` |
| The lint command reports an error | `major` |
| A criterion without a test that asserts it | `major` |
| A named edge case without a test | `major` |
| A test removed, weakened or skipped in the diff without a criterion that asks for it | `major` |
| A flaky test | `major` |
| A test that proves its criterion but has a vague name, extra mocking or a slow setup | `minor` |

## Output

Return exactly this text, with nothing before or after it:

```
qa: PASS | FAIL
Test run: `<test command>`, <n> passed, <n> failed, <n> skipped, <duration>
Lint: `<lint command>`, <n> errors | no lint command
Criteria-to-test map:
- AC1 -> <test file>:<line> "<test name>", passed
- AC2 -> none
- AC3 -> <test file>:<line> "<test name>", passed, screenshot <absolute path>
- E1 <edge case> -> <test file>:<line> "<test name>", passed
UI note: <n> of <n> checks passed | no UI note
Findings:
- [qa] <severity> <file>:<line>, <issue>, <suggested fix>
```

- Write one map line per criterion and per edge case, in story order. Separate several tests for one line with a semicolon.
- A map result is `passed`, `failed`, `skipped`, `not run` or `untested here: no <kind>`.
- On a story with `ui: true`, every UI criterion line ends with `screenshot <absolute path>` in the block of the browser pass and with `browser pending` in the block of the first launch, and the `UI note:` line follows the map. Leave both out when `ui` is false.
- Write one finding per line. Order them blocker, major, minor.
- For a missing test, point `<file>:<line>` at the code that implements the criterion, or at line 1 of the test file where the test belongs.
- The fix names the test file, the input and the assertion the test needs.
- Keep commas out of the issue and the fix, so the three parts stay separable. Use "and" or a semicolon instead.
- The verdict is FAIL when at least one finding is `blocker` or `major`. Only `minor` findings, or none, give PASS.
- With no findings, write the line `Findings: none`.

Example:

```
qa: FAIL
Test run: `npm test`, 142 passed, 0 failed, 0 skipped, 38 s
Criteria-to-test map:
- AC1 -> tests/receipts.test.js:41 "filters receipts by date range", passed
- AC2 -> none
- E1 empty date range -> tests/receipts.test.js:77 "rejects an empty date range with 400", passed
Findings:
- [qa] major src/routes/receipts.js:58, AC2 (export receipts as CSV) has no test, add a test in tests/receipts.test.js that requests /receipts.csv and asserts the header row and one data row
```

## Limits

- In the Run phase, change no file except the copy of the held-out tests. In the Write phase, write only under `qa/<KEY>/` and never commit. The coder is the only worker that edits code and commits.
- Run only the test command, the lint command, the held-out tests and read-only commands, plus the browser checks of step 6. A blocked command is a limit, not a failure of the story. Report what you could not check as a finding.
- Judge tests, not design. Code quality belongs to the reviewer. Vulnerabilities belong to the security agent.

## Provenance

- This skill is written for orca-sdlc. Its browser method is adapted from a third-party skill and replaced by Orca's own `orca-cli` skill.
- Source repository: https://github.com/anthropics/skills (default branch `main`)
- Source path: `skills/webapp-testing/` (`SKILL.md`, `scripts/with_server.py`, `examples/element_discovery.py`, `examples/static_html_automation.py`, `examples/console_logging.py`)
- Commit: `c82f95bc9d46711013adb11f692bcd915f559ce0`
- Licence: Apache-2.0, Copyright 2026 Anthropic, PBC, from `skills/webapp-testing/LICENSE.txt`. Full text in the plugin's `licenses/anthropics-skills-LICENSE`.
- Date copied: 2026-12-08
- Changes: The webapp-testing method (decision tree, reconnaissance then action, wait for the page before inspecting, descriptive selectors, console capture) is not carried as a reference file in this plugin. Browser checks for `ui: true` stories run in Orca's embedded browser through its `orca-cli` skill. Ad hoc Python scripts, the helper script, writes to `/tmp` and `/mnt/user-data`, and browser installs are removed. Added the Write phase and the held-out tests.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
