---
name: code-standard
description: Holds the factory code standard, which covers repository and module layout, naming, contracts, migrations, errors, tracing, logs, commits and the standard checks. Use before any change to code, folder layout, contracts, migrations, names, environment variables, logs, branches or commit titles.
user-invocable: false
---

# Code standard (index)

The full text is `${CLAUDE_PLUGIN_ROOT}/standards/code-standard.md`. This page lists the rules to keep in mind while coding. For anything else, read the section named here. Read only the sections you need: Grep for `^## <n>\.` and read from that line.

## When it applies

- Read `standard.mode` in `factory/config.json`. Without that file, read it from `.factory-standard.json` at the repository root.
- Mode `off`, or no `standard` block: ignore this skill.
- Mode `report` or `gate` in a repository created by `/factory:scaffold`: follow the whole standard.
- Mode `report` or `gate` in a repository whose layout predates the standard: keep its existing layout and conventions from the `repo-conventions` skill. Apply the naming, commit, migration, error, logging, money, clock and contract rules to new and changed code. Never move or restructure existing code to the standard layout unless the ticket asks for it.
- When unsure which kind the repository is, treat it as predating the standard. In a scaffolded repository the existing layout is the standard layout anyway.

## Layout (sections 1 and 2)

- Modules live in `<package>/src/modules/<feature>/`. Python: `<package>/src/<prod>_<package>/modules/<feature>/`, with `__init__.py` in every folder.
- Each module has `application/` (one use case per file, plus a `ports` file) and `infrastructure/`. `domain/` and `interface/<protocol>/` are optional.
- Dependencies point inward. `domain` imports only `domain` and the standard library. `application` imports `domain` and its own ports.
- Domain and application code import no cloud SDK, web framework, database driver, HTTP client or query engine.
- Another module is reached only through its public entry (`index.ts`, `index.js`, `__init__.py`).
- Only `entrypoints/<deployable>/` import `shared/adapters/*`. `main` starts the process. `composition` reads config and picks adapters.
- `generated/` comes from `contracts/` through `make gen`. Never edit it by hand. Commit it.

## Names (section 4)

- TypeScript files kebab-case: `approve-decision.ts`, `.test.ts`, `.int.test.ts`. UI components PascalCase `.tsx` in a `components/` folder.
- JavaScript files kebab-case too: `approve-decision.js`, `.test.js`, `.int.test.js`. The same rule covers `.mjs` and `.cjs`. ES modules on Node 24.
- Python and Go files snake_case. Java files PascalCase.
- A file is named after the one thing it exports.
- Use cases and commands verb first: `ApproveDecision`, `approve_decision`.
- Types PascalCase with no `I` prefix. Constants UPPER_SNAKE_CASE.
- Wire and schema fields snake_case, equal to the database column.
- Deployables: `<prod>-<name>`, `job-<name>`, `<source>-stub`. One name everywhere.
- Tables plural snake_case. IDs `<entity>_id`. Dates `_on` or `_date`. Timestamps `_at`. Indexes `<table>_<purpose>`.
- Environment variables `<PROD>_` plus UPPER_SNAKE_CASE, or `OTEL_*`. List each in `docs/conventions/naming.md`. Validate them at start and fail fast.

## Migrations (section 4, Migrations)

- `db/migrations/YYYYMMDDHHMMSS_<snake_description>.sql`, optional `.up` or `.down` before `.sql`. Take the UTC time from `date -u +%Y%m%d%H%M%S`.
- Never edit, rename or delete a merged migration. A fix is a new migration.
- A new migration sorts after the newest one on the base branch. After a rebase that breaks this, rename it with a fresh timestamp.
- Expand, then contract.

## Code (section 5)

- Domain functions take and return plain immutable values. They never read the clock or the environment. Time arrives as an argument.
- Use cases raise typed errors. The interface layer maps them to problem responses. Never a bare string error.
- A schema validator at every boundary. One config schema per entrypoint, parsed once at start.
- Money in a decimal type, never binary floating point. Dates without time stay `YYYY-MM-DD`.
- Named exports only. One exported use case per file.
- Entrypoints catch an exception once, log it with `exception.*`, record the failure and re-raise.
- Adding a dependency: commit the lockfile. `make deps-check` must pass. Pin GitHub Actions by full commit SHA.

## HTTP, errors, tracing and logs (section 4, HTTP to Logs and metrics)

- Base path `/api/v1`. Plural kebab-case nouns. An action is a POST sub-resource. DELETE answers 204.
- Probes `/livez` (never checks a dependency), `/readyz` (checks dependencies), `/healthz` (alias of `/livez`).
- Errors are `application/problem+json` with `correlation_id`. Validation items are `detail` plus `pointer` (`#/field`), or `parameter` for a query, path or header parameter.
- Lists: `limit` defaults to 50; above 200 it is lowered to 200. `cursor` in; `items` and `next_cursor` out.
- `traceparent` arrives on requests and messages and leaves on calls and published messages. The correlation ID is the trace ID.
- Logs: JSON to stdout with `ts`, `level`, `msg`, `event`, `service`, `env`, `version`, `trace_id`, `span_id`, `trace_flags`. Errors add `exception.type`, `exception.message`, `exception.stacktrace`. Identifiers only, never personal data.
- Metrics lowercase, dot-separated, starting `<prod>.`.

## Contracts and tests (sections 6 and 7)

- Change `contracts/` first, run `make gen`, commit `generated/`, implement, then extend `tests/contract/`.
- A change to an inbound adapter or a message shape carries a change under `contracts/` in the same pull request.
- A rule with fixed inputs and outputs gets a test-vector case first.
- Test names state the behaviour. No sleeps: inject the clock.
- Fixtures are synthetic. No customer or real person names, account IDs or real IP ranges.

## Git (section 4, Git)

- Branch `<type>/<scope>-<short-description>`, lowercase with hyphens.
- Commit title `type(scope): subject`, 72 characters at most. Types `feat fix refactor perf test docs build ci chore revert`. No `style`.
- The subject does not start with an upper-case letter and does not end with `.`. Breaking: `!` plus a `BREAKING CHANGE:` footer.

## Before you finish (section 8)

- Update the docs the section 8 table names: the component brief, `naming.md`, `observability.md`, `patterns.md`, an ADR.
- Run `make lint`, `make test` and `make check-standard`.

## Read the full text for

| Topic | Section |
|---|---|
| `services.json` fields, task names, `docs/conventions/` files | 1 |
| Module tree, boundary rules, job command line, frontend layout | 2 |
| Patterns: ports, repository, outbox, idempotent consumer, state machine | 3 |
| Every naming table, database, environment, HTTP, tracing, log mapping, Git, commitlint config | 4 |
| Code rules, dependencies and supply chain | 5 |
| Contract-first steps, test vectors | 6 |
| Test levels | 7 |
| Definition of done, where to document | 8 |
| Check script, modes, baseline, check ids, regexes, judgement checks, denylist | 9 |
| Language profiles: linters, type checks, money types, lockfiles | 10 |
| Single-service repositories | 11 |
| Changes from the source standard | 12 |
