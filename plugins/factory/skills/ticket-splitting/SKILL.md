---
name: ticket-splitting
description: Splits one request into factory tickets as vertical slices. Classifies each ticket as feature, small or bug, writes 2 to 5 testable acceptance criteria, fills files_expected, depends_on and exclusive, and copies matching memory rules and ADR links into "Knowledge used". Use in /factory:new, after it reads memory, CONTEXT.md and repo-conventions, and before it writes the ticket files.
user-invocable: false
---

# Ticket splitting

This skill turns one request into a set of tickets. Each ticket is a tracer bullet: a narrow path through every layer that delivers one working behaviour. Each ticket names the tickets that must merge before it can start.

The output is ticket content. `/factory:new` writes it into files from `factory/tickets/_TEMPLATE.md`. `/factory:new` also assigns the ids, sets status `ready`, sets `budget_usd` from `budgets_usd` in `factory/config.json`, and sets `created`. The `ticket-format` skill defines every field.

## Inputs

- The request. It is the user's words, or a request text from `/factory:grill-me`.
- What `/factory:new` already read: `factory/memory/INDEX.md`, at most 5 matching notes, `CONTEXT.md` and the `repo-conventions` skill.
- The repository: the code, the ADR folder named in `repo-conventions`, and the open tickets in `factory/tickets/`.

Read no further memory notes. The 5 notes are the memory budget for one request.

## Process

### 1. Read the request

- Work from the request in the conversation.
- When the request names a file in the repository, such as a spec, read it in full.
- When the request points to an issue or a web page, ask the user to paste its text. This skill fetches nothing from the network.
- When the request comes from `/factory:grill-me`, it already lists scope, criteria and edge cases. Keep the user's wording.
- Use the terms from `CONTEXT.md` in titles and criteria. Do not drift to synonyms.

### 2. Explore the code

When CodeGraph is installed, explore through its tools first. It is installed when `factory/config.json` has `"codegraph": true` and the `mcp__codegraph__*` tools are available in the session. Find the symbols the request touches, their callers, and the files that depend on them. Open a file only when you need its full content.

Without CodeGraph, search the repository with Grep and Glob for the routes, functions, types and domain terms the request names. Read the matching files.

Read the ADRs that touch the area. When a ticket would contradict an ADR, tell the user in step 10. Never override an ADR silently.

Look for prefactoring: make the change easy, then make the easy change. A prefactor that several tickets need becomes its own ticket, first in the order.

### 3. Draft vertical slices

- Each ticket delivers one working behaviour. It cuts a narrow but complete path through every layer the behaviour needs: schema, API, UI, tests.
- No ticket holds one layer only. A ticket for "all the schema" or "all the endpoints" is a horizontal slice. Fold that work into the behaviours that use it.
- Each finished ticket is verifiable on its own. For each ticket, answer one question: what can a person observe when it is done? A ticket with no answer is a horizontal slice.
- Each ticket fits one fresh ticket session. That session sees the ticket file and the code. It sees nothing from this conversation.
- Prefactoring comes first.
- Do not over-split. When one ticket session can finish the whole request, write one ticket. Merge tickets that cannot be verified apart.

**Wide refactors are the one exception.** A wide refactor is one mechanical change, such as renaming a column or retyping a shared symbol, that breaks call sites across the whole codebase. No vertical slice of it can pass the tests. Sequence it in three steps:

1. Expand. Add the new form beside the old one. Nothing breaks.
2. Migrate. Move the call sites in batches sized by blast radius, for example one package or one directory per batch. Each batch is one ticket and depends on the expand ticket. The tests stay green because the old form still exists.
3. Contract. Delete the old form once no caller remains. This ticket depends on every migrate ticket.

Every ticket gets its own branch and PR, so each batch must pass the tests alone. When a batch cannot, merge it with the next batch.

### 4. Fill files_expected

- List every file the ticket will create or edit, test files included. Use repository-relative paths.
- With CodeGraph: for each symbol the ticket changes, add its callers and the files the change affects.
- Without CodeGraph: search for each changed symbol, route and term. Add the files that use it.
- The dispatcher uses this list to keep two running tickets off the same file. A missing file causes a hidden overlap later. List a file when in doubt.

File paths go in `files_expected` only. The Request and the criteria name behaviour, not paths, line numbers or code.

### 5. Classify the line

Check in this order. The first match wins.

1. **bug**: the request describes a wrong behaviour that someone can reproduce. Write the steps, the expected result and the actual result in the Request section. The coder starts with a failing test that reproduces it.
2. **small**: `files_expected` has at most 3 files, and the ticket changes no interface.
3. **feature**: everything else.

An interface is anything other code or users depend on: a public function or type signature, an HTTP route or its payload, a database schema, a CLI flag, a config key, an event or a file format.

### 6. Write acceptance criteria

- Write 2 to 5 criteria per ticket. Format: `- [ ] AC1: <criterion>`.
- Each criterion names one observable result that a test or a person can check: an input or action, and the output or state that follows.
- Each criterion fails at the commit the ticket starts from. For each one, name the observation that would show it false.
- Drop a criterion that is already true, one that only another ticket can satisfy, and one that only restates the request.
- Name the edge cases the request mentions, such as empty input, limits, errors and permissions. qa tries the edge cases the ticket names.
- A bug ticket has one criterion stating that the reproduction steps now give the expected result.
- Keep criteria free of code. One exception: a snippet from a prototype that states a decision more precisely than prose, such as a schema, a type or a state machine. Trim it to the decision and note that it came from a prototype.

### 7. Set depends_on

- Two tickets share a file in `files_expected`: the later ticket in the order depends on the earlier one.
- A ticket needs another ticket's result, such as a table, an endpoint or a function: it depends on that ticket.
- Apply both rules to the open tickets already in `factory/tickets/`. A ticket is open when its status is not `merged` or `done`.
- Keep only real gates. Remove an edge when the ticket could start without the other ticket.
- Order the tickets blockers first. The first ticket has no dependency. No cycle is allowed.

### 8. Set exclusive

Set `exclusive: true` when the ticket does any of these:

- adds a dependency, so the package manifest or the lockfile changes,
- adds a migration,
- edits a hot file. `repo-conventions` lists the hot files.

Otherwise set `exclusive: false`. The dispatcher runs one exclusive ticket at a time.

### 9. Fill Knowledge used

- From the notes `/factory:new` read, copy each rule that applies to this ticket. Write the note link and the rule line: `[[currency]]: Convert SGD and USD receipts to IDR at the rate on the receipt date.`
- For each ADR that touches the ticket's area, write its repository path and a one-line summary.
- Add another document, such as `CONTEXT.md`, by repository path with a one-line summary when the ticket depends on it.
- Copy only what applies. The architect, planner, coder and gate agents read memory only through this section. A rule left out is invisible to them.
- Write `- None` when nothing applies.

### 10. Review the split with the user

`/factory:new` prints the ticket table and asks the user to confirm. Put these questions to the user with the table:

- Is the granularity right, or is it too coarse or too fine?
- Is each `depends_on` a real gate?
- Should any tickets merge or split?

Name every ADR conflict from step 2. Apply the user's corrections to the ticket files and show the table again. Repeat until the user confirms.

## Output

Number the tickets in dependency order. `/factory:new` gives them consecutive ids in that order, so `depends_on` uses those ids. For each ticket, return this content:

```markdown
title: <the behaviour, in CONTEXT.md terms>
line: feature | small | bug
depends_on: [T-012]
exclusive: false
files_expected: [src/receipts/convert.js, test/receipts/convert.test.js]

## Request
<the user's words that this ticket covers>
Delivers: <the end-to-end behaviour, seen from the user's side>
<bug only: Steps, Expected, Actual>

## Acceptance criteria
- [ ] AC1: <observable result>
- [ ] AC2: <observable result>

## Knowledge used
- [[currency]]: Convert SGD and USD receipts to IDR at the rate on the receipt date.
- docs/adr/0003-currency.md: amounts are stored in IDR, with the original currency beside them.
```

The skill writes no other field and no other section. It opens no issue, creates no branch or worktree, and starts no ticket.

## Provenance

- Source repository: https://github.com/mattpocock/skills
- Source path: `skills/engineering/to-tickets/SKILL.md`. FACTORY_BUILD.md B6.1 names the source skill `to-issues`. Upstream merged `to-issues` and `to-plan` into `to-tickets` and deleted `to-issues`. The criteria check and the over-splitting rule come from `docs/engineering/to-tickets.md` in the same repository.
- Commit: `b2fb44151ea2afdfc7a15b5928eff495285e2dc4` (default branch `main`)
- Licence: MIT. The licence text is in the plugin's `licenses/mattpocock-skills-LICENSE`.
- Date copied: 2026-12-08
- Changes: Kept the method: gather context, explore the code, prefactor first, tracer-bullet vertical slices, blocking edges, expand and contract for wide refactors, and a review of the split with the user. Replaced the output: ticket content for `/factory:new` instead of tracker issues or `.scratch/` files. Removed the `/setup-matt-pocock-skills` prerequisite, the fetch of issues and URLs, publishing to GitHub or another tracker, triage labels, sub-issues, the frontier dispatch note, and the shared integration branch. Added the factory rules from FACTORY_BUILD.md B6.3: line classification, 2 to 5 testable criteria, `files_expected` from CodeGraph or search, `depends_on`, `exclusive` and "Knowledge used".
