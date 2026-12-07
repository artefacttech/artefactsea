# Security scan checklist

This file adapts the ordinary attack classes of `ATTACK-CLASSES.md` from cloudflare/security-audit-skill (MIT) to one ticket diff. The provenance block sits at the end of `SKILL.md` in this folder.

The diff is the scope. Read unchanged code only to trace a changed path to its source, its controls and its sink. Pick the classes that match the surfaces the diff touches. Not every class applies to every diff. Run "Obvious things" on every diff.

A flag is not a finding. Trace the impact before you report anything.

## Injection

Trace untrusted input from the entry point to a dangerous sink. The sink depends on the code:

- Web apps: SQL queries, HTML output, shell commands, template engines, file paths, HTTP redirects, deserialization.
- Libraries: functions that process caller data without validation, such as buffer operations, parsers and format strings.
- CLI tools: shell command construction, file path handling, environment variable interpolation.
- Services: query construction, message serialization, log injection, LDAP and XPath queries.
- Browser code: DOM XSS, prototype pollution, `postMessage` origin trust. Read `CLIENT-SIDE.md` for these.

Check indirect injection as well. Data stored safely can reach a dangerous context later through other code. Check field names, keys, headers and metadata, not only values. Check secondary systems: logs, caches, search indexes, analytics.

## Access control

A caller must not act outside its authority. A check must exist, and it must test the right permission, for the right resource, through the right mechanism.

- Does the change add a path to the same state change with a weaker check?
- Can a field in the request body override what the permission system restricts?
- Does a new endpoint require authentication but skip authorization?
- Does one resource now have several access paths with different checks?
- Do bulk, batch, export and import operations check each item?

## Resource and file handling

- Path traversal: reads or writes outside the intended directory, through symlinks, encoded sequences or null bytes.
- SSRF: the server fetches a URL the attacker controls, through redirects, DNS rebinding or URL parser differences as well.
- Unsafe deserialization, archive extraction (zip slip), temporary file handling.
- Memory safety where it applies: buffer overflow, use after free, integer overflow.
- A race between the check and the use of a file (TOCTOU).

## Cryptography and secrets

- Weak randomness for tokens, keys and nonces.
- Hard-coded secrets. Secrets in logs, error messages, URLs or client-visible responses.
- Broken key derivation, missing HMAC verification, nonce reuse.
- Timing side channels in secret comparison.
- Misused primitives: ECB mode, unauthenticated encryption, static IVs.
- Failure paths: a failed crypto operation must not fall back to no crypto.

## Business logic

Scanners miss logic errors, and they often have high impact. Check each workflow the diff changes.

- State machine: can a caller skip a step, go back, reach an invalid state, or replay a finished flow? When step 2 of 3 fails, does step 1 roll back?
- Races with business impact: double spend, double approve, lost update. Look for check-then-act code that is not atomic.
- Numbers: negative values, zero, overflow, precision loss, coercion between string and number.
- Rule boundaries: is it the right check for the business rule? Can input to one operation bypass a restriction that another operation with the same effect enforces?
- Implicit trust: data from storage, config, other components or plugins treated as safe because it was validated on the way in. Another code path may have written it.
- Time: expiry checks, scheduling, rate windows, clock skew, the exact boundary moment, time zones that differ between components.
- Defaults and fallbacks: missing config, a feature flag that is off, a dependency that is down, a migration that is half done.

## Feature abuse and data leakage

- Export and backup: can a low-privilege user export data above their access, other users' data, deleted, draft or private content, or history that should be pruned?
- Import and restore: can an import overwrite data, skip validation, write into collections the user cannot write, or ignore the UI's permission model?
- Search, filter and sort as an oracle: do they reveal content, statuses, roles or field values the user cannot read directly?
- Enumeration through side effects: different errors for "does not exist" and "no access", different timing, response size or status code, user enumeration through reset, invite or sign-up flows.
- Preview, draft and staging leaks: preview tokens that unlock more than one item, drafts in search, RSS, sitemaps or listings, cache headers that let a CDN serve private content.
- Notification, webhook and callback URLs as SSRF: is the URL checked against internal networks, also after a redirect?

## Chained flaws and trust boundaries

- Multi-step: map what a low-privilege principal may read, write, invoke and keep. Connect only concrete outputs to later trust decisions. Confirm each prerequisite. Do not assume a downstream effect.
- Cross-component: compare the exact guarantee component A gives with what component B assumes. Check truncation, type coercion, normalization, tenant scope and plugin access.
- Second-order use: a field name becomes a JSON path, a slug becomes a file path, escaped text enters raw rendering, a stored string becomes a URL, regex, template or policy expression.
- Capability growth: a token, API key, plugin, OAuth grant, MCP tool or AI capability widens after delegation, refresh, caching, role change or composition. Name the operation the result should not allow.
- Timing and ordering: setup, migration, soft delete, revoke and cache expiry, check and use, validate and consume. Confirm that stale state is accepted before you report.
- Rollback and recovery: undelete, restore, revision rollback and cancel must apply current ownership, validation and authorization. Name the invalid state that comes back.

## Wildcard, inside the diff

Look past the classes above, inside the changed code. Keep the same boundary and evidence rules.

- What is the strangest change in the diff? Why does it exist? What happens when someone abuses it?
- Does the diff add a half-finished, experimental or bolted-on feature? Those get the least review.
- Can the API now be called in ways the UI never calls it?
- Does the diff add hidden or undocumented routes, parameters, headers or flags?
- Does the change mix features that were not designed together, such as localization with preview and caching, import with plugins and webhooks, or OAuth with impersonation and API keys?
- Does the diff revert a security fix, comment out a check, or delete a secret that stays in git history?
- Which new actions of a valid account affect other users, shared integrity, availability or operator cost? Check containment, quotas, authorization and recovery.
- Which new operations are irreversible or need elevated confirmation? Bind authorization and approval to the final principal, action and resource.
- What does the change assume about the environment: a local database, an accurate clock, trusted DNS, a case-sensitive file system?
- What do the tests in the diff not test? Compare the edge cases the tests cover with the ones they skip.

Read code named `temp`, `hack` or `legacy` closely. When a comment explains why code is safe, verify the explanation.

## Obvious things, on every diff

Check every item against the added and changed lines. Report an item only after you trace its impact.

- Hard-coded passwords, API keys, tokens or secrets. Grep the diff for `password`, `secret`, `apikey`, `token`, `Bearer`, `-----BEGIN` and common default passwords.
- TODO, FIXME, HACK or XXX comments about security, such as `TODO: add auth` or `FIXME: validate input`.
- A debug or dev mode that production can switch on through an environment variable, query parameter or header.
- Test, example or seed credentials that work in production.
- Unprotected `/debug`, `/admin`, `/test`, `/status`, `/health`, `/metrics`, `/env`, `/.env` or `/config` routes.
- New `.env`, `.env.local`, `credentials.json`, `*.pem` or `*.key` files in the diff. The file name in the diff is enough evidence. Do not open secret files.
- `.gitignore` changes that stop covering secrets, uploads or local config.
- Unpinned dependencies in a changed lockfile or manifest. This gate has no advisory database. Report a version you know to be vulnerable only as a `needs validation` lead.
- `eval()`, `exec()`, `child_process`, `Function()`, `vm.runInContext` or dynamic `import()` fed by input.
- CORS set to `*` or too broad. `Access-Control-Allow-Credentials` combined with a wildcard or reflected origin.
- Cookies without `HttpOnly`, `Secure` or `SameSite`. First check that the cookie holds sensitive data and that scripts need not read it.
- Open redirects: parameters named `redirect`, `return`, `next`, `url`, `goto` or `continue` that reach a redirect without validation.
- TLS not enforced. New HTTP-only endpoints.
- Production error responses with stack traces, internal paths or SQL errors. Check that the field ever holds sensitive data.
