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

# 4. Offline push-update fail-fast ordering fixture: open PR stamp checks must run BEFORE push_checks.py,
#    while valid stamps and initial branch pushes (no open PR) still invoke push_checks.py.
fix="$tmp/push-fixture"
mkdir -p "$fix/tools/agent-hooks" "$fix/tools/release" "$fix/scripts"
cp "$root/tools/agent-hooks/require-pr-gates.sh" \
   "$root/tools/agent-hooks/pr-gate-lib.sh" \
   "$root/tools/agent-hooks/run_with_timeout.py" \
   "$fix/tools/agent-hooks/"
cat >"$fix/scripts/agent-python.sh" <<'EOF'
#!/usr/bin/env bash
exec python3 "$@"
EOF
cat >"$fix/scripts/run-agentic-setup-audit.sh" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat >"$fix/scripts/gh-with-git-credentials.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${MOCK_PR_MODE:-}" in
  no_pr)
    printf '[]\n'
    ;;
  missing_stamps)
    printf '[{"number":42,"state":"open","body":"","head":{"ref":"agent/test","sha":"%s","repo":{"full_name":"0Bu/daikin-altherma-esp32"}}}]\n' "$MOCK_SHA"
    ;;
  valid_stamps)
    printf '[{"number":42,"state":"open","body":"- [x] `$skill-audit` clean — push gate @ %s\\n- [x] `$pr-hygiene-review` clean — merge gate @ %s\\n","head":{"ref":"agent/test","sha":"%s","repo":{"full_name":"0Bu/daikin-altherma-esp32"}}}]\n' "$MOCK_SHORT_SHA" "$MOCK_SHORT_SHA" "$MOCK_SHA"
    ;;
  api_error)
    exit 1
    ;;
  *)
    echo "unexpected MOCK_PR_MODE" >&2
    exit 2
    ;;
esac
EOF
cat >"$fix/tools/release/push_checks.py" <<'EOF'
import os, pathlib, sys
pathlib.Path(os.environ["MOCK_PUSH_MARKER"]).write_text(sys.argv[1], encoding="utf-8")
EOF
chmod +x "$fix/scripts/agent-python.sh" "$fix/scripts/run-agentic-setup-audit.sh" "$fix/scripts/gh-with-git-credentials.sh"

git -C "$fix" init -q
git -C "$fix" config user.email "test@example.com"
git -C "$fix" config user.name "Test"
git -C "$fix" remote add origin https://github.com/0Bu/daikin-altherma-esp32.git
git -C "$fix" add -A
git -C "$fix" -c commit.gpgsign=false commit -q -m "fixture"
fix_sha="$(git -C "$fix" rev-parse HEAD)"
fix_short="${fix_sha:0:12}"
marker="$tmp/push-checks-ran.txt"

# 4a. Missing stamps on open PR: fails fast with both gate names, NEVER spawns push_checks.py
rm -f "$marker"
set +e
out="$(MOCK_PR_MODE=missing_stamps MOCK_SHA="$fix_sha" MOCK_SHORT_SHA="$fix_short" MOCK_PUSH_MARKER="$marker" \
  "$fix/tools/agent-hooks/require-pr-gates.sh" --push-update "$fix_sha" refs/heads/agent/test https://github.com/0Bu/daikin-altherma-esp32.git 2>&1)"
rc=$?
set -e
[ "$rc" -eq 2 ] || { echo "selftest: missing push stamps did not fail with exit 2 ($rc: $out)" >&2; exit 1; }
printf '%s' "$out" | grep -qF '$skill-audit' || { echo "selftest: missing push stamps omitted \$skill-audit ($out)" >&2; exit 1; }
printf '%s' "$out" | grep -qF '$pr-hygiene-review' || { echo "selftest: missing push stamps omitted \$pr-hygiene-review ($out)" >&2; exit 1; }
[ ! -e "$marker" ] || { echo "selftest: push_checks.py ran despite missing open-PR stamps" >&2; exit 1; }

# 4b. PR lookup error: fails fast, NEVER spawns push_checks.py
rm -f "$marker"
set +e
out="$(MOCK_PR_MODE=api_error MOCK_SHA="$fix_sha" MOCK_SHORT_SHA="$fix_short" MOCK_PUSH_MARKER="$marker" \
  "$fix/tools/agent-hooks/require-pr-gates.sh" --push-update "$fix_sha" refs/heads/agent/test https://github.com/0Bu/daikin-altherma-esp32.git 2>&1)"
rc=$?
set -e
[ "$rc" -eq 2 ] || { echo "selftest: PR lookup error did not fail with exit 2 ($rc: $out)" >&2; exit 1; }
[ ! -e "$marker" ] || { echo "selftest: push_checks.py ran despite failed PR lookup" >&2; exit 1; }

# 4c. Valid current stamps on open PR: proceeds to push_checks.py with exact SHA
rm -f "$marker"
MOCK_PR_MODE=valid_stamps MOCK_SHA="$fix_sha" MOCK_SHORT_SHA="$fix_short" MOCK_PUSH_MARKER="$marker" \
  "$fix/tools/agent-hooks/require-pr-gates.sh" --push-update "$fix_sha" refs/heads/agent/test https://github.com/0Bu/daikin-altherma-esp32.git >/dev/null
[ -f "$marker" ] && [ "$(cat "$marker")" = "$fix_sha" ] \
  || { echo "selftest: valid open-PR push did not run push_checks.py with exact SHA" >&2; exit 1; }

# 4d. Initial branch push (no open PR): still runs push_checks.py with exact SHA
rm -f "$marker"
MOCK_PR_MODE=no_pr MOCK_SHA="$fix_sha" MOCK_SHORT_SHA="$fix_short" MOCK_PUSH_MARKER="$marker" \
  "$fix/tools/agent-hooks/require-pr-gates.sh" --push-update "$fix_sha" refs/heads/agent/test https://github.com/0Bu/daikin-altherma-esp32.git >/dev/null
[ -f "$marker" ] && [ "$(cat "$marker")" = "$fix_sha" ] \
  || { echo "selftest: initial branch push did not run push_checks.py with exact SHA" >&2; exit 1; }

echo "agent-hooks selftest: PASS"
