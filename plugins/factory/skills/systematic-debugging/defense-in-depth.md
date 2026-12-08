# Defense-in-Depth Validation

## Overview

You fixed a bug caused by invalid data. One validation check feels sufficient. But another code path, a refactoring or a mock can bypass that single check.

**Core principle:** validate at every layer the data passes through. Make the bug structurally impossible.

## Why several layers

One check says "we fixed the bug". Several layers say "we made the bug impossible".

Each layer catches different cases:

- Entry validation catches most bugs.
- Business logic validation catches edge cases.
- Environment guards prevent dangers specific to one context.
- Debug logging helps when the other layers fail.

## The four layers

### Layer 1: entry point validation

**Purpose:** reject plainly invalid input at the API boundary.

```typescript
function createProject(name: string, workingDirectory: string) {
  if (!workingDirectory || workingDirectory.trim() === '') {
    throw new Error('workingDirectory cannot be empty');
  }
  if (!existsSync(workingDirectory)) {
    throw new Error(`workingDirectory does not exist: ${workingDirectory}`);
  }
  if (!statSync(workingDirectory).isDirectory()) {
    throw new Error(`workingDirectory is not a directory: ${workingDirectory}`);
  }
  // ... proceed
}
```

### Layer 2: business logic validation

**Purpose:** make sure the data makes sense for this operation.

```typescript
function initializeWorkspace(projectDir: string, sessionId: string) {
  if (!projectDir) {
    throw new Error('projectDir required for workspace initialization');
  }
  // ... proceed
}
```

### Layer 3: environment guards

**Purpose:** block dangerous operations in specific contexts.

```typescript
async function gitInit(directory: string) {
  // In tests, refuse git init outside temp directories.
  if (process.env.NODE_ENV === 'test') {
    const normalized = normalize(resolve(directory));
    const tmpDir = normalize(resolve(tmpdir()));

    if (!normalized.startsWith(tmpDir)) {
      throw new Error(
        `Refusing git init outside temp dir during tests: ${directory}`
      );
    }
  }
  // ... proceed
}
```

### Layer 4: debug instrumentation

**Purpose:** capture context for later analysis.

```typescript
async function gitInit(directory: string) {
  const stack = new Error().stack;
  logger.debug('About to git init', {
    directory,
    cwd: process.cwd(),
    stack,
  });
  // ... proceed
}
```

## Applying the pattern

When you find a bug:

1. **Trace the data flow.** Where does the bad value start? Where is it used?
2. **Map all checkpoints.** List every point the data passes through.
3. **Add validation at each layer.** Entry, business logic, environment, debug.
4. **Test each layer.** Write a test that bypasses layer 1 and confirm that layer 2 catches the value. Each layer gets its test first, as `test-first-coding` requires.

Keep the layers inside the ticket's scope. A layer in a file outside the Plan or `files_expected` is a new file in `files_changed`. Name it in the Work log.

## Example

Bug: an empty `projectDir` caused `git init` in the source directory.

**Data flow:**

1. Test setup produces an empty string.
2. `Project.create(name, '')`.
3. `WorkspaceManager.createWorkspace('')`.
4. `git init` runs in `process.cwd()`.

**Four layers added:**

- Layer 1: `Project.create()` validates that the directory is not empty, exists and is writable.
- Layer 2: `WorkspaceManager` validates that projectDir is not empty.
- Layer 3: `WorktreeManager` refuses `git init` outside the temp directory in tests.
- Layer 4: stack trace logging before `git init`.

**Result:** the full suite passed, and the bug could no longer be reproduced.

## Key insight

All four layers were necessary. During testing, each layer caught bugs the others missed:

- Different code paths bypassed entry validation.
- Mocks bypassed business logic checks.
- Edge cases on different platforms needed environment guards.
- Debug logging revealed structural misuse.

**Do not stop at one validation point.** Add checks at every layer.

---

Adapted from obra/superpowers `skills/systematic-debugging/defense-in-depth.md` at commit `22f0b463e7a5e579904dd6211a520321035526f7`, MIT licence. Provenance and changes are in `SKILL.md`.
