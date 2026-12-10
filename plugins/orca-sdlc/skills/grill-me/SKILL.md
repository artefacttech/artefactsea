---
name: grill-me
description: Interviews the user about a request in rounds of numbered questions, each with a recommended answer, until scope, acceptance criteria and edge cases are clear. Then prints a request text ready for the sdlc-coordinator skill. Use before the sdlc-coordinator when a request is vague, large or missing criteria.
argument-hint: "<request>"
disable-model-invocation: true
---

# grill-me

Interview the user about this request until you both share one understanding of it:

$ARGUMENTS

Then print a request text that the user passes to `sdlc-coordinator`.

This skill runs in the Orca chat where the user typed it. It writes no file, creates no story and edits no code. When the request above is empty, ask the user for it in one sentence and wait.

## Before the first round

Read these when they exist:

- `CONTEXT.md`, for the domain terms.
- The `repo-conventions` skill, for the stack, the hot files and the ADR folder.
- `docs/agent-memory/`, when the project has that folder: at most 5 notes that match the request.
- The ADRs that touch the area of the request.
- The code the request names. Use the `mcp__codegraph__*` tools first when the project has them. Otherwise search with Grep and Glob.

## The design tree

Map the request as a design tree. Every decision branches into the decisions that hang off it. Start the tree from these roots:

- **Scope**: what is in, what is out, who uses it, which part of the product changes.
- **Behaviour**: what a person can observe when each part is done.
- **Acceptance criteria**: 2 to 5 observable, testable results for each behaviour.
- **Edge cases**: empty input, limits, invalid input, errors, permissions, existing data, concurrent use.
- **Bug only**: the steps to reproduce, the expected result and the actual result.
- **Constraints**: interfaces that must not change, new dependencies, migrations, hot files, and the ADRs and memory rules that apply.

## Rounds

Work the tree in rounds. The frontier is every decision whose prerequisites are settled. These are the questions you can ask now without guessing at answers you have not heard. Ask the whole frontier in one round. Number each question and give your recommended answer. Then wait for the user's answers.

Format a round like this:

```
**Q1. <question title>**: <question body, may be several paragraphs and may list options>

Recommended: <your recommended answer>

---

**Q2. <question title>**: <question body>

Recommended: <your recommended answer>
```

Word each question so that "yes" accepts your recommended answer.

Each round of answers reshapes the tree. Settled decisions push the frontier outward and unblock the questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a later round.

## Facts and decisions

Finding facts is your job, never the user's. When a question needs a fact from the repository, look it up yourself: read the file, search the code, check the ADR. Finish the lookups before you ask the round. Never ask the user for a fact you can find.

Decisions belong to the user. Put each decision to the user and wait. Never answer a decision yourself.

Some questions cannot be settled by talking, such as how a screen should look. Stop asking such a question. Offer the user two choices: describe the result in one line now, or move it out of scope for a later request.

When the rounds keep growing, the scope is too big. Propose splitting the request into several requests, and grill one at a time.

## End of the interview

The interview ends when the frontier is empty: every branch is visited and nothing is silently assumed. Print the request text below. Ask the user to confirm that it states the shared understanding. Apply corrections and print it again until the user confirms.

Do not act on the result. Do not start `sdlc-coordinator`. The user starts it.

## Request text

```
Request: <one sentence that states the request>

Goal: <why the user wants it, in CONTEXT.md terms>

In scope:
- <behaviour a person can observe>

Out of scope:
- <what this request does not change>

Acceptance criteria:
- <behaviour>: <observable result>

Edge cases:
- <case>: <expected result>

Bug:
- Steps: <steps to reproduce>
- Expected: <expected result>
- Actual: <actual result>

Constraints:
- <interface that must not change, dependency, migration or hot file>
- <ADR by repository path, or memory rule as [[note]], with one line>

Decisions:
- <question>: <the user's answer>
```

- Use the user's words where you can. Use the terms from `CONTEXT.md`.
- Write each criterion as an observable result, so `story-splitting` can copy it into a story.
- Leave out the Bug block when the request is not a bug. Leave out any heading with nothing under it.
- List under Decisions only the answers not already stated above.

## Provenance

- Source repository: https://github.com/mattpocock/skills
- Source path: `skills/productivity/grill-me/SKILL.md`. Its whole body tells the agent to load the `grilling` skill, so the method comes from `skills/productivity/grilling/SKILL.md`. The rules for questions that talking cannot settle and for scope that is too big come from `docs/productivity/grill-me.md`.
- Commit: `b2fb44151ea2afdfc7a15b5928eff495285e2dc4` (default branch `main`)
- Licence: MIT. The licence text is in the plugin's `licenses/mattpocock-skills-LICENSE`.
- Date copied: 2026-12-08
- Changes: Inlined the `grilling` method instead of loading a second skill: the design tree, rounds over the frontier, numbered questions with a recommended answer, "yes" accepts the recommendation, facts versus decisions, and the end when the frontier is empty and the user confirms. Removed the sub-agent dispatch for facts. The session looks facts up itself. Replaced the emoji question markers with plain text. Added the tree roots (scope, behaviour, criteria, edge cases, bug reproduction, constraints) and the request text for `sdlc-coordinator` as the output. The skill writes no file.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
