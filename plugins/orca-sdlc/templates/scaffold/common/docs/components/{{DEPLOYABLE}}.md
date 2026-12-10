# {{DEPLOYABLE}}

The brief of this deployable. Keep it current with its behaviour.

| Item | Value |
|---|---|
| Kind | {{KIND}} |
| Package | {{PACKAGE}} |
| Entrypoint | `{{ENTRYPOINT}}` |
| Owner | see `CODEOWNERS` |

## Purpose

Replace this line with what {{DEPLOYABLE}} does and for whom.

## Interfaces

- HTTP: none yet. The API description lives in the contracts.
- Messages: none yet.
- Schedule: none yet.

## Configuration

The config module reads these variables at start and fails fast on a missing value. `docs/conventions/naming.md` lists them.

| Variable | Meaning |
|---|---|
| `{{PROD_UPPER}}_ENV` | The environment: local, test, staging or production |
| `{{PROD_UPPER}}_SERVICE` | The deployable's name: {{DEPLOYABLE}} |
| `{{PROD_UPPER}}_VERSION` | The build's version |
| `{{PROD_UPPER}}_LOG_LEVEL` | debug, info, warn or error. Default info |
| `{{PROD_UPPER}}_TIME_ZONE` | The time zone of dates without time. Default UTC |

## Data

None yet.

## Dependencies

None yet.

## Operations

- Logs: JSON lines on stdout with the standard fields. Events: `service.started`, `service.failed`.
- Metrics: none yet.
