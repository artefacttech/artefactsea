# Task runner. Every repository of the product has these task names.
# gen, lint, test and test-integration run in each package through its tasks.mk.

PACKAGES := {{PACKAGE_PATH}}

# The API description that gen reads. In a single-service repository, point it at the
# openapi.yaml of the pinned contracts package.
CONTRACTS_SPEC := $(CURDIR)/contracts/openapi.yaml

# The migration tool command. dbmate reads the migration names of the standard as they are:
# MIGRATE := dbmate --migrations-dir db/migrations up
MIGRATE :=

.PHONY: gen lint test test-integration test-contract up migrate check-standard secrets deps-check

gen lint test test-integration:
	@for p in $(PACKAGES); do \
		$(MAKE) --no-print-directory -C $$p -f tasks.mk $@ CONTRACTS_SPEC=$(CONTRACTS_SPEC) || exit 1; \
	done

test-contract:
	@if [ -f tests/contract/tasks.mk ]; then \
		$(MAKE) --no-print-directory -C tests/contract -f tasks.mk test; \
	else \
		echo "test-contract: no contract tests yet. Add tests/contract/tasks.mk with a test task."; \
	fi

up:
	@if [ -f local/compose.yaml ]; then \
		docker compose -f local/compose.yaml up --detach --wait; \
	else \
		echo "up: nothing to start yet. Add local/compose.yaml."; \
	fi

migrate:
	@if [ -z "$$(ls db/migrations/*.sql 2>/dev/null)" ]; then \
		echo "migrate: no migrations yet."; \
	elif [ -z "$(MIGRATE)" ]; then \
		echo "migrate: set MIGRATE in the Makefile to the migration tool command." >&2; exit 1; \
	else \
		$(or $(MIGRATE),true); \
	fi

check-standard:
	@test -n "$(CLAUDE_PLUGIN_ROOT)" || { echo "check-standard: CLAUDE_PLUGIN_ROOT is not set. Run it from an orca-sdlc session." >&2; exit 1; }
	node "$(CLAUDE_PLUGIN_ROOT)/templates/standard-check.mjs"

secrets:
	@command -v gitleaks >/dev/null 2>&1 || { echo "secrets: gitleaks is not installed. Install it from https://github.com/gitleaks/gitleaks and run make secrets again." >&2; exit 1; }
	gitleaks git --redact --no-banner .

deps-check:
	@command -v osv-scanner >/dev/null 2>&1 || { echo "deps-check: osv-scanner is not installed. Install it from https://google.github.io/osv-scanner/ and run make deps-check again." >&2; exit 1; }
	osv-scanner scan source --recursive .
