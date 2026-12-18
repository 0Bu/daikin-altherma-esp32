#!/usr/bin/env bash
# Fast end-to-end self-test for daikin-altherma-esp32 agent hooks and PR/push gates.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
py="$root/scripts/agent-python.sh"
gate="$root/tools/agent-hooks/require-pr-gates.sh"

# 1. Unit self-tests for agent_hook.py and merge_payload.py
"$py" "$root/tools/agent-hooks/agent_hook.py" --self-test
"$py" "$root/tools/agent-hooks/merge_payload.py" --self-test

# 2. CI / no-discovery PR gate checks
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

head_sha="abcdef1234567890abcdef1234567890abcdef12"
short_sha="abcdef123456"

cat >"$tmp/body-ok.md" <<EOF
- [x] \`\$project-review\` clean — merge gate @ $short_sha
- [x] \`\$pr-hygiene-review\` clean — merge gate @ $short_sha
- [x] \`\$domain-review\` clean — merge gate @ $short_sha
EOF
printf 'docs/README.md\n' >"$tmp/files-docs.txt"

AGENT_POLICY_CI=1 AGENT_PR_BODY_FILE="$tmp/body-ok.md" \
  AGENT_PR_HEAD_SHA="$head_sha" AGENT_CHANGED_FILES_FILE="$tmp/files-docs.txt" \
  "$gate" --no-discovery >/dev/null

# Stale SHA must fail
sed "s/$short_sha/000000000000/g" "$tmp/body-ok.md" >"$tmp/body-stale.md"
if AGENT_POLICY_CI=1 AGENT_PR_BODY_FILE="$tmp/body-stale.md" \
  AGENT_PR_HEAD_SHA="$head_sha" AGENT_CHANGED_FILES_FILE="$tmp/files-docs.txt" \
  "$gate" --no-discovery >/dev/null 2>&1; then
  echo "selftest: stale SHA unexpectedly passed" >&2
  exit 1
fi

# Conditional heap-safety-review must fail when main/mqtt_ha.cpp changed without stamp
printf 'main/mqtt_ha.cpp\n' >"$tmp/files-heap.txt"
if AGENT_POLICY_CI=1 AGENT_PR_BODY_FILE="$tmp/body-ok.md" \
  AGENT_PR_HEAD_SHA="$head_sha" AGENT_CHANGED_FILES_FILE="$tmp/files-heap.txt" \
  "$gate" --no-discovery >/dev/null 2>&1; then
  echo "selftest: missing conditional heap-safety-review unexpectedly passed" >&2
  exit 1
fi

# Non-merge shell command passes through pr-gates
out="$(printf '{"toolCall":{"name":"run_command","args":{"CommandLine":"git status"}}}' \
  | "$py" "$root/tools/agent-hooks/agent_hook.py" pr-gates)"
[ "$out" = '{"decision":"allow"}' ] || { echo "selftest: benign command denied: $out" >&2; exit 1; }

# Bare gh pr merge is denied by pr-gates with exit 0 so Antigravity honors the deny instead of failing open
set +e
out="$(printf '{"toolCall":{"name":"run_command","args":{"CommandLine":"gh pr merge 1 --squash"}}}' \
  | "$py" "$root/tools/agent-hooks/agent_hook.py" pr-gates)"
rc=$?
set -e
[ "$rc" -eq 0 ] && printf '%s' "$out" | grep -q '"decision":"deny"' \
  || { echo "selftest: bare gh pr merge was not denied with exit 0 ($rc: $out)" >&2; exit 1; }

# Malformed payload to pr-gates is denied fail-closed with exit 0
set +e
out="$(printf 'not-json' | "$py" "$root/tools/agent-hooks/agent_hook.py" pr-gates)"
rc=$?
set -e
[ "$rc" -eq 0 ] && printf '%s' "$out" | grep -q '"decision":"deny"' \
  || { echo "selftest: malformed pr-gates payload was not denied with exit 0 ($rc: $out)" >&2; exit 1; }

# Canonical pr create form passes pr-gates
out="$(printf '{"cwd":"%s","toolCall":{"name":"run_command","args":{"CommandLine":"scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr create --head agent/x --base main --title t --body-file /tmp/b.md"}}}' "$root" \
  | "$py" "$root/tools/agent-hooks/agent_hook.py" pr-gates)"
[ "$out" = '{"decision":"allow"}' ] || { echo "selftest: canonical pr create denied: $out" >&2; exit 1; }

# stop-logic-tests emits valid JSON with a decision field and exits 0
out="$(printf '{"terminationReason":"NO_TOOL_CALL"}' \
  | "$py" "$root/tools/agent-hooks/agent_hook.py" stop-logic-tests)"
printf '%s' "$out" | grep -q '"decision":' \
  || { echo "selftest: stop-logic-tests did not emit decision JSON ($out)" >&2; exit 1; }

# 3. Push-update gate rejects protected branch and invalid SHA
if "$gate" --push-update "$head_sha" refs/heads/main https://github.com/0Bu/daikin-altherma-esp32.git >/dev/null 2>&1; then
  echo "selftest: direct push to main unexpectedly passed" >&2
  exit 1
fi
if "$gate" --push-update notasha refs/heads/agent/test https://github.com/0Bu/daikin-altherma-esp32.git >/dev/null 2>&1; then
  echo "selftest: invalid push SHA unexpectedly passed" >&2
  exit 1
fi

echo "agent-hooks selftest: PASS"
