---
name: story-splitting
description: Splits one request into Orca stories as vertical slices. Classifies each story as feature, small or bug, sets architecture and ui, writes 2 to 5 testable acceptance criteria, flags every criterion that no command in AGENTS.md can check, fills files_expected, depends_on and exclusive, and copies matching memory rules and ADR links into "Knowledge used". Use as the sdlc-coordinator when it turns a request or a Jira story into story files, before it writes them.
user-invocable: false
---

# Story splitting

This skill turns one request into a set of stories. Each story is a tracer bullet: a narrow path through every layer that delivers one working behaviour. Each story names the stories that must merge before it can start.

The output is story content for the coordinator. The coordinator writes it into story files from `${CLAUDE_PLUGIN_ROOT}/templates/story.md`, assigns the keys, sets status `ready`, and sets `created`. The `story-format` skill defines every field.

A Jira story that already fits one PR yields one story. Keep its key and its text.

## Inputs

- The request. It is the user's words, the Jira story text, or a request text from the `grill-me` skill.
- What the coordinator already read: `docs/agent-memory/INDEX.md` when it exists, then the notes it lists that match the request (at most 5), `CONTEXT.md`, the `repo-conventions` skill when the project has one, and the Commands section of the repository's `AGENTS.md`.
- The repository: the code, the ADR folder named in `repo-conventions`, and the open stories in `.agent-out/`.

Read no further memory notes. The 5 notes are the memory budget for one request.

## Process

### 1. Read the request

- Work from the request in the conversation.
- When the request names a file in the repository, such as a spec, read it in full.
- When the request points to a web page, ask the user to paste its text. This skill fetches nothing from the network. A Jira story arrives as text from `orca-jira`.
- When the request comes from `grill-me`, it already lists scope, criteria and edge cases. Keep the user's wording.
- Use the terms from `CONTEXT.md` in titles and criteria. Do not drift to synonyms.

### 2. Explore the code

When the project has CodeGraph, explore through its tools first. It is available when the `mcp__codegraph__*` tools are in the session. Find the symbols the request touches, their callers, and the files that depend on them. Open a file only when you need its full content.

Without CodeGraph, search the repository with Grep and Glob for the routes, functions, types and domain terms the request names. Read the matching files.

Read the ADRs that touch the area. When a story would contradict an ADR, tell the user in step 11. Never override an ADR silently.

Look for prefactoring: make the change easy, then make the easy change. A prefactor that several stories need becomes its own story, first in the order.

### 3. Draft vertical slices

- Each story delivers one working behaviour. It cuts a narrow but complete path through every layer the behaviour needs: schema, API, UI, tests.
- No story holds one layer only. A story for "all the schema" or "all the endpoints" is a horizontal slice. Fold that work into the behaviours that use it.
- Each finished story is verifiable on its own. For each story, answer one question: what can a person observe when it is done? A story with no answer is a horizontal slice.
- Each story fits one coder worker. That worker sees the story file and the code. It sees nothing from this conversation.
- Prefactoring comes first.
- Do not over-split. When one coder worker can finish the whole request, write one story. Merge stories that cannot be verified apart.
- Split at the contract when an endpoint and the page that calls it would chain several stories: the endpoint story writes the request and the response it serves under a `### Contract` heading, and the page story names that contract and depends on the endpoint story only. Use it only when the endpoint story stays verifiable on its own, through a test that calls the endpoint.

**Wide refactors are the one exception.** A wide refactor is one mechanical change, such as renaming a column or retyping a shared symbol, that breaks call sites across the whole codebase. No vertical slice of it can pass the tests. Sequence it in three steps:

1. Expand. Add the new form beside the old one. Nothing breaks.
2. Migrate. Move the call sites in batches sized by blast radius, for example one package or one directory per batch. Each batch is one story and depends on the expand story. The tests stay green because the old form still exists.
3. Contract. Delete the old form once no caller remains. This story depends on every migrate story.

Every story gets its own branch and PR, so each batch must pass the tests alone. When a batch cannot, merge it with the next batch.

### 4. Fill files_expected

- List every file the story will create or edit, test files included. Use repository-relative paths.
- With CodeGraph: for each symbol the story changes, add its callers and the files the change affects.
- Without CodeGraph: search for each changed symbol, route and term. Add the files that use it.
- The coordinator uses this list to keep two running stories off the same file. A missing file causes a hidden overlap later. List a file when in doubt.

File paths go in `files_expected` only. The Request and the criteria name behaviour, not paths, line numbers or code.

### 5. Classify the line and set architecture and ui

Check in this order. The first match wins.

1. **bug**: the request describes a wrong behaviour that someone can reproduce. Write the steps, the expected result and the actual result in the Request section. The coder starts with a failing test that reproduces it.
2. **small**: `files_expected` has at most 3 files, and the story changes no interface.
3. **feature**: everything else.

Set `architecture: true` when the story changes module boundaries, the data model or public interfaces. The `design-<KEY>` worker then runs the architect agent before the planner. Otherwise set `architecture: false`.

Set `ui: true` when the story changes what a user sees. qa then checks the visible criteria in Orca's embedded browser. Otherwise set `ui: false`.

An interface is anything other code or users depend on: a public function or type signature, an HTTP route or its payload, a database schema, a CLI flag, a config key, an event or a file format.

### 6. Write acceptance criteria

- Write 2 to 5 criteria per feature or small story, and 1 to 5 per bug story. Format: `- [ ] AC1: <criterion>`.
- A ticket that arrives with its own numbered acceptance criteria stays one story when the user asks for one story per ticket: copy every criterion as `AC<n>`, in the ticket's order, up to 30. Split it only when it holds more than 30 or the user asks for a split.
- Each criterion names one observable result that a test or a person can check: an input or action, and the output or state that follows.
- Each criterion fails at the commit the story starts from. For each one, name the observation that would show it false.
- Drop a criterion that is already true, one that only another story can satisfy, and one that only restates the request.
- Name the edge cases the request mentions, such as empty input, limits, errors and permissions. qa tries the edge cases the story names.
- A bug story has 1 to 5 criteria. One of them states that the reproduction steps now give the expected result.
- Keep criteria free of code. One exception: a snippet from a prototype that states a decision more precisely than prose, such as a schema, a type or a state machine. Trim it to the decision and note that it came from a prototype.

### 7. Check what the environment can test

The qa agent runs only the commands in the Commands section of the repository's `AGENTS.md` (and the `repo-conventions` skill when the project has one), in the worker's worktree. A criterion that none of them can check fails the gate every round. Find such criteria now, before a story is written.

1. Learn what can run. Read the Commands section of `AGENTS.md`. Read what the commands run, such as the scripts in `package.json`, a Makefile or the CI files.
2. For each criterion, name the command that would check it. A unit, component or integration test that the test command runs counts.
3. Flag the criterion when no command can check it because it needs one of these:
   - **A device**: a phone, a tablet, a printer, a scanner, or a specific operating system or hardware that no Orca emulator provides.
   - **A manual sign-off**: a person approves copy, a design, legal text, or that something looks right.
   - **An external system**: a third-party API, a payment provider, email or SMS delivery, or a partner's server. A test against a fake or a recorded response counts: rewrite the criterion to the fake.
   - **A service the test command does not start**: a database, a queue, a cache or another app that no command in `AGENTS.md` starts. Orca's setup script owns the environment; the coder reports a missing service through `orca orchestration ask`.
   - **A browser, with `ui: false`**: a page, a click or a layout that the test command cannot check. A criterion about what users see belongs to a `ui: true` story, and qa checks it in Orca's embedded browser. A component test that the test command runs can check the wiring: rewrite the criterion to what that test observes, and flag the rest.
4. For each flagged criterion, recommend one choice. **Keep** when a command could test it once configured: name that command. **Move** to a follow-up story marked `needs-human` when no command can. **Drop** when the request does not need it.

Never hand back a criterion that no command can check without flagging it.

### 8. Set depends_on

- Two stories share a file in `files_expected`: the later story in the order depends on the earlier one.
- A story needs another story's result, such as a table, an endpoint or a function: it depends on that story.
- Apply both rules to the open stories already in `.agent-out/`. A story is open when its status is not `merged` or `done`.
- Keep only real gates. Remove an edge when the story could start without the other story.
- Order the stories blockers first. The first story has no dependency. No cycle is allowed.

### 9. Set exclusive

Set `exclusive: true` when the story does any of these:

- adds a dependency, so the package manifest or the lockfile changes,
- adds a migration,
- edits a hot file. `repo-conventions` lists the hot files.

Otherwise set `exclusive: false`. The coordinator runs one exclusive story at a time.

### 9a. Check the waves

Run the wave preview on the drafts' frontmatter, or on the story files:
`node "${CLAUDE_PLUGIN_ROOT}/templates/waves.mjs" <folder> --limit <N>`

It prints which stories run together, why a story is held back, and each hot file: a file 3 or more stories name. Then:

- A hot file that holds stories back: propose a prefactor story first that splits it by area (one module or route file per area), point each later story at its own file, and run the preview again.
- A story held back only by a file it does not need: drop that file from its `files_expected`.
- Tickets that arrive written, one story per ticket: run the preview on them as given and show the result, the hot files and the prefactor you would propose. Change no ticket unless the user says so.
- Keep the printed waves for step 11.

### 10. Fill Knowledge used

- From the notes the coordinator read, copy each rule that applies to this story. Write the note link and the rule line: `[[currency]]: Convert SGD and USD receipts to IDR at the rate on the receipt date.` This step is the outer loop: a rule the retro of one story wrote reaches the next story here.
- For each ADR that touches the story's area, write its repository path and a one-line summary.
- Add another document, such as `CONTEXT.md`, by repository path with a one-line summary when the story depends on it.
- Copy only what applies. The architect, planner, coder and gate agents read memory only through this section. A rule left out is invisible to them. Write `- None` when the project has no `docs/agent-memory/` folder and no ADR applies.
- Write `- None` when nothing applies.

### 11. Review the split with the user

The coordinator prints the story table and asks the user to confirm before it writes any story file. Put these questions to the user with the table:

- Is the granularity right, or is it too coarse or too fine?
- Is each `depends_on` a real gate?
- The waves from step 9a: which stories run together, each held-back reason, each hot file and the prefactor you propose for it.
- Should any stories merge or split?
- For each criterion flagged in step 7: keep it with a named command, move it to a follow-up story marked `needs-human`, or drop it?

Name every ADR conflict from step 2. Apply the user's corrections to the drafts and show the table again. Repeat until the user confirms.

## Output

Number the stories in dependency order. The coordinator gives them keys in that order, so `depends_on` uses those keys. For each story, return this content:

```markdown
title: <the behaviour, in CONTEXT.md terms>
line: feature | small | bug
architecture: false
ui: false
depends_on: [PROJ-112]
exclusive: false
files_expected: [src/receipts/convert.js, test/receipts/convert.test.js]

## Request
<the user's words that this story covers>
Delivers: <the end-to-end behaviour, seen from the user's side>
<bug only: Steps, Expected, Actual>

## Acceptance criteria
- [ ] AC1: <observable result>
- [ ] AC2: <observable result>

## Knowledge used
- [[currency]]: Convert SGD and USD receipts to IDR at the rate on the receipt date.
- docs/adr/0003-currency.md: amounts are stored in IDR, with the original currency beside them.
```

After the stories, return the criteria that step 7 flagged, one line each, in story order:

```markdown
## Criteria no agent can check
- 2 AC3: needs a device. No emulator or command covers it. Recommended: move.
- 3 AC1: needs a payment provider. No test fakes it. Recommended: keep with `npm run test:contract`.
```

Write `- None` when step 7 flagged nothing. This list goes to the coordinator, not into a story file.

The skill writes no other field and no other section. It opens no issue, creates no branch or worktree, and starts no worker.

## Provenance

- Source repository: https://github.com/mattpocock/skills
- Source path: `skills/engineering/to-tickets/SKILL.md`. The adoption note names the source skill `to-issues`. Upstream merged `to-issues` and `to-plan` into `to-tickets` and deleted `to-issues`. The criteria check and the over-splitting rule come from `docs/engineering/to-tickets.md` in the same repository.
- Commit: `b2fb44151ea2afdfc7a15b5928eff495285e2dc4` (default branch `main`)
- Licence: MIT. The licence text is in the plugin's `licenses/mattpocock-skills-LICENSE`.
- Date copied: 2026-12-08
- Changes: Kept the method: gather context, explore the code, prefactor first, tracer-bullet vertical slices, blocking edges, expand and contract for wide refactors, and a review of the split with the user. Replaced the output: story content for the coordinator instead of tracker issues or `.scratch/` files. Removed the `/setup-matt-pocock-skills` prerequisite, the fetch of issues and URLs, publishing to GitHub or another tracker, triage labels, sub-issues, the frontier dispatch note, and the shared integration branch. Added line classification, `architecture` and `ui` flags, 2 to 5 testable criteria, `files_expected` from CodeGraph or search, `depends_on`, `exclusive` and "Knowledge used". Added step 7, the check of each criterion against the commands the environment can run, from a proof run where a browser criterion with no command failed the gate.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
