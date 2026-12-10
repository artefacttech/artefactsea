# Root Cause Tracing

## Overview

A bug often shows itself deep in the call stack: `git init` runs in the wrong directory, a file appears in the wrong place, a database opens with the wrong path. The instinct is to fix the line where the error appears. That treats a symptom.

**Core principle:** trace backward through the call chain until you find the original trigger. Fix at the source.

## When to use

- The error happens deep in execution, not at the entry point.
- The stack trace shows a long call chain.
- It is unclear where the invalid data came from.
- You need to find which test or which code triggers the problem.

When you can trace backward, trace to the original trigger, then add defense in depth ([defense-in-depth.md](defense-in-depth.md)). Fix at the symptom only when the trace reaches a dead end, and write that dead end in the Work log.

## The tracing process

### 1. Observe the symptom

```
Error: git init failed in ~/project/packages/core
```

### 2. Find the immediate cause

Which code causes this directly?

```typescript
await execFileAsync('git', ['init'], { cwd: projectDir });
```

### 3. Ask what called it

```
WorktreeManager.createSessionWorktree(projectDir, sessionId)
  called by Session.initializeWorkspace()
  called by Session.create()
  called by the test at Project.create()
```

### 4. Keep tracing up

Which value was passed?

- `projectDir = ''`, an empty string.
- An empty string as `cwd` resolves to `process.cwd()`.
- That is the source code directory.

### 5. Find the original trigger

Where did the empty string come from?

```typescript
const context = setupCoreTest(); // returns { tempDir: '' }
Project.create('name', context.tempDir); // read before beforeEach ran
```

## Adding stack traces

When you cannot trace by reading, add temporary instrumentation before the problem operation:

```typescript
async function gitInit(directory: string) {
  const stack = new Error().stack;
  console.error('DEBUG git init:', {
    directory,
    cwd: process.cwd(),
    nodeEnv: process.env.NODE_ENV,
    stack,
  });

  await execFileAsync('git', ['init'], { cwd: directory });
}
```

Use the language's equivalent in other stacks. Write to standard error in tests. A logger may be silenced there.

Run the test command and filter the output for the `DEBUG` marker.

Analyse the stack traces:

- Look for test file names.
- Find the line number that triggers the call.
- Find the pattern: the same test, or the same parameter.

Remove the instrumentation before you commit.

## Finding the test that pollutes

Something appears during the test run, such as a stray file or directory, and you do not know which test creates it. Bisect by test file:

1. Remove the pollution so the check starts clean.
2. List the test files that match the suite's pattern.
3. Run the test command on one file at a time, with the single-file form from `repo-conventions`.
4. After each run, check whether the pollution exists.
5. The first file after which it appears is the polluter. Read that test.

Run only the project's own test command. Add no script to the repository for this.

## Real example: empty projectDir

**Symptom:** `.git` created in `packages/core/`, the source directory.

**Trace chain:**

1. `git init` runs in `process.cwd()` because the `cwd` parameter is empty.
2. WorktreeManager is called with an empty projectDir.
3. Session.create() passed an empty string.
4. The test read `context.tempDir` before beforeEach ran.
5. setupCoreTest() returns `{ tempDir: '' }` at first.

**Root cause:** a top-level variable initialization read an empty value.

**Fix:** tempDir became a getter that throws when read before beforeEach.

**Defense in depth added:**

- Layer 1: Project.create() validates the directory.
- Layer 2: WorkspaceManager validates that it is not empty.
- Layer 3: a NODE_ENV guard refuses `git init` outside the temp directory in tests.
- Layer 4: stack trace logging before `git init`.

## Key principle

```
Found the immediate cause
  -> Can you trace one level up?
       no  -> never fix only the symptom; record the dead end
       yes -> trace backward
                -> Is this the source?
                     no  -> keep tracing
                     yes -> fix at the source
                              -> add validation at each layer
                                   -> the bug becomes impossible
```

**Never fix only where the error appears.** Trace back to the original trigger.

## Stack trace tips

- **In tests:** write to standard error, not through a logger. A logger may be silenced.
- **Before the operation:** log before the dangerous operation, not after it fails.
- **Include context:** directory, working directory, environment variables, timestamps.
- **Capture the stack:** `new Error().stack` in JavaScript shows the complete call chain.

---

Adapted from obra/superpowers `skills/systematic-debugging/root-cause-tracing.md` at commit `22f0b463e7a5e579904dd6211a520321035526f7`, MIT licence. The polluter bisection replaces `find-polluter.sh` from the same folder. Provenance and changes are in `SKILL.md`.
