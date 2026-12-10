# Writing Good Tests

Read this file when you write or change a test, add a mock, or add a cleanup or helper method for tests.

## Overview

A test exists to catch a specific break. Two principles govern everything here:

```
1. Every test names the break it catches.
2. Every test exercises the real thing.
```

Strict test-first work produces both. A test written first and watched failing against real code has already proven it can fail. It earns a mock only when the real dependency proves slow or external.

## Principle 1: name the break

Before you write the test body, answer one question: **which production change should make this test fail, and is that change a bug or a decision?** A test earns its place by catching a wrong branch, a missing side effect, a wrong argument, a boundary case or a broken contract.

**Derive expectations independently.** Use literals and hand-checked fixtures. Table-driven tests with literal `want` values are the preferred shape. An expectation computed by the code under test, or by its helpers, passes whatever that code does.

```typescript
// Bad. Mirror assertion: the same builder computes both sides, so it is always true.
const expected = buildSearchQuery({ tag: 'urgent' });
expect(buildSearchQuery({ tag: 'urgent' })).toBe(expected);

// Good. Hand-derived literal.
expect(buildSearchQuery({ tag: 'urgent' })).toBe('tag:"urgent"');
```

**No change detectors.** A test that only intentional decisions can fail fires on redesign and sleeps through bugs. Such decisions are a constant's value, exact message wording, or private structure. Test the behaviour that depends on the decision. Do not write `expect(MAX_RETRIES).toBe(5)`. Write "a failing call is retried 5 times and the 6th attempt never happens."

**Behaviour, not text.** A test that checks whether a script, skill or config file contains an exact line proves only that the source is the source. Run scripts against controlled inputs. Assert outputs, side effects or exit codes. A document that instructs agents is tested through the behaviour of the agent that reads it. Prose for humans earns no test.

**Your code, not the framework.** Test the contract your code makes at its boundaries: the route you register, the query you emit, the payload you produce. Upstream mechanics are their maintainers' tests to write. The classic case: a test that your router calls a registered handler tests the framework, not your code. When upstream behaviour genuinely surprised you, write one narrow characterization test that names the assumption. The same boundary applies inside your code. Constructors, getters, constants and trivial forwarding earn tests only when they validate, normalize, default, derive, enforce or cause side effects. Otherwise assert the first consumer-visible result that depends on them.

### Gate function

```
BEFORE you write the test body:
  Name the production change that would make this test fail.

  Cannot name one            -> redesign around an observable behaviour
  "The source text changed"  -> run the artifact and assert its effects
  Only intentional decisions -> change detector; test the behaviour
                                that depends on the decision

  Confirm the expected value is derived without the code under test.
  IF it reuses the code's logic or helpers:
    replace it with a literal or a hand-checked fixture
```

## Principle 2: exercise the real thing

**The mock earns no assertions.** A mock assertion passes when the mock is present and fails when it is absent. It says nothing about the component. Assert the real component's behaviour. When the mock is what you are checking, unmock it or delete the assertion.

```typescript
// Good. Real behaviour.
expect(screen.getByRole('navigation')).toBeInTheDocument();

// Bad. Mock existence.
expect(screen.getByTestId('sidebar-mock')).toBeInTheDocument();
```

Ask yourself: "Am I testing the behaviour of a mock?"

**Mock at the right level.** Learn every side effect of the real method before you replace it. Mock the slow or external operation. Keep real what the test depends on. When unsure, run the test against the real implementation first and observe what actually needs to happen.

```typescript
// Bad. The mock swallows the config write that duplicate detection reads.
vi.mock('ToolCatalog', () => ({
  discoverAndCacheTools: vi.fn().mockResolvedValue(undefined)
}));

// Good. Mock only the slow server startup. The config write stays real.
vi.mock('MCPServerManager');
```

**Make doubles specific.** When arguments, call counts or ordering are part of the contract, assert them. A fake that accepts anything verifies nothing. Give each branch (success, error, malformed input) its own fixture or spy, so the wrong branch cannot satisfy the expectation.

**Mirror real data completely.** Mock the complete structure as it exists in reality, with all documented fields, not only the fields your test reads. A partial mock fails silently when downstream code reads an omitted field. The test passes while the integration breaks.

**Production classes carry production methods only.** Cleanup that only tests need lives in test utilities, never as a `destroy()` method on the production class. Ask two questions. Is this method called only from tests? Does this class own this resource's lifecycle? A wrong answer means the method belongs in a test utility.

**Prefer real components over complex mocks.** Switch to an integration test with real components when mock setup outgrows the test logic, when mocks miss methods the real components have, or when tests break because a mock changed. Ask yourself: "Do I need a mock here?"

### Gate function

```
BEFORE you add a mock or a test helper:
  List the real method's side effects. Keep real the ones the test
  depends on. Mock the slow or external level below them.

  Mock responses mirror the complete real structure.

  A method that only tests call lives in test utilities, not in production.

  About to assert on the mock itself?
    Unmock it or delete the assertion.
```

## Tests ship with the implementation

The test-first cycle defines "complete": failing test, minimal implementation, refactor. Ship the tests the behaviour needs and only those. Trivial code and human prose earn none. A test written to satisfy a process costs maintenance forever.

## The mutation check

Before you finish, mutate the production code in your head. At least one test should fail for each realistic mutation:

- a wrong constant or argument,
- a wrong branch handler,
- a missing state change or side effect,
- an empty or default return,
- missing validation for zero, empty, nil, unauthorized or malformed input.

A mutation that no test catches marks the behaviour as unprotected, or the test as tautological.

## Quick reference

| When you ... | Do this |
|---|---|
| Write any test | Name the break it catches: a bug, not a decision. |
| Build an expected value | Derive it by hand. Never use the code under test. |
| Test a script or a document | Run it, or test its consumer. Never grep its text. |
| Reach for a dependency test | Test your boundary contract, not the dependency's documented mechanics. |
| Want to assert on a mocked element | Test the real component, or unmock it. |
| Are about to mock a method | Learn its side effects. Mock the slow or external level. |
| Build a mock response | Mirror the real structure completely. |
| Need cleanup that only tests use | Put it in test utilities. |
| Watch mock setup grow | Switch to an integration test with real components. |
| Finish a test file | Run the mutation check. |

## Warning signs

- Setup and assertion share the same object, so equality is guaranteed.
- The test can fail only through a panic, a crash or a missing selector.
- The test fails on every intentional change and never on accidental breakage.
- Expected values hide behind loops, builders or helpers.
- The test greps source text, or asserts that a removed symbol stays removed.
- The test would still matter if only the framework remained.
- The test exists for coverage and checks no side effect or outcome.
- An assertion checks a `*-mock` test ID, or fails when you remove the mock.
- A method is called only from test files.
- Mock setup is more than half the test, or you cannot explain why the mock is needed.
- A mock added "just to be safe".

---

Adapted from obra/superpowers `skills/test-driven-development/writing-good-tests.md` at commit `22f0b463e7a5e579904dd6211a520321035526f7`, MIT licence. Provenance and changes are in `SKILL.md`.
