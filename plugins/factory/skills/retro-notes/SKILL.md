---
name: retro-notes
description: Turns a merged factory ticket into regression tests for each defect its QC gate caught, and into at most 5 rule lines in factory/memory/ notes, each tagged project or general. Adds a cost rule when one agent used more than half of the ticket's cost, and records the ticket's assumptions as decisions in factory/memory/decisions.md. Use in /factory:retro, after the ticket PR is merged.
user-invocable: false
---

# Retro notes

`/factory:retro` uses this skill after the user merges a ticket PR. The skill turns what the ticket taught into two outputs: regression tests for the defects the QC gate caught, and rule lines in `factory/memory/`. The retro command owns the branch `factory/retro-<id>`, the archive move and the PR. Only `/factory:retro` and `/factory:seed` write to `factory/memory/`.

## Inputs

1. The ticket: Gate results of every round, `loop_count`, Work log, Assumptions, Needs human, Usage table, Timestamps, Knowledge used, `files_expected`, `files_changed`, `exclusive`.
2. The round diffs `factory/logs/<id>-round<N>.diff`, when they exist on this machine.
3. `factory/memory/INDEX.md`, and every note whose topic matches a candidate lesson.
4. The `repo-conventions` skill: test location, test naming, test command, hot files.

## 1. Mark released promotions

Update earlier general lessons before you add new ones. Skip this section in a retro that `run.sh` started (`FACTORY_RETRO` is `1`): the guard blocks `gh` there. For each memory line that contains `promotion proposed on promote/<project>-<id>`:

1. Run `gh pr list --repo artefacttech/artefactsea --head promote/<project>-<id> --state all --json number,state`. This reads the marketplace repository on GitHub, not the project, so it does not go through `factory/run.sh pr`. When `gh` is missing or not signed in to GitHub, skip this section and leave the lines as they are.
2. When the PR is merged, search `${CLAUDE_PLUGIN_ROOT}/CHANGELOG.md` for `#<number>`. When a version heading X lists it, replace `promotion proposed on promote/<project>-<id>` with `promoted in factory X`.
3. When the PR is closed without a merge, replace the same text with `promotion declined`.
4. When the PR is open or absent, leave the line as it is.

These edits change no rule. They do not count toward the limit of 5.

## 2. Regression tests

A defect the gate caught is a `blocker` or `major` finding in one round that a later round no longer reports. Style and naming findings are no defects.

For each defect:

1. Look for a test that already guards it. The coder often adds one in the fix round. Search the Work log and the test files for the behaviour. When one exists, record its name and go to the next defect.
2. Otherwise write one test. Put it where `repo-conventions` says. Name it after the behaviour the finding demanded, not after the ticket.
3. The test asserts the corrected behaviour with the input from the finding. For a security finding, the test sends the hostile input and asserts the safe result.
4. When the round diff shows the faulty lines, prove the test catches the defect: put the faulty lines back, run the one test, see it fail, then restore the file with `git checkout -- <file>`.
5. Run the full test command from `factory/config.json`. All tests pass.

Skip a defect only when no automated test can observe it, for example a comment or a log wording. Record the reason.

## 3. Find lessons

Collect candidates from these places:

- each FAIL or REJECT: what the coder or planner missed, and the check that would have caught it earlier;
- each gate round after the first: why the first fix did not hold;
- the reason under "Needs human";
- each file in `files_changed` that is missing from `files_expected`: a splitting miss;
- a hot file edited by a ticket with `exclusive: false`;
- repeated fix attempts on one failure in the Work log;
- knowledge an agent lacked and had to discover.

Keep a candidate only when it changes how future tickets are split, planned, built or checked, and an agent can act on it during a ticket. Advice for the person, such as the order to merge PRs in, goes in the retro PR body, not in memory. Drop one-off slips. Drop facts that `repo-conventions`, an ADR or `CONTEXT.md` already states. Never write secrets, credentials or customer data.

## 4. Write each lesson as a rule line

- One imperative sentence with concrete nouns, at most 30 words before the source.
- The line ends with the ticket that taught it: `Learned in [[T-NNN]].`
- Example: `- Validate the date filter before the query runs. Learned in [[T-007]].`
- **Limit: at most 5 new rule lines per ticket**, the cost line included. When more lessons qualify, keep lessons from blocker findings first, then lessons from repeated failures, then the rest. List the dropped lessons in the output.

## 5. Tag each lesson

- `general`: the lesson holds in any project. It names no client, product, domain term or file path of this project. Write it that way in memory too.
- `project`: the lesson needs a project name, a path or a domain term to make sense.
- When in doubt, tag `project`.

A project line carries no tag. A general line carries its tag before the source:

```
- Run the migration test before the full suite. General lesson, promotion proposed on promote/<project>-<id>. Learned in [[T-007]].
```

`<project>` is the repository name: `basename -s .git "$(git remote get-url origin)"`. `<id>` is the ticket id. `lesson-promotion` uses the same branch name.

## 6. Place the line in a note

1. Search `INDEX.md` for the topic. When a note covers it, add the line there. Set `updated` to today (`date -u +%Y-%m-%d`). Add the ticket id to `sources`.
2. When the note already states the same rule, add the new link to that line: `Learned in [[T-002]] and [[T-009]].` This is no new rule line.
3. When the lesson contradicts a rule, replace the old line. Keep both links. Name the change in the output.
4. Create a note only when no note covers the topic. The file name is the topic in kebab-case. Check that no file under `factory/` has that name: `find factory -name '<name>.md'`.
5. When a note passes 40 rule lines, split it by sub-topic in the same change. Keep the original file name for the largest sub-topic, so existing links still resolve. Move each other sub-topic to a new note. End the original note with `See also: [[<new-note>]], [[<new-note>]].`
6. Reference ADRs and `CONTEXT.md` by repository path in plain text, for example `docs/adr/0003-currency.md`. Never link them with `[[ ]]`.

Note format:

```markdown
---
type: memory
topic: currency
updated: 2026-12-08
sources: [T-002, T-007]
---
# Currency

- Convert SGD and USD receipts to IDR at the rate on the receipt date. Learned in [[T-002]].
- Store the original currency next to the IDR amount. Learned in [[T-007]].
```

`INDEX.md` format: one line per note, sorted by name. Add or change the line in the same change as the note.

```
- [[currency]]: conversion rules for SGD and USD receipts
- [[testing-rules]]: fixtures, boundaries and test naming
```

## 7. Cost rule

1. Sum the `cost USD` column of the Usage table per agent. One agent can have several rows. The main session counts as an agent.
2. Divide each sum by the total of all rows.
3. When one agent's share is above 50%, write one rule line in the `cost` note. Name the agent, its share, the ticket line, the cause and the change for next time. The change must be one an agent makes during a ticket, such as a smaller plan step or fewer test runs. When the cause lies outside the ticket, such as a rebase after another merge, write no cost line and name the cause in the retro PR body. Find the cause in the Work log, the Timestamps and `loop_count`.
4. Example: `- On bug tickets, run the single failing test file between fix attempts: the coder used 68% of the cost and ran the full 6-minute suite 9 times. Learned in [[T-005]].`
5. When `cost.md` is missing, create it and add `- [[cost]]: agents that used most of a ticket's cost, and how to cut it` to `INDEX.md`.

Tag the cost line like any other lesson.

## 8. Decisions

The ticket's "Assumptions" section holds the choices its session made, and what a person said about them. Carry each into `factory/memory/decisions.md`, so the next ticket follows the answer instead of asking or assuming again. Skip this section when the ticket has no assumptions.

| State in the ticket | Decision line |
|---|---|
| `confirmed` | `- <question>: <the choice>. Confirmed in [[T-NNN]].` |
| `rejected` | `- <question>: <the person's answer>, not <the choice>. Decided by a person in [[T-NNN]].` |
| `unreviewed`, `open`, or a line not in the format | `- <question>: <the choice>. Unreviewed: follow it, and flag it again. Assumed in [[T-NNN]].` |

- Write the question so a later ticket recognizes it: name the screen, endpoint or module, not the ticket.
- When a line answers the same question, replace it and keep both links, unless the new state is unreviewed and the old line is confirmed or decided by a person. Then only add the new link.
- Decision lines are project facts. They carry no tag, are never promoted, and do not count toward the limit of 5.
- `decisions.md` is a normal note: frontmatter, `updated`, `sources` and the 40-line split as in section 6. When it is missing, create it and add `- [[decisions]]: answers to questions tickets met, confirmed, decided by a person or unreviewed` to `INDEX.md`.

## 9. Check

Run `factory/run.sh memcheck`. Fix every failure and run it again until it passes.

## Output

Return to the retro, in this order:

1. **Tests:** one line per defect: the finding, then the test name and file:line, or the skip reason.
2. **Lessons:** one line per rule line: the note, `new` or `updated`, the tag, and the line.
3. **Dropped:** one line per dropped lesson, with the reason.
4. **Promotions marked:** one line per memory line changed in step 1.
5. **Decisions:** one line per decision line from section 8, `new` or `updated`.

The retro passes every lesson tagged `general` to `lesson-promotion`.
