# Package tasks of {{PACKAGE}}. The root Makefile calls them.
# Run one from this folder with: make -f tasks.mk <task>

CONTRACTS_SPEC ?= ../contracts/openapi.yaml

.PHONY: gen lint test test-integration

gen:
	@if [ -f "$(CONTRACTS_SPEC)" ]; then \
		npx --no openapi-typescript "$(CONTRACTS_SPEC)" --output src/generated/api.ts; \
	else \
		echo "gen: no API description at $(CONTRACTS_SPEC). Nothing generated."; \
	fi

lint:
	npm run --silent format:check
	npm run --silent lint
	npm run --silent typecheck

test:
	npm run --silent test

test-integration:
	npm run --silent test:integration
