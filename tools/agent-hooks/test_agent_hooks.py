#!/usr/bin/env python3
"""Fast in-process unit tests for agent_hook guards and Antigravity normalization."""

from __future__ import annotations

import io
import json
import os
from pathlib import Path
import shlex
import sys
import tempfile
import unittest
import subprocess
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/agent-hooks"))

import agent_hook
import merge_payload


class AgentHookFastTests(unittest.TestCase):
    def test_literal_source_metadata_does_not_execute_protected_source_arguments(self):
        self.assertIs(agent_hook.literal_source_metadata_inspection, merge_payload.literal_source_metadata_inspection)
        wrapper = "scripts/gh-with-git-credentials.sh"
        others = ["partitions.csv", "scripts/idf-docker.sh", "scripts/agent-python.sh", "scripts/dev-ota-upload.py"]
        groups = [[wrapper, "scripts/idf-docker.sh"], [wrapper, *others],
                  [*others[:2], wrapper, *others[2:]], [*others, wrapper]]
        prefixes = ("shasum -a 256 -- ", "/usr/bin/shasum -a 256 -- ", "sha256sum -- ",
                    "stat -f '%Lp %z %HT %N' -- ", "stat -c '%a %s %F %n' -- ")
        for prefix in prefixes:
            for group in groups:
                for root in ("", str(ROOT) + "/", "/tmp/public-build/"):
                    command = prefix + " ".join(root + path for path in group)
                    with self.subTest(command=command):
                        self.assertTrue(agent_hook.literal_source_metadata_inspection(command))
                        self.assertIsNone(merge_payload.find_merge(command))
                        self.assertTrue(agent_hook.read_only_gate_inspection(command))
                        self.assertFalse(agent_hook.shell_writes_partitions(command))
                        self.assertEqual(self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                                           "tool_input": {"cmd": command}}), (0, ""))

    def test_source_metadata_permission_cannot_read_secrets_or_wrap_execute_write(self):
        source = "shasum -a 256 -- scripts/dev-ota-upload.py partitions.csv scripts/gh-with-git-credentials.sh"
        for command in ("env " + source, "bash -c '" + source + "'", source + "; true",
                        source + " | sh", source + " > /tmp/out", source + "\ntrue",
                        source.replace("shasum", "/tmp/shasum"),
                        source.replace("-a 256", "--check"), source.replace("-a 256", "-ac 256"),
                        source.replace(" -- ", " "), source.replace("partitions.csv", "../partitions.csv"),
                        source.replace("partitions.csv", "$INPUT"), source + " *.py",
                        "stat -f '%N' -- scripts/dev-ota-upload.py > partitions.csv"):
            with self.subTest(command=command):
                self.assertFalse(agent_hook.literal_source_metadata_inspection(command))
                self.assertFalse(agent_hook.read_only_gate_inspection(command))
                self.assertIsNotNone(agent_hook.production_ota_violation(
                    {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": command}}))
        for secret in ("/tmp/private.pem", "/tmp/.git-credentials", "/tmp/id_rsa", "$GH_TOKEN", "${OTA_SIGNING_KEY_FILE}"):
            command = source + " " + secret
            result, output = self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                               "tool_input": {"cmd": command}})
            self.assertEqual(result, 0)
            self.assertEqual(json.loads(output)["hookSpecificOutput"]["permissionDecision"], "deny")
        for command in ("python3 -c 'open(\"partitions.csv\",\"w\").write(\"x\")'",
                        "cp replacement.csv partitions.csv", "tee partitions.csv",
                        "sed -i '1d' partitions.csv"):
            self.assertTrue(agent_hook.shell_writes_partitions(command))
        for command in ("cat scripts/gh-with-git-credentials.sh scripts/idf-docker.sh",
                        "bash scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr view 1",
                        "scripts/gh-with-git-credentials.sh stat scripts/idf-docker.sh"):
            with self.subTest(command=command):
                self.assertFalse(agent_hook.literal_source_metadata_inspection(command))
                self.assertIsNotNone(agent_hook.policy_guard_violation(
                    {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": command}}))

    def test_metadata_passes_both_native_hooks_without_pr_discovery_or_suites(self):
        wrapper = "scripts/gh-with-git-credentials.sh"
        others = ["scripts/idf-docker.sh", "scripts/agent-python.sh"]
        groups = [[wrapper, *others], [others[0], wrapper, others[1]], [*others, wrapper]]
        commands = ["stat -f '%Lp %z %HT %N' -- " + wrapper + " " + others[0]]
        for prefix in ("stat -f '%Lp %z %HT %N' -- ", "shasum -a 256 -- "):
            for group in groups:
                for root in ("", str(ROOT) + "/", "/tmp/public-build/"):
                    commands.append(prefix + " ".join(root + path for path in group))
        with tempfile.TemporaryDirectory() as temporary:
            for command in commands:
                with self.subTest(command=command):
                    payload = {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": command}}
                    self.assertEqual(self.run_pre_tool(payload), (0, ""))
                    result = self.run_offline_pr_gate(payload, Path(temporary))
                    self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))

    def test_metadata_proof_cannot_hide_github_actions_or_wrapped_read_mode_tricks(self):
        metadata = "stat -f '%N' -- scripts/gh-with-git-credentials.sh scripts/idf-docker.sh"
        commands = ["env " + metadata, "bash -c " + shlex.quote(metadata),
                    metadata + " | sh", metadata + "; gh pr merge 123", metadata + " > partitions.csv",
                    metadata.replace("stat -f", "stat --help -f"), metadata.replace(" -- ", " "),
                    metadata.replace("stat -f '%N'", "shasum --check"),
                    "scripts/gh-with-git-credentials.sh stat scripts/idf-docker.sh",
                    "gh metadata-alias scripts/gh-with-git-credentials.sh",
                    "gh api --method POST repos/0Bu/daikin-altherma-esp32/issues -f title=fixture"]
        with tempfile.TemporaryDirectory() as temporary:
            for command in commands:
                with self.subTest(command=command):
                    self.assertFalse(merge_payload.literal_source_metadata_inspection(command))
                    parsed = merge_payload.find_merge(command)
                    self.assertIsNotNone(parsed)
                    self.assertTrue(parsed["error"])
                    payload = {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": command}}
                    result, output = self.run_pre_tool(payload)
                    self.assertEqual(result, 0)
                    self.assertEqual(json.loads(output)["hookSpecificOutput"]["permissionDecision"], "deny")
                    self.assertEqual(self.run_offline_pr_gate(payload, Path(temporary)).returncode, 2)

    def run_offline_pr_gate(self, payload: dict, directory: Path) -> subprocess.CompletedProcess:
        path = directory / "payload.json"
        path.write_text(json.dumps(payload))
        environment = {key: value for key, value in os.environ.items() if not key.startswith("AGENT_")}
        # Discovery is disabled. Poisoned CI inputs also prove non-actions stop before review
        # evidence or local suites, rather than succeeding through a PR-discovery fallback.
        environment.update({"AGENT_POLICY_CI": "1", "AGENT_PR_BODY_FILE": str(directory / "must-not-read.md"),
                            "AGENT_CHANGED_FILES_FILE": str(directory / "must-not-read.txt"),
                            "AGENT_PR_HEAD_SHA": "invalid", "PYTHONDONTWRITEBYTECODE": "1"})
        return subprocess.run(["bash", str(ROOT / "tools/agent-hooks/require-pr-gates.sh"),
                               "--payload-file", str(path), "--no-discovery"], cwd=ROOT, env=environment,
                              capture_output=True, text=True, timeout=10)

    def test_literal_source_staging_is_not_an_upload_or_a_broad_git_exception(self):
        scope = " -- scripts/dev-ota-upload.py main/http_ota.cpp"
        def payload(command, cwd=ROOT):
            return {"cwd": str(cwd), "tool_name": "exec_command", "tool_input": {"cmd": command}}
        for prefix in ("git add", "git -c core.fsmonitor=false add",
                       "/usr/bin/git --no-optional-locks add"):
            command = prefix + scope
            self.assertTrue(agent_hook.canonical_ota_source_staging(payload(command), command))
            self.assertFalse(agent_hook.read_only_gate_inspection(command))
            self.assertEqual(self.run_pre_tool(payload(command)), (0, ""))
        command = "git add" + scope
        for candidate in ("env " + command, command + "; true", command + " > /tmp/staged",
                          command + "\ntrue", command.replace("git add", "git -c core.hooksPath=/tmp/hooks add"),
                          command.replace("git add", "git -C /tmp add"),
                          command.replace("git add", "git add --all"),
                          command.replace("git add", "git add --force"),
                          command.replace(" -- ", " -- . "), command + " ../outside.py",
                          command + " /tmp/outside.py", command + " .git/config",
                          command + " scripts/*.py", command + " ':(glob)**'",
                          command + " scripts/missing-source.py"):
            with self.subTest(command=candidate):
                self.assertFalse(agent_hook.canonical_ota_source_staging(payload(candidate), candidate))
                self.assertIsNotNone(agent_hook.production_ota_violation(payload(candidate)))
        self.assertFalse(agent_hook.canonical_ota_source_staging(payload(command, ROOT.parent), command))

    def test_ota_source_git_inspection_cannot_invoke_external_tools_or_write(self):
        scope = " -- scripts/dev-ota-upload.py main/http_ota.cpp"
        commands = ["git ls-files --others --exclude-standard" + scope,
                    "git -c core.fsmonitor=false --no-optional-locks ls-files" + scope,
                    "git diff --no-ext-diff --no-textconv --stat " + "a" * 40 + "..." + "b" * 40 + scope,
                    "git diff --no-ext-diff --no-textconv --numstat" + scope,
                    "git diff --no-ext-diff --no-textconv --cached --stat" + scope,
                    "git --no-pager diff --no-ext-diff --no-textconv HEAD" + scope]
        for command in commands:
            with self.subTest(command=command):
                self.assertTrue(agent_hook.read_only_gate_inspection(command))
                self.assertEqual(self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                                   "tool_input": {"cmd": command}}), (0, ""))
        for command in ("env " + commands[0], commands[0] + "; true", commands[0] + " > /tmp/out",
                        commands[1].replace("core.fsmonitor=false", "core.pager=sh"),
                        commands[3].replace("--no-textconv", "--textconv"),
                        commands[3].replace("--no-ext-diff", "--ext-diff"),
                        commands[3].replace("--numstat", "--output=/tmp/out"),
                        commands[3].replace("--numstat", "--no-index"),
                        commands[3].replace(" -- ", " --config-env=diff.external=TOOL -- ")):
            with self.subTest(command=command):
                self.assertFalse(agent_hook.read_only_gate_inspection(command))
                self.assertIsNotNone(agent_hook.production_ota_violation(
                    {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": command}}))

    def test_local_dev_upload_requires_canonical_bound_command(self):
        command = ("scripts/dev-ota-upload.py --target production --image /tmp/app.bin "
                   "--expected-app-sha256 " + "b" * 64)
        def payload(value):
            return {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": value}}
        for value in (
            command,
            command + " --execute",
            command.replace("production", "bench") + " --execute",
            command.replace("production", "192.0.2.170") + " --execute",
            command.replace("production", "daikin-altherma-esp32-ab12.local") + " --execute",
            command.replace("production", "daikin-altherma-esp32.local") +
            " --expected-mac 02:11:22:33:44:55 --execute",
            "scripts/dev-ota-upload.py --help",
        ):
            with self.subTest(allowed=value):
                self.assertTrue(agent_hook.canonical_dev_ota_command(payload(value), value))
                self.assertEqual(self.run_pre_tool(payload(value)), (0, ""))
        for value in (
            "python3 " + command,
            "env " + command,
            command + "; true",
            command + " --execute --execute",
            command + " --host unrelated.invalid",
            command + " --target bench",
            command.replace("production", "localhost"),
            command.replace("production", "daikin-altherma-esp32.local"),
            command.replace("production", "bad..host"),
            command + " --expected-mac invalid-mac",
            command.replace("/tmp/app.bin", "app.bin"),
            command.replace("b" * 64, "unknown"),
            command.replace("scripts/dev-ota-upload.py", "/tmp/dev-ota-upload.py"),
            command.replace("/tmp/app.bin", "$IMAGE"),
        ):
            with self.subTest(denied=value):
                self.assertFalse(agent_hook.canonical_dev_ota_command(payload(value), value))
                self.assertIsNotNone(agent_hook.production_ota_violation(payload(value)))
        for flag, value in (("--target", "production"), ("--expected-app-sha256", "b" * 64)):
            candidate = command.replace(" " + flag + " " + value, "")
            self.assertFalse(agent_hook.canonical_dev_ota_command(payload(candidate), candidate))
        with tempfile.TemporaryDirectory() as directory:
            copied = Path(directory) / "uploader"
            copied.write_bytes((ROOT / "scripts/dev-ota-upload.py").read_bytes())
            linked = Path(directory) / "linked"
            linked.symlink_to(ROOT / "scripts/dev-ota-upload.py")
            for path in (copied, linked):
                value = command.replace("scripts/dev-ota-upload.py", str(path))
                self.assertIsNotNone(agent_hook.production_ota_violation(payload(value)))

    def test_upload_route_shares_direct_write_evasion_protection(self):
        commands = [
            "curl --data-binary @/tmp/app.bin http://production.invalid/ota/upload",
            "curl -X POST http://production.invalid/ota/up%6coad",
            "curl -X POST http://production.invalid/ota/{upload,status}",
            "curl -X POST http://production.invalid/ota/up*",
            "curl -X POST http://production.invalid/ota/'up''load'",
            "python3 -c 'import requests; requests.post(\"http://production.invalid/ota/upload\",data=b\"x\")'",
        ]
        for command in commands:
            with self.subTest(command=command):
                self.assertTrue(agent_hook.direct_ota_update_write(command))
                result, output = self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                                    "tool_input": {"cmd": command}})
                self.assertEqual(result, 0)
                self.assertEqual(json.loads(output)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_relative_ota_self_test_requires_the_session_worktree(self):
        command = "scripts/production-ota-gate.py --self-test"
        payload = {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": command}}
        self.assertEqual(self.run_pre_tool(payload), (0, ""))

        with tempfile.TemporaryDirectory() as other_worktree:
            for worktree_payload in (
                {**payload, "cwd": other_worktree},
                {**payload, "tool_input": {"cmd": command, "workdir": other_worktree}},
            ):
                with self.subTest(payload=worktree_payload):
                    result, output = self.run_pre_tool(worktree_payload)
                    self.assertEqual(result, 0)
                    decision = json.loads(output)["hookSpecificOutput"]
                    self.assertEqual(decision["permissionDecision"], "deny")
                    self.assertIn("not a canonical direct", decision["permissionDecisionReason"])

    def test_canonical_ota_feed_and_version_are_bound_together(self):
        base = "https://0bu.github.io/daikin-altherma-esp32/"

        def command(feed, version, role="production", current="1.2.2"):
            action = "--confirm-bench bench --install-bench" if role == "bench" else \
                "--confirm-production production --execute"
            return ("scripts/production-ota-gate.py --manifest-url " + feed +
                    " --expected-source-sha " + "a" * 40 + " --expected-version " + version +
                    " --expected-app-sha256 " + "b" * 64 +
                    " --expected-current-version " + current + " " + action)

        def admitted(value):
            payload = {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": value}}
            return agent_hook.canonical_production_ota_command(payload, value)

        for role in ("bench", "production"):
            for feed, version in ((base + "manifest.json", "1.2.3"),
                                  (base + "dev/manifest.json", "1.2.3-dev.4")):
                with self.subTest(role=role, feed=feed, version=version):
                    value = command(feed, version, role)
                    self.assertTrue(admitted(value))
                    self.assertEqual(self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                                       "tool_input": {"cmd": value}}), (0, ""))
                    for prefix, suffix in (("python3 ", ""), ("env ", ""),
                                           ("", " --skip-tests"), ("", " --channel release"),
                                           ("", " --manifest-url " + feed), ("", "; true")):
                        self.assertFalse(admitted(prefix + value + suffix))
                    self.assertFalse(admitted(command(feed, version, role, current=version)))
            for feed, version in ((base + "manifest.json", "1.2.3-dev.4"),
                                  (base + "dev/manifest.json", "1.2.3"),
                                  (base + "manifest.json?source=dev", "1.2.3"),
                                  (base + "manifest.json#release", "1.2.3"),
                                  (base.replace("https:", "http:") + "manifest.json", "1.2.3"),
                                  (base.replace("0bu.github.io", "foreign.invalid") + "manifest.json", "1.2.3")):
                self.assertFalse(admitted(command(feed, version, role)))
            for version in ("01.2.3", "1.02.3", "1.2.03", "1.2.3+build", "v1.2.3", "1.2.3-rc.1"):
                self.assertFalse(admitted(command(base + "manifest.json", version, role)))
            for version in ("01.2.3-dev.4", "1.2.3-dev.04", "1.2.3-dev.4+build"):
                self.assertFalse(admitted(command(base + "dev/manifest.json", version, role)))

    def test_literal_pr_create_title_is_data_and_transport_checks_remain(self):
        for title in ("Modernize agent workflows and pre-push audits", "Document git push and cd checks",
                      "Explain gh pr merge and mergePullRequest", "User's git push guidance"):
            command = ("scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 "
                       "pr create --head agent/example --base main --title " + shlex.quote(title) +
                       " --body-file /private/tmp/body.md")
            payload = {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {"cmd": command}}
            with self.subTest(title=title), patch("sys.stdin", io.StringIO(json.dumps(payload))), \
                    patch("sys.stdout", new_callable=io.StringIO) as output:
                self.assertEqual(merge_payload.main(), 0)
                fields = output.getvalue().split("\0")
                self.assertEqual(fields[0], "gh pr create")
                self.assertEqual(fields[5], "")
            self.assertEqual(self.run_pre_tool(payload), (0, ""))
            for prefix, suffix in (("env ", ""), ("cd /tmp; ", ""), ("", "; gh api user"),
                                   ("", " > /tmp/result")):
                candidate = prefix + command + suffix
                self.assertIsNone(merge_payload.literal_pr_create_form(candidate))
                rc, out = self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                             "tool_input": {"cmd": candidate}})
                self.assertEqual(rc, 0)
                self.assertEqual(json.loads(out)["hookSpecificOutput"]["permissionDecision"], "deny")
            self.assertIsNone(merge_payload.literal_pr_create_form(command + " --fill"))
            for title in ("X;echo", "X|sh", "X&echo", "X{a,b}", "X*", "X?", "X[ab]", ";", "~", "#"):
                candidate = command.replace(shlex.quote(shlex.split(command)[10]), title)
                self.assertIsNone(merge_payload.literal_pr_create_form(candidate))
                with patch("sys.stdin", io.StringIO(json.dumps({**payload, "tool_input": {"cmd": candidate}}))), \
                        patch("sys.stdout", new_callable=io.StringIO) as output:
                    self.assertEqual(merge_payload.main(), 0)
                    self.assertTrue(output.getvalue().split("\0")[5])
            with patch("sys.stdin", io.StringIO(json.dumps({**payload, "cwd": "/tmp"}))), \
                    patch("sys.stdout", new_callable=io.StringIO) as output:
                self.assertEqual(merge_payload.main(), 0)
                self.assertIn("not the canonical repository script", output.getvalue())

    def test_runner_aliases_keep_identical_pr_action_and_lease(self):
        command = ("scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT "
                   "repos/0Bu/daikin-altherma-esp32/pulls/123/merge "
                   "-f sha=" + "a" * 40 + " -f merge_method=squash")
        actions = [command, "scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 "
                   "pr create --head agent/example --base main --title Example --body-file /private/tmp/body.md"]
        for command in actions:
            outputs = []
            for tool in ["Bash", "exec_command", "functions.exec_command", "functions::exec_command"]:
                payload = {"cwd": str(ROOT), "tool_name": tool, "tool_input": {"cmd": command}}
                with patch("sys.stdin", io.StringIO(json.dumps(payload))), patch("sys.stdout", new_callable=io.StringIO) as output:
                    self.assertEqual(merge_payload.main(), 0)
                    outputs.append(output.getvalue())
            self.assertTrue(outputs[0].startswith("gh "))
            self.assertEqual(outputs, [outputs[0]] * len(outputs))

    def test_dotted_mcp_identity_keeps_activation_block(self):
        identity = "mcp__github.server__merge_pull_request"
        for prefix in ("", "functions.", "functions::"):
            with self.subTest(prefix=prefix):
                tool = prefix + identity
                self.assertEqual(agent_hook.normalized_tool(tool), identity)
                with patch("sys.stdin", io.StringIO(json.dumps({"tool_name": tool, "tool_input": {}}))), \
                        patch("sys.stdout", new_callable=io.StringIO) as output:
                    self.assertEqual(merge_payload.main(), 0)
                    self.assertTrue(output.getvalue().split("\0")[0])

    def test_antigravity_stop_reminder_does_not_force_continuation(self):
        with patch("sys.stdin", io.StringIO('{"executionNum":1}')), \
                patch("sys.stdout", new_callable=io.StringIO) as output, \
                patch("sys.stderr", new_callable=io.StringIO) as diagnostics, \
                patch.object(agent_hook.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, stdout=" M main/example.cpp")):
            self.assertEqual(agent_hook.run_stop_logic_tests(unittest.mock.MagicMock()), 0)
            self.assertEqual(output.getvalue(), "")
            self.assertIn("does not run builds", diagnostics.getvalue())

    def test_stop_never_builds_or_blocks_for_foreign_dirty_state(self):
        for state in ["", " M main/logic/example.hpp", "M  test/test_logic.cpp", "?? main/example.cpp"]:
            for mode in ["default", "plan"]:
                with self.subTest(state=state, mode=mode), \
                        patch("sys.stdin", io.StringIO(json.dumps({"permission_mode": mode}))), \
                        patch("sys.stdout", new_callable=io.StringIO) as output, \
                        patch.object(agent_hook.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, stdout=state)) as run:
                    self.assertEqual(agent_hook.run_stop_logic_tests(unittest.mock.MagicMock()), 0)
                    self.assertEqual(run.call_count, 1)
                    self.assertEqual(run.call_args.args[0][0], "git")
                    self.assertIn("--no-optional-locks", run.call_args.args[0])
                    if state:
                        self.assertIn("does not run builds", json.loads(output.getvalue())["systemMessage"])
                        self.assertNotIn("decision", json.loads(output.getvalue()))
                    else:
                        self.assertEqual(output.getvalue(), "")

    def test_stop_git_failure_is_a_bounded_advisory(self):
        with patch("sys.stdin", io.StringIO("{}")), patch("sys.stdout", new_callable=io.StringIO) as output, \
                patch.object(agent_hook.subprocess, "run", side_effect=OSError("unavailable")):
            self.assertEqual(agent_hook.run_stop_logic_tests(unittest.mock.MagicMock()), 0)
            self.assertLess(len(output.getvalue()), 512)
            self.assertNotIn("block", output.getvalue())

    def run_pre_tool(self, payload: dict) -> tuple[int, str]:
        with patch("sys.stdin", io.StringIO(json.dumps(payload))):
            with patch("sys.stdout", new_callable=io.StringIO) as fake_out:
                args = unittest.mock.MagicMock()
                args.partition_shell_only = False
                rc = agent_hook.run_pre_tool_guards(args)
                return rc, fake_out.getvalue().strip()

    def test_antigravity_safe_command_allowed(self):
        payload = {"toolCall": {"name": "run_command", "args": {"CommandLine": "ls -la"}}}
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        self.assertEqual(json.loads(out), {"decision": "allow"})

    def test_antigravity_secret_blocked(self):
        payload = {"toolCall": {"name": "run_command", "args": {"CommandLine": "cat ota_signing_key.pem"}}}
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        data = json.loads(out)
        self.assertEqual(data["decision"], "deny")
        self.assertIn("secret guard", data["reason"])

    def test_antigravity_view_secret_blocked(self):
        payload = {"toolCall": {"name": "view_file", "args": {"AbsolutePath": "/project/ota_signing_key.pem"}}}
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        data = json.loads(out)
        self.assertEqual(data["decision"], "deny")

    def test_generic_bash_safe_command_silent(self):
        payload = {"tool_name": "Bash", "tool_input": {"command": "ls -la"}}
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        self.assertEqual(out, "")

    def test_generic_bash_secret_blocked(self):
        payload = {"tool_name": "Bash", "tool_input": {"command": "cat ota_signing_key.pem"}}
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        data = json.loads(out)
        self.assertEqual(data["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_partition_modification_blocked(self):
        payload = {"toolCall": {"name": "write_to_file", "args": {"TargetFile": "/path/partitions.csv"}}}
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        data = json.loads(out)
        self.assertEqual(data["decision"], "deny")
        self.assertIn("partitions.csv write", data["reason"])

    def test_antigravity_file_tools_covered(self):
        deny_cases = [
            {"toolCall": {"name": "read_file", "args": {"Path": "/path/ota_signing_key.pem"}}},
            {"toolCall": {"name": "edit_file", "args": {"Path": "/path/partitions.csv", "Target": "a", "Replacement": "b"}}},
            {"toolCall": {"name": "write_file", "args": {"Path": "/path/partitions.csv", "Content": "x"}}},
            {"toolCall": {"name": "write_file", "args": {"Path": "/path/secrets.env", "Content": "TOKEN=1"}}},
        ]
        for payload in deny_cases:
            with self.subTest(payload=payload):
                rc, out = self.run_pre_tool(payload)
                self.assertEqual(rc, 0)
                data = json.loads(out)
                self.assertEqual(data["decision"], "deny")

        allow_cases = [
            {"toolCall": {"name": "read_file", "args": {"Path": "/path/docs/API.md"}}},
            {"toolCall": {"name": "edit_file", "args": {"Path": "/path/docs/API.md", "Target": "a", "Replacement": "b"}}},
            {"toolCall": {"name": "write_file", "args": {"Path": "/path/docs/API.md", "Content": "x"}}},
        ]
        for payload in allow_cases:
            with self.subTest(payload=payload):
                rc, out = self.run_pre_tool(payload)
                self.assertEqual(rc, 0)
                data = json.loads(out)
                self.assertEqual(data["decision"], "allow")

    def test_direct_ota_post_blocked(self):
        payload = {"toolCall": {"name": "run_command", "args": {"CommandLine": "curl -X POST http://192.0.2.137/ota/update"}}}
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        data = json.loads(out)
        self.assertEqual(data["decision"], "deny")
        self.assertIn("role-pinned OTA gate", data["reason"])

    def test_pr_gates_non_merge_allowed(self):
        payload = {"toolCall": {"name": "run_command", "args": {"CommandLine": "git status"}}}
        with patch("sys.stdin", io.StringIO(json.dumps(payload))):
            with patch("sys.stdout", new_callable=io.StringIO) as fake_out:
                args = unittest.mock.MagicMock()
                rc = agent_hook.run_pr_gates(args)
                self.assertEqual(rc, 0)
                data = json.loads(fake_out.getvalue().strip())
                self.assertEqual(data["decision"], "allow")


    def test_pr_gates_read_only_push_text_is_not_a_push(self):
        payload = {"toolCall": {"name": "run_command", "args": {"CommandLine": 'git log --grep="a git push"'}}}
        with patch("sys.stdin", io.StringIO(json.dumps(payload))):
            with patch("sys.stdout", new_callable=io.StringIO) as fake_out:
                args = unittest.mock.MagicMock()
                rc = agent_hook.run_pr_gates(args)
                self.assertEqual(rc, 0)
                data = json.loads(fake_out.getvalue().strip())
                self.assertEqual(data["decision"], "allow")

    def test_pr_gates_fails_closed_on_malformed_or_empty_payload(self):
        bad_inputs = ["", "   \n", "{not-json", "[]", '"str"', "123", "null"]
        for raw in bad_inputs:
            for is_antigravity in (True, False):
                with self.subTest(raw=raw, is_antigravity=is_antigravity), \
                        patch.object(agent_hook, "_CURRENT_IS_ANTIGRAVITY", is_antigravity), \
                        patch("sys.stdin", io.StringIO(raw)), \
                        patch("sys.stdout", new_callable=io.StringIO) as fake_out, \
                        patch("sys.stderr", new_callable=io.StringIO) as fake_err:
                    rc = agent_hook.run_pr_gates(unittest.mock.MagicMock())
                    self.assertEqual(rc, 2)
                    if is_antigravity:
                        data = json.loads(fake_out.getvalue().strip())
                        self.assertEqual(data["decision"], "deny")
                        self.assertTrue(data["reason"])
                        self.assertEqual(fake_err.getvalue(), "")
                    else:
                        self.assertEqual(fake_out.getvalue(), "")
                        self.assertTrue(fake_err.getvalue().strip())
            with self.subTest(cli_raw=raw):
                proc = subprocess.run(
                    [sys.executable, str(ROOT / "tools/agent-hooks/agent_hook.py"), "pr-gates"],
                    input=raw,
                    text=True,
                    capture_output=True,
                    timeout=10,
                )
                self.assertEqual(proc.returncode, 2)
                self.assertNotIn("NameError", proc.stderr)
                self.assertTrue(proc.stderr.strip())

    def test_hooks_json_pr_gates_emits_single_json_on_antigravity_deny(self):
        hooks = json.loads((ROOT / ".agents/hooks.json").read_text(encoding="utf-8"))
        cmd = hooks["safety-guards"]["PreToolUse"][1]["hooks"][0]["command"]
        payload = json.dumps({"toolCall": {"name": "run_command", "args": {"CommandLine": "gh pr merge 1 --squash"}}})
        proc = subprocess.run(
            ["bash", "-c", cmd],
            cwd=str(ROOT),
            input=payload,
            text=True,
            capture_output=True,
            timeout=10,
        )
        self.assertEqual(proc.returncode, 2)
        data = json.loads(proc.stdout)
        self.assertEqual(data["decision"], "deny")
        self.assertIn("gh pr merge", data["reason"])

    def test_hooks_json_pr_gates_handles_antigravity_call_mcp_tool(self):
        hooks = json.loads((ROOT / ".agents/hooks.json").read_text(encoding="utf-8"))
        cmd = hooks["safety-guards"]["PreToolUse"][1]["hooks"][0]["command"]
        for blocked in (
            {"toolCall": {"name": "call_mcp_tool", "args": {"ServerName": "github", "ToolName": "merge_pull_request", "Arguments": {"pull_number": 1}}}},
            {"toolCall": {"name": "default_api:call_mcp_tool", "args": {"ServerName": "github", "ToolName": "merge_pull_request", "Arguments": {"pull_number": 1}}}},
            {"toolCall": {"name": "call_mcp_tool", "args": {"ServerName": "github", "ToolName": "enable_auto_merge", "Arguments": {"pull_number": 1}}}},
            {"toolCall": {"name": "call_mcp_tool", "args": {"ServerName": "github", "ToolName": "graphql", "Arguments": {"query": "mutation { mergePullRequest(input:{}) { clientMutationId } }"}}}},
            {"toolCall": {"name": "call_mcp_tool", "args": {"ServerName": "github"}}},
            {"toolCall": {"name": "call_mcp_tool", "args": "not-a-dict"}},
            {"toolCall": {"name": "run_command", "args": "gh pr merge 1"}},
            {"toolCall": "not-a-dict"},
        ):
            with self.subTest(blocked=blocked):
                proc = subprocess.run(
                    ["bash", "-c", cmd],
                    cwd=str(ROOT),
                    input=json.dumps(blocked),
                    text=True,
                    capture_output=True,
                    timeout=10,
                )
                self.assertEqual(proc.returncode, 2)
                data = json.loads(proc.stdout)
                self.assertEqual(data["decision"], "deny")
        benign = {"toolCall": {"name": "call_mcp_tool", "args": {"ServerName": "chrome-devtools", "ToolName": "list_pages", "Arguments": {}}}}
        proc = subprocess.run(
            ["bash", "-c", cmd],
            cwd=str(ROOT),
            input=json.dumps(benign),
            text=True,
            capture_output=True,
            timeout=10,
        )
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(json.loads(proc.stdout), {"decision": "allow"})

    def test_multi_replace_file_content_blocks_partitions(self):
        rc, out = self.run_pre_tool({
            "toolCall": {
                "name": "multi_replace_file_content",
                "args": {"TargetFile": str(ROOT / "partitions.csv"), "ReplacementChunks": []},
            }
        })
        self.assertEqual(rc, 0)
        self.assertEqual(json.loads(out)["decision"], "deny")

    def test_pre_tool_guards_rejects_malformed_toolcall_shapes(self):
        for malformed in (
            {"toolCall": "not-a-dict"},
            {"toolCall": {"name": "run_command", "args": "cat secret.pem"}},
        ):
            with self.subTest(malformed=malformed):
                rc, out = self.run_pre_tool(malformed)
                self.assertEqual(rc, 0)
                self.assertEqual(json.loads(out)["decision"], "deny")

    def test_native_review_source_reads_are_allowed_without_running_commands(self):
        commands = [
            "rg -n 'credential|wrapper' scripts/gh-with-git-credentials.sh",
            "rg -n '(schema|protocol|HookRun|Notification|app-server).*(json|ts)$' tools",
            "rg -n 'mergePullRequest|$literal' tools/agent-hooks/merge_payload.py",
            "pgrep -f production-ota-gate.py",
            "pgrep -f 'production-ota-gate.py'",
            "git -c core.fsmonitor=false --no-optional-locks ls-files -- AGENTS.md CONTRIBUTING.md README.md 'docs/*.md' '.agents/skills/*/SKILL.md' '.agents/agents/*.md'",
            "nl -ba scripts/production-ota-gate.py | sed -n '1140,1186p'",
            "rg -n 'expected.elf|expected_elf|app_elf_sha256|ELF|sha256|prefix|signature|verify_signature' scripts/verify-device-health.sh scripts/require-signed.sh",
            "rg -n -C 3 --glob '*.md' 'app_elf_sha256|ELF.*(prefix|SHA|hash)|CONFIG_APP_RETRIEVE_LEN_ELF_SHA' docs/ARCHITECTURE.md docs/SECURITY.md docs/FEATURES.md docs/DESIGN.md docs/README.md .agents/skills/deploy-prod/SKILL.md .agents/skills/device-triage/SKILL.md",
        ]
        with patch.object(agent_hook.subprocess, "run", side_effect=AssertionError("must not execute")):
            for command in commands:
                with self.subTest(command=command):
                    rc, out = self.run_pre_tool({"tool_name": "Bash", "tool_input": {"command": command}})
                    self.assertEqual((rc, out), (0, ""))

    def test_reader_proof_does_not_admit_execution_or_writes(self):
        commands = [
            "env rg -n 'wrapper' scripts/gh-with-git-credentials.sh",
            "rg --pre=sh 'wrapper' scripts/gh-with-git-credentials.sh",
            "rg -n 'wrapper' scripts/gh-with-git-credentials.sh; sh",
            "rg -n 'wrapper' scripts/gh-with-git-credentials.sh > /tmp/output",
            "rg -n 'wrapper' scripts/gh-with-git-credentials.sh ota_signing_key.pem",
            "rg -n 'wrapper' scripts/gh-with-git-credentials.sh .git-credentials",
            "rg -n 'wrapper' ../scripts/gh-with-git-credentials.sh",
            "pgrep -af production-ota-gate.py",
            "pgrep -lf production-ota-gate.py",
            "pgrep -f production-ota-gate.py; sh",
            "pgrep -f production-ota-gate.py | sh",
            "pgrep -f production-ota-gate.py > /tmp/output",
            "env pgrep -f production-ota-gate.py",
            "pgrep -f $GATE_NAME-production-ota-gate.py",
            "cat AGENTS.md > partitions.csv",
            "git -c alias.inspect='!sh' inspect partitions.csv",
            "git -c core.pager=sh log partitions.csv",
            "nl -ba scripts/production-ota-gate.py | sh",
            "sed -n 'e scripts/production-ota-gate.py --execute' AGENTS.md",
            "sed -n 'w /tmp/SYNTHETIC_GATE_COPY' scripts/production-ota-gate.py",
            "sed -i '1,80p' scripts/production-ota-gate.py",
            "cat scripts/production-ota-gate.py > /tmp/SYNTHETIC_GATE_COPY",
            "rg -n '--pre=sh' scripts/production-ota-gate.py",
            "rg -n 'prefix|sh' scripts/require-signed.sh | sh",
            "rg -n 'ELF.*(prefix|SHA)' docs/ARCHITECTURE.md > /tmp/output",
            "cat /tmp/@(ordinary|private).pem",
            "bash -c 'cat /tmp/@(ordinary|private).pem'",
            r"bash -O extglob -c $'rm partitions.c\x40(sv)'",
            r"bash -O extglob -c 'rm partitions.c'$'\x40''(sv)'",
            r"bash -O extglob -c $'cat /tmp/\x40(ordinary|private).pem'",
            "printf harmless | env sh",
            "bash -s",
            "sh < /tmp/script",
            "sh <<'EOF'",
            "sh <<< 'harmless'",
            "rg --hostname-bin=sh -n 'prefix|sh' scripts/production-ota-gate.py",
        ]
        with patch.object(agent_hook.subprocess, "run", side_effect=AssertionError("must not execute")):
            for command in commands:
                with self.subTest(command=command):
                    rc, out = self.run_pre_tool({"tool_name": "Bash", "tool_input": {"command": command}})
                    self.assertEqual(rc, 0)
                    self.assertEqual(json.loads(out)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_literal_query_proof_rejects_flags_wrappers_and_expansions(self):
        commands = [
            "rg -n '--pre=sh' docs/ARCHITECTURE.md",
            "rg -n 'prefix|sh' --pre=sh",
            "rg -n 'prefix|sh' ../outside.md",
            "rg -n 'prefix|sh' /tmp/outside.md",
            "rg --pre=sh 'prefix|sh' docs/ARCHITECTURE.md",
            "rg -n 'prefix|sh' docs/ARCHITECTURE.md; sh",
            "rg -n 'prefix|sh' docs/ARCHITECTURE.md\nsh",
            "env rg -n 'prefix|sh' docs/ARCHITECTURE.md",
            "bash -c \"rg -n 'prefix|sh' docs/ARCHITECTURE.md\"",
            "rg -n 'prefix|sh' $(echo docs/ARCHITECTURE.md)",
            "rg -n $'prefix|sh' docs/ARCHITECTURE.md",
            "rg -n 'prefix|sh' docs/@(ARCHITECTURE|SECURITY).md",
            "rg -n 'unterminated docs/ARCHITECTURE.md",
        ]
        for command in commands:
            with self.subTest(command=command):
                self.assertFalse(merge_payload.literal_rg_inspection(command))
        # Decoding an ANSI-C quoted token must not create reader proof absent in the raw source.
        command = "rg -n $'prefix|sh' scripts/require-signed.sh | sh"
        self.assertIsNotNone(merge_payload.find_merge(command))
        self.assertTrue(merge_payload.shell_executes_stdin("printf harmless | sh"))

    def test_harmless_globs_and_quoted_grep_patterns_allowed(self):
        allowed = [
            "rg --glob '!.git/**' -n foo",
            "find . -not -path './.git/*'",
            "wc -l .githooks/* tools/agent-config/*",
            r"git grep -n -i 'alpha\|beta' tools/agent-config/selftest.sh",
        ]
        for command in allowed:
            with self.subTest(command=command):
                rc, out = self.run_pre_tool({"tool_name": "Bash", "tool_input": {"command": command}})
                self.assertEqual((rc, out), (0, ""))

        denied = [
            "bash -c 'LD_PRELOAD=/tmp/x scripts/g[h]-with-git-credential?.sh pr view 5'",
            "env X=1 scripts/*",
            's=scripts; "$s/gh-with-git-credentials.sh" release download v1',
            'd=$(printf scripts); "$d/gh-with-git-credentials.sh" repo create x',
            "printf 'gh auth token' | bash",
            "printf 'gh auth token' | env sh",
        ]
        for command in denied:
            with self.subTest(command=command):
                rc, out = self.run_pre_tool({"tool_name": "Bash", "tool_input": {"command": command}})
                self.assertEqual(rc, 0)
                self.assertEqual(json.loads(out)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_source_reader_exception_keeps_wrapper_execution_cwd_bound(self):
        payload = {
            "cwd": "/tmp",
            "tool_name": "exec_command",
            "tool_input": {"cmd": "scripts/gh-with-git-credentials.sh repo view"},
        }
        rc, out = self.run_pre_tool(payload)
        self.assertEqual(rc, 0)
        self.assertEqual(json.loads(out)["hookSpecificOutput"]["permissionDecision"], "deny")

    def ruleset_command(self, path: Path) -> str:
        return ("gh api --hostname github.com --method PUT "
                "repos/0Bu/daikin-altherma-esp32/rulesets/20876393 --input " + shlex.quote(str(path)))

    def test_native_ruleset_update_reaches_both_hooks_without_merge_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "public-ruleset.json"
            path.write_text('{}', encoding="utf-8")
            commands = [self.ruleset_command(path),
                        "gh api --input " + shlex.quote(str(path)) +
                        " repos/0Bu/daikin-altherma-esp32/rulesets/20876393 --method PUT --hostname github.com",
                        self.ruleset_command(path).replace(" --method", " \\\n  --method")]
            for command in commands:
                action = merge_payload.find_merge(command)
                self.assertEqual(action["action"], "gh api ruleset update")
                self.assertEqual(action["error"], "")
                for tool in ("Bash", "exec_command", "functions.exec_command", "functions::exec_command"):
                    with self.subTest(tool=tool, command=command):
                        payload = {"cwd": str(ROOT), "tool_name": tool, "tool_input": {"cmd": command}}
                        with patch.object(agent_hook.subprocess, "run", side_effect=AssertionError("no child execution")):
                            rc, out = self.run_pre_tool(payload)
                        self.assertEqual((rc, out), (0, ""))
                        result = subprocess.run([str(ROOT / "tools/agent-hooks/require-pr-gates.sh")],
                                                input=json.dumps(payload), text=True, capture_output=True)
                        self.assertEqual(result.returncode, 0, result.stderr)
                payload = {"cwd": str(ROOT), "toolCall": {"name": "run_command", "args": {"CommandLine": command}}}
                rc, out = self.run_pre_tool(payload)
                self.assertEqual((rc, json.loads(out)["decision"]), (0, "allow"))
                result = subprocess.run([str(ROOT / "tools/agent-hooks/require-pr-gates.sh")],
                                        input=json.dumps(payload), text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["decision"], "allow")

    def test_native_ruleset_update_keeps_transport_and_merge_boundaries(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "public-ruleset.json"
            path.write_text('{}', encoding="utf-8")
            command = self.ruleset_command(path)
            commands = [
                command.replace("--method PUT", "--method DELETE"),
                command.replace("--method PUT", "--method POST"),
                command + " --method GET",
                command + " --hostname github.com",
                command.replace("github.com", "ghe.example"),
                command.replace("--hostname github.com ", ""),
                command.replace("--input " + shlex.quote(str(path)), "--input -"),
                command + " -F field=@" + str(path),
                command + " -H 'Authorization: synthetic-value'",
                command + " --jq '.'",
                command + " --input " + str(path),
                command.replace("/rulesets/20876393", "/rulesets/20876393?unreviewed=1"),
                command.replace("/rulesets/20876393", "/rulesets/%32%30%38%37%36%33%39%33"),
                command.replace("repos/0Bu", "https://api.github.com/repos/0Bu"),
                command.replace("/rulesets/20876393", "/git/refs/heads/main"),
                command.replace("/rulesets/20876393", "/contents/file.json"),
                command.replace("/rulesets/20876393", "/merges"),
                command.replace("/rulesets/20876393", "/releases/123"),
                command.replace("/rulesets/20876393", "/actions/workflows/build.yml/dispatches"),
                command.replace("/rulesets/20876393", "/pulls/123/merge"),
                command.replace("/rulesets/20876393", "/pulls/123/merge-async"),
                command.replace("/rulesets/20876393", "/rulesets/$RULESET"),
                "env " + command,
                "command " + command,
                "PATH=/tmp " + command,
                "c=gh; " + command.replace("gh api", "$c api"),
                "bash -c " + shlex.quote(command),
                command + "; gh api user",
                "gh api user; " + command,
                command + "\ngh api user",
                command + " > /tmp/ruleset-output.json",
            ]
            for candidate in commands:
                with self.subTest(command=candidate):
                    rc, out = self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                                 "tool_input": {"cmd": candidate}})
                    self.assertEqual(rc, 0)
                    self.assertEqual(json.loads(out)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_native_ruleset_update_rejects_unsafe_input_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            path = root / "public-ruleset.json"
            path.write_text('{}', encoding="utf-8")
            link = root / "link.json"
            link.symlink_to(path)
            parent_link = root / "linked-directory"
            parent_link.symlink_to(root, target_is_directory=True)
            hardlink = root / "hardlink.json"
            os.link(path, hardlink)
            writable = root / "writable.json"
            writable.write_text('{}', encoding="utf-8")
            writable.chmod(0o666)
            empty = root / "empty.json"
            empty.touch()
            large = root / "large.json"
            large.write_bytes(b' ' * (1024 * 1024 + 1))
            pipe = root / "pipe.json"
            os.mkfifo(pipe)
            paths = [link, parent_link / path.name, hardlink, path, writable, empty, large, pipe,
                     root / "missing.json", Path("relative.json"), root / ".." / "ruleset.json",
                     root / "private.pem", root]
            for candidate in paths:
                with self.subTest(path=candidate):
                    action = merge_payload.find_merge(self.ruleset_command(candidate))
                    self.assertTrue(action["error"])
            os.unlink(hardlink)
            with patch.object(merge_payload.os, "getuid", return_value=path.stat().st_uid + 1):
                self.assertIn("owned by the current user", merge_payload.find_merge(self.ruleset_command(path))["error"])
            sensitive = root / "credentials.json"
            sensitive.write_text('{}', encoding="utf-8")
            rc, out = self.run_pre_tool({"cwd": str(ROOT), "tool_name": "exec_command",
                                         "tool_input": {"cmd": self.ruleset_command(sensitive)}})
            self.assertEqual(rc, 0)
            self.assertEqual(json.loads(out)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_native_ruleset_update_aggregate_binds_origin_and_execution_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            path = root / "public-ruleset.json"
            path.write_text('{}', encoding="utf-8")
            command = self.ruleset_command(path)
            payloads = [
                {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {
                    "cmd": command.replace("repos/0Bu/", "repos/other/")}},
                {"cwd": str(root), "tool_name": "exec_command", "tool_input": {"cmd": command}},
                {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {
                    "cmd": command, "workdir": str(root)}},
                {"tool_name": "exec_command", "tool_input": {"cmd": command}},
                {"cwd": str(ROOT), "tool_name": "exec_command", "tool_input": {
                    "cmd": command, "workdir": str(ROOT), "cwd": str(root)}},
            ]
            for payload in payloads:
                with self.subTest(payload=payload):
                    result = subprocess.run([str(ROOT / "tools/agent-hooks/require-pr-gates.sh")],
                                            input=json.dumps(payload), text=True, capture_output=True)
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertIn("BLOCKED", result.stderr)


if __name__ == "__main__":
    unittest.main()
