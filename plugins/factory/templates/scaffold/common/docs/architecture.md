# Architecture of {{PROD}}

This page is the map of the product. Read it first.

## Packages

| Package | Language | Path |
|---|---|---|
| {{PACKAGE}} | {{LANGUAGE}} | `{{PACKAGE_PATH}}` |

## Deployables

| Deployable | Kind | Package | Brief |
|---|---|---|---|
| {{DEPLOYABLE}} | {{KIND}} | {{PACKAGE}} | [docs/components/{{DEPLOYABLE}}.md](components/{{DEPLOYABLE}}.md) |

`services.json` lists the same deployables. Keep both in step.

## Rings

Every package has four rings. Dependencies point inward.

1. Domain: pure types and rules. It imports only domain code and the standard library.
2. Application: one use case per file, plus the ports file. It imports its own domain and its own ports.
3. Infrastructure and interface: the adapters of a module. They import the application and domain of their own module, and `shared/`.
4. Entrypoints: process start and wiring. Only entrypoints import `shared/adapters/`.

A module imports another module only through its public entry. The boundary linter of each package enforces these rules. `make lint` runs it.

## Outside systems

| System | Port | Adapter |
|---|---|---|
| System clock | `Clock` in `modules/{{FEATURE}}/application/` | `shared/adapters/clock/` |
