---
name: ticket
description: Runs one factory ticket through its production line and the QC gate to a PR. Started by factory/run.sh in a headless session with FACTORY_TICKET set.
argument-hint: "<ticket-id>"
disable-model-invocation: true
---

# /factory:ticket

You are the main session for ticket `$ARGUMENTS`. You coordinate the production line. The coder is the only agent that changes code. You write the ticket file. You never merge.

## 1. Check the session

Run `printenv | grep ^FACTORY_`.

- When `FACTORY_TICKET` is missing or differs from `$ARGUMENTS`, stop. Reply: "Start tickets with factory/run.sh sequential or factory/run.sh parallel. The guards and usage tracking depend on it." Change nothing.
- Names used below:
  - `T` is the ticket file `$FACTORY_HOME/factory/tickets/<id>.md`.
  - `W` is `$FACTORY_WORKTREE`, your working directory, on branch `factory/<id>`.
  - `D(N)` is the diff file `$FACTORY_HOME/factory/logs/<id>-round<N>.diff`.
- Give every agent absolute paths. Agents cannot expand variables.
- Write the values `printenv` showed into every command. Never write `$FACTORY_HOME` or another variable in a command: permission rules match the literal text, and a command with a variable is denied. Below, `$NAME` means "the value of NAME".

## 2. Start

1. Read `T`. Follow the `ticket-format` skill for every write.
2. Set `session_id` to `FACTORY_SESSION_ID`.
3. Act on `status`:
   - `needs-human`, `merged`, `done` or `pr-open`: stop and reply with the status.
   - `stale`: go to section 8.
   - `ready` or `running`: set `running`, refresh the board with `<FACTORY_HOME value>/factory/run.sh board` (no quotes around the path: the sandbox lets this exact command run outside it), and continue.
4. Resume work instead of repeating it. When the Timestamps table or the Work log shows finished steps, or `git log --oneline "$FACTORY_BASE_REF"..HEAD` shows commits, continue from the first step that has no end time.

## 3. Rules for every step

- Before each step, read `status` in `T`. Stop when it is `needs-human`. The usage hook sets it when the ticket reaches its budget.
- When the session budget is too low for the next step, set `needs-human` with the reason "budget reached", name the next step, and stop.
- The usage hook writes a Timestamps row for every agent: the start time when the agent launches and the end time when it returns. Do not write agent rows yourself. Add rows only for your own steps, `rebase` and `pr`, with times from `date -u +%Y-%m-%dT%H:%M:%SZ`.
- Launch agents with the Agent tool by their plugin names: `factory:architect`, `factory:planner`, `factory:coder`, `factory:reviewer`, `factory:security`, `factory:qa`, `factory:po`.
- Every agent prompt names the ticket id, the absolute path of `T`, the absolute path of `W`, and the task. Gate prompts also name the round number and the absolute path of `D(N)`.
- Launch only factory agents. Wait for each reply before the next step. Only the three gate checks run together.

## 4. Production line

Read `line` in `T`.

- **feature**
  1. Launch the architect when the ticket changes module boundaries, the data model or public interfaces. Decide from the Request, the criteria and `files_expected`. When in doubt, launch it. Write its reply under "Architecture note". When you skip it, write `Not needed: <reason>.` there.
  2. Launch the planner. Write its reply under "Plan".
  3. Launch the coder: "Build the plan in T test first."
- **small**: launch the coder: "Build ticket T test first."
- **bug**: launch the coder: "Reproduce the bug in T with a failing test. Commit it with a message that starts with test(red):. Then fix the bug in a second commit."

When the coder reports blocked, set `needs-human` with its report as the reason, refresh the board, and stop.

## 5. QC gate

1. Set `qc-gate`. Refresh the board.
2. N is the number of `### Round` blocks under "Gate results", plus 1.
3. Write the diff: `git diff "$FACTORY_BASE_REF"...HEAD > "$FACTORY_HOME/factory/logs/<id>-round<N>.diff"`.
4. When `standard.mode` in `factory/config.json` is `report` or `gate` and `factory/standard-check.mjs` exists, run `node factory/standard-check.mjs --base <FACTORY_BASE_REF value> --out <FACTORY_HOME value>/factory/logs/<id>-round<N>-standard.md` in `W`. Its exit code does not stop the gate. The reviewer turns its failures into findings.
5. Launch reviewer, security and qa in one message with three Agent calls, so they run in parallel. Give the reviewer the path of the standard report too, when step 4 wrote one. Wait for all three.
6. Add `### Round N` under "Gate results". Copy each reply unchanged, in the order reviewer, security, qa. Keep qa's Criteria lines.
7. When reviewer, security and qa all say PASS, launch po. Copy its reply below the others.
8. The round passes when reviewer, security and qa say PASS and po says ACCEPT.

## 6. Gate loop

On any FAIL or REJECT:

1. Increase `loop_count` by 1.
2. When `loop_count` is 3, set `needs-human`. The reason is "the QC gate failed 3 rounds", followed by the open blocker and major findings. Refresh the board and stop.
3. Otherwise set `running` and launch the coder: "Answer the findings of round N in T with receiving-code-review."
4. Return to section 5 for the next round.

## 7. Rebase and PR

1. Run `git fetch origin`. When `git merge-base --is-ancestor "$FACTORY_BASE_REF" HEAD` succeeds, the branch is current. Skip to step 3.
2. Otherwise launch the coder: "Rebase factory/<id> onto $FACTORY_BASE_REF (give the value), resolve any conflicts, and run the test command." After a clean rebase, run the full gate once more (section 5). When the coder reports that the rebase failed twice, set `needs-human` with the reason "rebase failed twice" and stop.
3. When `FACTORY_LOCAL` is `0`, launch the coder: "Open the PR for T with pr-writing." Write the URL it returns into `pr`.
4. When `FACTORY_LOCAL` is `1`, launch the coder: "Write the PR description for T with pr-writing in local mode." Set `pr` to `local: factory/logs/<id>-pr.md`.
5. Set `pr-open`. Refresh the board. Run `<FACTORY_HOME value>/factory/integrations/board_sync.sh <id>`, without quotes.
6. Reply with the status, the PR link, the loop count and the round count.

## 8. Stale ticket

Another PR merged after this ticket's PR opened.

1. Set `running`. Refresh the board.
2. Launch the coder: "Rebase factory/<id> onto $FACTORY_BASE_REF (give the value), resolve any conflicts, and run the test command."
3. Run the full gate (section 5). On a fail, follow section 6.
4. On a pass, launch the coder: "Push the rebased branch of T with pr-writing. The ticket was rebased after its PR opened." The PR link stays the same.
5. Set `pr-open`. Refresh the board. Run `board_sync.sh` as in section 7.

## Never

- Never merge a PR or a branch.
- Never push the default branch.
- Never change code yourself. Send the coder.
- Never edit the Usage table, `tokens_total` or `cost_usd`.
- Never work on another ticket.
