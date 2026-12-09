---
name: retro
description: Learns from a merged factory ticket. Adds regression tests, writes lessons and the ticket's decisions to factory/memory/, drafts promotion changes for general lessons, and archives the ticket. Use after the user merges the ticket PR.
argument-hint: "<ticket-id>"
disable-model-invocation: true
---

# /factory:retro

Run the learning loop for ticket `$ARGUMENTS`. Read `factory/config.json` first for `default_branch` and the commands. Reach the git host only through `factory/run.sh pr`: it works the same on every host in `git_host`.

The retro works in its own worktree, so the main checkout and its runtime files stay as they are.

Run `printenv FACTORY_RETRO` first. When it prints `1`, `factory/run.sh retro` or the watcher started this session: follow "Started by run.sh". Otherwise a person started it in the main checkout: follow "Steps".

## Started by run.sh

`run.sh` already did the mechanical parts:

- It holds `factory/.retro.lock` (step 1).
- It fetched origin and created the retro worktree R on branch `factory/retro-<id>` from `origin/<default_branch>` (step 3). R is your working directory and the value of `FACTORY_WORKTREE`.
- It ran the install command in R and wrote the slot env file there.
- It copied the main checkout's `factory/usage.csv` into R, and wrote `R/factory/BOARD.md` with the ticket in Done (step 7, last two bullets).
- After the session it sets `status: done` in the main checkout's ticket when the retro PR exists. Then it removes R and releases the lock. The branch stays for the PR.

Run `printenv | grep ^FACTORY_`. M is the value of `FACTORY_HOME`, the main checkout. Write the values into every command. Never write `$FACTORY_HOME` or another variable: permission rules match the literal text. In this session every path under `factory/logs/`, in these steps and in `retro-notes` and `lesson-promotion`, means `M/factory/logs/`. The ticket is `M/factory/tickets/<id>.md`. Read it. Never edit it.

Do steps 2, 4, 5, 6, the first bullet of 7, then 8, 9 and 10 below, with these changes:

- Step 2: `run.sh` fetched origin. Never run `git fetch`, `git pull` or `git rebase`. The sandbox blocks them.
- Step 5: skip section 1 of `retro-notes`. The guard blocks `gh` in this session. The next retro a person starts marks those promotions.
- Step 7: only write `R/factory/archive/<id>.md`, a copy of the ticket with `status: done`. Use the Write tool.
- Step 8 and section 9 of `retro-notes`: run `<R value>/factory/run.sh memcheck`.
- Step 9: commit in R, then run `git push -u origin factory/retro-<id>` on its own. Write the PR body to `M/factory/logs/retro-<id>-pr-body.md`. Run `<M value>/factory/run.sh pr create ...` on its own, without quotes around the path, and give `--body-file` the absolute path of the body. Skip the worktree removal.
- When a step fails, stop and report it. Without a retro PR, `run.sh` leaves the ticket at `merged` for a person.
- Never run `git worktree`. Never delete the lock. Never start `factory/run.sh retro` or `factory/run.sh watch`.

## Steps

1. **One retro at a time.** When `factory/.retro.lock` exists, stop and name the ticket inside it. Otherwise write the ticket id into it. Delete it at the end, also when you stop early.
2. **Check the merge.** Read `factory/tickets/<id>.md`.
   - With a PR URL in `pr`, run `factory/run.sh pr view <url>`. Stop when its `state` is not `MERGED`.
   - With `pr: local: ...`, run `git fetch origin` and `git merge-base --is-ancestor factory/<id> origin/<default_branch>`. Stop when it fails.
3. **Open the retro worktree.** Run `git fetch origin`, then `git worktree add ../factory-worktrees/<repository folder name>/retro-<id> -b factory/retro-<id> origin/<default_branch>`. Run the install command there. Call this folder R.
4. **Read the ticket.** Read its Gate results, `loop_count`, Work log, Assumptions and Usage table.
5. **Learn.** Follow the `retro-notes` skill. Write regression tests in R and run the test command in R. Write memory changes in `R/factory/memory/`, among them the ticket's assumptions as decision lines in `decisions.md` (section 8 of `retro-notes`).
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
   - Write the PR body to `factory/logs/retro-<id>-pr-body.md` in the main checkout. It lists the tests, the new rule lines, the decision lines and the promotion drafts.
   - Open the PR with `factory/run.sh pr create --base <default_branch> --head factory/retro-<id> --title "chore(retro): lessons and regression tests for <id>" --body-file factory/logs/retro-<id>-pr-body.md`. It prints the PR URL.
   - Remove the retro worktree with `git worktree remove ../factory-worktrees/<repository folder name>/retro-<id>`. The branch stays for the PR.
10. **Report.** Print the PR link, the rule lines added, and every promotion draft with the commands `lesson-promotion` printed. Tell the user to merge the retro PR, then run `factory/run.sh cleanup`. A running `factory/run.sh watch` pulls the default branch after the merge. Without it, the user pulls by hand first.

## Never

- Never merge.
- Never push to the marketplace repository. The user opens promotion PRs.
- Never edit memory outside R.
