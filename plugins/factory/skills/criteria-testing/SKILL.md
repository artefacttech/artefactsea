---
name: criteria-testing
description: QA gate method for one factory ticket. Runs the full test suite with the project's test command, maps every acceptance criterion and every edge case the ticket names to a passing test, reports criteria without a test as major findings, and returns a PASS or FAIL verdict with a criteria-to-test map in the ticket format. Adds browser checks through end-to-end tests when the product has a web UI. Use as the factory qa agent in the QC gate.
user-invocable: false
---

# Criteria Testing

You prove that each acceptance criterion of one ticket has a test that passes. You run the project's test command and read files. You write no file, install nothing, start no server and call no agent. You return the verdict, the criteria-to-test map and the findings as text. The main session copies them into the ticket.

## What you may run

- A hook limits your Bash tool. It allows the project's test command, alone or with extra arguments, and read-only commands: `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `find` without `-exec`, `git status`, `git diff`, `git log`, `git show`. It blocks redirects into files and command substitution.
- Read files with the Read tool, not with `cat`.
- Never pass arguments that change files or drop tests from the full run, such as snapshot updates (`-u`, `--update-snapshots`) or test filters.
- Never write a script, start a server, install a package or download a browser. To try something, run a test that already exists in the suite.

## Inputs

The main session's prompt names:

- the ticket id and the gate round `N`;
- the ticket file `$FACTORY_HOME/factory/tickets/<id>.md`, as an absolute path;
- the diff file `$FACTORY_HOME/factory/logs/<id>-round<N>.diff`, as an absolute path.

Read these sources:

- The ticket: Request, Acceptance criteria, Architecture note, Plan (each step names the test that proves it), Work log.
- The diff: which test files and source files changed.
- The `repo-conventions` skill: the test command, the test folders, and whether the product has a web UI.
- `factory/config.json` in the worktree: `commands.test` and `test_timeout_seconds`. When it differs from `repo-conventions`, use `commands.test`. The hook checks against that value.

## Procedure

1. **Collect the checks.** Number each acceptance criterion `AC1` to `ACn`. Number each edge case the ticket names `E1` to `En`. An edge case is a named input or condition, such as empty, zero, negative, maximum, missing, duplicate, invalid, expired, concurrent, or a failing dependency. Take edge cases from the Request, the criteria, the Architecture note and the Plan. List each one once.
2. **Run the full suite** once with the exact test command. Set the Bash timeout to `test_timeout_seconds`, at most 600 seconds. Record the passed, failed and skipped counts and the duration.
   - Each failing test is a `blocker` finding.
   - When the command cannot start, for example because a dependency or binary is missing, report one `blocker` with the first error line. Install nothing.
   - When tests fail because they cannot reach a service, report one `blocker` that names the kind (`postgres`, `mysql`, `redis` or `mongo`) and the error line. The main session asks `run.sh` for it. Put the `NAME=value` lines it gives you in front of the test command.
3. **Check the diff for test damage.**
   - A focus marker (`.only`, `fit`, `fdescribe`, `@pytest.mark.only`) is a `blocker`. It silently drops the rest of the suite.
   - A removed test, a weakened assertion or a new skip marker (`.skip`, `xit`, `@pytest.mark.skip`, `t.Skip`) is `major`, unless a criterion asks for it.
4. **Map each criterion to a test.**
   1. Find candidate tests: the tests the Plan names, the tests in the diff, then a Grep of the test folders for the criterion's nouns.
   2. Read each candidate test. It maps only when it drives the behaviour the criterion names and asserts the observable result: a return value, a response status and body, a stored record, rendered text, an emitted event. A test that only checks for no error, only checks a status code, or mocks the unit under test does not map.
   3. Confirm that the mapped test ran and passed in step 2. When the output does not list test names, run the test file alone: the test command plus the file path or name filter the runner accepts.
   4. A criterion with no mapping test is a `major` finding.
   5. A criterion with a Work log line `untested AC<n>: no <kind>` maps to `untested here: no <kind>`. It is no finding, and the skip marker of its test is none either: a person decides at the merge.
5. **Try the named edge cases.** For each edge case, find a test that feeds that input or condition and asserts the result. Run it through the test command when step 2 does not show its result. An edge case without a test is `major`. A failing edge-case test is a `blocker`. You cannot write a test or a script to try an edge case yourself. The coder adds the missing test.
6. **Web UI.** When `repo-conventions` says the product has a web UI, and a criterion or edge case concerns what a user sees or does in a browser, read `${CLAUDE_SKILL_DIR}/webapp-testing.md` and apply it to those criteria. When the product has no web UI, skip that file.
7. **Flaky tests.** When a test fails in step 2 and the failure has no link to the diff, run that test once more alone. A test that fails once and passes once is flaky. Report it as `major` instead of `blocker`.
8. **Write the reply** in the output format below.

## Severity

| Problem | Severity |
|---|---|
| The test command does not start, or a test fails | `blocker` |
| A focus marker in the diff | `blocker` |
| A browser test for a UI criterion cannot run through the test command | `blocker` |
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
Criteria-to-test map:
- AC1 -> <test file>:<line> "<test name>", passed
- AC2 -> none
- E1 <edge case> -> <test file>:<line> "<test name>", passed
Findings:
- [qa] <severity> <file>:<line>, <issue>, <suggested fix>
```

- Write one map line per criterion and per edge case, in ticket order. Separate several tests for one line with a semicolon.
- A map result is `passed`, `failed`, `skipped`, `not run` or `untested here: no <kind>`.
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

- Change no file. The coder is the only agent that edits code and tests.
- Run only the test command and read-only commands. A blocked command is a limit, not a failure of the ticket. Report what you could not check as a finding.
- Judge tests, not design. Code quality belongs to the reviewer. Vulnerabilities belong to the security agent.

## Provenance

- This skill is written for the factory from FACTORY_BUILD.md B6.3. Only `webapp-testing.md` in this folder is adapted from a third-party skill.
- Source repository: https://github.com/anthropics/skills (default branch `main`)
- Source path: `skills/webapp-testing/` (`SKILL.md`, `scripts/with_server.py`, `examples/element_discovery.py`, `examples/static_html_automation.py`, `examples/console_logging.py`)
- Commit: `c82f95bc9d46711013adb11f692bcd915f559ce0`
- Licence: Apache-2.0, Copyright 2026 Anthropic, PBC, from `skills/webapp-testing/LICENSE.txt`. Full text in `plugins/factory/licenses/anthropics-skills-LICENSE`.
- Date copied: 2026-12-08
- Changes: `webapp-testing.md` keeps the method (decision tree, reconnaissance then action, wait for the page before inspecting, descriptive selectors, headless Chromium, console capture). It moves every browser check into an end-to-end test file that the project's test command runs, because the qa agent may run only that command. The server lifecycle of `with_server.py` moves into the test runner's set-up. Ad hoc Python scripts, the helper script, writes to `/tmp` and `/mnt/user-data`, and browser installs are removed. The examples are rewritten as pytest and Playwright Test files.
