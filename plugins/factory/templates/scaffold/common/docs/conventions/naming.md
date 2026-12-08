# Naming

The code standard in `docs/conventions/code-standard.md` holds the full naming rules. This page lists the names of this product.

## Product

- Product code: `{{PROD}}`. Upper-case form: `{{PROD_UPPER}}`.
- Deployables: `{{PROD}}-<name>` for services, `job-<name>` for jobs, `<source>-stub` for stubs.

## Environment variables

Every variable starts with `{{PROD_UPPER}}_`. OpenTelemetry keeps its own `OTEL_*` names. Each entrypoint validates its set at start and fails fast on a missing value.

| Variable | Meaning | Required |
|---|---|---|
| `{{PROD_UPPER}}_ENV` | The environment: local, test, staging or production | yes |
| `{{PROD_UPPER}}_SERVICE` | The deployable's name, as in `services.json` | yes |
| `{{PROD_UPPER}}_VERSION` | The build's version | yes |
| `{{PROD_UPPER}}_LOG_LEVEL` | debug, info, warn or error | no, default info |
| `{{PROD_UPPER}}_TIME_ZONE` | The time zone of dates without time | no, default UTC |

Suffixes: `_SECRET_ID` names a secret, `_URL` an address, `_DIR` a folder.
