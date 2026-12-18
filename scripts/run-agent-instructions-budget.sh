#!/usr/bin/env bash
# Canonical contract for agent instructions, skills, reviewers, hooks, and gh wrapper.
set -euo pipefail

proj="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec "$proj/scripts/agent-python.sh" "$proj/tools/agent-config/check.py" "$@"
