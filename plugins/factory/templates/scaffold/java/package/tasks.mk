# Package tasks of {{PACKAGE}} (Java, draft profile). The root Makefile calls them.
# Run one from this folder with: make -f tasks.mk <task>
# GRADLE is gradle until the package has a wrapper: run gradle wrapper once, then set GRADLE := ./gradlew

GRADLE ?= gradle
CONTRACTS_SPEC ?= ../contracts/openapi.yaml

.PHONY: gen lint test test-integration

gen:
	@echo "gen: the Java draft profile has no generator yet. Add openapi-generator for $(CONTRACTS_SPEC) and record the choice in an ADR."

lint:
	$(GRADLE) --quiet compileJava compileTestJava
	$(GRADLE) --quiet test --tests "architecture.*"

test:
	$(GRADLE) --quiet test

test-integration:
	$(GRADLE) --quiet integrationTest
