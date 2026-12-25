.DEFAULT_GOAL := help
SHELL := /usr/bin/env bash

# Keep GNU Make 3.81 compatibility (stock macOS /usr/bin/make ignores .SHELLFLAGS).
# Security-critical mutation commands (espsecure signing, esptool flashing, OTA uploads,
# production-ota-gate.py, and gh-with-git-credentials.sh PR create/merge) are intentionally
# excluded so PreToolUse hooks always inspect direct, unchained, literal invocations.

CLANG_FORMAT ?= $(shell command -v clang-format-18 2>/dev/null || { [ -x /opt/homebrew/opt/llvm@18/bin/clang-format ] && echo /opt/homebrew/opt/llvm@18/bin/clang-format; } || { [ -x /usr/local/opt/llvm@18/bin/clang-format ] && echo /usr/local/opt/llvm@18/bin/clang-format; } || true)

.PHONY: help \
        test coverage fuzz runtime contracts format \
        ui browser audits \
        agent-check agent-selftest \
        check check-all build release-checks \
        hooks-install clean distclean

help: ## Show available targets
	@echo "daikin-altherma-esp32 — developer and agent entry points"
	@echo ""
	@echo "Usage: make <target> [CLANG_FORMAT=clang-format-18]"
	@echo ""
	@awk 'BEGIN {FS = ":[^#]*## "} /^[a-zA-Z0-9_-]+:[^#]*## / {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

test: ## Fast host C++17 logic tests + presenter parity (no Docker)
	./scripts/run-mock-tests.sh

coverage: ## Host logic tests with 95% line and branch-edge coverage ratchet
	./scripts/run-mock-tests.sh --coverage

fuzz: ## ASan/UBSan hostile-input and property test corpus
	./scripts/run-sanitizer-fuzz-tests.sh

runtime: ## Runtime and transport integration test suites
	./scripts/run-runtime-integration-tests.sh

contracts: ## Source contracts and public-readiness audit
	./scripts/run-contract-tests.sh

format: ## C/C++ formatting and style-config check
	@if [ -n "$(CLANG_FORMAT)" ]; then \
		CLANG_FORMAT="$(CLANG_FORMAT)" ./scripts/run-format-check.sh; \
	else \
		./scripts/run-format-check.sh; \
	fi

ui: ## Static UI checks: schematic, localization, use-cases, and GIF freshness
	@set -euo pipefail; \
	./scripts/run-schematic-audit.sh; \
	./scripts/run-ui-localization-audit.sh; \
	./scripts/run-ui-use-case-tests.sh; \
	./scripts/run-ui-gif-audit.sh

browser: ## Headless Chromium and WebKit render tests (requires Docker)
	@docker info >/dev/null 2>&1 || { echo "ERROR: Docker daemon is not running (e.g. run 'colima start')." >&2; exit 1; }
	./scripts/run-browser-render-tests.sh

audits: ## All fast non-Docker domain, docs, privacy, and agentic audits
	@set -euo pipefail; \
	./scripts/run-esp-idf-matrix-audit.sh; \
	./scripts/run-domain-audit.sh; \
	./scripts/run-description-audit.sh; \
	./scripts/run-user-docs-audit.sh; \
	./scripts/run-diagnostic-evidence-audit.sh; \
	./scripts/run-redaction-audit.sh; \
	./scripts/run-doc-entity-audit.sh; \
	./scripts/run-pr-hygiene-audit.sh; \
	./scripts/run-agentic-setup-audit.sh

agent-check: ## Fast agentic configuration, budget, and skill drift audit
	./scripts/run-agentic-setup-audit.sh

agent-selftest: ## All agentic setup, hook, policy, and skill-audit self-tests
	@set -euo pipefail; \
	./tools/agent-config/selftest.sh; \
	./tools/agent-hooks/selftest.sh; \
	./tools/agent-policy/selftest.sh; \
	./tools/skill_audit/selftest.sh

check: coverage contracts format ui audits ## Fast non-Docker pre-PR check suite

check-all: check fuzz runtime browser ## Fast checks plus fuzz, runtime, and Docker browser tests

build: ## Build ESP32-S3 firmware in the pinned ESP-IDF Docker image
	@docker info >/dev/null 2>&1 || { echo "ERROR: Docker daemon is not running (e.g. run 'colima start')." >&2; exit 1; }
	./scripts/idf-docker.sh idf.py build

release-checks: ## Run full pre-push local release checks on clean HEAD
	@set -euo pipefail; \
	head_sha="$$(git rev-parse --verify HEAD)"; \
	./scripts/agent-python.sh tools/release/push_checks.py "$$head_sha"

hooks-install: ## Activate repository-local Git pre-push hook (.githooks)
	git config --local core.hooksPath .githooks

clean: ## Remove temporary mock build and Python caches
	rm -rf build_mock
	find scripts tools test -type d -name __pycache__ -prune -exec rm -rf {} +

distclean: clean ## Also remove ESP-IDF build/, dist/, and _site/ artifacts
	rm -rf build dist _site
