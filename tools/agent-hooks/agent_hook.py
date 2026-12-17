#!/usr/bin/env python3
"""Canonical project hooks for agentic AI.

Hook payloads are read from stdin. Payload-sensitive guards inspect `cwd`,
`tool_name`, and `tool_input`; repository-scoped lifecycle, context, and
formatting actions stay anchored to the versioned hook core's own worktree.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
from typing import Any

from merge_payload import find_merge as classify_github_action  # noqa: F401
from merge_payload import literal_rg_inspection  # noqa: F401
from merge_payload import literal_source_metadata_inspection  # noqa: F401
from merge_payload import normalized_tool
from merge_payload import shell_executes_stdin  # noqa: F401
import format_snapshot
import ota_guards
from ota_guards import (  # noqa: F401
    curl_short_option_effects,
    direct_ota_update_write,
    possible_ota_update_route,
    read_only_gate_inspection,
    read_only_ota_git_inspection,
    shell_argument_may_be_post,
    shell_client_receives_stdin,
    shell_sets_wgetrc,
    shell_syntax_tokens,
    valid_dev_ota_target,
    wget_argument_may_write,
)
import shell_guards
from shell_guards import (  # noqa: F401
    FILE_TOOLS,
    PATCH_TOOLS,
    SHELL_TOOLS,
    basename,
    command_from,
    command_tokens,
    consume_sudo_options,
    dynamic_command_token,
    effective_shell_cwd,
    effective_shell_tokens,
    expand_static_braces,
    is_exact_espsecure_sign,
    is_partitions_path,
    is_sensitive_path,
    normalize_ansi_c_quotes,
    partition_segment_is_read_only,
    partition_violation,
    patch_targets,
    path_targets,
    payload_cwd,
    resolve_static_shell_token,
    shell_dumps_credentials,
    shell_dumps_environment,
    shell_mentions_sensitive,
    shell_mentions_sensitive_env,
    shell_mentions_sensitive_token_path,
    shell_segments,
    shell_token_sets,
    shell_writes_partitions,
    token_can_resolve_partitions,
    token_can_resolve_sensitive,
    token_may_name_command,
    tool_input,
)


HOOK_ROOT = Path(__file__).resolve().parents[2]
_CURRENT_IS_ANTIGRAVITY = False
DIRECT_OTA_DENY_MESSAGE = (
    "direct OTA writes are forbidden; run scripts/production-ota-gate.py so the exact signed "
    "artifact targets either the inventory-pinned bench-only gate or the distinct bench-first "
    "production promotion gate"
)


def normalize_payload(payload: dict[str, Any]) -> dict[str, Any]:
    global _CURRENT_IS_ANTIGRAVITY
    _CURRENT_IS_ANTIGRAVITY = False
    if "toolCall" in payload and isinstance(payload["toolCall"], dict):
        payload["_is_antigravity"] = True
        _CURRENT_IS_ANTIGRAVITY = True
        tc = payload["toolCall"]
        name = normalized_tool(tc.get("name"))
        args = tc.get("args") or {}
        if not isinstance(args, dict):
            args = {}
        if name == "run_command":
            payload.setdefault("tool_name", "bash")
            payload.setdefault("tool_input", {
                "command": args.get("CommandLine", ""),
                "cwd": args.get("Cwd", ""),
            })
            if "cwd" not in payload and args.get("Cwd"):
                payload["cwd"] = args["Cwd"]
        elif name in {"replace_file_content", "multi_replace_file_content", "write_to_file"}:
            payload.setdefault("tool_name", "write" if name == "write_to_file" else "edit")
            payload.setdefault("tool_input", {"file_path": args.get("TargetFile", "")})
        elif name == "read_file":
            payload.setdefault("tool_name", "read")
            payload.setdefault("tool_input", {"file_path": args.get("Path", "")})
        elif name == "edit_file":
            payload.setdefault("tool_name", "edit")
            payload.setdefault(
                "tool_input",
                {
                    "file_path": args.get("Path", ""),
                    "old_string": args.get("Target"),
                    "new_string": args.get("Replacement"),
                    "replace_all": True,
                },
            )
        elif name == "write_file":
            payload.setdefault("tool_name", "write")
            ti: dict[str, Any] = {"file_path": args.get("Path", "")}
            if not args.get("Append") and isinstance(args.get("Content"), str):
                ti["content"] = args.get("Content")
            payload.setdefault("tool_input", ti)
        elif name == "view_file":
            payload.setdefault("tool_name", "read")
            payload.setdefault("tool_input", {"file_path": args.get("AbsolutePath", "")})
        else:
            payload.setdefault("tool_name", name)
            payload.setdefault("tool_input", args)
        if "cwd" not in payload:
            ws = payload.get("workspacePaths")
            if isinstance(ws, list) and ws and isinstance(ws[0], str):
                payload["cwd"] = ws[0]
    elif "stepIdx" in payload or "conversationId" in payload or "executionNum" in payload:
        payload["_is_antigravity"] = True
        _CURRENT_IS_ANTIGRAVITY = True
    return payload


def read_payload(*, fail_closed: bool) -> tuple[dict[str, Any] | None, str | None]:
    raw = sys.stdin.read()
    if not raw.strip():
        return (None, "hook payload is empty") if fail_closed else ({}, None)
    try:
        payload = json.loads(raw)
    except (TypeError, ValueError) as exc:
        return (None, f"hook payload is not valid JSON: {exc}") if fail_closed else ({}, None)
    if not isinstance(payload, dict):
        return (None, "hook payload must be a JSON object") if fail_closed else ({}, None)
    if "toolCall" in payload:
        global _CURRENT_IS_ANTIGRAVITY
        tc = payload["toolCall"]
        if not isinstance(tc, dict):
            _CURRENT_IS_ANTIGRAVITY = True
            return (None, "hook payload toolCall must be a JSON object") if fail_closed else ({}, None)
        raw_args = tc.get("args")
        if raw_args is not None and not isinstance(raw_args, dict):
            _CURRENT_IS_ANTIGRAVITY = True
            return (None, "hook payload toolCall.args must be a JSON object") if fail_closed else ({}, None)
    return normalize_payload(payload), None


def project_root(payload: dict[str, Any]) -> Path:
    cwd = payload_cwd(payload)
    probe = cwd if cwd.is_dir() else cwd.parent
    try:
        found = subprocess.run(
            ["git", "-C", str(probe), "rev-parse", "--show-toplevel"],
            check=True,
            capture_output=True,
            text=True,
            timeout=5,
        ).stdout.strip()
        if found:
            return Path(found).resolve(strict=False)
    except (FileNotFoundError, subprocess.SubprocessError):
        pass
    for candidate in (probe, *probe.parents):
        if (candidate / ".git").exists():
            return candidate
    return probe


def shell_injects_credential_wrapper(command: str) -> bool:
    return shell_guards.shell_injects_credential_wrapper(command, hook_root=HOOK_ROOT)


def direct_credential_wrapper_token(command: str) -> str:
    return shell_guards.direct_credential_wrapper_token(command, hook_root=HOOK_ROOT)


def policy_guard_violation(payload: dict[str, Any]) -> str | None:
    return shell_guards.policy_guard_violation(payload, hook_root=HOOK_ROOT)


def canonical_production_ota_command(payload: dict[str, Any], command: str) -> bool:
    return ota_guards.canonical_production_ota_command(payload, command, hook_root=HOOK_ROOT)


def canonical_dev_ota_command(payload: dict[str, Any], command: str) -> bool:
    return ota_guards.canonical_dev_ota_command(payload, command, hook_root=HOOK_ROOT)


def canonical_ota_source_staging(payload: dict[str, Any], command: str) -> bool:
    return ota_guards.canonical_ota_source_staging(payload, command, hook_root=HOOK_ROOT)


def aliases_canonical_ota_gate(payload: dict[str, Any], command: str,
                               script_name: str = "production-ota-gate.py") -> bool:
    return ota_guards.aliases_canonical_ota_gate(payload, command, script_name, hook_root=HOOK_ROOT)


def production_ota_violation(payload: dict[str, Any]) -> str | None:
    return ota_guards.production_ota_violation(
        payload, hook_root=HOOK_ROOT, direct_ota_message=DIRECT_OTA_DENY_MESSAGE
    )


def emit_permission(decision: str, reason: str) -> None:
    if _CURRENT_IS_ANTIGRAVITY:
        print(
            json.dumps(
                {
                    "decision": decision,
                    "reason": reason,
                },
                separators=(",", ":"),
            )
        )
    else:
        print(
            json.dumps(
                {
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": decision,
                        "permissionDecisionReason": reason,
                    }
                },
                separators=(",", ":"),
            )
        )


def guard_secrets(payload: dict[str, Any] | None, error: str | None) -> bool:
    reason = error or (policy_guard_violation(payload or {}) if payload is not None else "unknown payload error")
    if not reason:
        return False
    emit_permission(
        "deny",
        "Blocked by the repository secret guard: "
        + reason
        + ". Do not read or copy the value. The sole key-path exception is an unchained espsecure sign_data invocation.",
    )
    return True


def guard_partitions(payload: dict[str, Any], *, shell_only: bool = False) -> bool:
    if not partition_violation(payload, shell_only=shell_only):
        return False
    invariant = (
        "partitions.csv write: nvs@0x9000 offset and size must remain unchanged or an OTA can silently "
        "erase WiFi, MQTT, and X10A configuration"
    )
    emit_permission(
        "deny",
        invariant
        + ". Project hooks cannot safely express the required ask decision. Do not retry through another shell path; "
        "prepare the patch for an explicitly authorized maintainer to apply manually.",
    )
    return True


def guard_production_ota(payload: dict[str, Any]) -> bool:
    reason = production_ota_violation(payload)
    if not reason:
        return False
    emit_permission("deny", "Blocked by the role-pinned OTA gate: " + reason + ".")
    return True


def run_pre_tool_guards(args: argparse.Namespace) -> int:
    payload, error = read_payload(fail_closed=True)
    if guard_secrets(payload, error):
        return 0
    assert payload is not None
    if guard_production_ota(payload):
        return 0
    if guard_partitions(payload, shell_only=args.partition_shell_only):
        return 0
    tool = normalized_tool(payload.get("tool_name"))
    if tool in {"edit", "write"} | PATCH_TOOLS:
        targets = path_targets(payload)
        if tool in PATCH_TOOLS:
            targets.extend(patch_targets(command_from(payload)))
        eligible = {target: path for target in targets
                    if (path := eligible_format_path(HOOK_ROOT, target)) is not None}
        format_snapshot.record(payload, HOOK_ROOT, tool, tool_input(payload), command_from(payload), eligible)
    if _CURRENT_IS_ANTIGRAVITY:
        print(json.dumps({"decision": "allow"}, separators=(",", ":")))
    return 0


def eligible_format_path(root: Path, target: str) -> Path | None:
    path = Path(target).expanduser()
    if not path.is_absolute():
        path = root / path
    path = path.resolve(strict=False)
    try:
        relative = path.relative_to(root)
    except ValueError:
        return None
    parts = relative.parts
    if not parts or path.suffix not in {".cpp", ".hpp"}:
        return None
    if parts[0] == "main" and len(parts) >= 2 and parts[1] != "def":
        return path
    if parts[0] == "test":
        return path
    return None


FORMAT_HUNK_RE = re.compile(r"^@@ -[0-9]+(?:,[0-9]+)? \+([0-9]+)(?:,([0-9]+))? @@")


def format_line_ranges(root: Path, path: Path) -> list[tuple[int, int]] | None:
    """Changed-hunk report scope, usable only after the current-tool snapshot is verified.

    Mirrors tools/format/check_format.py's changed-hunk scope on purpose. The CI gate
    deliberately ratchets — "existing legacy drift outside the diff is not rewritten" — and a hook
    that ran `clang-format -i` over the WHOLE file silently did the opposite: it reflowed every
    hand-formatted line the ratchet exists to protect. Editing one line of main/mqtt_ha.cpp
    rewrote 2226, burying the real change in a diff no reviewer can read and undoing the comment
    layout CONTRIBUTING.md calls load-bearing.

    Returns None when the scope cannot be established (no git, not a work tree, unreadable diff).
    None means "format nothing": a hook that cannot tell new code from old must not rewrite either.
    An untracked file is checked whole only when its correlated pre-event proved it absent.
    """
    if not shutil.which("git"):
        return None
    try:
        relative = path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return None
    try:
        untracked = subprocess.run(
            ["git", "-c", "core.fsmonitor=false", "-C", str(root), "ls-files", "--others", "--exclude-standard", "--", relative],
            check=False, capture_output=True, text=True, timeout=10,
        )
        if untracked.returncode != 0:
            return None
        if untracked.stdout.strip():
            line_count = format_snapshot.read_source(path).count(b"\n")
            return [(1, max(1, line_count))]
        diff = subprocess.run(
            ["git", "-c", "core.fsmonitor=false", "-C", str(root), "diff", "--unified=0", "--no-color", "HEAD", "--", relative],
            check=False, capture_output=True, text=True, timeout=10,
        )
        if diff.returncode != 0:
            return None
    except (OSError, subprocess.SubprocessError):
        return None
    ranges: list[tuple[int, int]] = []
    for line in diff.stdout.splitlines():
        match = FORMAT_HUNK_RE.match(line)
        if not match:
            continue
        start = int(match.group(1))
        count = int(match.group(2)) if match.group(2) is not None else 1
        if count > 0:
            ranges.append((start, start + count - 1))
    return ranges


def run_format(_: argparse.Namespace) -> int:
    payload, _ = read_payload(fail_closed=False)
    if not payload or shutil.which("clang-format") is None:
        return 0
    tool = normalized_tool(payload.get("tool_name"))
    targets = path_targets(payload)
    if tool in PATCH_TOOLS:
        targets.extend(patch_targets(command_from(payload)))
    root = HOOK_ROOT
    eligible = {str(path): path for target in targets
                if (path := eligible_format_path(root, target)) is not None}
    evidence = format_snapshot.consume(payload, root, set(eligible))
    notices: list[str] = []
    for target, snapshot in evidence.items():
        path = eligible[target]
        if not path.is_file():
            continue
        ranges = format_line_ranges(root, path)
        if not ranges:
            # None (no scope) and [] (nothing changed) both mean: leave the file alone.
            continue
        command = ["clang-format", f"--assume-filename={path}"]
        command.extend(f"--lines={start}:{end}" for start, end in ranges)
        try:
            original = format_snapshot.read_source(path)
            if format_snapshot.digest(original) != snapshot["expected"]:
                continue
            result = subprocess.run(command, input=original, capture_output=True, check=False, timeout=10)
            # A POSIX pathname offers no atomic compare-and-write against an unrelated editor.
            # Report a proven current-tool format difference; never write the formatted contents.
            if result.returncode == 0 and result.stdout != original \
                    and format_snapshot.git(root, "rev-parse", "--verify", "HEAD") == snapshot["head"] \
                    and format_snapshot.read_source(path) == original:
                notices.append(f"agent-format: optional formatting suggestion: {path.relative_to(root)}")
        except (OSError, subprocess.SubprocessError):
            continue
    context = ("\n".join(notices) + "\nThis advisory requests no edits or verification. "
               "The user's task scope controls whether to apply a reviewed patch or run scripts/run-format-check.sh.")[:4000]
    if _CURRENT_IS_ANTIGRAVITY:
        if notices:
            sys.stderr.write(context + "\n")
        print("{}")
    elif notices:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
                          "additionalContext": context}},
                         separators=(",", ":")))
    return 0


def run_stop_logic_tests(_: argparse.Namespace) -> int:
    """Advise on verification; a Stop event does not establish edit ownership."""
    payload, _ = read_payload(fail_closed=False)
    payload = payload or {}
    if payload.get("stop_hook_active") is True or payload.get("continuationActive") is True:
        return 0
    root = HOOK_ROOT
    try:
        result = subprocess.run(
            ["git", "-c", "core.fsmonitor=false", "--no-optional-locks", "-C", str(root),
             "status", "--porcelain=v1", "--untracked-files=normal", "--", "main/", "test/"],
            check=False,
            capture_output=True,
            text=True,
            timeout=5,
        )
        if result.returncode == 0 and not result.stdout.strip():
            return 0
    except (OSError, subprocess.SubprocessError):
        pass
    message = ("Firmware/test changes may need verification. Report checks for your own changes and "
               "any unverified limits; preserve unrelated work. Stop does not run builds or claim tests passed.")
    if _CURRENT_IS_ANTIGRAVITY:
        print(message, file=sys.stderr)
    else:
        print(json.dumps({"systemMessage": message}, separators=(",", ":")))
    return 0


def emit_pr_gate_deny(reason: str) -> None:
    if _CURRENT_IS_ANTIGRAVITY:
        print(json.dumps({"decision": "deny", "reason": reason}, separators=(",", ":")))
    else:
        sys.stderr.write(reason + "\n")


def run_pr_gates(_: argparse.Namespace) -> int:
    payload, error = read_payload(fail_closed=True)
    if error:
        emit_pr_gate_deny(error)
        return 2
    raw = json.dumps(payload)
    cmd = ["bash", str(HOOK_ROOT / "tools/agent-hooks/require-pr-gates.sh")]
    result = subprocess.run(cmd, input=raw.encode("utf-8"), capture_output=True)
    if result.returncode == 0:
        if _CURRENT_IS_ANTIGRAVITY:
            print(json.dumps({"decision": "allow"}, separators=(",", ":")))
        return 0
    reason = (
        result.stderr.decode("utf-8", errors="replace").strip()
        or result.stdout.decode("utf-8", errors="replace").strip()
        or "PR review gates failed"
    )
    emit_pr_gate_deny(reason)
    return result.returncode


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    guards = subparsers.add_parser("pre-tool-guards")
    guards.add_argument("--partition-shell-only", action="store_true")
    guards.set_defaults(func=run_pre_tool_guards)
    formatter = subparsers.add_parser("format")
    formatter.set_defaults(func=run_format)
    stop_tests = subparsers.add_parser("stop-logic-tests")
    stop_tests.set_defaults(func=run_stop_logic_tests)
    pr_gates = subparsers.add_parser("pr-gates")
    pr_gates.set_defaults(func=run_pr_gates)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
