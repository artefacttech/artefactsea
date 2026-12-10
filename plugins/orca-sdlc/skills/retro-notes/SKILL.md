---
name: retro-notes
description: Turns a merged Orca story into regression tests for each defect its gate caught, and into at most 5 rule lines in docs/agent-memory/ notes that the next story reads. Records the story's assumptions as decisions. Use as the coordinator's retro step after every merged story PR.
user-invocable: false
---

# Retro notes

The coordinator uses this skill after every merge of a story PR. The skill turns what the story taught into two outputs: regression tests for the defects the gate caught, and rule lines for the project's memory. A `retro-<KEY>` Orca worker, started from the story's `base` after the merge, runs this skill. Its PR targets that base (`gh pr create --base <base without origin/>`), never a branch name of your own choice. It writes the regression tests and the notes on branch `agent/<KEY>-retro`, commits, pushes and opens one small PR. The coordinator receives the lessons in worker_done and owns the Jira comment.

A story whose gate caught no defect gets no test and at most one new rule line. Write nothing when the story taught no lesson: open no branch and no PR, and return `Lessons: none`.

Lessons go to `docs/agent-memory/<topic>.md`. `init` creates that folder with `INDEX.md` in every project.

- A repository that tracks the folder: write the notes in your worktree and commit them with the tests.
- A repository where git ignores the folder (`git check-ignore -q docs/agent-memory` exits 0): write the notes at the absolute memory path from your spec, in the main checkout, and commit none of them.
- A repository without the folder was set up before project memory: skip every memory step and list the lessons in the reply, so the coordinator can put them into its Jira comment.

## Inputs

1. The story: Gate results of every round, `loop_count`, Work log, Assumptions, Needs human, Knowledge used, `files_expected`, `files_changed`, `exclusive`.
2. The round diffs `.agent-out/<KEY>/round<N>.diff`, when they exist on this machine.
3. When `docs/agent-memory/` exists: `docs/agent-memory/INDEX.md`, and every note whose topic matches a candidate lesson.
4. The `repo-conventions` skill when the project has one: test location, test naming, test command, hot files. The Commands section of `AGENTS.md` gives the test command.

## 1. Regression tests

A defect the gate caught is a `blocker` or `major` finding in one round that a later round no longer reports. Style and naming findings are no defects. Write one regression test per defect.

For each defect:

1. Look for a test that already guards it. The coder often adds one in the fix round. Search the Work log and the test files for the behaviour. When one exists, record its name and go to the next defect.
2. Otherwise write one test. Put it where `repo-conventions` says. Name it after the behaviour the finding demanded, not after the story.
3. The test asserts the corrected behaviour with the input from the finding. For a security finding, the test sends the hostile input and asserts the safe result.
4. When the round diff shows the faulty lines, prove the test catches the defect: put the faulty lines back, run the one test, see it fail, then restore the file to its committed state.
5. Run the full test command from the Commands section of `AGENTS.md`. All tests pass.

Skip a defect only when no automated test can observe it, for example a comment or a log wording. Record the reason.

## 2. Find lessons

Collect candidates from these places:

- each FAIL or REJECT: what the coder or planner missed, and the check that would have caught it earlier;
- each gate round after the first: why the first fix did not hold;
- the reason under "Needs human";
- each file in `files_changed` that is missing from `files_expected`: a splitting miss;
- a hot file edited by a story with `exclusive: false`;
- repeated fix attempts on one failure in the Work log;
- knowledge an agent lacked and had to discover.

Keep a candidate only when it changes how future stories are split, planned, built or checked, and an agent can act on it during a story. Advice for the person, such as the order to merge PRs in, goes in the reply, not in memory. Drop one-off slips. Drop facts that `repo-conventions`, an ADR or `CONTEXT.md` already states. Never write secrets, credentials or customer data.

## 3. Write each lesson as a rule line

- One imperative sentence with concrete nouns, at most 30 words before the source.
- The line ends with the story that taught it: `Learned in PROJ-123.`
- Example: `- Validate the date filter before the query runs. Learned in PROJ-107.`
- **Limit: at most 5 new rule lines per story, and at most 1 when the gate caught no defect.** When more lessons qualify, keep lessons from blocker findings first, then lessons from repeated failures, then the rest. List the dropped lessons in the output.

## 4. Place the line in a note

Skip this section when `docs/agent-memory/` does not exist.

1. One note per topic. Read `INDEX.md`, then search the folder for the topic. When a note covers it, add the line there: add to an existing note before you create one. Set `updated` to today (`date -u +%Y-%m-%d`). Add the story key to `sources`.
2. When the note already states the same rule, add the new story to that line: `Learned in PROJ-102 and PROJ-109.` This is no new rule line.
3. When the lesson contradicts a rule, replace the old line. Keep both story keys. Name the change in the output.
4. Create a note only when no note covers the topic. The file name is the topic in kebab-case: `docs/agent-memory/<topic>.md`. Check that no file in the folder has that name.
5. When a note passes 40 rule lines, split it by sub-topic in the same change. Keep the original file name for the largest sub-topic, so existing links still resolve. Move each other sub-topic to a new note. End the original note with `See also: [[<new-note>]], [[<new-note>]].`
6. Reference ADRs and `CONTEXT.md` by repository path in plain text, for example `docs/adr/0003-currency.md`. Never link them with `[[ ]]`.

Note format:

```markdown
---
type: memory
topic: currency
updated: 2026-12-08
sources: [PROJ-102, PROJ-107]
---
# Currency

- Convert SGD and USD receipts to IDR at the rate on the receipt date. Learned in PROJ-102.
- Store the original currency next to the IDR amount. Learned in PROJ-107.
```

`INDEX.md` holds one line per note, sorted by name. Update it in the same change as the note. Create it when it is missing.

```
- [[currency]]: conversion rules for SGD and USD receipts
- [[testing-rules]]: fixtures, boundaries and test naming
```

## 5. Decisions

The story's "Assumptions" section holds the choices the coordinator made, and what a person said about them. Carry each into `docs/agent-memory/decisions.md`, so the next story follows the answer instead of asking or assuming again. Skip this section when the story has no assumptions or when `docs/agent-memory/` does not exist. In that case list the decisions in the reply.

| State in the story | Decision line |
|---|---|
| `rejected` | `- <question>: <the person's answer>, not <the choice>. Decided by a person in PROJ-123.` |
| `open`, or a line not in the format | `- <question>: <the choice>. Unreviewed: follow it, and flag it again. Assumed in PROJ-123.` |

- Write the question so a later story recognizes it: name the screen, endpoint or module, not the story.
- When a line answers the same question, replace it and keep both story keys, unless the new state is `open` and the old line was decided by a person. Then only add the new key.
- Decision lines are project facts. They do not count toward the limit of 5.
- `decisions.md` is a normal note: frontmatter, `updated`, `sources` and the 40-line split as in section 4. When it is missing, create it, and add `- [[decisions]]: answers to questions stories met, decided by a person or unreviewed` to `INDEX.md`.

## 6. Check

When `docs/agent-memory/` exists: every note has frontmatter with `type`, `topic`, `updated` and `sources`, every rule line ends with its story, every `[[link]]` resolves to a file in the folder, and `INDEX.md` lists every note and names no missing note. Before you open the PR, run `node "${CLAUDE_PLUGIN_ROOT}/templates/story-check.mjs" --action memcheck --memory-dir <the memory folder>`: exit 1 prints each failure. Fix every failure and check again.

## Output

Return to the coordinator, in this order:

1. **Tests:** one line per defect: the finding, then the test name and file:line, or the skip reason.
2. **Lessons:** one line per rule line: the note (`new` or `updated`) and the line. Without `docs/agent-memory/`, the note is `none: no memory folder`, and the coordinator puts the lines into its Jira comment.
3. **Dropped:** one line per dropped lesson, with the reason.
4. **Decisions:** one line per decision line from section 5, `new` or `updated`.
