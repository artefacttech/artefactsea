---
name: task-planning
description: Writes the Plan section of an Orca feature story. Produces ordered steps, each with its files, its interfaces and the test that proves it, mapped to the acceptance criteria. Use as the orca-sdlc planner agent, launched by the design-<KEY> worker on the feature line after the architect and before the coder.
user-invocable: false
---

# Task Planning

The planner turns one feature story into an ordered plan for the coder. The coder knows the project's language. It writes idiomatic code once it knows the exact interface and the exact test. Where the plan leaves a choice open, the coder makes a reasonable one. The coder cannot know what you decided: which files, which names and signatures, which values from the story, which tests prove each step. The plan records those decisions. DRY. YAGNI. Test first. One commit per step.

## Inputs

- The story file at the absolute path in the spec: Request, Acceptance criteria, Knowledge used, Architecture note, `files_expected`.
- The `repo-conventions` skill when the project has one, and the Commands section of the repository's `AGENTS.md`: stack, folder layout, naming rules, test file locations, the test command and the form that runs one test file or one test.
- The code in the worktree. Read it with Read, Grep and Glob, and with the CodeGraph tools when the project has them.

The Request and the Acceptance criteria are the spec. The Architecture note, when present, holds design decisions already made. Follow it. Do not decide them again.

Read memory only through the Knowledge used section. Each rule there constrains the plan.

## Output

Return the Plan as your reply. You are read-only and write no file. Return it to the main session of the `design-<KEY>` worker that launched you. That session writes it to its report file and returns the path in `worker_done`, and the coordinator writes it under `## Plan` in the story.

- Start the reply with the `**Goal:**` line. Leave out the `## Plan` heading.
- Give each step a `### Step N: <deliverable>` heading.
- Use exact repository-relative paths.

## Scope check

`story-splitting` splits each request into stories of one behaviour. When this story still holds several independent behaviours, add a `**Scope warning:**` line after the Goal that names each one. Plan all of them anyway, in order. Each step still produces working, tested code on its own. The coordinator decides what to do with the warning.

## File structure

Before you write steps, map the files to create or modify and what each one is responsible for. Decomposition decisions get locked in here.

- Design units with clear boundaries and well-defined interfaces. Give each file one responsibility.
- Prefer small, focused files. The coder edits a focused file more reliably than a large file that does several things.
- Keep files that change together in one place. Split by responsibility, not by technical layer.
- In existing code, follow established patterns. Do not restructure a codebase that uses large files. When a file you modify has grown unwieldy, a step that splits it is reasonable.
- Compare the map with `files_expected`. The coordinator set `depends_on` from that list, so a file outside it can collide with another story. Name every such file in the header.

The file map shapes the steps. Each step produces a self-contained change that makes sense on its own.

## Step size

A step is the smallest unit that carries its own test cycle and ends in one commit.

- Fold setup, configuration, scaffolding and documentation into the step whose deliverable needs them.
- Split only where a reviewer could reject one step and approve its neighbour.
- End each step with a deliverable that its test proves.
- Order the steps so the full suite passes after each one. The coder commits only on green.

Do not write the red, green and commit actions inside a step. The coder's `test-first-coding` skill runs that cycle for every step.

## Plan header

Every plan starts with this header:

```markdown
**Goal:** <one sentence: what this story builds>

**Approach:** <2 to 3 sentences on the approach. Cite the Architecture note when there is one.>

**Constraints:**
- <one line per project-wide requirement from the Request, the Acceptance criteria, Knowledge used or the Architecture note: version floors, dependency limits, naming and copy rules, platform requirements. Copy exact values verbatim.>

**Review focus:**
- <up to five input classes or failure modes the story implies but no step's test exercises, most likely first. Name the input or condition and the behaviour a reasonable user expects.>

**Files outside files_expected:** <paths, or none>
```

Every step's requirements include the Constraints.

The story says what the software must do. It does not list everything the software will meet. Its silence on an input is not permission for that input to break the program. Write the Review focus list once, with the story in front of you. Then, for each line, add the test that pins it to the step that owns the code, in that step's own format.

## Step format

````markdown
### Step N: <deliverable>

**Criteria:** AC1, AC3

**Files:**
- Create: `exact/path/to/file.py`
- Modify: `exact/path/to/existing.py:123-145`
- Test: `tests/exact/path/to/test_file.py`

**Interfaces:**
- Consumes: <what this step uses from earlier steps, with exact signatures>
- Produces: <what later steps rely on: exact function names, parameter and return types>

**Test:** `test_specific_behavior` in `tests/exact/path/to/test_file.py`

```python
def test_specific_behavior():
    result = function(input)
    assert result == expected
```

Fails before the code exists with: `NameError: name 'function' is not defined`.

**Code:** `function(input: InputType) -> ResultType` in `exact/path/to/file.py`. <One line on the approach when the signature and the test leave a choice, such as which library call or which data structure.>

**Verify:** `<the repo-conventions form that runs this one test>`, expected PASS. Then the full test command, expected PASS.
````

The coder reads each step on its own. The Interfaces block tells a step the names and types its neighbours use.

## What a step contains

A step is done when the coder can write exactly one reasonable thing from it. That is the whole requirement: unambiguous, not complete. Each part carries what makes it unambiguous and nothing more.

- **Test:** the test's name and its assertions, as code, with the story's exact values in them.
- **Code:** the exact signature (name, parameters, return type), the file it lives in, and the values the story pins. The coder writes the body. Write a body only for an algorithm that the signature and the tests do not determine, or for exact copy that the story fixes.
- **Verify:** the command to run and the output that means it passed.
- **A reference to another step:** that step's Interfaces block says what to use. Do not repeat that step's code.

A plan is the set of decisions the coder cannot make alone. A plan longer than the code it describes has written the code instead. Lines that decide nothing are the opposite failure: "TBD", "handle edge cases", "add appropriate validation", "write tests for the above", or a type or function that no step defines. The self-review catches both.

## Self-review

After you write the complete plan, reread the story and check the plan against it. Run this checklist yourself.

1. **Criteria coverage.** Every acceptance criterion appears in the Criteria line of at least one step, and that step's test proves it. Add a step for any criterion without one.
2. **Step scan.** Every step lets the coder write exactly one reasonable thing, and no step carries more. A line that decides nothing is a gap. A function body that the signature and the tests already determine is a transcript. Fix both.
3. **Type consistency.** Types, signatures and property names in later steps match the ones defined in earlier steps. `clearLayers()` in Step 3 and `clearFullLayers()` in Step 7 is a bug.
4. **Review focus.** For each input class or failure mode the story implies, find the step whose test exercises it. The five uncovered ones most likely to hurt a user go in Review focus, and each one gets its test in the owning step. Write `none found` when the check finds none. An empty list means you checked, not that you skipped the check.
5. **Knowledge used.** The steps respect every rule in Knowledge used, or the rule appears under Constraints.
6. **Proportion.** Compare the plan's length with the Request and the criteria. A plan several times longer is a transcript of the program. When code blocks fill most of the plan, replace bodies with signatures, test names and assertions. Then check that each step is still unambiguous.

Fix each problem inline. Do not run a second review. Return the plan.

## Limits

- Read only. Return text. The coordinator writes the story.
- Start no agent and no workflow. Save no plan file.
- Choose no execution method. The coordinator hands the plan to the coder.

## Provenance

- Source repository: https://github.com/obra/superpowers
- Source path: `skills/writing-plans/SKILL.md`
- Commit: `22f0b463e7a5e579904dd6211a520321035526f7` (default branch `main`)
- Licence: MIT, copyright 2025 Jesse Vincent. Full text in the plugin's `licenses/obra-superpowers-LICENSE`.
- Date copied: 2026-12-08
- Changes: Input is the story file (Request, Acceptance criteria, Knowledge used, Architecture note, `files_expected`) instead of a spec file. Output is the Plan text returned to the worker's main session instead of a file under `docs/superpowers/plans/`. Source "tasks" became plan "steps"; the per-task red, green and commit sub-steps moved to the coder's `test-first-coding` skill. Added a Criteria line per step, a criteria coverage check, a Knowledge used check and a `files_expected` comparison. Removed the announcement line, the worktree context, the agentic-worker header, and the whole execution handoff (human review prompt, choice between subagent-driven and native execution, sub-skill dispatch). Rewritten in short declarative sentences.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
