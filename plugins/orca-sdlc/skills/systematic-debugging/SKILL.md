---
name: systematic-debugging
description: Finds the root cause of a failing test, a red pre-commit run or a reported bug before any fix. Works in four phases (investigate, compare, test one hypothesis, fix with a test). Counts fix attempts and stops after 5 on the same failure. Use as the agent-<KEY> coder worker on the bug line and whenever a test, lint or build fails unexpectedly.
user-invocable: false
---

# Systematic Debugging

**Core principle:** find the root cause before any fix. A symptom fix is a failure.

Breaking the letter of this process breaks its spirit.

## The Iron Law

```
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST
```

Until Phase 1 is complete, propose no fix.

## When to use

Use it for any technical problem:

- the wrong behaviour a bug story reports,
- a test that fails unexpectedly,
- a fast test run that is red before a commit,
- a lint or build failure,
- a gate finding that reports a defect,
- a test that fails after a rebase,
- unexpected behaviour, slow code, integration problems.

Use it especially when:

- one quick fix seems obvious,
- you already tried a fix,
- the last fix did not work,
- you do not fully understand the problem.

Do not skip it when the problem looks simple. Simple bugs have root causes too. Do not skip it to finish faster. Guessing causes rework, and systematic work is faster than thrashing.

## Inputs

- The failing output: the test command output, the red pre-commit run or the gate finding (an Orca message with the subject `Fix <KEY> #<n>`).
- The story file at the absolute path in the spec: the Request on the bug line, the Acceptance criteria, Knowledge used. Knowledge used may name a known cause. Read memory only through that section.
- The branch history: `git log` and `git diff <base ref>...HEAD`. The base ref is the `base` field of the story (a remote ref such as `origin/<branch>`).
- The test command in the Commands section of the repository's `AGENTS.md`, and the form that runs one test in `repo-conventions` when the project has one.

## The four phases

Complete each phase before you start the next.

### Phase 1: root cause investigation

Before any fix:

1. **Read the error messages carefully.**
   - Do not skip errors or warnings. They often hold the exact answer.
   - Read stack traces completely.
   - Note line numbers, file paths and error codes.

2. **Reproduce it consistently.**
   - Trigger it with one command: the test command or the single-test form.
   - Write down the exact steps.
   - Check that it happens every time. When it does not, gather more data. Do not guess.

3. **Check recent changes.**
   - Read `git diff <base ref>...HEAD` and `git log` on the story branch.
   - Look for new dependencies and configuration changes.
   - Look for environment differences. Each Orca worktree has its own environment from Orca's setup script.
   - A refused connection on a service port (5432, 3306, 6379, 27017 or the worktree's own port) or a missing database is the machine, not the code. It is no fix attempt. Stop and report the missing service kind through `orca orchestration ask`. Orca's setup script owns the environment.

4. **Gather evidence in multi-component systems.**

   When the system has several components, such as route, service and database, add temporary diagnostic output at each boundary before you propose a fix:

   ```
   For EACH component boundary:
     - log the data that enters the component
     - log the data that leaves the component
     - check that environment and configuration values arrive
     - check the state at each layer

   Run once to see WHERE it breaks.
   THEN analyse the evidence to find the failing component.
   THEN investigate that component.
   ```

   Example for a request path:

   ```
   Layer 1, route handler: log the parsed request body.
   Layer 2, service: log its arguments and the config value it read.
   Layer 3, repository: log the query and the parameters it sends.
   Layer 4, database call: log the rows returned.
   ```

   The first layer whose output is wrong holds the break. Remove the diagnostic output before you commit.

5. **Trace the data flow.**

   When the error sits deep in the call stack, read [root-cause-tracing.md](root-cause-tracing.md). The short version:

   - Where does the bad value come from?
   - What called this code with the bad value?
   - Keep tracing up until you find the source.
   - Fix at the source, not at the symptom.

### Phase 2: pattern analysis

Find the pattern before you fix:

1. **Find working examples.** Locate similar code in the same repository that works.
2. **Compare against references.** When you implement a pattern, read the reference implementation completely. Read every line. Understand the pattern before you apply it.
3. **Identify differences.** List every difference between the working code and the broken code, however small. Do not assume a difference cannot matter.
4. **Understand dependencies.** Name the components, settings, configuration and environment the code needs, and the assumptions it makes.

### Phase 3: hypothesis and testing

Use the scientific method:

1. **Form one hypothesis.** State it: "X is the root cause because Y." Write it in the Work log. Be specific.
2. **Test it minimally.** Make the smallest change that tests the hypothesis. Change one variable at a time. Do not fix several things at once.
3. **Verify before you continue.** It worked: go to Phase 4. It did not: form a new hypothesis. Do not stack more fixes on top.
4. **When you do not know.** Write "I do not understand X" in the Work log. Do not pretend. Read more: the code, the tests, the dependency source in the repository, the documents named in Knowledge used. Still stuck: report through `worker_done` with outcome failed, or ask through `orca orchestration ask`.

### Phase 4: implementation

Fix the root cause, not the symptom:

1. **Create a failing test.**
   - Write the simplest reproduction, as an automated test in the project's suite.
   - Write it before the fix. Follow `test-first-coding`.
   - On the bug line, commit it alone as `test(red): ...` before the fix.
2. **Implement one fix.**
   - Address the root cause you found.
   - Make one change at a time.
   - Add no "while I am here" improvements and no bundled refactoring.
3. **Verify the fix.**
   - The new test passes.
   - The full test command passes.
   - The original symptom is gone.
   - Apply `verification-before-completion` before you claim success.
4. **When the fix does not work.**
   - Stop.
   - Count your fix attempts on this failure. Record the attempt in the Work log.
   - Fewer than 3 attempts: return to Phase 1 with the new information.
   - 3 failed attempts: question the architecture (step 5) before attempt 4.
   - 5 failed attempts: stop and report (see "Stop and report").
5. **After 3 failed attempts, question the architecture.**

   Signs of an architecture problem:

   - Each fix reveals new shared state, new coupling or a problem in another place.
   - A fix needs a large refactoring.
   - Each fix creates new symptoms elsewhere.

   Question the fundamentals:

   - Is this pattern sound?
   - Does the code follow it only through inertia?
   - Does the design need to change, rather than the symptoms?

   Write your answer in the Work log. When the design is the problem, stop and report now. A design change needs a person's decision. This is not a failed hypothesis. It is a wrong architecture. When the design is sound, return to Phase 1 for attempts 4 and 5.

## Fix attempts

- One attempt is one code change meant to fix a failure, followed by a test run.
- The same failure is the same test failing with the same root error.
- A diagnostic run that changes no production code is not an attempt.
- Record each attempt in the Work log: `- attempt 2/5 on <test>: <hypothesis>, <change>, <result>`.

## Stop and report

Stop changing code after 5 failed attempts on the same failure, or when the architecture is the problem. Commit no failing attempt. Leave the worktree as it is, so a person can inspect it. Report the step as blocked through `worker_done` with outcome failed, with:

- the step and the failing test,
- the last error output,
- each attempt: hypothesis, change, result,
- the decision a person must make.

The report ends with the Needs human line (`Question: ... Recommended: ... Other options: ...`). The coordinator sets `needs-human`, writes the reason and asks the user.

## Red flags: stop and follow the process

You catch yourself thinking:

- "Quick fix for now, investigate later."
- "Just try changing X and see if it works."
- "Make several changes, then run the tests."
- "Skip the test, I'll check it by hand."
- "It's probably X, let me fix that."
- "I don't fully understand, but this might work."
- "The pattern says X, but I'll adapt it differently."
- "Here are the main problems:" followed by fixes without investigation.
- You propose a solution before you trace the data flow.
- **"One more fix attempt" after 2 or more failed attempts.**
- **Each fix reveals a new problem in another place.**

All of these mean: stop and return to Phase 1. After 3 failed attempts, question the architecture (Phase 4, step 5).

## Signals that you are doing it wrong

- The same test fails after your fix. You assumed without verifying.
- A new failure appears in another place after each fix.
- The fast test run is red for the same failure twice before a commit.
- A gate finding comes back in the next round.
- You cannot name the evidence that would confirm your hypothesis. You needed more evidence gathering.

When you see one: stop and return to Phase 1.

## Common rationalizations

| Excuse | Reality |
|---|---|
| "The issue is simple, no process needed" | Simple issues have root causes too. The process is fast for simple bugs. |
| "No time for process" | Systematic debugging is faster than guess-and-check thrashing. |
| "Just try this first, then investigate" | The first fix sets the pattern. Do it right from the start. |
| "I'll write the test after the fix works" | Untested fixes do not stick. A test written first proves the fix. |
| "Several fixes at once save time" | You cannot isolate what worked, and you cause new bugs. |
| "The reference is too long, I'll adapt the pattern" | Partial understanding guarantees bugs. Read it completely. |
| "I see the problem, let me fix it" | Seeing a symptom is not understanding the root cause. |
| "One more fix attempt" after 2 or more failures | 3 failures point to an architecture problem. Question the pattern. |

## Quick reference

| Phase | Key activities | Done when |
|---|---|---|
| 1. Root cause | Read errors, reproduce, check changes, gather evidence | You know WHAT fails and WHY |
| 2. Pattern | Find working examples, compare | You know the differences |
| 3. Hypothesis | Form one theory, test it minimally | Confirmed, or a new hypothesis |
| 4. Implementation | Write the test, fix, verify | Bug resolved, all tests pass |

## When the process finds no root cause

Sometimes the investigation shows the problem is truly environmental, timing-dependent or external:

1. You have completed the process.
2. Write what you investigated in the Work log.
3. Implement the right handling: a retry, a timeout or a clear error message.
4. Add logging for a future investigation.

But 95% of "no root cause" cases are an incomplete investigation.

## Supporting techniques

These reference files sit in this skill's folder:

- [root-cause-tracing.md](root-cause-tracing.md): trace a bug backward through the call stack to its original trigger, and find the test that pollutes shared state.
- [defense-in-depth.md](defense-in-depth.md): after you find the root cause, add validation at each layer the data passes through.
- [condition-based-waiting.md](condition-based-waiting.md): replace arbitrary sleeps in tests with polling for the real condition.

## Provenance

- Source repository: https://github.com/obra/superpowers
- Source paths: `skills/systematic-debugging/SKILL.md`, `root-cause-tracing.md`, `defense-in-depth.md`, `condition-based-waiting.md`, `condition-based-waiting-example.ts`, `find-polluter.sh` (all under `skills/systematic-debugging/`)
- Commit: `22f0b463e7a5e579904dd6211a520321035526f7` (default branch `main`)
- Licence: MIT, copyright 2025 Jesse Vincent. Full text in the plugin's `licenses/obra-superpowers-LICENSE`.
- Date copied: 2026-12-08
- Changes: Input is the failing output plus the Orca story file, the branch diff and the commands in `AGENTS.md`. Output is a fix with a test, and hypotheses and attempts in the Work log. Kept the four phases, the Iron Law, red flags, rationalizations and the three supporting techniques. Replaced the macOS keychain and codesign diagnostic commands with a generic layer-logging example. Kept the "question the architecture after 3 failed fixes" rule and added a limit: stop after 5 attempts on the same failure and report through `worker_done` so the coordinator sets `needs-human`. "Discuss with your human partner" became "stop and report". The human partner's redirection phrases became worker signals (repeat failures, repeat red pre-commit runs, returning gate findings). Did not copy `find-polluter.sh`; its bisection is described in `root-cause-tracing.md` with the project's own test command. Did not copy `condition-based-waiting-example.ts`, which is specific to another project; the generic `waitFor` stays. Removed Graphviz diagrams, emoji and anecdotes. Rewritten in short declarative sentences.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
