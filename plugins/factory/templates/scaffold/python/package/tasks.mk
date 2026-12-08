# Package tasks of {{PACKAGE}}. The root Makefile calls them.
# Run one from this folder with: make -f tasks.mk <task>
# The tools come from the package's virtual environment: uv sync creates .venv here.

VENV ?= .venv
BIN := $(VENV)/bin
CONTRACTS_SPEC ?= ../contracts/openapi.yaml

.PHONY: gen lint test test-integration

gen:
	@if [ -f "$(CONTRACTS_SPEC)" ]; then \
		$(BIN)/datamodel-codegen --input "$(CONTRACTS_SPEC)" --input-file-type openapi \
			--output-model-type pydantic_v2.BaseModel --formatters builtin --disable-timestamp \
			--output src/{{IMPORT_ROOT}}/generated/api.py; \
	else \
		echo "gen: no API description at $(CONTRACTS_SPEC). Nothing generated."; \
	fi

lint:
	$(BIN)/ruff format --check .
	$(BIN)/ruff check .
	$(BIN)/lint-imports
	$(BIN)/mypy

test:
	$(BIN)/pytest -m "not integration"

# pytest exits 5 when it collects no test. No integration test yet is not a failure.
test-integration:
	$(BIN)/pytest -m integration || [ $$? -eq 5 ]
