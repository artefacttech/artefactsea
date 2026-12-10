---
name: pr-writing
description: Opens the pull request for an Orca story once its work is verified, before gate round 1. Verifies the tests, writes the PR title and description from the story's acceptance criteria, plan, work log and gate results, pushes branch agent/<KEY>-<slug> and opens the PR with gh pr create (glab mr create on GitLab). Returns the PR number, URL and head commit. Use as the agent-<KEY> coder worker when its tests pass and the branch is clean, and again to update the gate section after a gate round. Never merges.
user-invocable: false
---

# PR writing

Verify the tests. Write the PR from the story. Push the story branch. Open the PR. Return the PR number, URL and head commit through `worker_done`. A person reviews and merges. This skill never merges.

## Inputs

- The story file at the absolute path in the spec.
- The worktree checkout, current with the base branch. Its branch is named by Orca; the remote branch is `agent/<KEY>-<slug>`.
- The `repo-conventions` skill: default branch, test command, commit and PR title rules.

## Step 1: Check the preconditions

Stop and report to the caller when any check fails.

1. The tests of the story pass (Step 2 runs them again on the tree you push).
2. The worktree is on the story's work, not on the default branch. The gate has not run yet: the gate worker posts its round as a comment on this PR.
3. `git status --porcelain` prints nothing. Uncommitted changes never enter a PR unseen. Report the listed files.
4. `git log --oneline <base>..HEAD` lists at least one commit. `<base>` is the `base` field of the story (a remote ref such as `origin/<branch>`), the ref the story branch started from. Keep this commit list for Step 3.

## Step 2: Verify the tests

Run the full test command from `repo-conventions` on this tree. A green run earlier in the session proves only the tree it ran on.

When tests fail, stop. Push nothing. Report:

```
Tests failing (<N> failures). Must fix before the PR:
<failing test names and their first error lines>
```

## Step 3: Write the title and the description

**Title:** `<KEY>: <story title>`. When `repo-conventions` sets a PR title format, use it and keep the story key. Keep the title under 72 characters.

**Description:** fill this template with facts from the story.

```markdown
## Summary
<1 to 3 sentences from the Request: what changes for the user>

Story <KEY>, <line> line. Opened by the Orca coder worker. A person reviews and merges.

## Acceptance criteria
- [x] AC1: <criterion>. Evidence: <test name or file:line>
- [x] AC2: <criterion>. Evidence: <test name or file:line>
- [ ] AC3: <criterion>. Untested: no <kind>.

## Changes
- <one line per plan step or commit: what changed and in which files>

Screenshots: <for `ui: true` only: link to the before-and-after report>

## Design
<the Architecture note decision in 1 or 2 sentences>

## Tests
- `<test command>`: <N> passed, 0 failed
- Added: <test names>

## Gate
- Gate: pending
- After a round, the coder replaces this section with: rounds <N>, final verdicts, open minor findings, declined findings.

## Assumptions
- A1: <question>. Assumed: <choice>. If wrong: <what must change>. State: <state>

A person corrects one by telling the coordinator: `A<n>: <the right choice>`.

## Knowledge used
- <lines copied from the story>
```

| Section | Taken from |
|---|---|
| Summary | Request, `title`, `line` |
| Acceptance criteria | Acceptance criteria, the po verdict and the qa criteria-to-test map in the last round |
| Changes | Plan steps, `files_changed`, the commit list from Step 1 |
| Screenshots | For `ui: true`, the before-and-after report from the qa criteria-to-test map. Leave the line out when `ui` is false. |
| Design | Architecture note. Leave the section out when the note is empty. |
| Tests | Work log test results and the Step 2 run |
| Gate | "Gate: pending" at first. After a round: Gate results, `loop_count`, the `declined` lines in the Work log |
| Assumptions | Assumptions, one line per assumption with its state. Leave the section out when there are none. |
| Knowledge used | Knowledge used |

Rules:

- Copy facts. Make no claim the story or the test run does not support.
- Leave out empty sections.
- Leave out absolute local paths, ports, database names and secrets. The story file is not in git, so do not link to it.
- The repository can have a PR template: `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE.md` or `docs/pull_request_template.md`. When one exists, put the facts under its headings. Add the sections it lacks at the end.

## Step 4: Publish

Orca workers reach the git host through `git`, and through `gh` on GitHub or `glab` on GitLab. Use one publish path.

1. Write the description to `.agent-out/<KEY>/pr-body.md` in the worktree. The folder is git-ignored.
2. Check for an open PR: `gh pr view agent/<KEY>-<slug> --json url,state,number`. It prints `{"url": ..., "state": ..., "number": ...}`. A non-zero exit with no output means the branch has no PR. When the state is `OPEN`, push in item 3, skip item 4, and return its URL. Never open a second PR for one branch. On GitLab use `glab mr view`.
3. Push only the story branch: `git push -u origin HEAD:agent/<KEY>-<slug>`. Orca names the local branch itself, so the push names the remote branch. When the coordinator says the story was rebased and item 2 found an open PR, push with `git push --force-with-lease origin HEAD:agent/<KEY>-<slug>` instead.
4. Open the PR against the base branch from the `base` field of the story (without the `origin/` prefix):
   ```bash
   gh pr create --head agent/<KEY>-<slug> --base <base branch> --title "<title>" --body-file .agent-out/<KEY>/pr-body.md
   ```
   On GitLab use `glab mr create` with the matching source branch, target branch, title and description.
5. `gh pr create` prints the PR URL. That URL is the PR link. Read the number from `gh pr view agent/<KEY>-<slug> --json url,state,number`, and the head commit from `git rev-parse HEAD`.

A rejected push means the remote branch moved. Stop and report it. Never use a plain `--force`.

## After a gate round

When the coordinator asks, update the Gate section of the PR description with the round result: rounds run, final verdicts (`reviewer`, `security`, `qa`, `po`, `ci`), open minor findings and declined findings from the Work log. Edit `.agent-out/<KEY>/pr-body.md`, then run `gh pr edit <number> --body-file .agent-out/<KEY>/pr-body.md` (on GitLab `glab mr update <number> --description "$(cat .agent-out/<KEY>/pr-body.md)"`). Change nothing else in the description. Never merge.

## Step 5: Return the PR

Return four lines through `worker_done`:

```
PR: #<number> <url>
Head: <head commit>
Title: <title>
Tests: <test command>, <N> passed, 0 failed
```

The coordinator records the number and URL in `pr`, the commit in `head`, and sets `status: pr-open`. This skill writes none of these fields.

## Never

- Never merge. No `gh pr merge`, no `glab mr merge`, no `git merge`.
- Never push the default branch or any branch other than `agent/<KEY>-<slug>`.
- Never force-push. The one exception is `git push --force-with-lease origin HEAD:agent/<KEY>-<slug>` after a rebase of a stale story.
- Never delete a branch. Never remove or prune the worktree. Orca owns the worktree.
- Never post comments or reviews on the PR. The gate worker posts the round comment.
- Never add a "Generated with Claude Code" line or any other tool attribution to the PR title or description.

## Common rationalizations

| Excuse | Reality |
|---|---|
| "Tests passed earlier this session" | Run the suite on the tree you push. A green run proves only the tree it ran on. |
| "They obviously want it merged" | A person merges. The coder opens the PR and stops. |
| "The push was rejected, so a force-push fixes it" | The remote moved. Stop and report. |
| "The PR is open, so the worktree is clutter" | Review fixes happen in that worktree. Orca removes it after the merge. |
| "The base branch is obviously the default branch" | Take it from the `base` field of the story. Several people work on their own base branches in one repository. |
| "The description can say the edge cases work" | Write only what a test, a gate verdict or the Work log shows. |

## Provenance

- Source repository: https://github.com/obra/superpowers
- Source path: `skills/finishing-a-development-branch/SKILL.md`
- Commit: `22f0b463e7a5e579904dd6211a520321035526f7` (default branch `main`)
- Licence: MIT, Copyright (c) 2025 Jesse Vincent. Text in `licenses/obra-superpowers-LICENSE`.
- Date copied: 2026-12-08
- Changes: Kept the method: verify the tests, stop on red, push the branch, open the PR with the forge CLI, follow the repository's PR template, report the URL. Removed the merge, keep-as-is and discard options, the options menu, the environment detection, the question about the base branch, the announcement, and every worktree and branch cleanup step (`git checkout`, `git pull`, `git merge`, `git branch -d/-D`, `git worktree remove`, `git worktree prune`). Added the gate-pass precondition, the PR title and description template filled from the story's criteria, plan, work log and gate results, the check for an existing PR, and the rule that the coordinator records `pr`, `head` and `status`. The default branch comes from `repo-conventions`. Rationalizations rewritten for the coder worker. Rewritten in short declarative sentences.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
