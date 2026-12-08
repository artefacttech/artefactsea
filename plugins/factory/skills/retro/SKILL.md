---
name: retro
description: Learns from a merged factory ticket. Adds regression tests, writes lessons to factory/memory/, drafts promotion changes for general lessons, and archives the ticket. Use after the user merges the ticket PR.
argument-hint: "<ticket-id>"
disable-model-invocation: true
---

# /factory:retro

Run the learning loop for ticket `$ARGUMENTS` from the main checkout. Read `factory/config.json` first for `default_branch` and the commands. Reach the git host only through `factory/run.sh pr`: it works the same on every host in `git_host`.

The retro works in its own worktree, so the main checkout and its runtime files stay as they are.

## Steps

1. **One retro at a time.** When `factory/.retro.lock` exists, stop and name the ticket inside it. Otherwise write the ticket id into it. Delete it at the end, also when you stop early.
2. **Check the merge.** Read `factory/tickets/<id>.md`.
   - With a PR URL in `pr`, run `factory/run.sh pr view <url>`. Stop when its `state` is not `MERGED`.
   - With `pr: local: ...`, run `git fetch origin` and `git merge-base --is-ancestor factory/<id> origin/<default_branch>`. Stop when it fails.
3. **Open the retro worktree.** Run `git fetch origin`, then `git worktree add ../factory-worktrees/<repository folder name>/retro-<id> -b factory/retro-<id> origin/<default_branch>`. Run the install command there. Call this folder R.
4. **Read the ticket.** Read its Gate results, `loop_count`, Work log and Usage table.
5. **Learn.** Follow the `retro-notes` skill. Write regression tests in R and run the test command in R. Write memory changes in `R/factory/memory/`.
6. **Promote.** Run the `lesson-promotion` skill on every lesson tagged `general`. Its drafts go to the main checkout's `factory/logs/`.
7. **Archive.**
   - Copy the ticket to `R/factory/archive/<id>.md` with `status: done`.
   - In the main checkout, set `status: done` in `factory/tickets/<id>.md`. `factory/run.sh cleanup` removes that copy after the retro PR merges.
   - Copy the main checkout's `factory/usage.csv` into R. It holds this ticket's rows.
   - Run `factory/run.sh board` in the main checkout and copy `factory/BOARD.md` into R.
8. **Check links.** Run `R/factory/run.sh memcheck`. Fix every error before you go on.
9. **Open the PR.**
   - In R, commit the tests, `factory/memory/`, `factory/archive/<id>.md`, `factory/usage.csv` and `factory/BOARD.md`. Use the title `chore(retro): lessons and regression tests for <id>`. It meets the code standard's commit rule: an allowed type, a lower-case scope, at most 72 characters.
   - Push with `git push -u origin factory/retro-<id>`.
   - Write the PR body to `factory/logs/retro-<id>-pr-body.md` in the main checkout. It lists the tests, the new rule lines and the promotion drafts.
   - Open the PR with `factory/run.sh pr create --base <default_branch> --head factory/retro-<id> --title "chore(retro): lessons and regression tests for <id>" --body-file factory/logs/retro-<id>-pr-body.md`. It prints the PR URL.
   - Remove the retro worktree with `git worktree remove ../factory-worktrees/<repository folder name>/retro-<id>`. The branch stays for the PR.
10. **Report.** Print the PR link, the rule lines added, and every promotion draft with the commands `lesson-promotion` printed. Tell the user to merge the retro PR, pull the default branch, then run `factory/run.sh cleanup`.

## Never

- Never merge.
- Never push to the marketplace repository. The user opens promotion PRs.
- Never edit memory outside R.
