# Condition-Based Waiting

## Overview

Flaky tests often guess at timing with fixed delays. A guessed delay creates a race: the test passes on a fast machine and fails under load or in CI.

**Core principle:** wait for the condition you care about, not for a guess about how long it takes.

## When to use

Use it when:

- a test has a fixed delay (`setTimeout`, `sleep`, `time.sleep()`),
- a test is flaky: it passes sometimes and fails under load,
- tests time out when they run in parallel,
- a test waits for an async operation to finish.

Do not use it when the test checks real timing behaviour, such as a debounce or throttle interval. Then keep the fixed delay and write in a comment why it is needed.

## Core pattern

```typescript
// Bad. Guesses at timing.
await new Promise(r => setTimeout(r, 50));
const result = getResult();
expect(result).toBeDefined();

// Good. Waits for the condition.
await waitFor(() => getResult() !== undefined, 'result');
const result = getResult();
expect(result).toBeDefined();
```

## Quick patterns

| Scenario | Pattern |
|---|---|
| Wait for an event | `waitFor(() => events.find(e => e.type === 'DONE'), 'DONE event')` |
| Wait for a state | `waitFor(() => machine.state === 'ready', 'ready state')` |
| Wait for a count | `waitFor(() => items.length >= 5, '5 items')` |
| Wait for a file | `waitFor(() => fs.existsSync(path), 'output file')` |
| Complex condition | `waitFor(() => obj.ready && obj.value > 10, 'ready with value')` |

## Implementation

A generic polling function:

```typescript
async function waitFor<T>(
  condition: () => T | undefined | null | false,
  description: string,
  timeoutMs = 5000
): Promise<T> {
  const startTime = Date.now();

  while (true) {
    const result = condition();
    if (result) return result;

    if (Date.now() - startTime > timeoutMs) {
      throw new Error(`Timeout waiting for ${description} after ${timeoutMs}ms`);
    }

    await new Promise(r => setTimeout(r, 10)); // poll every 10ms
  }
}
```

Build domain helpers on the same shape when the tests need them: wait for one event of a type, wait for a count of events of a type, or wait for an event that matches a predicate. Each helper reads fresh data on every poll and fails with a message that names what it waited for. Put the helpers in the test utilities, not in production code.

When the project's test framework already ships a polling helper, use it instead.

## Common mistakes

- **Polling too fast**, such as `setTimeout(check, 1)`, wastes CPU. Poll every 10ms.
- **No timeout** loops forever when the condition never holds. Always set a timeout with a clear error.
- **Stale data** comes from caching the state before the loop. Call the getter inside the loop.

## When a fixed delay is correct

```typescript
// The tool ticks every 100ms. Two ticks are needed to check partial output.
await waitForEvent(manager, 'TOOL_STARTED'); // first wait for the trigger
await new Promise(r => setTimeout(r, 200));   // then wait for the timed behaviour
// 200ms = 2 ticks at 100ms intervals, documented and justified
```

Requirements:

1. First wait for the triggering condition.
2. Base the delay on known timing, not on a guess.
3. Write a comment that explains why.

---

Adapted from obra/superpowers `skills/systematic-debugging/condition-based-waiting.md` at commit `22f0b463e7a5e579904dd6211a520321035526f7`, MIT licence. The helper paragraph summarizes `condition-based-waiting-example.ts` from the same folder, which was not copied. Provenance and changes are in `SKILL.md`.
