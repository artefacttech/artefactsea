# Go profile (draft)

This profile is a draft. No production project has proven it yet. The standard check prints its results as warnings and never fails a gate on them. Confirm each row when the project adopts Go, and record the choices in an ADR.

| Item | Rule |
|---|---|
| Toolchain | the Go version in `<package>/go.mod` |
| Install | `go mod download`. Commit `go.sum`. CI runs `go mod verify` |
| Source root | `<package>/src/`. Import paths start with `{{PROD}}/<package>/src/` |
| File names | lowercase snake_case, `^[a-z0-9_]+\.go$` |
| Public entry of a module | the package's exported names. `internal/` for the rest |
| Ports | interfaces in `modules/<feature>/application/ports.go` |
| Boundary linter | go-arch-lint in `<package>/.go-arch-lint.yml`, or golangci-lint `depguard` in `<package>/.golangci.yml` |
| Lint and format | gofmt, golangci-lint |
| Type check | the compiler and `go vet` |
| Validation at boundaries | a JSON Schema validator |
| Tests | `go test`. Unit tests are `*_test.go` next to the code |
| Integration marker | the build tag `integration`, and test names that start with `TestIntegration` |
| Context propagation | `context.Context` |
| Money | a decimal package (shopspring/decimal) |
| Generated code | `make gen` writes `src/generated/api.go` from `contracts/openapi.yaml` with oapi-codegen |

## Tasks

| Task | Command in the package |
|---|---|
| `make lint` | `gofmt -l`, `go vet ./...`, `go-arch-lint check` |
| `make test` | `go test ./...` |
| `make test-integration` | `go test -tags integration -run Integration ./...` |

go-arch-lint cannot tell one module from another: a rule such as "application imports its own domain" reads as "application imports any domain". The reviewer checks imports across modules.

Run the deployable with its variables set: `{{PROD_UPPER}}_ENV=local {{PROD_UPPER}}_SERVICE={{DEPLOYABLE}} {{PROD_UPPER}}_VERSION=0.0.0 go run ./src/entrypoints/{{DEPLOYABLE}}`.
