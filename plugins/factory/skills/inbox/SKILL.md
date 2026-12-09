---
name: inbox
description: Walks a person through everything the factory waits on, one question at a time. Shows what happened, the factory's advice and the cost so far, asks with AskUserQuestion, and carries out each answer only through factory/run.sh inbox, resume, split, review and doctor. Use when a ticket stopped for a person, a PR waits for review, or work is blocked or capped.
argument-hint: "[<ticket-id>]"
disable-model-invocation: true
allowed-tools: Bash(factory/run.sh inbox --json), Bash(factory/run.sh resume *), Bash(factory/run.sh split *), Bash(factory/run.sh review *), Bash(factory/run.sh doctor *), Bash(factory/run.sh status), Bash(factory/run.sh digest), AskUserQuestion
---

# /factory:inbox

You hold one short conversation with a person about everything the factory waits on. The person answers. You carry out each answer through `factory/run.sh`. You change no file yourself. Keep every message short: the person should answer, not read.

## 1. Read the inbox

1. Run `factory/run.sh inbox --json`. When it fails with an unknown command, the project has an older `run.sh`. Tell the person to run `/factory:init --upgrade`, and stop.
2. The output has `items` and `health`. When `$ARGUMENTS` names a ticket, keep only its items.
3. When `items` is empty, say "Nothing waits for you." Show `health` in at most three short lines, such as whether the watcher runs, today's spend against the daily cap, and the last doctor result. Stop.
4. Sort the items by `kind`: `needs-human`, then `review`, then `blocked`, then `cap`. Keep the runner's order inside each kind.
5. Say in one line how many items wait, by kind. When a `cap` item is in the list, add: "Resumed tickets start after the cap clears."

## 2. One item at a time

For each item:

1. Prepare the answers before you show anything. Section 3 says what each answer runs.
   - When the cause is the environment, run `factory/run.sh doctor --json` once per inbox and reuse its result for later items. Tell the person first that it runs the project's commands and can take a few minutes. Signs of an environment cause: a file the sandbox could not read, a missing tool or package, a refused connection to a service, a command that failed before any test ran. Match the doctor's problems to the item.
   - When a criterion failed because no configured command can check it, such as a browser check, plan a split.
2. Show a card of at most five lines, in plain words. Show no YAML and no field names.
   - What happened: the ticket, its title and why it stopped. Example: `T-002 "Show the upload status" stopped: budget reached.`
   - Why: the cause from `reason` and `gate`, with the failing step and the last error, in one sentence.
   - The question, from `question`.
   - The factory's advice: `recommended`, completed by the fix and the split that step 1 found. Name every fix the doctor would apply, not only the one for this item.
   - Spent: `cost_usd` of `budget_usd` USD, and gate round `loop_count` of 3. For a `cap` item, today's spend against the cap.
3. Ask with the AskUserQuestion tool. Ask one question per call, with the ticket id as the header.
   - First option: the advice, with `(Recommended)` at the end of its label. When it needs several commands, it is one plan, and its description lists the steps in the order they run.
   - Then at most two alternatives, from `options` and `actions`.
   - Last option: "Leave it for now".
   - The tool also lets the person type an answer. Section 4 covers typed answers.
4. Carry out the answer with section 3. Run the commands in this order: doctor, split, resume. Stop at the first command that fails, show its error in one line, and ask again.
5. Report the result in one line per command, such as `T-005 holds AC3 and waits for you.` Then go to the next item.

A ticket that this pass creates, such as the one a split prints, waits for the next inbox.

## 3. What each answer runs

Use the `command` of the matching entry in `actions` when the item has one. Run it only when it starts with `factory/run.sh` and its verb is `doctor`, `split`, `resume` or `review`. Show any other command to the person, and do not run it. Otherwise build the command from this list. Write literal values. Put text arguments in double quotes, and keep `$`, backticks and double quotes out of the text.

- **Fix the environment.** The card already showed what `doctor --json` found and what the fix changes. Run `factory/run.sh doctor --fix`. Show its report in one line per fix.
- **Move criteria no command can test.** Run `factory/run.sh split <id> --criteria AC3 --title "<what the criterion checks>" --status needs-human --reason "Question: <what a person must decide>. Recommended: <your advice>. Other options: <the alternatives>."`. Several criteria go comma-separated: `--criteria AC2,AC3`. It prints the new ticket id. Use `--status ready` only when a configured command can test the moved criteria.
- **Continue the ticket.** Run `factory/run.sh resume <id> --budget <usd> --note "<instructions>"`.
  - `--budget` sets the ticket's total budget. It must be above `cost_usd`. When neither the person nor the item names an amount, propose the line's budget from `budgets_usd` in `factory/config.json` on top of `cost_usd`, rounded up to a whole USD. `--add-budget <usd>` adds to the current budget instead.
  - The note tells the next session exactly what to do: what changed since it stopped, what to do next, and what not to repeat. Example: `--note "doctor fixed the test key read. AC3 moved to T-005. Cover the page wiring with component tests, then rerun the QC gate."`
  - Add `--reset-loops` only when `loop_count` reached 3 and the person chose to give the gate more rounds.
- **Review.** Run `factory/run.sh review <id>`. Show the pack short: the PR, the checks, the gate rounds, each criterion with its evidence, and the cost. When the item's `reason` says why the merge policy did not take the PR, say that first, in one line. For a local PR and a host PR alike, show `factory/run.sh approve <id>` in a code block, for the person to run in a terminal. The person merges with it, after its own check of the gate and CI and a test of the result in a temporary worktree. It sets aside missing gate evidence, the protected paths, the budget, the gate round limit, open assumptions and a refusal the merge policy remembered, never a failed gate, CI or the test. It confirms the open assumptions in the person's name. A click on the host counts too, but leaves the assumptions unconfirmed. Do not run it. Say: "You merge, or the merge policy does. This conversation never merges." Ask the person: "I take it from here" (Recommended), "Ask for changes", "Leave it for now". For changes, tell the person to write them as review comments on the PR: the watcher sends them to the ticket. When `actions` holds a resume command for the item, as in local mode, offer it with the change as the note.
  - When `reason` lists assumptions, the session chose them on its own. Show each in one line with its state. To correct one, offer the item's `resume` action with the person's answer as the note, starting with the assumption id: `A2: <the answer>`.
- **Blocked.** When another item in this inbox causes the block, say so in one line and ask nothing: the answer to that item clears it. Otherwise offer the item's `actions`.
- **Cap.** Offer the item's `actions`. When none fits, say what the person can change by hand, such as `daily_budget_usd` in `factory/config.json`, and that the watcher reads it at its next tick. Do not change it yourself.
- **Leave it for now.** Run nothing. The item stays in the inbox.

## 4. Typed answers

- When the person types an instruction, turn it into commands from section 3. Show them, one per line, and ask yes or no before you run them.
- When section 3 cannot carry it out, say what the person can do by hand, and go on.
- When the person asks a question, answer it from the item and from the ticket file `factory/tickets/<id>.md`, which you only read. Then ask the item's question again.
- "stop" ends the inbox. Name the items left.

## 5. After the last item

1. Run `factory/run.sh status`.
   Then run `factory/run.sh digest`. When it lists automatic merges, show each in one line with its revert command. A revert is for the person, when one of them was wrong.
2. When a watcher runs, say: "The watcher picks up the resumed tickets at its next tick."
3. When none runs, tell the person to start it in a terminal with `factory/run.sh watch`. It runs until stopped, so the inbox does not start it.
4. Name the items left, in one line.

## Never

- Never merge, push, rebase or commit. Never run any other git command that writes. The person merges.
- Never run `factory/run.sh approve`: the person runs it in a terminal. The project settings deny it here.
- Never edit, write or delete a ticket file in `factory/tickets/`, `factory/config.json` or any other file. `run.sh` changes tickets.
- Never call the git host. Never run a `run.sh` command that section 3 or section 5 does not name.
- Never run `doctor --fix` before the person saw what it changes and chose it.
