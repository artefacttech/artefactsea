# Observability

Logs are JSON lines on stdout. The code standard lists the fields and their OpenTelemetry names.

## Log fields

Every line carries `ts`, `level`, `msg`, `event`, `service`, `env`, `version`, `trace_id`, `span_id` and `trace_flags`. Errors add `exception.type`, `exception.message` and `exception.stacktrace`. Logs carry identifiers only, never personal data.

## Log events

| Event | When | Fields |
|---|---|---|
| `service.started` | A deployable started | the standard fields |
| `service.failed` | A deployable stopped on an error | the standard fields and `exception.*` |

## Metrics

Metric names are lowercase, dot-separated and start with `{{PROD}}.`. Attributes have low cardinality.

| Metric | Type | Meaning |
|---|---|---|
| none yet | | |
