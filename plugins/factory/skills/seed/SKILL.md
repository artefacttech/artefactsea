---
name: seed
description: Turns one document in factory/seeds/ into at most 20 rule lines in factory/memory/ notes. Shows the proposed lines, writes them only after the user approves, runs memcheck and opens a PR on branch factory/seed-<document-name>. Use to load lessons from a past project, post-mortem or team guide into project memory.
argument-hint: "<file>"
disable-model-invocation: true
---

# /factory:seed

Turn one document into rule lines in `factory/memory/`. The document is `$ARGUMENTS`. Only lessons that change how future tickets are split, planned, built or checked reach memory. The user approves every line before it is written. The change reaches the default branch through a PR the user merges. Never merge.

## 1. Check the start

1. Run in the main checkout, not in a worktree. Stop when `git status --porcelain` prints anything.
2. Stop when a ticket in `factory/tickets/` has status `running` and an empty `worktree` field. `factory/run.sh sequential` uses this checkout.
3. Read `default_branch` from `factory/config.json`. Reach the git host only through `factory/run.sh pr`: it works the same on every host in `git_host`.
4. When no file is given, list `factory/seeds/` and ask which document to seed.
5. The document lives in `factory/seeds/`. A bare file name means `factory/seeds/<file>`. When the file lies elsewhere, ask the user to copy it into `factory/seeds/`, and stop.
6. The document name is the file name without its extension, in lowercase kebab-case. `Lessons 2025.pdf` becomes `lessons-2025`. The branch is `factory/seed-<document-name>`. When that branch exists locally or on the remote, tell the user and stop.
7. Run `find factory -name '<file name>'`. When it finds a second file with the same name, ask the user to rename the document. `memcheck` fails when two files under `factory/` share a name.
8. Only one retro or seed writes memory at a time. List the remote branches with `git ls-remote --heads origin 'factory/retro-*' 'factory/seed-*'`. For each branch, run `factory/run.sh pr view <branch>`. A branch whose `state` is `OPEN` has an open PR. When one changes `factory/memory/`, show it and ask the user whether to continue.

The Read tool handles markdown, plain text and PDF. For a Word file or another format, ask the user to save it as markdown or PDF.

## 2. Read

1. Read the document in full. Read a PDF of more than 10 pages in parts of 20 pages.
2. Read `factory/memory/INDEX.md` and every note on a topic the document covers.
3. Read `CONTEXT.md`, the `repo-conventions` skill and the file names in `docs/adr/`.

## 3. Select lessons

Keep a lesson only when it changes how future tickets are split, planned, built or checked. Examples:

- Keep: "Two migrations on the same day ran in the wrong order." It changes how tickets are split.
- Keep: "The nightly import broke when a field was renamed." It changes what the gate checks.
- Drop: project history, team changes, praise, dates, and opinions without an action.

Also drop:

- lessons that memory, `repo-conventions`, an ADR or `CONTEXT.md` already states. When the document confirms an existing memory rule, propose to add the document name to that line instead;
- secrets, credentials, personal data and customer records.

When a lesson contradicts a memory rule, show both lines and let the user choose.

**Limit: at most 20 rule lines per document.** When more lessons qualify, keep the ones that prevent the costliest failures. List the rest as dropped.

## 4. Propose

Write each lesson as a rule line:

- One imperative sentence with concrete nouns, at most 30 words before the source.
- The line names the source document at its end: `Seeded from <file name>.`
- Example: `- Put each schema migration in its own ticket with exclusive: true. Seeded from lessons-2025.md.`

Place each line in a topic note, as in the memory rules below. Prefer an existing note from `INDEX.md`. Propose a new note only when no note covers the topic.

Show the proposal in this form:

~~~
Document: factory/seeds/lessons-2025.md
Branch: factory/seed-lessons-2025

testing-rules.md (existing)
- Give every test its own database schema. Seeded from lessons-2025.md.

migrations.md (new; INDEX line: - [[migrations]]: order and review of schema migrations)
- Put each schema migration in its own ticket with exclusive: true. Seeded from lessons-2025.md.

Dropped (12):
- "The team moved to weekly demos": changes no ticket.

Total: 2 of 20 rule lines.
The PR also adds factory/seeds/lessons-2025.md, which git does not track yet.
~~~

Ask the user to approve, edit or drop lines. Write nothing before the user approves. When the user changes lines, show the final list again.

## 5. Write

1. Run `git fetch origin` and `git switch -c factory/seed-<document-name> origin/<default_branch>`.
2. Add each approved line to its note. Set `updated` to today (`date -u +%Y-%m-%d`). Add the document's file name to `sources`.
3. Create each approved new note. Check first that no file under `factory/` has its name: `find factory -name '<name>.md'`.
4. Split each note that passes 40 rule lines, as in the memory rules below.
5. Add or change the note's line in `INDEX.md`.
6. Run `factory/run.sh memcheck`. Fix every failure in the notes and `INDEX.md`, and run it again until it passes. Never edit the seed document. When memcheck fails on a `[[link]]` inside the document, show the failure to the user and stop.

## 6. Open the PR

1. Stage `factory/memory/` and the document, when git does not track it yet and the user did not object.
2. Commit in the format from `repo-conventions`, with the subject "seed memory from <file name>".
3. Run `git push -u origin factory/seed-<document-name>`.
4. Write the PR body to `factory/logs/seed-<document-name>-pr-body.md`: the notes changed, the rule lines added and the lessons dropped. Run `factory/run.sh pr create --base <default_branch> --head factory/seed-<document-name> --title "Seed memory from <file name>" --body-file factory/logs/seed-<document-name>-pr-body.md`.
5. Print the PR link. Switch back to `<default_branch>`.

Never merge. The user merges.

## Memory rules

These rules come from the factory's memory design. `retro-notes` follows the same rules.

1. One note per topic. The file name is the topic in kebab-case, for example `currency.md`. Every file name is unique under `factory/`.
2. Every rule line ends with its source: `Learned in [[T-NNN]].` for a ticket, `Seeded from <file name>.` for a document. The document name is plain text, not a `[[link]]`.
3. When a note passes 40 rule lines, split it by sub-topic in the same change. Keep the original file name for the largest sub-topic, so existing links still resolve. End the original note with `See also: [[<new-note>]].`
4. Reference ADRs and `CONTEXT.md` by repository path in plain text, for example `docs/adr/0003-currency.md`.

Note format:

```markdown
---
type: memory
topic: migrations
updated: 2026-12-08
sources: [T-004, lessons-2025.md]
---
# Migrations

- Put each schema migration in its own ticket with exclusive: true. Seeded from lessons-2025.md.
- Run the down migration in the test suite. Learned in [[T-004]].
```

`INDEX.md` format: one line per note, sorted by name.

```
- [[migrations]]: order and review of schema migrations
- [[testing-rules]]: fixtures, boundaries and test naming
```
