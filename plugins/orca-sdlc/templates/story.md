---
key: PROJ-000
title:
line: feature | small | bug
architecture: false
ui: false
status: ready | running | qc-gate | pr-open | stale | needs-human | merged | done
depends_on: []
exclusive: false
autonomous: off
files_expected: []
files_changed: []
base: origin/main
branch: agent/PROJ-000-slug
pr:
head:
loop_count: 0
run:
dispatches: {}
created:
---

## Request
<the user's words, the Jira story text, or the bug report>

## Acceptance criteria
- [ ] AC1:
- [ ] AC2:

## Knowledge used
<one line per item: a memory note as [[note]] with its rule, or an ADR or document by repository path, with a one-line summary>

## Architecture note
<architect, feature line only when architecture is true>

## UI note
<design worker, feature line only when ui is true: layout, components, states, tokens and accessibility checks, from the project's design file and screens>

## Plan
<planner: ordered steps, each with files and the test that proves it>

## Acceptance tests
<qa write phase: the absolute path of the held-out test file and its result on the base commit>

## Work log
<coder: commits, test results, responses to findings>

## Gate results
### Round 1
Head: <the PR head commit this round checked>
- reviewer: PASS | FAIL
- security: PASS | FAIL
- qa: PASS | FAIL
- po: ACCEPT | REJECT
- ci: PASS | FAIL | NONE
Findings:
- [agent] severity (blocker | major | minor) file:line, issue, suggested fix

## Assumptions
<coordinator: one line per choice it made on its own: - A<n> <UTC time>: <question>. Assumed: <choice>. Why: <reason>. If wrong: <what must change>. State: open>

## Needs human
<when status is needs-human, one line: Question: ... Recommended: ... Other options: ...>

## Steps
<coordinator: one appended line per step event, earlier lines stay as written: - <step id> started <UTC time> [dispatch <id>] or - <step id> completed <UTC time> [<result path or answer>]>
