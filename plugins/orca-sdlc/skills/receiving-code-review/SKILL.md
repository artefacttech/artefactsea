---
name: receiving-code-review
description: Handles the findings of a failed gate round. Reads the latest round in the story's Gate results, checks each finding against the code, fixes the valid ones test-first, and records one response line per finding in the Work log. Use as the agent-<KEY> coder worker when an Orca message with the subject Fix <KEY> #<n> arrives after a gate round ends in FAIL or REJECT.
user-invocable: false
---

# Receiving code review

A gate finding is a claim about the code. Check the claim before you act on it. Technical correctness counts. Agreement does not.

The coder (the `agent-<KEY>` Orca worker) runs this skill when the coordinator sends an Orca message with the subject `Fix <KEY> #<n>`. The message follows a failed gate round, failed PR checks, or review comments from a person. After a failed round the coordinator has already raised `loop_count`. You change code, commit, and write the Work log and `files_changed`. You never write Gate results, `loop_count`, `status` or `pr`.

## Inputs

- The story file at the absolute path in the spec.
- The latest round in "Gate results": the `### Round <N>` block with the highest N. Its findings come from reviewer, security, qa and po, and from the gate worker's ci check with the tag `[ci]`. Each finding is one line: `[agent] severity file:line, issue, suggested fix`.
- Acceptance criteria, Knowledge used, Architecture note and Plan in the same story.
- Earlier `### Responses to round <N>` blocks in the Work log.
- After a review, the review comments in the message body. The coordinator copied them from the PR (`gh pr view <number> --comments`, or `glab mr view` on GitLab). Each comment is a finding from a person: `[author] file:line` or `[author]`, then the text. Comments that an earlier `### Responses to review comments` block in the Work log answered are done. Answer the others.
- After PR feedback, the feedback round in the message body. The coordinator wrote it from the open PR. Each `- Comment [author] file:line:` line is an unresolved review comment and a finding from a person. Its next lines, indented two spaces, belong to it. Each `- CI: <check name>` line is a failed check.
- The `repo-conventions` skill for the test, lint and commit rules.

The message carries the findings of the round. The story is the record for gate findings. When the two differ, use the story.

Read memory only through "Knowledge used". Do not open `docs/agent-memory/`.

## The response pattern

1. **Read.** Read every finding of the round before you change any code. Findings can be related.
2. **Understand.** Restate each finding in your own words. Name the behaviour that must change.
3. **Verify.** Open the file at the named line. Read the code around it, its callers and its tests. Check the claim against the code as it is now.
4. **Evaluate.** Decide whether the suggested fix is technically right for this codebase and this story.
5. **Respond.** Give each finding one response: `fixed`, `declined`, `unclear` or `escalated`.
6. **Implement.** Fix one finding at a time. Test each fix.

## Checks before you fix

Answer these questions for every finding:

1. Is the claim true for this code?
2. Does the suggested fix break existing behaviour or another acceptance criterion?
3. Is there a reason for the current code? Read the Plan, the Architecture note and the Work log.
4. Does the fix work on every platform and version the project supports?
5. Did the gate agent see the full context? A finding can rest on a line the diff hides.

Every gate agent is an outside reviewer. Be skeptical, and check carefully.

A person's review comment carries the weight of a `major` finding. When it asks for a change outside the acceptance criteria, answer `escalated` and name the criterion it conflicts with.

A po finding names an acceptance criterion. The user approved that criterion. Treat the criterion as the requirement. Check whether the result meets it, and cite a test name or a file and line as evidence.

### YAGNI check

A finding can ask to "implement X properly". Search for real use of X first, with Grep or the CodeGraph tools.

- Nothing calls X: decline the extension, and say that X has no callers.
- Code calls X: implement it properly.

## Responses

| Response | When | What you do |
|---|---|---|
| `fixed` | The finding is true and the fix fits the story | Fix it test-first. Commit. |
| `declined` | The finding is false, breaks existing behaviour, adds unused code, is wrong for this stack, ignores a compatibility reason, or is a `minor` finding outside the story's scope | Change nothing. Write the technical evidence: file and line, test name, search result. |
| `unclear` | You cannot verify the claim from the code | Change nothing for it. Write what you checked and the exact question. |
| `escalated` | The fix conflicts with an acceptance criterion, the Architecture note, an ADR or a Knowledge used rule | Change nothing for it. Name the conflict. A person decides. |

A decline uses technical reasoning, not defence. Point at working tests and code.

A finding can stay unclear after you read the code. Do not guess. A guess on one finding can break related findings. Leave the unclear finding and every finding that depends on it unchanged. Fix the clear findings that do not depend on it. The next gate round sees your question.

## Fix order

1. `blocker` findings: crashes, broken behaviour, security holes.
2. `major` findings.
3. Within one severity, simple fixes first: a typo or an import before a refactor.
4. Valid `minor` findings inside the story's scope last.

## Fix test-first

Follow `test-first-coding` for each `fixed` finding that changes behaviour:

1. Write a test that reproduces the finding.
2. Run it. Watch it fail for the reason the finding names.
3. Make the smallest change that makes it pass.
4. Run the full test command. Every test passes.
5. Commit with the message format from `repo-conventions`. Name the finding in the message body, for example `Gate round 2: [reviewer] src/routes.js:31`.

A fix that changes no behaviour, such as a name or a comment, needs no new test. Run the full test command before its commit anyway.

Use `systematic-debugging` when a fix does not work. After 5 failed attempts on the same failure, stop and report it through `worker_done` with outcome failed and a Needs human line.

After the last fix, run the full test command and the lint command. Follow `verification-before-completion` before you report. Update `files_changed`.

## Record the responses in the Work log

Add one block at the end of the Work log:

```markdown
### Responses to round 2
- [reviewer] major src/routes.js:31: fixed. The handler applies the date filter before the query. Test `filters receipts by date` failed first and passes now. Commit 3df7661.
- [reviewer] minor src/export.js:12: declined. Grep for `exportCsv` finds no callers. The suggested CSV options add unused code.
- [security] major src/auth.js:40: unclear. Line 40 logs the user id only. Which value leaks?
- [po] major AC2: escalated. AC2 asks for CSV export. The Architecture note excludes export from this story. A person must choose.
```

For review comments, name the block `### Responses to review comments <date>` and start each line with `[author] file:line` as the comment shows it. For a PR feedback round, name it `### Responses to PR feedback round <N>`, and give each `- CI:` line of the round one response line too, starting with `[CI] <check name>`.

A `[ci]` finding is a `blocker`: a check of the PR failed or did not run on the host, or the PR conflicts with the base. For a conflict, fetch and rebase on the base, then push as `pr-writing` says. You cannot open its log link. Run the test, lint or build command that matches the check name in the worktree. When the failure reproduces, fix it test-first. When it does not, answer `unclear`, write the commands you ran and their result, and change nothing for it.

- Write one line per finding. The number of lines equals the number of findings in the round.
- Start each line with the finding's agent, severity and location, copied unchanged.
- Follow with the response word and the evidence.
- Write facts. No praise, no thanks, no apology. The code shows the fix.

## Reply through worker_done

Return the number of findings per response, the commit hashes, and the last test result. List every `escalated` line. List every `unclear` line on a `blocker` or `major` finding. The coordinator decides the next step.

## Repeated findings

A later round can repeat a finding you declined. Check it again against the new evidence.

- The new evidence holds: fix the finding. Write `fixed. The earlier decline was wrong because <reason>.`
- The new evidence does not hold: decline again, with evidence that answers the new point.

State the correction and move on. No long apology. No defence of the earlier decline.

## Common mistakes

| Mistake | Fix |
|---|---|
| Agreeing without checking | Verify against the code first |
| Fixing all findings in one batch | Fix one at a time, test each |
| Assuming the gate agent is right | Check whether the fix breaks something |
| Avoiding a decline | Technical correctness over comfort |
| Fixing half of a related set | Leave related unclear findings together |
| Proceeding when you cannot verify | Write `unclear` and the question |
| Leaving a finding without a line | One response line per finding |

## Provenance

- Source repository: https://github.com/obra/superpowers
- Source path: `skills/receiving-code-review/SKILL.md`
- Commit: `22f0b463e7a5e579904dd6211a520321035526f7` (default branch `main`)
- Licence: MIT, Copyright (c) 2025 Jesse Vincent. Text in `licenses/obra-superpowers-LICENSE`.
- Date copied: 2026-12-08
- Changes: Input is the latest round in the story's Gate results. Output is one response line per finding in the Work log and a short reply through `worker_done`. Asking the human partner became the `unclear` and `escalated` responses, because workers run without a person at the keyboard. The human partner's prior decisions became the acceptance criteria, the Architecture note, ADRs and Knowledge used. All gate agents count as outside reviewers. The fix order maps to the blocker, major and minor severities. Fixes follow `test-first-coding` and the coder loop limit of 5 attempts. Added the repeated-findings rule and the writers rule. Removed the GitHub thread-reply step (`gh api .../comments/{id}/replies`), the source-specific split between partner and outside reviewer, and the spoken-reply examples. Added a person's review comments as findings, read from the PR on any git host. Rewritten in short declarative sentences.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
