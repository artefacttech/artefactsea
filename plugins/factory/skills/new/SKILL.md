---
name: new
description: Splits a request into factory tickets with a line, acceptance criteria, expected files and dependencies, and writes them to factory/tickets/. Flags every criterion that no configured command can test and asks the user to keep, move or drop it before any ticket is written. Use when the user hands a feature, task or bug to the factory.
argument-hint: "<request>"
disable-model-invocation: true
---

# /factory:new

You are the orchestrator. Turn the request `$ARGUMENTS` into ticket files. Change no code.

## Steps

1. Read the knowledge, in this order:
   - `factory/memory/INDEX.md`, then at most 5 notes whose topic matches the request, and `factory/memory/decisions.md` when it exists. It holds the answers to questions earlier tickets met.
   - `CONTEXT.md` for the domain language.
   - The `repo-conventions` skill for commands and hot files.
   - `factory/config.json` for `budgets_usd`, `commands` and `slot_setup_command`.
   - `factory/logs/doctor.json` when it exists. It records what `factory/run.sh doctor` verified on this machine: the commands that pass, the services that start and the tools that exist.
   - The ADRs in `docs/adr/` that the request touches.
2. Split the request with the `ticket-splitting` skill. Its step 7 checks every acceptance criterion against what the environment can test, and returns the criteria no agent can check.
3. Take the next free ids. The first new id is one above the highest id in `factory/tickets/` and `factory/archive/`, or `T-001` when there is none. Number tickets in dependency order.
4. **Confirm before you write.** Print one table: id, line, title, depends_on, exclusive, budget. Under it, print "Criteria no agent can check", one line each: `T-002 AC3: needs a browser. No configured command opens one.` Then ask with the AskUserQuestion tool, in the same call:
   - One question for the split: is the granularity right, is each `depends_on` a real gate, should tickets merge or split.
   - One question per flagged criterion with three options. Put the one you recommend first, with `(Recommended)` at the end of its label.
     - **Keep**: name the command that would test it, such as `npx playwright test`. The user confirms it or types another. Write it into the criterion as `(checked by: <command>)`. When `factory/config.json` lacks that command, say that qa runs only the configured commands, so the user adds it there or runs `factory/run.sh doctor` before the ticket starts.
     - **Move**: the criterion goes to a follow-up ticket marked `needs-human` (step 6). Recommend it when no command can test the criterion. When part of it is testable, such as the page wiring in a component test, keep that part in the ticket as a rewritten criterion.
     - **Drop**: the criterion leaves the ticket. Say what then goes unchecked.
   - AskUserQuestion takes at most 4 questions per call. Use more calls when more criteria are flagged.
   - Apply every answer and correction to the drafts, and show the table again with the follow-up tickets. Repeat until the user confirms.
5. For each confirmed ticket, copy `factory/tickets/_TEMPLATE.md` to `factory/tickets/<id>.md` and fill it:
   - `id`, `title`, `line`, `depends_on`, `exclusive`, `files_expected`.
   - `status: ready`.
   - `branch: factory/<id>`.
   - `budget_usd` from `budgets_usd` for the ticket's line.
   - `created` from `date -u +%Y-%m-%dT%H:%M:%SZ`.
   - The Request, Acceptance criteria and Knowledge used sections. Replace their placeholder text. Number the criteria from AC1.
   - Leave every other field and section as the template has it.
6. For each criterion the user moved, write a follow-up ticket the same way, with these changes. Criteria moved out of the same ticket share one follow-up.
   - `line: small`, `status: needs-human`, `depends_on: [<the original id>]`, and the budget of the small line. It takes the next free id after the confirmed tickets.
   - Request: `Moved from <original id> at intake: no configured command can check it.`
   - Acceptance criteria: the moved criteria, numbered from AC1.
   - Under "Needs human", one line: `Question: AC1 needs <a browser, a device, a manual sign-off, an external system or a service the test command does not start>, and no command in factory/config.json checks it. How should it be checked? Recommended: <your advice, such as adding a browser test command that starts the app per slot, then setting the ticket ready>. Other options: <check it by hand after <original id> merges and close the ticket, or drop it>.`
   - `/factory:inbox` brings the ticket back to the user.
7. Run `factory/run.sh board`.
8. Tell the user to start the work with `factory/run.sh sequential` or `factory/run.sh parallel`. Add `--local` to work without push or PR. Tickets that wait for a person show up in `/factory:inbox`.

## Rules

- Follow the `ticket-format` skill for every field.
- Copy memory rules into "Knowledge used" with their `[[note]]` link. Agents read memory only there.
- Copy each decision whose question the ticket may meet the same way, as `[[decisions]]` and the line. Keep its marking: the session follows a confirmed or decided line without asking, and flags an `Unreviewed` one again.
- Write a request in the user's words. Fix spelling, not meaning.
- Never write a ticket whose criteria no agent can check without saying so. Every such criterion is flagged in step 4, then kept with a named command, moved to a `needs-human` follow-up, or dropped.
