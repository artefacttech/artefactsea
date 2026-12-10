# Developer guide

How to build, run and change {{PROD}}.

## Set up

1. Install the toolchain of each package. Its version file sits at the repository root.
2. Install the packages with the command in `docs/conventions/{{LANGUAGE}}.md`. Commit the lockfile it writes.
3. Run `make lint test`. Both pass on a fresh checkout.

## Tasks

| Task | What it does |
|---|---|
| `make gen` | Regenerates each package's `generated/` from the API description |
| `make lint` | Format check, linter with the boundary rules, type check |
| `make test` | Unit tests and the shared test vectors |
| `make test-integration` | Integration tests against the local stack |
| `make test-contract` | `tests/contract/` against running deployables |
| `make up` | Starts the local stack from `local/` |
| `make migrate` | Applies `db/migrations/` |
| `make check-standard` | Runs the checks of the code standard |
| `make secrets` | Scans for secrets with Gitleaks |
| `make deps-check` | Scans every lockfile with OSV-Scanner |

## Add a feature

1. Create `modules/<feature>/` in the package with `application/` and `infrastructure/`.
2. Put the ports in the ports file of `application/`. Add `domain/` when the module has rules of its own.
3. Write one use case per action, named verb first. Test it with fakes of the ports.
4. Export the module's public surface from its public entry.
5. Wire the adapters in the composition file of the entrypoint.

## Add a deployable

1. Add it to `services.json`. Name it `{{PROD}}-<name>`, `job-<name>` or `<source>-stub`.
2. Add its folder under `entrypoints/` with the main file and the composition file. The language profile names the folder.
3. Write its brief in `docs/components/<name>.md` and add it to the table in `docs/architecture.md`.
4. Add its folders to `CODEOWNERS`.

## Add an environment variable

1. Read it in the config module of the package. Name it `{{PROD_UPPER}}_<NAME>`.
2. List it in `docs/conventions/naming.md`.

## Add a migration

1. Name it `<UTC timestamp>_<description>.sql`. Take the timestamp from `date -u +%Y%m%d%H%M%S`.
2. Never edit a merged migration. A fix is a new migration.
