---
name: test-first-coding
description: Implements an Orca story test first. Writes one failing test, watches it fail, writes the smallest code that passes it, runs the full test command, refactors and commits. Covers the bug line's test(red) commit, the green-before-commit rule, the coder loop and the Work log. Use as the agent-<KEY> coder worker for every code change on every line.
user-invocable: false
---

# Test First Coding

Write the test first. Watch it fail. Write the smallest code that passes it.

**Core principle:** a test you did not watch fail may not test the right thing.

Breaking the letter of these rules breaks their spirit.

## When to use

Use it for every code change on every line: new behaviour, bug fixes, refactoring, behaviour changes and fixes for gate findings.

Exceptions:

- a Plan step marked `no test`, with a reason,
- generated files,
- configuration with no behaviour to test.

Write each exception and its reason in the Work log. The reviewer reads it. "Skip the test just this once" is not an exception. It is a rationalization.

## The Iron Law

```
NO PRODUCTION CODE WITHOUT A FAILING TEST FIRST
```

Code written before its test gets deleted. Start over from the test.

- Do not keep it as a reference.
- Do not adapt it while you write the test.
- Do not look at it.
- Delete means delete.

Implement fresh from the tests.

## Inputs

- The story file at the absolute path in the spec. You are the `agent-<KEY>` worker: the only worker that commits and pushes.
  - Feature line: the Plan. Work its steps in order. Each step names its files, its test and its verify command.
  - Small line: the Acceptance criteria. Each criterion gets a test first.
  - Bug line: the Request describes the wrong behaviour. The first test reproduces it.
  - Knowledge used: rules from memory and ADRs. Follow them. Read memory only through this section.
- The Commands section of the repository's `AGENTS.md`: the full test command, the fast test command, lint and build. The `repo-conventions` skill, when the project has one, lists the same commands, the form that runs one test, test file locations, naming rules and the commit message format.
- Gate findings. They arrive as an Orca message with the subject `Fix <KEY> #<n>` and are in the story's Gate results. A finding that reports a defect gets a failing test first.

## The cycle

1. RED: write one failing test.
2. Verify RED: run it and watch it fail for the right reason.
3. GREEN: write the smallest code that passes it.
4. Verify GREEN: run the full test command. Every test passes.
5. REFACTOR: clean up while the suite stays green.
6. Commit. Update the Work log and `files_changed`.
7. Start the next test.

### 1. RED: write a failing test

Write one minimal test that shows what should happen.

Good:

```typescript
test('retries failed operations 3 times', async () => {
  let attempts = 0;
  const operation = () => {
    attempts++;
    if (attempts < 3) throw new Error('fail');
    return 'success';
  };

  const result = await retryOperation(operation);

  expect(result).toBe('success');
  expect(attempts).toBe(3);
});
```

The name is clear, the test checks real behaviour, and it checks one thing.

Bad:

```typescript
test('retry works', async () => {
  const mock = jest.fn()
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce('success');
  await retryOperation(mock);
  expect(mock).toHaveBeenCalledTimes(3);
});
```

The name is vague, and the test checks the mock, not the code.

Requirements:

- One behaviour.
- A clear name.
- Real code. Use a mock only when the real dependency is slow or external.

Read [writing-good-tests.md](writing-good-tests.md) before you write or change any test. It covers four rules:

- Name the production change that would make the test fail, before you write it.
- Assert on real behaviour, never on mock behaviour.
- Keep test-only code in test utilities, out of production classes.
- Learn a dependency's side effects before you mock it.

### 2. Verify RED: watch it fail

Mandatory. Never skip it.

Run the single test with the form that `repo-conventions` gives.

Confirm:

- The test fails. It does not error.
- The failure message is the one you expect.
- It fails because the behaviour is missing, not because of a typo.

The test passes? It tests existing behaviour. Fix the test.

The test errors? Fix the error. Run it again until it fails correctly.

### 3. GREEN: write the smallest code

Write the simplest code that passes the test.

Good:

```typescript
async function retryOperation<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 3; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === 2) throw e;
    }
  }
  throw new Error('unreachable');
}
```

Just enough to pass.

Bad:

```typescript
async function retryOperation<T>(
  fn: () => Promise<T>,
  options?: {
    maxRetries?: number;
    backoff?: 'linear' | 'exponential';
    onRetry?: (attempt: number) => void;
  }
): Promise<T> {
  // YAGNI
}
```

Over-engineered.

Add no features, refactor no other code, and improve nothing beyond the test.

### 4. Verify GREEN: watch it pass

Mandatory.

Run the project's full test command, not only the new test. A green run of one test file is not a green suite. The Plan and the story bound what you build. They do not bound what you verify.

Confirm:

- The new test passes.
- Every other test passes.
- The output is clean: no errors, no warnings.

The new test fails? Fix the code, not the test.

Another test fails? Fix it now. Use the `systematic-debugging` skill when the cause is not obvious.

Name every failure in the Work log, including a failure you did not cause. A red test you saw and did not record makes the report false by omission.

### 5. REFACTOR: clean up

Only after green:

- Remove duplication.
- Improve names.
- Extract helpers.

Run the full test command after each change. Keep the suite green. Add no behaviour.

### 6. Commit

No hook runs the tests for you. Run the fast test command from `AGENTS.md` before each commit and commit only on green. The one exception is a `test(red):` commit, which holds a failing test on purpose.

- Pass the message with `-m`.
- Leave out the Co-Authored-By trailer and any tool attribution line. In an Orca worktree the plugin's hook denies a commit that carries one.
- Follow the commit message format in `repo-conventions`.
- Commit one cycle at a time: the test and the code that passes it.
- A red suite means no commit. Fix the failure. Never skip the run.

After each commit:

- Run `git log -1 --oneline` to confirm the commit exists.
- Append one line to the Work log: `- <short hash> <subject>: <test command> <N> passed, <M> failed`.
- Set `files_changed` to the output of `git diff --name-only <base ref>...HEAD`, in flow style. The base ref is the `base` field of the story (for example `origin/main`). The coordinator compares `files_changed` across running stories to find overlap, so keep it current.

## Bug line

1. Write a test that reproduces the wrong behaviour from the Request. Use `systematic-debugging`, Phase 1, to find where the behaviour goes wrong.
2. Run it. Watch it fail, with the wrong behaviour in the failure message.
3. Commit the test alone: `git commit -m "test(red): <the wrong behaviour>"`. It is the first commit on the branch.
4. Append to the Work log: `- <short hash> test(red): <subject>: FAIL as expected, "<failure message>"`.
5. Find the root cause with `systematic-debugging`. Fix it with the smallest change.
6. Run the full test command. Every test passes. Commit the fix with a normal message.

Example. Bug: an empty email is accepted.

RED:

```typescript
test('rejects empty email', async () => {
  const result = await submitForm({ email: '' });
  expect(result.error).toBe('Email required');
});
```

Verify RED:

```bash
$ npm test
FAIL: expected 'Email required', got undefined
```

GREEN:

```typescript
function submitForm(data: FormData) {
  if (!data.email?.trim()) {
    return { error: 'Email required' };
  }
  // ...
}
```

Verify GREEN:

```bash
$ npm test
PASS
```

REFACTOR: extract validation for several fields if the code needs it.

On the feature and small lines, a `test(red):` commit is allowed but not required. Commit the test together with its code after green.

A bug you find during any work gets a failing test that reproduces it before the fix. Never fix a bug without a test.

## Untested criteria

When a criterion needs a service nobody could provide, report the missing service through `orca orchestration ask`. Orca's setup script owns the environment. When no one can provide the service, write one Work log line for the criterion: `- coder <time>: untested AC<n>: no <kind>. <why>`. qa and po report that criterion as untested.

## Coder loop

Run the test command after each change and fix each failure. Stop when every test is green.

Count fix attempts per failure, as `systematic-debugging` defines them. After 5 attempts on the same failure, stop and report the step as blocked through `worker_done` with outcome failed. The report names the failing test, the last error, each attempt and its result, and the decision a person must make, as a Needs human line (`Question: ... Recommended: ... Other options: ...`). The coordinator sets `needs-human` and asks the user.

## Good tests

| Quality | Good | Bad |
|---|---|---|
| Minimal | One thing. "and" in the name? Split it. | `test('validates email and domain and whitespace')` |
| Clear | The name describes the behaviour. | `test('test1')` |
| Shows intent | Demonstrates the desired API. | Obscures what the code should do. |

## Common rationalizations

| Excuse | Reality |
|---|---|
| "Too simple to test" | Simple code breaks. The test takes 30 seconds. |
| "I'll test after" | A test written after passes at once, which proves nothing. It may test the wrong thing, test the implementation instead of the behaviour, or miss the edge case you forgot. You never watched it fail, so you never proved it can catch the bug. |
| "Tests after reach the same goal" | Tests after answer "what does this do?". Tests first answer "what should this do?". Tests after follow the code you already wrote. They check the cases you remembered, not the ones you would have found. |
| "Already tested by hand" | A manual check leaves no record of what it covered and cannot rerun when the code changes. An automated test runs the same way every time. |
| "Deleting this work is wasteful" | That time is spent either way. Keeping code you cannot trust is the waste. |
| "Keep it as a reference, write the tests first" | You will adapt it. That is testing after. Delete means delete. |
| "I need to explore first" | Fine. Throw the exploration away, then start with a test. |
| "Hard to test, so the design is unclear" | Listen to the test. Hard to test means hard to use. |
| "Test first slows me down" | Test first catches bugs before the commit, prevents regressions and makes refactoring safe. Shortcuts cost more time in the gate loop. |
| "A manual check is faster" | A manual check proves no edge case. You repeat it after every change. |
| "Existing code has no tests" | You are improving it. Add tests for the code you touch. |

## Red flags: stop and start over

- Code before the test.
- A test written after the implementation.
- A test that passes at once.
- You cannot explain why the test failed.
- Tests planned for "later".
- "Just this once".
- "I already tested it by hand".
- "Tests after serve the same purpose".
- "It's about spirit, not ritual".
- "Keep it as a reference" or "adapt the existing code".
- "I already spent the time, deleting is wasteful".
- "Test first is dogmatic, I'm being pragmatic".
- "This case is different because ...".

All of these mean: delete the code and start over with a test.

## When stuck

| Problem | Solution |
|---|---|
| You do not know how to test it | Write the API you wish for. Write the assertion first. Still stuck: report through `worker_done` with outcome failed, or ask through `orca orchestration ask`. |
| The test is too complicated | The design is too complicated. Simplify the interface. |
| You must mock everything | The code is too coupled. Use dependency injection. |
| The test setup is huge | Extract helpers. Still complex? Simplify the design. |

## Checklist before a step is done

- [ ] Every new function or method has a test.
- [ ] You watched each test fail before you implemented.
- [ ] Each test failed for the expected reason: missing behaviour, not a typo.
- [ ] You wrote the smallest code that passes each test.
- [ ] The full test command passes.
- [ ] The output is clean: no errors, no warnings.
- [ ] Tests use real code. Mocks only where unavoidable.
- [ ] Edge cases and error paths have tests.
- [ ] The Work log and `files_changed` are current.

A box you cannot tick means you skipped test first. Start over for that code. Then apply `verification-before-completion` before you report.

## Final rule

```
Production code: a test exists and failed first.
Otherwise: not test first.
```

No exceptions beyond the ones in "When to use".

## Provenance

- Source repository: https://github.com/obra/superpowers
- Source paths: `skills/test-driven-development/SKILL.md`, `skills/test-driven-development/writing-good-tests.md`
- Commit: `22f0b463e7a5e579904dd6211a520321035526f7` (default branch `main`)
- Licence: MIT, copyright 2025 Jesse Vincent. Full text in the plugin's `licenses/obra-superpowers-LICENSE`.
- Date copied: 2026-12-08
- Changes: Input is the Orca story file (Plan, Acceptance criteria, Request, Knowledge used, gate findings) and the commands in `AGENTS.md` and `repo-conventions`. Output is commits on the story branch, Work log lines and `files_changed`. Added the commit step with the green-before-commit rule and `test(red):` rules, the bug line sequence, the coder loop with its limit of 5 attempts, and a Work log line format. Exceptions no longer ask a human partner; they are a Plan step marked `no test`, generated files or configuration, recorded in the Work log. "Ask your human partner" became "report through `worker_done` or `orca orchestration ask`". Removed the Graphviz diagram. `writing-good-tests.md` kept as a reference file, with its link to the superpowers `writing-skills` skill removed. Rewritten in short declarative sentences.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
