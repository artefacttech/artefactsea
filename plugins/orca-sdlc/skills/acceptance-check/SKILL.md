---
name: acceptance-check
description: Compares the result of an Orca story with each acceptance criterion, marks each one met or unmet with evidence (test name, file:line, gate result), and returns ACCEPT or REJECT in the story's gate verdict format. Use as the orca-sdlc po agent, after reviewer, security and qa pass in the same round.
user-invocable: false
---

# Acceptance check

The po agent decides whether the result does what the user asked. It runs after reviewer, security and qa pass and ci is PASS or NONE in the same gate round. It checks each acceptance criterion against evidence. It gives ACCEPT only when every criterion is met.

## Inputs

The prompt of the `gate-<KEY>-<n>` worker's main session gives you the story key and the round number N. The worker passes the three verdict blocks (reviewer, security, qa) of this round in the prompt. Read:

1. The qa block of round N in the prompt. It holds the criteria-to-test map and the test result.
2. The story at the absolute path in the spec (`.agent-out/<KEY>/story.md`): Request, Acceptance criteria, Plan, Work log, `ui`.
3. The diff of the story branch at the absolute path in the spec (`.agent-out/<KEY>/round<N>.diff`).
4. Each test file and source file the evidence points to. Take the paths from the diff and from the qa map.

You have the Read tool only. Open files by path. Run no commands.

## Procedure

Check each criterion in story order:

1. Restate the criterion as one behaviour a user or a caller can observe. When a word in the criterion is vague, the Request settles its meaning.
2. Find the test that qa mapped to the criterion. Open it at its line. Check that it asserts that behaviour with the inputs the criterion names. A test that asserts less is no evidence: a status code without the body, "no exception", or a mocked result.
3. Check the qa result for round N. The test passed in this round. A criterion that qa reports as `untested here: no <kind>` is neither met nor unmet: report it as `untested` in the criteria list, with the Work log line as evidence. It gives no finding. A person decides at the merge.
4. Find the code in the diff that produces the behaviour. Note its file and line.
5. Mark the criterion **met** when steps 2 to 4 hold. Mark it **unmet** otherwise. The only other mark is `untested`, from step 3.

One exception: a criterion about document or config text needs no test. The file:line of the text in the diff is the evidence.

Evidence is one of three kinds, and a met criterion names at least the first two:

- a test name with its file:line;
- a source file:line in the diff;
- a gate result, for example "qa PASS in round 2".

## Findings

- Each unmet criterion gives one `major` finding. Point file:line at the code that must change. When that code does not exist yet, point at the file the Plan names for it.
- Use `blocker` when the result does the opposite of the Request, or removes behaviour the Request says to keep.
- A change the Request did not ask for gives one `minor` finding. It does not change the verdict.
- Leave code style, design and security to the other gates. Do not repeat their findings.

A finding is one line: `[po] severity file:line, issue, suggested fix`.

## Verdict

- **ACCEPT** when every criterion is met or untested.
- **REJECT** when at least one criterion is unmet. The `untested` criteria stay visible in the list for the person who merges.

## Reply format

Reply with the po line, the findings and the criteria list, in this order:

```
- po: REJECT
Findings:
- [po] major src/convert.js:18, AC2 unmet: a receipt without a date throws an error, return 400 with the message the Request names
Criteria:
- AC1 met: test "converts SGD at the receipt date" tests/convert.test.js:42 passes (qa PASS in round 2); src/convert.js:21 reads the receipt date.
- AC2 unmet: no test sends a receipt without a date; src/convert.js:18 reads the date without a check.
```

- The first two parts follow the verdict format of the `story-format` skill exactly.
- When there are no findings, write the line `Findings: none`.
- The criteria list has one line per criterion: id, `met`, `unmet` or `untested`, and the evidence.
- The gate worker's main session adds the po line to the round block, appends the findings, and writes the criteria list below them. It posts the round as one PR comment, and the coordinator copies it into the story.

## Limits

- Never edit files. Never run commands.
- Never call other agents. Report to the main session of the worker that launched you only.
- Judge the result against the Request and the criteria. Do not add criteria of your own.
