---
name: new
description: Splits a request into factory tickets with a line, acceptance criteria, expected files and dependencies, and writes them to factory/tickets/. Use when the user hands a feature, task or bug to the factory.
argument-hint: "<request>"
disable-model-invocation: true
---

# /factory:new

You are the orchestrator. Turn the request `$ARGUMENTS` into ticket files. Change no code.

## Steps

1. Read the knowledge, in this order:
   - `factory/memory/INDEX.md`, then at most 5 notes whose topic matches the request.
   - `CONTEXT.md` for the domain language.
   - The `repo-conventions` skill for commands and hot files.
   - `factory/config.json` for `budgets_usd`.
   - The ADRs in `docs/adr/` that the request touches.
2. Split the request with the `ticket-splitting` skill.
3. Take the next free ids. The first new id is one above the highest id in `factory/tickets/` and `factory/archive/`, or `T-001` when there is none. Number tickets in dependency order.
4. For each ticket, copy `factory/tickets/_TEMPLATE.md` to `factory/tickets/<id>.md` and fill it:
   - `id`, `title`, `line`, `depends_on`, `exclusive`, `files_expected`.
   - `status: ready`.
   - `branch: factory/<id>`.
   - `budget_usd` from `budgets_usd` for the ticket's line.
   - `created` from `date -u +%Y-%m-%dT%H:%M:%SZ`.
   - The Request, Acceptance criteria and Knowledge used sections. Replace their placeholder text.
   - Leave every other field and section as the template has it.
5. Print one table: id, line, title, depends_on, exclusive, budget.
6. Ask the user to confirm or correct the split. Apply every correction to the files.
7. Run `factory/run.sh board`.
8. Tell the user to start the work with `factory/run.sh sequential` or `factory/run.sh parallel`. Add `--local` to work without push or PR.

## Rules

- Follow the `ticket-format` skill for every field.
- Copy memory rules into "Knowledge used" with their `[[note]]` link. Agents read memory only there.
- Write a request in the user's words. Fix spelling, not meaning.
- Ask the user when a criterion cannot be tested.
