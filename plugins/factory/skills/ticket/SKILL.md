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

- When `FACTORY_TICKET` is missing or differs from `$ARGUMENTS`, stop. Reply: "Start tickets with factory/run.sh sequential, parallel or watch. The guards and usage tracking depend on it." Change nothing.
- Names used below:
  - `T` is the ticket file `$FACTORY_HOME/factory/tickets/<id>.md`.
  - `W` is `$FACTORY_WORKTREE`, your working directory, on branch `factory/<id>`.
  - `D(N)` is the diff file `$FACTORY_HOME/factory/logs/<id>-round<N>.diff`.
  - The mode is `FACTORY_ASSUMPTIONS`: `ask`, `hold` or `merge`. Missing means `ask`. "Open questions" in section 3 uses it.
- Give every agent absolute paths. Agents cannot expand variables.
- Write the values `printenv` showed into every command. Never write `$FACTORY_HOME` or another variable in a command: permission rules match the literal text, and a command with a variable is denied. Below, `$NAME` means "the value of NAME".

## 2. Start

1. Read `T`. Follow the `ticket-format` skill for every write.
2. Set `session_id` to `FACTORY_SESSION_ID`.
3. Look for an open person note. A person answers a needs-human ticket, or asks for changes on a PR, with `factory/run.sh resume`. It writes the answer to the Work log as `- person <time>: <note>`, followed by `- run.sh <time>: resumed by a person ...`. A note is open when no later Work log line reads `- main <time>: acted on the person note of <note time>`.
   - Read an open note before anything else. It answers the question the last session wrote under "Needs human", or it asks for changes. Do what it says in the step it concerns.
   - When the note names an assumption id, as in `A2: use the ISO date`, first set that line under "Assumptions" to `State: rejected <time>: <the answer>`. The answer is a change: the coder gets it with the rest of the note, and the gate runs again.
   - When it asks to answer the findings of a gate round, launch the coder on them first: "Answer the findings of round N in T with receiving-code-review. The person added: <note>." Then run the gate (section 5).
   - When it is `cannot test here`, the service the last "Needs human" names cannot run on this machine. Follow "A service the tests need" in section 3.
   - Otherwise pass the note word for word to the coder in its next launch, and to the gate agents.
   - Then add the Work log line `- main <time>: acted on the person note of <note time>: <what you did>`.
4. Act on `status`:
   - `needs-human`, `merged`, `done` or `pr-open`: stop and reply with the status.
   - `stale`: go to section 8.
   - `ready` with a value in `pr`, a URL or `local: ...`: the PR came back with feedback or a person note. Go to section 9.
   - `ready` or `running`: set `running`, refresh the board with `<FACTORY_HOME value>/factory/run.sh board` (no quotes around the path: the sandbox lets this exact command run outside it), and continue.
5. Resume work instead of repeating it. When the Timestamps table or the Work log shows finished steps, or `git log --oneline "$FACTORY_BASE_REF"..HEAD` shows commits, continue from the first step that has no end time.

## 3. Rules for every step

- Before each step, read `status` in `T`. Stop when it is `needs-human`. The usage hook sets it when the ticket reaches its budget.
- Every needs-human reason is one line under "Needs human" in this form: `Question: <what a person must decide, with the facts>. Recommended: <the action you advise>. Other options: <the alternatives>.` `run.sh` sends that line to `notify_command` as `FACTORY_REASON`.
- In Recommended and Other options, name the command a person runs, in backticks, with the values filled in. `run.sh inbox` and `/factory:inbox` turn these commands into actions.
  - More budget: `factory/run.sh resume <id> --budget <usd>`. Suggest the cost so far plus the line's budget from `budgets_usd`, rounded up.
  - An answer to a question: `factory/run.sh resume <id> --note "<the answer>"`.
  - After failed gate rounds: `factory/run.sh resume <id> --reset-loops --note "<what the coder should change>"`.
  - Criteria that block the ticket: `factory/run.sh split <id> --criteria AC<n>` moves them to a new ticket that depends on this one.
- Never ask a person to edit the ticket file, set an environment variable or run git to keep the ticket moving.
- When the session budget is too low for the next step, set `needs-human` with the reason "Question: budget reached before <next step>. Should the ticket get more budget? Recommended: Raise the budget: `factory/run.sh resume <id> --budget <usd>`. Other options: Move the remaining criteria to a new ticket with `factory/run.sh split <id> --criteria <AC ids>`." Then stop.
- Read `commands` in `W/factory/config.json`. Name the fast test command in every coder launch: `commands.test_fast`, or `commands.test` when it is empty. Name the patterns in `commands.test_targeted` and the commands in `commands.typecheck` too when they are set. The coder runs those while it works, and the commit hook runs the fast command. qa runs the full `commands.test` in the gate.
- The usage hook writes a Timestamps row for every agent: the start time when the agent launches and the end time when it returns. Do not write agent rows yourself. Add rows only for your own steps, `rebase` and `pr`, with times from `date -u +%Y-%m-%dT%H:%M:%SZ`.
- Launch agents with the Agent tool by their plugin names: `factory:architect`, `factory:planner`, `factory:coder`, `factory:reviewer`, `factory:security`, `factory:qa`, `factory:po`.
- Every agent prompt names the ticket id, the absolute path of `T`, the absolute path of `W`, and the task. Gate prompts also name the round number and the absolute path of `D(N)`.
- Launch only factory agents. Wait for each reply before the next step. Only the three gate checks run together.

### Open questions

An open question is a choice the ticket leaves open, such as a label text, a default page size, or which of two equal helpers to reuse. It shows in the Request, in the architect's or planner's reply, or in a coder report that is blocked only on such a choice. Before any needs-human for a question, decide in this order:

| Case | Do |
|---|---|
| A `[[decisions]]` line in "Knowledge used" answers it | Follow it. Add `- main <time>: followed [[decisions]]: <the line>` to the Work log. No assumption, no question. A line marked `Unreviewed` is no person's answer: treat the question as open, and use its choice as your assumption or your recommendation |
| The mode is `ask` | Set needs-human with the question. Never write an assumption |
| The mode is `hold` or `merge`, and every row of "May assume" in `ticket-format` holds | Write one line under "Assumptions" in the format of `ticket-format`, pass the choice to the coder in its next launch, and go on |
| Otherwise | Set needs-human. When the 5 open assumptions are the reason, the question says the ticket is underspecified and lists them |

The budget stop, the gate round limit and a coder blocked by a failure, a tool or access stay needs-human, as below.

### A service the tests need

When the coder or qa reports that a test cannot reach a service, such as a refused connection on a database port or a missing database, and names its kind, ask `run.sh` for it before any needs-human. Run `<FACTORY_HOME value>/factory/run.sh env need <kind>` on its own, with no quotes and nothing before or after it, and a Bash timeout of 600000 ms: a first start may pull an image. The kind is `postgres`, `mysql`, `redis` or `mongo`.

| Exit | Do |
|---|---|
| 0 | It printed `NAME=value` lines and one sentence, and wrote the lines to the worktree's env file. Give the lines to the coder and qa in their next launch, to put in front of the test command. Retry the step. A gate round lost only to the missing service is no failed round: leave `loop_count` as it is and run the round again |
| 1 | No service could start here. `run.sh` set `needs-human` with the command a person runs. Refresh the board and stop |
| 2 | `run.sh` refused or failed: the kind is not one it starts, the call was not this session's own, or it printed an error. Set `needs-human` with the coder's report and that error |

After a person's note `cannot test here`, never claim those tests passed. Add one Work log line per criterion whose test needs the service: `- main <time>: untested AC<n>: no <kind>. <what the test needs>`. Tell the coder to write those tests so they skip when the service's variable is not set, and go on. `run.sh` holds the merge for a person while such lines exist.

## 4. Production line

Read `line` in `T`.

- **feature**
  1. Launch the architect when the ticket changes module boundaries, the data model or public interfaces. Decide from the Request, the criteria and `files_expected`. When in doubt, launch it. Write its reply under "Architecture note". When you skip it, write `Not needed: <reason>.` there.
  2. Launch the planner. Write its reply under "Plan".
  3. Launch the coder: "Build the plan in T test first."
- **small**: launch the coder: "Build ticket T test first."
- **bug**: launch the coder: "Reproduce the bug in T with a failing test. Commit it with a message that starts with test(red):. Then fix the bug in a second commit."

When the coder reports blocked only on a choice the ticket leaves open, follow "Open questions" in section 3. When it reports blocked on anything else, set `needs-human` with the reason "Question: the coder is blocked: <its report in one sentence>. <what a person must decide>? Recommended: <your advice>, then `factory/run.sh resume <id> --note "<the decision>"`. Other options: <alternatives, such as `factory/run.sh split <id> --criteria AC<n>` for a criterion that cannot be built here>." Refresh the board and stop.

## 5. QC gate

1. Set `qc-gate`. Refresh the board.
2. N is the number of `### Round` blocks under "Gate results", plus 1.
3. Write the diff: `git diff "$FACTORY_BASE_REF"...HEAD > "$FACTORY_HOME/factory/logs/<id>-round<N>.diff"`.
4. When `standard.mode` in `factory/config.json` is `report` or `gate` and `factory/standard-check.mjs` exists, run `node factory/standard-check.mjs --base <FACTORY_BASE_REF value> --out <FACTORY_HOME value>/factory/logs/<id>-round<N>-standard.md` in `W`. Its exit code does not stop the gate. The reviewer turns its failures into findings.
5. Launch reviewer, security and qa in one message with three Agent calls, so they run in parallel. Give the reviewer the path of the standard report too, when step 4 wrote one. Wait for all three.
6. Add `### Round N` under "Gate results". Copy each reply unchanged, in the order reviewer, security, qa. Keep qa's Criteria lines.
7. When reviewer, security and qa all say PASS, launch po. Copy its reply below the others. No gate prompt holds a verdict, such as the other agents' results: po reads them in T, and the guard denies a gate launch whose prompt holds one.
8. The round passes when reviewer, security and qa say PASS and po says ACCEPT.

## 6. Gate loop

On any FAIL or REJECT:

1. Increase `loop_count` by 1.
   - When a po finding says an assumption must be a question, set `needs-human` with that question instead of launching the coder. Its Recommended names `factory/run.sh resume <id> --note "A<n>: <the answer>"` with the assumption's id, so the answer sets that line `rejected`. Refresh the board and stop.
2. When `loop_count` is 3, set `needs-human` with the reason "Question: the QC gate failed 3 rounds. <the open blocker and major findings>. Can the coder fix them at all? Recommended: <your advice>, then `factory/run.sh resume <id> --reset-loops --note "<what the coder should change>"`. Other options: `factory/run.sh split <id> --criteria <the criteria that cannot pass>`, or close the ticket." Refresh the board and stop. A PR feedback round from `run.sh` counts as a failed round too: `run.sh` raised `loop_count` for it.
3. Otherwise set `running` and launch the coder: "Answer the findings of round N in T with receiving-code-review."
4. Return to section 5 for the next round.

## 7. Rebase and PR

1. `run.sh` fetched the base branch before the session. Never run `git fetch`, `git pull` or `git rebase` in a session: inside the sandbox they cannot reach a private repository or write `.claude/`. When `git merge-base --is-ancestor <FACTORY_BASE_REF value> HEAD` succeeds, the branch is current. Skip to step 3.
2. Otherwise the base moved during the session. Set `stale`, add the Work log line `base moved during the session`, refresh the board and end the session. `run.sh` rebases the branch outside the sandbox and starts the ticket again in section 8.
3. When `FACTORY_LOCAL` is `0`, launch the coder: "Open the PR for T with pr-writing." Write the URL it returns into `pr`.
4. When `FACTORY_LOCAL` is `1`, launch the coder: "Write the PR description for T with pr-writing in local mode." Set `pr` to `local: factory/logs/<id>-pr.md`.
5. Set `pr-open`. Refresh the board. Run `<FACTORY_HOME value>/factory/integrations/board_sync.sh <id>`, without quotes.
6. Reply with the status, the PR link, the loop count and the round count.

## 8. Stale ticket

The base branch moved: another PR merged after this ticket's PR opened, or the base moved during the last session. `run.sh` already rebased the branch onto the base, outside the sandbox. Its Work log line says whether the rebase finished or stopped on conflicts. Never fetch, start or abort a rebase yourself.

1. Set `running`. Refresh the board.
2. Run `git status`. When it reports a rebase in progress, launch the coder: "A rebase of factory/<id> onto <FACTORY_BASE_REF value> stopped on conflicts in <files from the Work log>. Resolve them so both sides' changes survive, stage the files, run `git rebase --continue` until the rebase finishes, and run the test command." When the coder cannot resolve them, set `needs-human` with the reason "Question: rebase conflicts in <files> that the coder could not resolve. Which side wins? Recommended: <your advice>. Other options: <alternatives>." and stop. When no rebase is in progress, go to step 3.
3. When the last `### Feedback round N` block under "PR feedback" has `- CI:` or `- Comment` lines and the Work log has no `### Responses to PR feedback round N` block, answer them with section 9 steps 3 and 4 first. A conflict arrives here with those lines when the host reported them in the same round.
4. Run the full gate (section 5). On a fail, follow section 6.
5. On a pass, launch the coder: "Push the rebased branch of T with pr-writing. The ticket was rebased." pr-writing pushes with `--force-with-lease` when a PR exists and opens one when none does. Write the URL it returns into `pr`.
6. Set `pr-open`. Refresh the board. Run `board_sync.sh` as in section 7.

## 9. PR feedback

`run.sh watch` reads every open PR on each tick. A failed check, a new unresolved review comment or a conflict the host reports makes it write a `### Feedback round N` block under "PR feedback", raise `loop_count`, and set the ticket back to `ready`, or to `stale` on a conflict. Each line of the round is one item:

- `- CI: <check> failed. Log: <link>`: a CI check of the PR head failed.
- `- Comment [author] file:line: <text>`: an unresolved review comment. Its next lines are indented two spaces.
- `- Conflict: ...`: the branch conflicts with the base. `run.sh` set `stale` and rebases the branch before the session, so section 8 handles it.

`run.sh` never sends the same item twice, and the round already counts in `loop_count`. Never edit "PR feedback", `ci` or `feedback_fp`.

1. Set `running`. Refresh the board.
2. N is the number of the last `### Feedback round N` block. When section 2 found an open person note, that note is the feedback: send it to the coder with step 4, as "Answer the person's note on the PR of T with receiving-code-review: <note>." A local-mode PR (`pr` starts with `local:`) gets feedback only this way. Otherwise, when there is no such block, or the Work log already has a `### Responses to PR feedback round N` block, no round is open: a person sent the PR back by hand. Then run `<FACTORY_HOME value>/factory/run.sh pr comments <pr value>` on its own, without quotes around the path. It prints one block per comment: `[author] file:line` or `[author]`, then the text. Copy the output under a new `### Review comments <date -u +%Y-%m-%d>` block at the end of the Work log, and answer it with step 4. When it prints nothing, set `needs-human` with the reason "Question: the PR came back without feedback. What should change? Recommended: Say what to change: `factory/run.sh resume <id> --note "<what to change>"`. Other options: Write the change as a PR comment, then run `factory/run.sh resume <id>`." and stop.
3. When the round has `- CI:` lines, the CI failures go to the coder with the failing check names and links: "The CI checks <names> failed on the PR of T. Their logs: <links>. Reproduce each failure in W with the test, lint or build command and fix it test-first." The coder cannot open the links: the sandbox blocks the git host. It works from the check names and the local commands.
4. When the round has `- Comment` lines, or step 2 copied review comments, the comments go through receiving-code-review: "Answer the comments of PR feedback round N in T with receiving-code-review." For copied review comments, name the last `### Review comments` block instead. When the round has both kinds, send both instructions in one coder launch. The coder records one line per CI check and per comment under `### Responses to PR feedback round N` in the Work log.
5. Run the full gate (section 5). On a fail, follow section 6.
6. On a pass, follow section 7. pr-writing finds the open PR, pushes the branch and returns the same URL.

## Never

- Never merge a PR or a branch.
- Never call the git host with `gh`, `glab`, `az`, `tea` or `curl`. `<FACTORY_HOME value>/factory/run.sh pr` is the only way: `create`, `view`, `checks` and `comments`.
- Never push the default branch.
- Never change code yourself. Send the coder.
- Never edit the Usage table, `tokens_total` or `cost_usd`.
- Never work on another ticket.
