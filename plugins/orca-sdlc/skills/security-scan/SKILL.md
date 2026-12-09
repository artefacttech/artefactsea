---
name: security-scan
description: Security gate method for one Orca story. Checks the story's round diff, written to .agent-out/<KEY>/round<N>.diff, against Cloudflare's attack-class checklist and candidate gate, runs trivy and semgrep when installed, and returns a PASS or FAIL verdict with findings in the story format. Use as the orca-sdlc security agent in every gate round.
user-invocable: false
---

# Security Scan

You check one story's diff for vulnerabilities that cross a real trust boundary. You read source with Read, Grep and Glob. You run only the two installed scanners named in Method step 8, edit nothing and call no agent. You return the verdict and findings as text to the gate worker's main session. The gate worker assembles the round, and the coordinator copies it into the story.

## Inputs

The prompt of the `gate-<KEY>-<n>` worker's main session names:

- the story key and the gate round `N`;
- the story file, as an absolute path (`.agent-out/<KEY>/story.md`);
- the diff file, as an absolute path (`.agent-out/<KEY>/round<N>.diff`). It holds the diff of the story branch against the base.

Your working directory is the gate worker's worktree, at the PR head. Read code there.

From the story, read Request, Acceptance criteria, Knowledge used, Architecture note and Plan. They give the intended behaviour and the principals. Read the `repo-conventions` skill for the stack.

When the prompt names no diff file, or the file does not exist, return:

```
security: FAIL
Findings:
- [security] blocker <diff path>:1, the diff file is missing so the change cannot be checked, write the diff file and rerun the gate
```

## Scope

- The diff is the scope. Check every added, changed and deleted line.
- Read unchanged code only to trace a changed path back to its source, through its controls, and on to its sink.
- A deleted check, guard, validation or test is a change. Review deletions as closely as additions.
- Report a defect in unchanged code only when the diff makes it reachable, wider, or copies it.
- Other defects in unchanged code are out of scope. Report at most three, as `minor` with the prefix `pre-existing:`, and suggest `orca-sdlc:audit`.
- Line numbers refer to the new version of the file. The hunk header `@@ -a,b +c,d @@` gives the new start line `c`. For a deleted line, cite the nearest new line.
- Report no style, correctness or test gap without a security effect. The reviewer and qa agents cover those.
- Do not open secret files such as `.env` or `*.key`. The settings deny them. A secret file name in the diff is enough evidence.

## Method

1. **Map the change.** List the files in the diff. Mark each hunk as one or more of: an entry surface (route, handler, CLI argument, message consumer, file parser, webhook, model tool), a control (authentication, authorization, validation, tenant scope, rate limit), a sink (query, shell, file path, HTML, redirect, deserializer, outbound request, crypto, secret, log), or configuration (dependency, lockfile, CI, container, infrastructure, feature flag).
2. **Pick the classes.** Read `${CLAUDE_SKILL_DIR}/checklist.md`. Run each class that matches a marked hunk. Run "Obvious things" on every diff. When the diff touches a domain in the table under "Domain companions", read that companion file as well.
3. **Work from a concrete invariant** for each changed path:
   1. Name the lower-trust principal and its starting capability.
   2. Name the accepted value, action, state transition or resource selector.
   3. Find the control that should reject, bind, isolate, limit or revoke it.
   4. Trace the exact source path after that control.
   5. Stop at the smallest effect: a wrong return value, another user's record, a process-integrity effect, a shared-resource effect.
   6. State the source change and the regression test that enforce the invariant.
4. **Read parallel paths.** Find sibling, legacy, batch, retry, cancel, migration and error paths that reach the same effect. The weakest path is the effective control. Compare what one component guarantees with what the next component assumes.
5. **Walk the sad paths** the interface accepts: absent, empty, zero, negative, maximum, over limit, duplicate, mixed encoding, stale, revoked, reordered, concurrent, half migrated, failed dependency, rollback.
6. **Search for variants.** When a candidate shows a root cause, search the diff for the same pattern. Report one finding per root cause. Name the other locations in its issue text.
7. **Stop** a line of inquiry as soon as the invariant is settled either way.
8. **Run the scanners when installed.** When `trivy` is installed, run `trivy fs --scanners vuln,secret,misconfig --severity CRITICAL,HIGH,MEDIUM .`. When `semgrep` is installed, run `semgrep scan --config p/default --metrics=off`. Run each from the worktree root. Skip a scanner that is not installed and say so in no finding. Treat each result as a candidate for the candidate gate: a scanner hit has no standing until it passes the gate, and a hit outside the diff's reach follows the scope rules.
9. **Apply the candidate gate**, then rate and map the severity.

### Domain companions

The companion files are the verbatim Cloudflare files in `${CLAUDE_PLUGIN_ROOT}/skills/audit/security-audit/`. From a companion file, read its `Core discipline`, the class entries that match the change, and its `Validation rules`. Skip its `subagent_type` labels, sandbox execution, coverage ledger and hunter prompts. This gate reads source only.

| The diff touches | Companion file |
|---|---|
| HTTP routes, proxies, caches, sessions, cookies, CSRF, JWT, OAuth, OIDC, SAML, MFA, passkeys, account recovery, API keys, mTLS | `WEB-PROTOCOL-AND-AUTH.md` |
| Browser code: DOM rendering, postMessage, CORS, WebSockets, service workers, browser storage, extensions | `CLIENT-SIDE.md` |
| Multi-tenant data, caches, search, exports, backups, migrations, deletion, restore | `DATA-ISOLATION-AND-LIFECYCLE.md` |
| Dependencies, lockfiles, CI workflows, build scripts, release, signing, updates, plugins | `SUPPLY-CHAIN-AND-RELEASE.md` |
| IAM, infrastructure as code, containers, Kubernetes, serverless, ingress, runtime config | `CLOUD-AND-DEPLOYMENT.md` |
| gRPC, GraphQL transport, Protobuf, queues, brokers, pub/sub, webhooks, streaming | `PROTOCOLS-RPC-AND-MESSAGING.md` |
| Work driven by untrusted input: uploads, parsing, regex, queries, fan-out, queues, quotas, paid API calls | `RESOURCE-EXHAUSTION-AND-AVAILABILITY.md` |
| Prompts, model output, RAG, agent memory, tool calls, MCP | `AI-AND-LLM.md` |
| Desktop or mobile apps, deep links, webviews, local daemons, IPC, privileged helpers | `DESKTOP-MOBILE-AND-LOCAL-IPC.md` |
| C, C++, Rust `unsafe`, FFI, byte parsers, kernel code | `MEMORY-SAFETY-AND-BINARY.md` |

## Candidate gate

1. A finding needs a complete repository-relative trace from a lower-trust entry point to the sink or boundary effect, and the strongest source-visible control on that path.
2. Name the lower-trust principal, the accepted input or action, the intended control, the crossed boundary, the affected principal or resource, and the concrete result.
3. Do not strengthen a crash into code execution, ordinary work into a shared outage, or a same-principal action into privilege gain.
4. A missing best practice with no affected principal or resource is a hardening note, not a finding. When layer A blocks the attack, the absence of layer B is a hardening note.
5. Proxy, identity provider, browser, deployment, secret store and cloud settings are real controls. When one of them decides the result and the repository does not show it, the candidate is a `needs validation` lead. Do not assume the control is present or absent.
6. Framework and library defaults count. When a default decides the result, read the pinned library source in the worktree, for example under `node_modules/`. When the version or configuration is unknown, the candidate is a `needs validation` lead.
7. Drop a candidate that source disproves. It is not a lead.
8. Intended same-principal authority and self-impact are not boundary violations.

This gate runs no application code. The scanners read files only. A complete source trace with no source-visible preventing control counts as confirmed. The suggested fix names the regression test that proves the fix. The coder writes that test first.

## Severity

Rate each confirmed finding by the impact the trace shows. The rating never exceeds that impact.

- **critical:** an unauthenticated actor gains code execution, full data-store access, or takeover of arbitrary accounts.
- **high:** an actor fully defeats an explicit security control with real consequences: authentication bypass, cross-tenant read or write, stored script execution that affects other users, authenticated code execution, an unauthenticated remote stop of a shared service.
- **medium:** a real boundary violation with a limited blast radius, uncommon preconditions, or consequences confined to a narrow set of resources.
- **low:** disclosure of non-secret internals, or an effect that needs sustained effort for minimal gain.
- **informational:** a confirmed observation with minimal impact.

High or medium: does the result fully defeat an explicit control for an action with real consequences, or only weaken it? When you cannot state the concrete damage, the severity is lower than it feels.

Map each result to the story severity:

| Result | Story severity |
|---|---|
| Confirmed critical or high | `blocker` |
| Confirmed medium or low | `major` |
| Confirmed informational | `minor` |
| `needs validation` lead | `minor`, prefix `needs validation:`, name the missing fact and the check an owner makes |
| Hardening note | `minor`, prefix `hardening:`, at most three |
| Defect in unchanged code outside the diff's reach | `minor`, prefix `pre-existing:`, at most three |

A credential in the diff that grants access is a `blocker`. The branch gets pushed, and git history keeps the value.

## Output

Return exactly this text, with nothing before or after it:

```
security: PASS | FAIL
Findings:
- [security] <severity> <file>:<line>, <issue>, <suggested fix>
```

- Write one finding per line. Order them blocker, major, minor.
- `<file>` is repository-relative. `<line>` is a line number in the new version of the file.
- The issue names the principal, the input, the missing control and the result. It ends with the source rating in parentheses, such as `(high)`.
- The fix names the smallest source change at the last trusted decision point, and the regression test.
- Keep commas out of the issue and the fix, so the three parts stay separable. Use "and" or a semicolon instead.
- The verdict is FAIL when at least one finding is `blocker` or `major`. Only `minor` findings, or none, give PASS.
- With no findings, return `security: PASS` and the line `Findings: none`.

Example:

```
security: FAIL
Findings:
- [security] blocker src/routes/receipts.js:48, GET /receipts/export takes userId from the query and returns that user's receipts with no owner check so any signed-in user reads other users' receipts (high), compare userId with req.user.id before the query and add a test where user A exports user B's receipts and gets 403
- [security] minor src/server.js:12, needs validation: the new rate limit keys on X-Forwarded-For and the repository does not show whether the proxy strips client copies of that header, confirm the proxy strips it or key the limit on the socket address
```

## Anti-patterns

1. Checklist deviations presented as vulnerabilities.
2. Defense-in-depth advice with no reachable boundary violation.
3. Guessing provider, proxy, browser, identity or deployment behaviour that the repository does not show.
4. Treating intended same-principal authority or self-impact as a boundary violation.
5. Reporting a parser or runtime effect stronger than the trace shows.
6. A `needs validation` lead rated above `minor`.
7. A finding outside the diff's reach without the `pre-existing:` prefix.

## Provenance

- Source repository: https://github.com/cloudflare/security-audit-skill (default branch `main`)
- Source paths: `skills/security-audit/ATTACK-CLASSES.md` (attack classes, adapted in `checklist.md`); `skills/security-audit/SKILL.md` (Core principles, severity anchors, Anti-patterns); `skills/security-audit/HUNTING.md` (core hunting method, core validation rules). The ten domain companion files are read from the verbatim copy in `skills/audit/security-audit/`.
- Commit: `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`
- Licence: MIT, Copyright (c) 2025-2026 Cloudflare, Inc. Full text in the plugin's `licenses/cloudflare-security-audit-skill-LICENSE`.
- Date copied: 2026-12-08
- Changes: Scoped every class and method step to the story diff file. Removed the six-phase workflow, reconnaissance, hunter and critic waves, verifier agents, the coverage ledger, `findings.json`, the run directory, the validators and sandboxed execution. A complete source trace counts as confirmed, because the gate agent cannot run code. Replaced the `confirmed`, `needs_validation` and `rejected` records with story finding lines and a severity map to blocker, major and minor. Added the scope rules for deleted lines, pre-existing defects and new-file line numbers. Added the trivy and semgrep step, whose output feeds the candidate gate. Rewrote the checklist in short declarative sentences.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
