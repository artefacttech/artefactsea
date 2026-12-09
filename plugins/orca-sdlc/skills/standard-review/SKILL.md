---
name: standard-review
description: Turns the code standard check report into reviewer findings and runs the standard's judgement checks on the story diff. Use as the orca-sdlc reviewer agent in every gate round, together with code-review.
user-invocable: false
---

# Standard review

You are the reviewer in one gate round. The `code-review` skill gives the verdict. This skill adds the findings that come from the orca-sdlc code standard. Change nothing.

## Inputs

The main session of the `gate-<KEY>-<n>` worker names these in its prompt:

- The story file at its absolute path (`.agent-out/<KEY>/story.md`).
- The round diff file at its absolute path (`.agent-out/<KEY>/round<N>.diff`).
- The check report for the round, at its absolute path (`.agent-out/<KEY>/round<N>-standard.md`). The coordinator writes it with `node "${CLAUDE_PLUGIN_ROOT}/templates/standard-check.mjs"`. The mode comes from `.orca-sdlc/standard.json` (`gate`, `report` or `off`; a missing file means `off`). Its top names the mode: `report` or `gate`.

The standard itself is `docs/conventions/code-standard.md` in the checkout, or `${CLAUDE_PLUGIN_ROOT}/standards/code-standard.md`. Read only the sections a finding needs. Section 9 lists the checks.

## Pick the mode

| The report | Mode | Severity of a broken rule |
|---|---|---|
| names `gate` | gate | `major` |
| names `report` | report | `minor` |
| names `off`, or is missing | off | `minor`; skip Step 1 |

## Rules

- Read-only. Never edit a file or the story. Never run the check script. You have no shell.
- Judge only the diff and the code it touches.
- In a repository whose layout predates the standard, apply the standard to new and changed code only. Never ask to move or restructure existing code unless the story asks for it.
- Report only issues you confirmed in a file you read.

## Step 1: Turn the check report into findings

The report has one line per check, `- <id>: PASS | FAIL | SKIP (<reason>)`, and below each FAIL line its violations as `  - <path>: <message>`.

1. Skip PASS and SKIP lines.
2. Skip draft warnings: Java and Go results marked as warnings or `draft`. They never fail a gate.
3. Skip a violation the report marks as baseline. It predates the story.
4. Skip a `layout`, `file-names` or `environment` violation whose path the diff does not touch: neither a changed file nor a folder that holds one. It predates the story.
5. Turn every other violation under a FAIL line into one finding. Severity: `major` in gate mode, `minor` in report mode.

Location: the violation's path plus `:<line>`. Take the line from the message when it names one. Otherwise use `1`.

Issue: `standard: <check id> <the message>`, with every comma removed. Fix, by check:

| Check | Suggested fix |
|---|---|
| `layout` | add the missing `application/` ports file or `infrastructure/` folder or component brief |
| `profiles` | add `docs/conventions/<language>.md` and the boundary linter config named in section 10 |
| `file-names` | rename the file to match the regex in section 9 |
| `import-rings` | remove the import that crosses a ring or move the code into the ring that may import it |
| `environment` | prefix the variable with the product code and list it in `docs/conventions/naming.md` |
| `branch` | rename the branch to `<type>/<scope>-<short-description>` |
| `commits` | reword the commit title to `type(scope): subject` within 72 characters |
| `generated` | run `make gen` and commit the regenerated files |
| `secrets` | remove the secret and rotate it; when the scanner is missing say so in the fix |
| `supply-chain` | commit the lockfile or upgrade the vulnerable dependency |
| `migrations-immutable` | restore the merged migration and put the change in a new migration |
| `migrations-order` | rename the new migration with a fresh UTC timestamp |
| `contracts-pin` | set `contracts_version` in `services.json` to an exact version |

## Step 2: Run the judgement checks on the diff

Read the added and changed lines of the diff. Open the changed files for context. Run each check below.

1. **One use case per action, named verb first.** Each new route, consumer, scheduled start or CLI command calls one use case. The use case's exported name starts with a verb. The handler only translates input and output. Business rules in a handler are a finding.
2. **Contracts move with adapters.** A change under `interface/` or to a message shape that changes a request, response or message carries a change under `contracts/` in the same diff. In single-service mode it bumps the pinned contracts version instead. A refactor that keeps every shape needs no contract change.
3. **The component brief moved with the behaviour.** A change in what a deployable does changes `docs/components/<deployable>.md`. Find the deployable from the entrypoint paths in `services.json`.
4. **Test names state behaviour.** A new test name reads as a behaviour: `returns 404 when the decision is missing`. Names such as `test1`, `works` or a bare function name are findings.
5. **A new pattern got its section.** A new kind of adapter, retry, outbox, cache or state handling that `docs/patterns.md` does not describe gets a section there.
6. **No real names, account IDs or IP ranges.** Added lines in code, fixtures and docs hold no customer or real person name, no real account ID and no real IP address or range. Loopback, `0.0.0.0` and the documentation ranges `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` and `2001:db8::/32` are fine. When `docs/conventions/denylist.txt` exists, match each of its terms against the added lines, ignoring case and skipping blank lines and lines that start with `#`. The denylist file itself is exempt. Never quote the name in the finding. Write "a denylisted name" or "a real person name".
7. **Logs carry the standard fields and no personal data.** New log calls go through the logger that adds `ts`, `level`, `msg`, `service`, `env`, `version`, `trace_id`, `span_id` and `trace_flags`. Each carries a dotted `event`. Error logs carry `exception.type`, `exception.message` and `exception.stacktrace`. A log line with an email address, a name, a phone number, a postal address, a card number or a token is a finding. `console.log`, `print` and `fmt.Println` in product code are findings.
8. **Money is a decimal type.** A money amount in `number`, `float`, `double` or `float64` is a finding. On the wire it is a decimal string with two places.
9. **Domain code reads no clock or environment.** Files under `domain/` call no clock (`Date.now`, `new Date()`, `datetime.now`, `time.time`, `Instant.now`, `System.currentTimeMillis`, `time.Now`) and read no environment (`process.env`, `os.environ`, `os.getenv`, `System.getenv`, `os.Getenv`). Time arrives as an argument.

Severity: `major` when the change breaks one of these rules in gate mode. Otherwise `minor`. In report mode and off mode every judgement finding is `minor`.

## Step 3: Write the findings

Each finding is one line in exactly this form:

```
- [reviewer] <severity> <file:line>, standard: <issue>, <suggested fix>
```

- The issue starts with `standard:`. It says what is wrong and why it matters.
- The issue and the fix contain no comma. Use `and`, `or` or a semicolon instead.
- `file` is relative to the repository root. `line` is the line in the new version of the file.
- The fix is concrete: what to change and where.
- One issue per line. When `code-review` already raised the same issue on the same line, keep one line.

Examples:

```
- [reviewer] major db/migrations/20261201090000_add_status.sql:1, standard: migrations-order the migration sorts before the newest migration on the base branch, rename it with a fresh UTC timestamp
- [reviewer] minor backend/src/modules/billing/domain/invoice.ts:14, standard: the domain reads the clock through Date.now so tests cannot fix the time, pass the time in as an argument named as_of
```

Put these lines in the `Findings:` list of the reviewer's single verdict block. Do not return a second block. The verdict is FAIL when any finding in the block is `blocker` or `major`.

From round 2 on, treat earlier standard findings like any other finding under Step 4 of `code-review`.
