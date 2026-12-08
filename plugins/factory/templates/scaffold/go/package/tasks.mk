# Package tasks of {{PACKAGE}} (Go, draft profile). The root Makefile calls them.
# Run one from this folder with: make -f tasks.mk <task>

CONTRACTS_SPEC ?= ../contracts/openapi.yaml
OAPI_CODEGEN := github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.9.0
GO_ARCH_LINT := github.com/fe3dback/go-arch-lint@v1.19.3

.PHONY: gen lint test test-integration

gen:
	@if [ -f "$(CONTRACTS_SPEC)" ]; then \
		go run $(OAPI_CODEGEN) -generate types -package generated -o src/generated/api.go "$(CONTRACTS_SPEC)"; \
	else \
		echo "gen: no API description at $(CONTRACTS_SPEC). Nothing generated."; \
	fi

lint:
	@test -z "$$(gofmt -l .)" || { gofmt -l .; echo "lint: run gofmt -w on the files above." >&2; exit 1; }
	go vet ./...
	go run $(GO_ARCH_LINT) check

test:
	go test ./...

test-integration:
	go test -tags integration -run Integration ./...
