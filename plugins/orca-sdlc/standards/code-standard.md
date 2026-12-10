# Code standard: structure and naming (orca-sdlc edition)

orca-sdlc edition. It applies to any language, framework or database tool. Scope: the code repository. Infrastructure, images and deployment are out of scope. Section 12 lists every change from the source standard, with its reason.

Placeholders: `<prod>` is the product's short lowercase code, `<PROD>` its upper-case form, `<package>` a code package with one toolchain, `<feature>` a module, `<deployable>` an entry of `services.json`.

`orca-sdlc:init` copies this file to `docs/conventions/code-standard.md` in each project. `templates/standard-check.mjs` of the plugin runs the mechanical checks of section 9. The reviewer runs the judgement checks of section 9 in the QC gate.

## 1. Repository layout

The default is a monorepo: one repository per product holds every package, the frontend, the contracts, the migrations, the contract tests and the docs. A product split into one repository per service follows section 11.

```
<repo>/
  <package>/               one folder per code package, named by role (backend/, pipeline/, worker/);
                           one language and toolchain each; a package holds several deployables
  frontend/                the user interface, when the product has one
  contracts/               API description (OpenAPI or equivalent), schemas/ for messages and
                           records, test-vectors/ for shared rule cases
  db/                      migrations/, seeds/
  local/                   the dependencies a developer starts for local runs and integration tests
  tests/contract/          black-box tests, a separate project that imports no product code
  docs/                    architecture.md, patterns.md, glossary.md, developer-guide.md,
                           adr/, components/<deployable>.md, conventions/, data/
  .orca-sdlc/              the plugin's settings and baseline, when the project uses orca-sdlc;
                           standard-check.mjs runs the checks of section 9
  scripts/
  services.json            the product code and the list of deployables (below)
  Makefile                 or another task runner: the same task names in every repo (below)
  CONTRIBUTING.md  CODEOWNERS  .editorconfig  one toolchain version file per language
```

`docs/conventions/` holds `code-standard.md` (this file), `naming.md` (environment variables and names), `observability.md` (log events and metrics), one profile `<language>.md` per language (section 10), and the optional `denylist.txt` (section 9).

`services.json` at the repository root:

```json
{
  "product": "acme",
  "layout": "monorepo",
  "contracts_version": "",
  "deployables": [
    {
      "name": "acme-api",
      "description": "Public HTTP API",
      "language": "typescript",
      "package": "backend",
      "path": "backend",
      "kind": "service",
      "entrypoints": ["backend/src/entrypoints/acme-api/main.ts"]
    }
  ]
}
```

- `product` is `<prod>`: lowercase, matching `^[a-z][a-z0-9]{1,15}$`.
- `layout` is `monorepo` or `single-service`. In `single-service`, `contracts_version` holds an exact pinned version (`^\d+\.\d+\.\d+$`) and `path` is `.` (section 11). In `monorepo`, `contracts_version` stays empty.
- `language` is `typescript`, `javascript`, `python`, `java` or `go`.
- `kind` is `service`, `job` or `stub`. The name follows section 4.
- `entrypoints` lists repository-relative paths to each start file.

Task names. Every repository has these tasks, with these names:

| Task | Runs |
|---|---|
| `gen` | regenerates each package's `generated/` from `contracts/` |
| `lint` | the format check, the linter with the boundary rules, and the type check |
| `test` | unit tests and shared test vectors |
| `test-integration` | integration tests against the local stack |
| `test-contract` | `tests/contract/` against running deployables |
| `up` | starts the local stack from `local/` |
| `migrate` | applies `db/migrations/` |
| `check-standard` | `templates/standard-check.mjs` of the orca-sdlc plugin, run as `node <plugin folder>/templates/standard-check.mjs` |
| `secrets` | the secret scanner |
| `deps-check` | OSV-Scanner over every lockfile |

## 2. Architecture

Four rings in every package: domain, application (use cases and ports), infrastructure and interface (adapters), entrypoints. Dependencies point inward. Domain and application code imports no cloud SDK, web framework, database driver, HTTP client or query engine. Each language's boundary linter enforces the rings (section 10). A change of database, provider or framework then touches adapters and entrypoints only, and unit tests run on fakes of the ports.

The dependency rule is required. The folders are not all required. Each module has `application/` with its ports file, and `infrastructure/`. `domain/` and `interface/<protocol>/` are optional. A CRUD module with no rules of its own skips `domain/`. A module that no route, consumer or command calls directly skips `interface/`.

```
<package>/
  src/
    modules/<feature>/
      domain/              optional: pure types and rules
      application/         required: one use case per file, plus the ports file
      infrastructure/      required: repositories and adapters for this feature
      interface/<protocol>/  optional: inbound adapters: http/, messages/, cli/
      <public entry>       the module's only public surface (index file, package init, exported package)
    shared/                config, logging, tracing, validation, kernel, ports/,
                           adapters/<system>/ (one folder per outside system behind a port)
    entrypoints/<deployable>/
      main                 process start
      composition          wiring: reads config, picks the adapters
      <runtime>            only when a hosting runtime needs its own start file, named after it
    generated/             code generated from contracts/, committed
  tests/                   unit/ and integration/, or next to the code where the language does that
```

- TypeScript, JavaScript, Java and Go use the tree above under `<package>/src/`.
- Python puts the tree under one import root, `<package>/src/<prod>_<package>/`: `modules/<feature>/`, `shared/`, `entrypoints/<deployable_snake>/`, `generated/`. `<deployable_snake>` is the deployable's name with `-` replaced by `_`. Every folder has `__init__.py`.
- The ports file is a file in `application/` whose base name starts with `ports`: `ports.ts`, `ports.js`, `ports.py`, `ports.go`. Java keeps one interface per file in `application/ports/` (section 10).
- Tests: TypeScript and JavaScript next to the code or in `<package>/tests/{unit,integration}/`. Python in `<package>/tests/{unit,integration}/`.

Boundary rules:
- `domain` imports only `domain` and the standard library.
- `application` imports `domain` and its own ports.
- `infrastructure` and `interface` import the `application` and `domain` of their own module, and `shared/`.
- A module imports another module only through its public entry.
- Only `entrypoints` import `shared/adapters/*`.
- Modules that share a package stay independent where the design allows; the linter config lists them.

Jobs: every job deployable also runs from one command line, `<prod>-<package> <deployable> [--date YYYY-MM-DD] [--backfill]`, so a backfill is a loop over dates.

Frontend: `app/` (shell, routes, providers), `pages/<area>/` (route pages), `features/<feature>/` (data queries and components per feature), `components/ui/` (the design-system components), `api/` (client over `generated/`), `styles/`. Server state lives in one query cache; API types come from `generated/`.

## 3. Patterns

Each pattern lives in `docs/patterns.md` with the place it is used. New code that fits one follows its shape; a new pattern gets a section there.

| Pattern | Rule |
|---|---|
| Ports and adapters | Application declares each outside need as a port (an interface, protocol or trait); infrastructure provides adapters; the entrypoint picks them. A fake per port lives next to the tests |
| One use case per action | Every action a user, schedule or message starts is one use case, verb first: `ApproveDecision`, `RunJourneyTick`, `LoadDay`. Plain input, plain result. HTTP routes, message consumers, scheduled starts and CLI commands only translate |
| Repository | One per aggregate, queries inside it. A method that must commit with another write takes a unit-of-work argument |
| Outbox | The table is its own outbox: write the row, send after commit, set `queued_at`; each run resends rows with an empty `queued_at` |
| Idempotent consumer | The business ID is the idempotency key; inserts ignore a conflict on that key as the backstop |
| State machine | Transitions are pure domain functions, tested against a shared test-vector file |
| Versioned data | Rules and mappings are rows with versions; the database freezes a version once approved; each decision stores the version it used |
| Strangler | A deployable can be rewritten in another language behind the same contracts, test vectors and contract tests |

## 4. Naming

Files and folders:

| What | Rule | Examples |
|---|---|---|
| Source files | the language's own style, written in its profile (section 10) and checked by the regexes in section 9; a file is named after the one thing it exports | `approve-decision.ts`, `approve-decision.js`, `approve_decision.py`, `ApproveDecision.java`, `approve_decision.go` |
| Test files | the language's test convention; integration tests carry a marker the runner can filter | `.test.ts` and `.int.test.ts`; `.test.js` and `.int.test.js`; `test_<module>.py` with marker `integration`; `*Test.java` and `*IT.java`; `_test.go` with build tag `integration` |
| UI components | PascalCase, one per file, in a `components/` folder | `DecisionTable.tsx` |
| Folders | lowercase; kebab-case, or snake_case where the language needs importable names | `modules/data-requests/`, `modules/data_requests/` |
| Docs | kebab-case `.md`; `docs/conventions/denylist.txt` is the one other file allowed | `mapping-versions.md` |
| ADRs | `NNNN-kebab-title.md`; `docs/adr/README.md` is the index | `0001-clean-architecture.md` |
| Migrations | UTC timestamp `YYYYMMDDHHMMSS`, `_`, a snake_case description, `.sql`; optional `.up` or `.down` before `.sql`; never edited after merge | `20261208101500_create_decisions.sql`, `20261208101500_create_decisions.up.sql` |

Identifiers:
- Follow the language's convention for variables, functions and modules.
- Types, classes, interfaces and UI components: PascalCase, with no `I` prefix or other type marker.
- Constants that never change: UPPER_SNAKE_CASE.
- Use cases and commands: verb first (`ApproveDecision`, `approve_decision`).
- Fields on the wire and in schemas: snake_case, equal to the database column, in every language.

Deployables: kebab-case, two words or more, prefixed by role: `<prod>-` for always-on services, `job-` for scheduled or data jobs, `<source>-stub` for stubs. One name everywhere: `services.json`, the entrypoint folder, the log field `service`, `docs/components/<name>.md`, the commit scope (without its prefix). Python's entrypoint folder replaces `-` with `_`.

Database:
- Schemas by purpose. Tables snake_case, plural for collections (`decisions`, `job_runs`).
- Columns snake_case; IDs `<entity>_id`; dates end `_on` or `_date`, timestamps `_at`; booleans read as a statement (`processed`); money a fixed-point decimal type.
- Indexes and constraints `<table>_<purpose>`: `journeys_one_open_per_customer`.
- Status values lowercase snake_case, listed in the column comment and the schema enum.

Migrations:
- One change per file in `db/migrations/`, named as in the table above. Take the timestamp from `date -u +%Y%m%d%H%M%S`.
- A merged migration is never edited, renamed or deleted. A fix is a new migration.
- A new migration sorts after the newest migration on the base branch. When the base branch gains a newer one first, rename yours with a fresh timestamp before merge.
- Schema changes go expand, then contract: add the new shape, move readers and writers, then drop the old shape in a later migration.
- dbmate, golang-migrate, sqlx and Atlas read this file name as it is. Configure or wrap any other tool to read it before the project adopts it, and record the choice in an ADR.

Environment variables:
- Prefix `<PROD>_`, UPPER_SNAKE_CASE. Each entrypoint validates its own set at start and fails fast on a missing value. OpenTelemetry keeps its standard names (`OTEL_*`).
- Common set: `<PROD>_ENV`, `<PROD>_SERVICE` (the deployable's name), `<PROD>_VERSION` (the build's version), `<PROD>_LOG_LEVEL`, `<PROD>_TIME_ZONE`.
- Suffixes: `_SECRET_ID` names a secret, `_URL` an address, `_DIR` a folder.
- Every variable is listed in `docs/conventions/naming.md`.

HTTP:
- Base path `/api/v1`.
- Probes outside the base path. `/livez` answers 200 while the process can serve requests. It never checks a database, queue or other service. `/readyz` answers 200 when the dependencies the process needs are reachable, and 503 otherwise. `/healthz` is an alias of `/livez`.
- Resources are plural kebab-case nouns (`/mapping-versions`); an action is a POST sub-resource (`/decisions/{decisionId}/approve`); PUT replaces; DELETE answers 204.
- Timestamps RFC 3339 UTC, dates `YYYY-MM-DD`, money a decimal string with two places.
- Errors are `application/problem+json` (RFC 9457) with `type`, `title`, `status`, `detail`, plus `correlation_id` (the trace ID). A validation error adds `errors[]`. Each item has `detail` (what is wrong, for a person) and `pointer` (a JSON Pointer into the request body, in the fragment form of the RFC example: `#/items/0/amount`). An error in a query, path or header parameter names it in `parameter` instead of `pointer`.
- Lists: cursor pagination with `limit` (default 50, at most 200) and `cursor`. A `limit` above 200 is lowered to 200, not rejected. Responses carry `items` and `next_cursor`.
- Breaking changes go to `/api/v2`; clients ignore unknown fields.
- Requests carry W3C `traceparent` in and out (below). A response may echo the trace ID in `X-Correlation-Id`.

```json
{
  "type": "https://errors.example.com/validation",
  "title": "The request is not valid",
  "status": 422,
  "detail": "2 fields failed validation",
  "correlation_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "errors": [
    { "detail": "must be a decimal string with two places", "pointer": "#/amount" },
    { "detail": "is not a cursor this API issued", "parameter": "cursor" }
  ]
}
```

Tracing:
- Every entrypoint installs the OpenTelemetry SDK with the propagators `tracecontext,baggage` (the OpenTelemetry default). Exporting spans is optional; the trace and span IDs exist either way.
- An inbound HTTP request or message continues the trace in its `traceparent`. Without a valid one, the service starts a new trace. `tracestate` passes on unchanged.
- Every outbound HTTP request and published message carries `traceparent`. A message carries it as a message header or attribute.
- Each job run starts its own trace.
- The correlation ID is the trace ID: 32 lowercase hex characters. Problem responses carry it as `correlation_id`. Logs carry it as `trace_id`.
- `X-Correlation-Id` is an optional echo on responses, for clients that cannot read trace headers. A service never reads it to set the trace.

Logs and metrics:
- JSON to stdout, one object per line, with `ts`, `level`, `msg`, `event` (stable dotted name: `decision.created`), `service`, `env`, `version`, `trace_id`, `span_id`, `trace_flags`.
- Identifiers only, never personal data. `duration_ms` on completion.
- On errors: `exception.type`, `exception.message`, `exception.stacktrace` (OpenTelemetry semantic conventions).
- Metrics lowercase, dot-separated, starting `<prod>.`, low-cardinality attributes only.

The code writes the short names. A log pipeline that speaks OpenTelemetry maps them with this table:

| Log field | OpenTelemetry name |
|---|---|
| `ts` | `Timestamp` |
| `level` | `SeverityText` |
| `msg` | `Body` |
| `event` | `EventName` |
| `service` | resource `service.name` |
| `env` | resource `deployment.environment.name` |
| `version` | resource `service.version` |
| `trace_id` | `TraceId` |
| `span_id` | `SpanId` |
| `trace_flags` | `TraceFlags` |
| `exception.type`, `exception.message`, `exception.stacktrace` | the same attribute names |

Git:
- Branches `<type>/<scope>-<short-description>`, lowercase with hyphens: `feat/orchestrator-pause-on-pending`. The regex is in section 9. Branches that match a `branch_exempt` glob are exempt: `agent/*`, `promote/*`, `dependabot/*`, `renovate/*`.
- Commit titles follow commitlint `config-conventional` with two overrides: the header is at most 72 characters, and the type list has no `style`. Types `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`, `revert`. Scope: a deployable without its prefix, or an area (`frontend`, `contracts`, `db`, `local`, `docs`, `ci`). Subject imperative, not empty, not starting with an upper-case letter, no full stop at the end. Breaking: `!` after the scope and a `BREAKING CHANGE:` footer. The coder's `test(red): ...` titles pass.
- Squash-merge to a protected `main`. One version for the product, `vMAJOR.MINOR.PATCH`.

A local commit hook uses this commitlint config:

```js
// commitlint.config.mjs
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-max-length': [2, 'always', 72],
    'type-enum': [2, 'always', ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'build', 'ci', 'chore', 'revert']],
  },
};
```

## 5. Code rules

Every language:
- Named exports only, where the language has a choice. One exported use case per file.
- Domain functions take and return plain values and never read the clock or the environment; time arrives as an argument (`as_of`, `run_date`).
- Domain values are immutable. Ports are interfaces, protocols or traits.
- Use cases raise typed errors (not found, conflict, forbidden, validation); the interface layer maps them to problem responses. Errors are never bare strings.
- A schema validator at every boundary: HTTP input, messages, job payloads, environment. One config schema per entrypoint, parsed once at start.
- Request context (trace context, user) travels implicitly through the language's context mechanism.
- Money in a decimal type, never binary floating point; dates without time stay `YYYY-MM-DD`.
- Domain plans; infrastructure renders queries.
- Entrypoints catch an exception once, log it with the standard fields and `exception.*`, record the failure, and re-raise so the host's retry applies.
- Formatter and linter run with the repo's config; type checking in strict mode where the language has one.

Dependencies and supply chain:
- Every package commits its lockfile. CI installs with the frozen command of the profile (section 10), so a lockfile that drifts from the manifest fails the install.
- `make deps-check` runs OSV-Scanner over every lockfile. A known vulnerability fails it.
- `make secrets` runs a secret scanner (Gitleaks or an equivalent). A missing tool is a failure, never a pass.
- Every GitHub Actions `uses:` pins a full 40-character commit SHA, with the version in a comment: `uses: actions/checkout@<sha> # v4.2.2`.
- A repository on GitHub runs the OpenSSF Scorecard action.

## 6. Contract first

1. Change the API description in `contracts/` or a schema in `contracts/schemas/` first.
2. Lint the contracts: API lint, schema compile, `services.json` validation.
3. The `gen` task regenerates the typed clients and server types in each package's `generated/`; commit them. CI fails when they differ from the contract (check `generated`).
4. Implement, then extend `tests/contract/`.

A change to an inbound adapter or a message shape carries its change under `contracts/` in the same pull request.

A business rule with fixed inputs and outputs gets a test-vector file (`description` plus `cases` of `name`, `input`, `expected`) that every implementation runs, in any language. Change the vector first, watch the tests fail, then change the code.

## 7. Tests

| Level | Where | Runs against |
|---|---|---|
| Unit | the language's convention (next to the code or under `tests/unit/`) | fakes of the ports |
| Shared test vectors | the unit tests of the rule | `contracts/test-vectors/*.json` |
| Integration | marked integration tests | the local stack |
| Contract (black box) | `tests/contract/` | running deployables, over HTTP, the queue and the database only; it imports no product code |
| UI unit and end to end | `frontend/` unit tests and `frontend/e2e/` | a mocked API; the production build |

Test names state the behaviour (`pauses the journey while the current step is pending`). No sleeps: inject the clock. Fixtures are synthetic data only: no customer or real person names, no real account IDs, no real IP ranges. Use the documentation address ranges `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` and `2001:db8::/32`, and the domains `example.com` and `example.org`.

## 8. Definition of done and where to document

Done when: tests cover the change at the right levels; every HTTP, message or record shape is in `contracts/`; the component brief is current; migrations go expand then contract, and each new one sorts after the newest on the base branch; logs carry the standard fields and the trace fields; `make check-standard` passes in the project's mode; CI is green.

| You add | Document it in |
|---|---|
| A deployable | `services.json`, `docs/components/<name>.md`, a pointer `README.md` in its folder, the table in `docs/architecture.md`, `CODEOWNERS` |
| A language or package | a profile in `docs/conventions/<language>.md` (section 10) and its boundary linter config |
| An HTTP endpoint or field | the API description in `contracts/`, then the component brief |
| A message or record shape | `contracts/schemas/`, then the producer's and consumer's briefs |
| A rule with fixed inputs and outputs | a case in `contracts/test-vectors/`, then the brief |
| A table, column or index | a new migration in `db/migrations/`, the briefs that read or write it |
| An adapter for an outside system | the port's module, `docs/architecture.md`, `docs/patterns.md` |
| An environment variable | the deployable's config module, `docs/conventions/naming.md` |
| A log event or metric | `docs/conventions/observability.md`, the brief |
| A dependency | the package manifest and its committed lockfile |
| A new pattern | its section in `docs/patterns.md` |
| A decision future readers will question | a new ADR in `docs/adr/` and a row in its index |
| A term a newcomer would miss | `docs/glossary.md` |

## 9. What a plugin can check

`templates/standard-check.mjs` of the orca-sdlc plugin runs the mechanical checks. The coordinator and `/orca-sdlc:init` run it as `node <plugin folder>/templates/standard-check.mjs`. `make check-standard` calls it. It needs Node 18 or later and no packages.

```
node <plugin folder>/templates/standard-check.mjs [--root <dir>] [--mode off|report|gate] [--base <ref>]
  [--checks id,id] [--json] [--out <file>] [--write-baseline]
```

Its settings live in `.orca-sdlc/standard.json`, bare or under a `standard` key. The product code comes from `services.json`.

```json
"standard": {
  "mode": "report",
  "branch_exempt": ["agent/*", "promote/*", "dependabot/*", "renovate/*"],
  "commands": { "boundaries": "make lint", "gen": "make gen", "secrets": "make secrets", "deps": "make deps-check" },
  "baseline": ".orca-sdlc/standard-baseline.json"
}
```

Modes:
- `off`: prints "standard checks off" and exits 0.
- `report`: prints every result and exits 0.
- `gate`: exits 1 when a violation is not in the baseline file. Draft profiles (Java, Go) never fail; their violations print as warnings.
- `--write-baseline` writes the current violation keys to the baseline file. A team adopting the standard on an existing repository records today's violations there, and the gate then fails only on new ones.

Mechanical checks, in the order they run:

| id | Rule |
|---|---|
| `layout` | each `modules/<feature>/` has `application/` with a ports file (Java: `application/ports/`), and `infrastructure/`; each deployable has its entrypoint folder and `docs/components/<name>.md` |
| `profiles` | each language in `services.json` has its profile doc and its boundary linter config (section 10) |
| `file-names` | the regexes below |
| `import-rings` | runs `commands.boundaries`; fails on a non-zero exit |
| `environment` | each variable read in a config module starts with `<PROD>_` or `OTEL_` and appears in `docs/conventions/naming.md`. Config modules are files under `shared/config` or named `config.ts`, `config.js`, `config.mjs`, `config.cjs`, `config.py`, `settings.py` |
| `branch` | the current branch matches the branch regex or a `branch_exempt` glob |
| `commits` | every commit title in `<base>..HEAD` follows the commit rule; skipped without `--base` |
| `generated` | runs `commands.gen`, then `git diff --exit-code -- '*/generated/*'` |
| `secrets` | runs `commands.secrets`; a missing command or tool is a failure, never a silent pass |
| `supply-chain` | runs `commands.deps`; each package with a package manifest has a committed lockfile |
| `migrations-immutable` | no file under `db/migrations/` that exists at `<base>` is modified or deleted; skipped without `--base` |
| `migrations-order` | every migration added since `<base>` sorts after the newest migration at `<base>`; skipped without `--base` |
| `contracts-pin` | single-service only: `contracts_version` is an exact version |

The `profiles` check finds each profile this way:

| Language | Profile doc | Boundary linter config counts when |
|---|---|---|
| `typescript` | `docs/conventions/typescript.md` | `<package>/eslint.config.{js,mjs,cjs,ts}` exists and contains `boundaries` |
| `javascript` | `docs/conventions/javascript.md` | `<package>/eslint.config.{js,mjs,cjs}` exists and contains `boundaries` |
| `python` | `docs/conventions/python.md` | `<package>/.importlinter` exists, or `<package>/pyproject.toml` contains `[tool.importlinter]` |
| `java` (draft) | `docs/conventions/java.md` | a file under `<package>/src/test/` contains `ArchRule` |
| `go` (draft) | `docs/conventions/go.md` | `<package>/.go-arch-lint.yml` exists, or `<package>/.golangci.yml` contains `depguard` |

Each violation is `{ "check", "path", "message", "key" }`. `key` is `check:path:message` and stays stable between runs. The markdown report has one line per check, `- <id>: PASS | FAIL | SKIP (<reason>)`, then the violations as `  - <path>: <message>`.

Regexes:

```
typescript     ^[a-z0-9]+(-[a-z0-9]+)*(\.int)?(\.test)?\.tsx?$           files under <package>/src/, generated/ skipped
ts component   ^[A-Z][A-Za-z0-9]*\.tsx$                                  files under a components/ folder
javascript     ^[a-z0-9]+(-[a-z0-9]+)*(\.int)?(\.test)?\.(js|mjs|cjs)$   files under <package>/src/, generated/ and node_modules/ skipped
python         ^[a-z0-9_]+\.py$                                          files under <package>/src/ and <package>/tests/
java           ^[A-Z][A-Za-z0-9]*\.java$
go             ^[a-z0-9_]+\.go$
adr            ^\d{4}-[a-z0-9-]+\.md$                                    docs/adr/, except README.md
doc            ^[a-z0-9]+(-[a-z0-9]+)*\.md$                              other files under docs/, except conventions/denylist.txt
migration      ^\d{14}_[a-z0-9_]+(\.(up|down))?\.sql$                    db/migrations/
branch         ^(feat|fix|refactor|perf|test|docs|build|ci|chore|revert)/[a-z0-9]+(-[a-z0-9]+)*$
commit title   ^(feat|fix|refactor|perf|test|docs|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: (?![A-Z]).*[^.]$
               and at most 72 characters in all
```

Judgement checks, for the reviewer agent (the `standard-review` skill):
- One use case per action, named verb first.
- A change to an inbound adapter or a message shape carries a change under `contracts/`.
- The component brief in `docs/components/` moved with the behaviour.
- Test names state behaviour.
- A new pattern got its section in `docs/patterns.md`.
- No customer or real person names, account IDs or IP ranges in code, fixtures or docs.
- Logs carry the standard fields and no personal data.
- Money is a decimal type.
- Domain code reads no clock or environment.

`docs/conventions/denylist.txt` is optional. It lists one term per line: customer names, product names of customers, real person names. Lines starting with `#` and blank lines are ignored. The reviewer matches each term against the added lines of the diff, ignoring case. The denylist is the one file where those terms may appear.

## 10. Language profiles

Each language gets one page, `docs/conventions/<language>.md`, with the rows below. A new language gets its profile before its first code. TypeScript, JavaScript and Python are full profiles. Java and Go are drafts: they define rules and a scaffold, and their check results are warnings that never fail a gate.

| Item | TypeScript | JavaScript | Python | Java (draft) | Go (draft) |
|---|---|---|---|---|---|
| Source root | `<package>/src/` | `<package>/src/` | `<package>/src/<prod>_<package>/` | `<package>/src/` | `<package>/src/` |
| File names | kebab-case, `^[a-z0-9]+(-[a-z0-9]+)*(\.int)?(\.test)?\.tsx?$`; components PascalCase | kebab-case `.js`, `.mjs` or `.cjs`, with `.test` and `.int.test`; the `javascript` regex in section 9 | snake_case, `^[a-z0-9_]+\.py$` | PascalCase per class, `^[A-Z][A-Za-z0-9]*\.java$` | lowercase snake_case, `^[a-z0-9_]+\.go$` |
| Public entry of a module | `index.ts` | `index.js` | `__init__.py` | the package's public classes; the rest package-private | the package's exported names; `internal/` for the rest |
| Ports | interfaces in `application/ports.ts` | JSDoc `@typedef` types, or documented objects, in `application/ports.js` | `typing.Protocol` classes in `application/ports.py` | interfaces in `application/ports/`, one per file | interfaces in `application/ports.go` |
| Boundary linter | eslint-plugin-boundaries in `<package>/eslint.config.{js,mjs,cjs,ts}` | eslint-plugin-boundaries in `<package>/eslint.config.{js,mjs,cjs}` | import-linter layers and independence contracts in `<package>/.importlinter` or `[tool.importlinter]` in `pyproject.toml` | ArchUnit `ArchRule` tests under `<package>/src/test/` | `internal/` packages plus golangci-lint `depguard` in `<package>/.golangci.yml`, or go-arch-lint in `<package>/.go-arch-lint.yml` |
| Lint and format | typescript-eslint strict type-checked, Prettier | ESLint, Prettier | ruff (lint and format) | Checkstyle or Spotless | gofmt, golangci-lint |
| Type check | `tsc --noEmit` with `strict` | none required; `tsc --noEmit` with `checkJs` over the JSDoc types where the team opts in | mypy or pyright in strict mode | the compiler | the compiler and `go vet` |
| Validation at boundaries | Zod | Zod | pydantic or jsonschema | Jakarta Bean Validation | a JSON Schema validator |
| Tests | Vitest | `node:test` or Vitest | pytest | JUnit 5 | `go test` |
| Integration marker | `.int.test.ts` | `.int.test.js` | `@pytest.mark.integration` | `*IT.java` | build tag `integration` |
| Context propagation | `AsyncLocalStorage` | `AsyncLocalStorage` | `contextvars` | the framework's request scope | `context.Context` |
| Money | a decimal library (decimal.js or big.js), never `number` | a decimal library (decimal.js or big.js), never `number` | `decimal.Decimal` | `BigDecimal` | a decimal package (shopspring/decimal) |
| Lockfile and frozen install | `package-lock.json` with `npm ci`, or `pnpm-lock.yaml` with `pnpm install --frozen-lockfile` | `package-lock.json` with `npm ci`, or `pnpm-lock.yaml` with `pnpm install --frozen-lockfile` | `uv.lock` with `uv sync --locked`, or `poetry.lock` with `poetry check --lock` | Gradle dependency locking (`gradle.lockfile`) | `go.sum` with `go mod verify` |
| Toolchain version file | `.nvmrc` | `.nvmrc` | `.python-version` | `.java-version` or the build file | `go.mod` |

Use go-arch-lint for Go when the `depguard` globs grow hard to read.

JavaScript code is ES modules on Node 24: `"type": "module"` in `package.json`, and relative imports carry the `.js` extension. A `.cjs` file is only for a tool that cannot load an ES module. A port is a JSDoc `@typedef` that names each method, or an exported object whose methods carry JSDoc. The fake of a port has the same methods.

## 11. Single-service repository

When a product keeps one service per repository, everything above applies inside each repository: the module layout, naming, code rules, tests and the language profile. Four rules change:

| Rule | Monorepo | One service per repository |
|---|---|---|
| Contracts | `contracts/` in the repository; a change and its users land in one pull request | a contracts repository or a published package, versioned; each service pins a version, and a breaking change ships as a new major version that consumers adopt one by one |
| Shared test vectors | every implementation reads `contracts/test-vectors/` | the vectors ship inside the contracts package; each service runs the pinned version's vectors |
| Version | one `vMAJOR.MINOR.PATCH` for the product | one version per repository; the contracts package carries its own |
| Commit scope | the deployable without its prefix, or an area | the module (`feat(orders): ...`) or an area (`contracts`, `db`, `docs`, `ci`) |

`services.json` sets `layout` to `single-service`, `contracts_version` to the exact pinned version (`1.4.0`, never a range), and `path` to `.` for each deployable. `package` keeps a name; Python's import root is `src/<prod>_<package>/`.

Layout of one service repository:

```
<service>/
  src/modules/<feature>/{application,infrastructure}/      required
  src/modules/<feature>/{domain,interface/<protocol>}/     optional
  src/shared/, src/entrypoints/<deployable>/, src/generated/   (from the pinned contracts version)
  tests/  db/migrations/ (when the service owns its schema)  local/  docs/
  services.json  Makefile  CONTRIBUTING.md  CODEOWNERS
```

Plugin checks in this mode: `services.json` lists this repository's deployables only; `contracts-pin` confirms the contracts version is exact; `generated` confirms `gen` output matches that version; the contract tests run against this service with the other services stubbed at their contract.

## 12. Changes from the source standard

| Rule | Source standard | orca-sdlc edition | Why | Source URL |
|---|---|---|---|---|
| Provenance line | named the source repository and asked to keep that line out of commits | removed; no client, product or team names | the plugin ships to many teams | none (plugin decision) |
| Migration names | ordered number with the tool's prefix (`V0001__init.sql`) | UTC timestamp `YYYYMMDDHHMMSS_<snake_description>.sql`, optional `.up` or `.down` | sequential numbers collide on parallel branches; Flyway Desktop, Rails, Atlas and sqlx default to timestamps | https://documentation.red-gate.com/fd/setting-your-version-numbering-162103499.html |
| Migration order | not checked | check `migrations-order`: a new migration sorts after the newest on the base branch | Flyway ignores a lower version that arrives late; Atlas lint flags non-linear additions | https://documentation.red-gate.com/fd/flyway-out-of-order-setting-277579015.html, https://atlasgo.io/versioned/lint |
| Migration immutability | stated, not checked | check `migrations-immutable` | an edited migration never reruns where it already ran; versions must stay unique | https://documentation.red-gate.com/fd/versioned-migrations-273973333.html |
| Correlation header | `X-Correlation-Id` in and out | W3C `traceparent` propagates; `correlation_id` equals the trace ID; `X-Correlation-Id` only as an optional response echo | one ID system instead of two; `tracecontext,baggage` is the OpenTelemetry default | https://www.w3.org/TR/trace-context/, https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/ |
| Trace fields in logs | `trace_id` and `span_id` when tracing is on | `trace_id`, `span_id`, `trace_flags` on every line | the OpenTelemetry log correlation spec names these three | https://opentelemetry.io/docs/specs/otel/compatibility/logging_trace_context/ |
| Error log fields | `error.type`, `error.message`, `error.stack` | `exception.type`, `exception.message`, `exception.stacktrace` | the OpenTelemetry exception conventions; `error.message` is deprecated | https://opentelemetry.io/docs/specs/semconv/exceptions/exceptions-logs/, https://opentelemetry.io/docs/specs/semconv/registry/attributes/error/ |
| Log field names | short names only | short names plus a mapping table to OpenTelemetry names | a pipeline can map them to the log data model and stable resource names | https://opentelemetry.io/docs/specs/otel/logs/data-model/, https://opentelemetry.io/docs/specs/semconv/registry/attributes/deployment/ |
| Probes | `/healthz` and `/readyz` | `/livez` and `/readyz`; `/healthz` an alias of `/livez`; liveness never checks dependencies | Kubernetes deprecated `healthz`; a liveness probe that checks dependencies causes cascading restarts | https://kubernetes.io/docs/reference/using-api/health-checks/, https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/ |
| Commit title | a raw regex; subject at most 72 characters; subject starts with `[a-z]` | commitlint `config-conventional`, header at most 72 characters, no `style` type; subject must not start with an upper-case letter | a maintained tool instead of a regex; the regex rejected subjects that start with a digit or a backtick | https://github.com/conventional-changelog/commitlint/blob/master/@commitlint/config-conventional/src/index.ts, https://www.conventionalcommits.org/en/v1.0.0/ |
| Branch exemptions | none | `agent/*`, `promote/*`, `dependabot/*`, `renovate/*` are exempt | Orca and update bots name their own branches | none (plugin decision) |
| Module layout | `domain/`, `application/`, `infrastructure/` required in every module | `application/` with a ports file and `infrastructure/` required; `domain/` and `interface/` optional; the dependency rule required | mandatory folders are ceremony for a CRUD module; the dependency rule carries the value | https://alistair.cockburn.us/hexagonal-architecture/, https://www.jimmybogard.com/vertical-slice-architecture/ |
| TypeScript boundary linter | ESLint `import/no-restricted-paths` zones | eslint-plugin-boundaries | eslint-plugin-import does not support ESLint 10 | https://registry.npmjs.org/eslint-plugin-import, https://github.com/javierbrea/eslint-plugin-boundaries |
| Go boundary linter | `depguard` | `depguard` or go-arch-lint | go-arch-lint models a component graph when depguard globs grow | https://github.com/fe3dback/go-arch-lint |
| Python import root | not fixed | `<package>/src/<prod>_<package>/` | one importable name per package, and the scaffold and the check agree on paths | none (plugin decision) |
| Supply chain | a secret scanner | OSV-Scanner on every lockfile, committed lockfiles with frozen installs, Actions pinned by SHA, OpenSSF Scorecard, the secret scanner; check `supply-chain` | the secret scanner alone left dependencies and workflows unchecked | https://google.github.io/osv-scanner/, https://docs.npmjs.com/cli/v11/commands/npm-ci, https://github.com/ossf/scorecard/blob/main/docs/checks.md |
| List `limit` | at most 200 | a `limit` above 200 is lowered to 200, not rejected | clients get a page instead of an error; Google AIP-158 coerces too | https://google.aip.dev/158 |
| Validation errors | `errors[]` without an item shape | each item has `detail` and a JSON Pointer `pointer`, or `parameter` for a query, path or header parameter | the shape of the RFC 9457 example | https://www.rfc-editor.org/rfc/rfc9457.html |
| Names in code and docs | a mechanical check | a judgement check for the reviewer, with an optional `docs/conventions/denylist.txt` | a script cannot tell a customer name from an ordinary word | none (plugin decision) |
| Java and Go profiles | starting points | drafts: rules and scaffold, warnings only, never a failing gate | no production project has proven them yet | none (plugin decision) |
| JavaScript profile | none | a full profile: ES modules on Node 24, kebab-case `.js`, `.mjs` and `.cjs` files, `index.js` entries, JSDoc ports, eslint-plugin-boundaries, ESLint and Prettier, Zod, `node:test` or Vitest, `AsyncLocalStorage`, `.nvmrc`; checks `profiles`, `file-names` and `environment` cover it | a plain JavaScript repository otherwise got almost no checks | https://nodejs.org/api/esm.html, https://nodejs.org/api/test.html, https://nodejs.org/api/async_context.html |
| Contracts pin | stated for single-service mode | check `contracts-pin` | a version range lets `gen` output drift | none (plugin decision) |
| Task names | `gen`, `lint`, `test`, `test-integration`, `test-contract`, `up`, `migrate` | adds `check-standard`, `secrets`, `deps-check` | the checks call the same names in every repository | none (plugin decision) |
| Check modes | pass or fail | `off`, `report`, `gate`, with a baseline file | an existing repository adopts the standard without a red build on day one | none (plugin decision) |
