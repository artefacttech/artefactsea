---
name: pr-writing
description: Opens the pull request for a factory ticket that passed the QC gate. Verifies the tests, writes the PR title and description from the ticket's acceptance criteria, plan, work log and gate results, pushes branch factory/<id> and opens the PR with factory/run.sh pr create, or writes factory/logs/<id>-pr.md in local mode. Returns the PR link. Use after a full gate pass and the rebase. Never merges.
user-invocable: false
---

# PR writing

Verify the tests. Write the PR from the ticket. Push the ticket branch. Open the PR. Return the link. A person reviews and merges. The factory never merges.

## Inputs

- The ticket file `$FACTORY_HOME/factory/tickets/<id>.md`.
- The checkout on branch `factory/<id>`, current with the base branch.
- The `repo-conventions` skill: default branch, test command, commit and PR title rules.

## Step 1: Check the preconditions

Stop and report to the caller when any check fails.

1. The latest round in "Gate results" shows `reviewer: PASS`, `security: PASS`, `qa: PASS` and `po: ACCEPT`.
2. `git rev-parse --abbrev-ref HEAD` prints `factory/<id>`.
3. `git status --porcelain` prints nothing. Uncommitted changes never enter a PR unseen. Report the listed files.
4. `git log --oneline <base>..HEAD` lists at least one commit. `<base>` is the value of `FACTORY_BASE_REF` (`printenv FACTORY_BASE_REF`), the ref the ticket branch started from. Keep this commit list for Step 3.

## Step 2: Verify the tests

Run the full test command from `repo-conventions` on this tree. A green run earlier in the session proves only the tree it ran on.

When tests fail, stop. Push nothing. Report:

```
Tests failing (<N> failures). Must fix before the PR:
<failing test names and their first error lines>
```

## Step 3: Write the title and the description

**Title:** `<id>: <ticket title>`. When `repo-conventions` sets a PR title format, use it and keep the ticket id. Keep the title under 72 characters.

**Description:** fill this template with facts from the ticket.

```markdown
## Summary
<1 to 3 sentences from the Request: what changes for the user>

Ticket <id>, <line> line. Opened by the factory. A person reviews and merges.

## Acceptance criteria
- [x] AC1: <criterion>. Evidence: <test name or file:line>
- [x] AC2: <criterion>. Evidence: <test name or file:line>

## Changes
- <one line per plan step or commit: what changed and in which files>

## Design
<the Architecture note decision in 1 or 2 sentences>

## Tests
- `<test command>`: <N> passed, 0 failed
- Added: <test names>

## QC gate
- Rounds: <N>. Final: reviewer PASS, security PASS, qa PASS, po ACCEPT.
- Open minor findings: <finding lines, or none>
- Declined findings: <finding and reason from the Work log, or none>

## Assumptions
- A1: <question>. Assumed: <choice>. If wrong: <what must change>. State: <state>

A person corrects one with `factory/run.sh resume <id> --note "A<n>: <the right choice>"`.

## Knowledge used
- <lines copied from the ticket>
```

| Section | Taken from |
|---|---|
| Summary | Request, `title`, `line` |
| Acceptance criteria | Acceptance criteria, the po verdict and the qa criteria-to-test map in the last round |
| Changes | Plan steps, `files_changed`, the commit list from Step 1 |
| Design | Architecture note. Leave the section out when the note is empty. |
| Tests | Work log test results and the Step 2 run |
| QC gate | Gate results, `loop_count`, the `declined` lines in the Work log |
| Assumptions | Assumptions, one line per assumption with its state. Leave the section out when there are none. |
| Knowledge used | Knowledge used |

Rules:

- Copy facts. Make no claim the ticket or the test run does not support.
- Leave out empty sections.
- Leave out absolute local paths, `FACTORY_HOME`, ports, database names and secrets. The ticket file is not in git, so do not link to it.
- The repository can have a PR template: `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE.md` or `docs/pull_request_template.md`. When one exists, put the facts under its headings. Add the sections it lacks at the end.

## Step 4: Publish

Read `local_mode` in the ticket frontmatter.

### Normal mode (`local_mode: false`)

The factory reaches the git host only through `factory/run.sh pr`. It works the same on GitHub, GitLab, Bitbucket, Azure DevOps and Gitea. Never run `gh`, `glab`, `az`, `tea` or `curl` against the host: the guard denies them.

1. Write the description to `$FACTORY_HOME/factory/logs/<id>-pr-body.md`.
2. Check for an open PR: `<FACTORY_HOME value>/factory/run.sh pr view factory/<id>`. It prints `{"url": ..., "state": ..., "number": ...}`. Exit 1 with no output means the branch has no PR. When the state is `OPEN`, push in item 3, skip item 4, and return its URL. Never open a second PR for one branch.
3. Run each push and `run.sh pr` command on its own: no `;`, `&&`, `|` or `$(...)` around it, and no variable in it. Write the `FACTORY_HOME` value into the path, without quotes. Only the bare command leaves the sandbox. Push only the ticket branch: `git push -u origin factory/<id>`. When the main session says the ticket was rebased and item 2 found an open PR, push with `git push --force-with-lease origin factory/<id>` instead.
4. Open the PR against the base branch that `factory/run.sh` set in `FACTORY_BASE_BRANCH`:
   ```bash
   <FACTORY_HOME value>/factory/run.sh pr create --base <FACTORY_BASE_BRANCH value> --head factory/<id> --title "<title>" --body-file <FACTORY_HOME value>/factory/logs/<id>-pr-body.md
   ```
5. `run.sh pr create` prints the PR URL. That URL is the PR link. It refuses a head other than `factory/<id>`.

A rejected push means the remote branch moved. Stop and report it. Never use a plain `--force`.

### Local mode (`local_mode: true`)

1. Push nothing. Run no `run.sh pr` command.
2. Write `$FACTORY_HOME/factory/logs/<id>-pr.md`: the title as `# <title>` on line 1, a blank line, then the description.
3. The PR link is `local: factory/logs/<id>-pr.md`.

## Step 5: Return the link

Return three lines to the caller:

```
PR: <link>
Title: <title>
Tests: <test command>, <N> passed, 0 failed
```

`/factory:ticket` records the link in `pr` and sets `status: pr-open`. This skill writes neither field.

## Never

- Never merge. `run.sh pr` has no merge verb. No `git merge`.
- Never push the default branch or any branch other than `factory/<id>`.
- Never force-push. The one exception is `git push --force-with-lease origin factory/<id>` after `run.sh` rebased a stale ticket.
- Never delete a branch. Never remove or prune the worktree. `factory/run.sh cleanup` owns cleanup after `/factory:retro`.
- Never post comments or reviews on the PR.
- Never add a "Generated with Claude Code" line or any other tool attribution to the PR title or description.

## Common rationalizations

| Excuse | Reality |
|---|---|
| "Tests passed earlier this session" | Run the suite on the tree you push. A green run proves only the tree it ran on. |
| "They obviously want it merged" | A person merges. The factory opens the PR and stops. |
| "The push was rejected, so a force-push fixes it" | The remote moved. Stop and report. |
| "The PR is open, so the worktree is clutter" | Review fixes happen in that worktree. `factory/run.sh cleanup` removes it after the merge. |
| "The base branch is obviously main" | Take the default branch from `repo-conventions`. |
| "The description can say the edge cases work" | Write only what a test, a gate verdict or the Work log shows. |

## Provenance

- Source repository: https://github.com/obra/superpowers
- Source path: `skills/finishing-a-development-branch/SKILL.md`
- Commit: `22f0b463e7a5e579904dd6211a520321035526f7` (default branch `main`)
- Licence: MIT, Copyright (c) 2025 Jesse Vincent. Text in `licenses/obra-superpowers-LICENSE`.
- Date copied: 2026-12-08
- Changes: Kept the method: verify the tests, stop on red, push the branch, open the PR with the forge CLI, follow the repository's PR template, report the URL. Removed the merge, keep-as-is and discard options, the options menu, the environment detection, the question about the base branch, the announcement, and every worktree and branch cleanup step (`git checkout`, `git pull`, `git merge`, `git branch -d/-D`, `git worktree remove`, `git worktree prune`). Added the gate-pass precondition, the PR title and description template filled from the ticket's criteria, plan, work log and gate results, the check for an existing PR, local mode with `factory/logs/<id>-pr.md`, and the rule that `/factory:ticket` records `pr` and `status`. The default branch comes from `repo-conventions`. Rationalizations rewritten for the factory. Rewritten in short declarative sentences.
