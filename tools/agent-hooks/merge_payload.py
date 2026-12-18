#!/usr/bin/env python3
"""Classify GitHub PR create/merge/ruleset actions from a hook JSON payload.

Emits 7 NUL-delimited fields on stdout:
  action\\0selector\\0cwd\\0repo\\0host\\0parse_error\\0expected_head\\0
Exits 0 on valid payload (empty action if no guarded GitHub action); exits 2 on malformed payload.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shlex
import stat
import sys
from typing import Any
from urllib.parse import urlparse

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CANONICAL_WRAPPER = (PROJECT_ROOT / "scripts/gh-with-git-credentials.sh").resolve(strict=False)
REPO_SLUG = "0Bu/daikin-altherma-esp32"

SHELL_TOOLS = {"run_command", "bash", "exec_command", "shell", "shell_command"}
MCP_BLOCKED_RE = re.compile(
    r"(?:merge_pull_request|enable_auto_merge|enable_pull_request_auto_merge|enqueue_pull_request)",
    re.IGNORECASE,
)
GRAPHQL_MERGE_RE = re.compile(r"\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)\b")
READ_ONLY_CMDS = {"rg", "grep", "egrep", "fgrep", "cat", "head", "tail", "wc", "less", "more"}
SAFE_GIT_READS = {"diff", "show", "log", "status", "blame", "grep", "ls-files", "rev-parse"}
CHAIN_SEPS = {";", "&&", "||", "|", "|&", "&", "\n"}
SUBSHELL_SEPS = {"(", ")", "{", "}"}
GH_GLOBAL_VALUE_FLAGS = {"-R", "--repo", "-H", "--hostname"}
GH_API_VALUE_FLAGS = {
    "--hostname", "--method", "-X", "-f", "-F", "--field", "--raw-field",
    "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--cache", "-p", "--preview",
}
SHELL_INTERPRETERS = {"bash", "sh", "zsh", "dash"}


def norm_tool(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    s = raw.strip()
    if s.lower().startswith("mcp__"):
        return s.lower()
    for sep in (".", "::"):
        if sep in s:
            s = s.rsplit(sep, 1)[-1]
    return s.lower()


def extract_payload(payload: dict[str, Any]) -> tuple[str, dict[str, Any], str]:
    if "toolCall" in payload:
        tc = payload["toolCall"]
        if not isinstance(tc, dict):
            raise ValueError("toolCall must be an object")
        tool = norm_tool(tc.get("name"))
        args = tc.get("args") or {}
        if not isinstance(args, dict):
            raise ValueError("toolCall.args must be an object")
    else:
        tool = norm_tool(payload.get("tool_name"))
        args = payload.get("tool_input") or {}
        if not isinstance(args, dict):
            raise ValueError("tool_input must be an object")
    if not tool:
        raise ValueError("missing tool name")
    cwd = payload.get("cwd") or args.get("Cwd") or args.get("cwd") or ""
    if not cwd:
        ws = payload.get("workspacePaths")
        if isinstance(ws, list) and ws and isinstance(ws[0], str):
            cwd = ws[0]
    if not isinstance(cwd, str):
        raise ValueError("invalid cwd")
    workdir = args.get("workdir")
    if isinstance(workdir, str) and workdir:
        cwd = os.path.abspath(os.path.join(cwd, workdir)) if (cwd or os.path.isabs(workdir)) else ""
    return tool, args, cwd


def is_canonical_wrapper(token: str, cwd: str) -> bool:
    norm = token.replace("\\", "/")
    try:
        base = Path(cwd) if cwd else PROJECT_ROOT
        p = Path(norm)
        candidate = (p if p.is_absolute() else base / p).resolve(strict=False)
        return candidate == CANONICAL_WRAPPER
    except OSError:
        return False


def _looks_like_wrapper_name(token: str) -> bool:
    return Path(token.replace("\\", "/")).name == "gh-with-git-credentials.sh"


def _unwrap_segment(seg: list[str], cwd: str) -> tuple[list[str], bool]:
    """Strip leading env/command/wrapper/interpreter prefixes; return (effective_tokens, was_wrapped)."""
    wrapped = False
    cur = list(seg)
    while cur:
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", cur[0]):
            wrapped = True
            cur = cur[1:]
            continue
        exe = Path(cur[0]).name
        if exe == "env":
            wrapped = True
            i = 1
            split_next = False
            while i < len(cur):
                tok = cur[i]
                if tok == "--":
                    i += 1
                    break
                if tok in {"-S", "--split-string"} and i + 1 < len(cur):
                    try:
                        split_toks = shlex.split(cur[i + 1], posix=True)
                    except ValueError:
                        split_toks = cur[i + 1].split()
                    cur = split_toks + cur[i + 2 :]
                    split_next = True
                    break
                if tok.startswith("--split-string="):
                    raw_s = tok.split("=", 1)[1]
                    try:
                        split_toks = shlex.split(raw_s, posix=True)
                    except ValueError:
                        split_toks = raw_s.split()
                    cur = split_toks + cur[i + 1 :]
                    split_next = True
                    break
                if tok.startswith("-S") and len(tok) > 2:
                    raw_s = tok[2:]
                    try:
                        split_toks = shlex.split(raw_s, posix=True)
                    except ValueError:
                        split_toks = raw_s.split()
                    cur = split_toks + cur[i + 1 :]
                    split_next = True
                    break
                if tok in {"-u", "--unset", "-C", "--chdir"}:
                    i += 2
                    continue
                if tok.startswith("-") or re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", tok):
                    i += 1
                    continue
                break
            if not split_next:
                cur = cur[i:]
            continue
        if exe in {"command", "builtin", "nohup", "time"}:
            wrapped = True
            i = 1
            while i < len(cur) and cur[i].startswith("-") and cur[i] != "--":
                i += 1
            if i < len(cur) and cur[i] == "--":
                i += 1
            cur = cur[i:]
            continue
        if exe == "exec":
            wrapped = True
            i = 1
            while i < len(cur):
                tok = cur[i]
                if tok == "--":
                    i += 1
                    break
                if tok == "-a":
                    i += 2
                    continue
                if tok.startswith("-"):
                    i += 1
                    continue
                break
            cur = cur[i:]
            continue
        if exe == "nice":
            wrapped = True
            i = 1
            while i < len(cur):
                tok = cur[i]
                if tok == "--":
                    i += 1
                    break
                if tok in {"-n", "--adjustment"}:
                    i += 2
                    continue
                if tok.startswith("-"):
                    i += 1
                    continue
                break
            cur = cur[i:]
            continue
        if exe == "sudo":
            wrapped = True
            i = 1
            while i < len(cur):
                tok = cur[i]
                if tok == "--":
                    i += 1
                    break
                if tok in {"-C", "-D", "-R", "-T", "-U", "-g", "-h", "-p", "-r", "-t", "-u", "--chdir", "--close-from", "--chroot", "--group", "--host", "--other-user", "--prompt", "--role", "--type", "--user"}:
                    i += 2
                    continue
                if tok.startswith("-"):
                    i += 1
                    continue
                break
            cur = cur[i:]
            continue
        if exe == "timeout":
            wrapped = True
            i = 1
            while i < len(cur):
                tok = cur[i]
                if tok == "--":
                    i += 1
                    break
                if tok in {"-k", "--kill-after", "-s", "--signal"}:
                    i += 2
                    continue
                if tok.startswith("-"):
                    i += 1
                    continue
                break
            if i < len(cur):
                i += 1
            cur = cur[i:]
            continue
        if exe == "xargs":
            wrapped = True
            i = 1
            while i < len(cur):
                tok = cur[i]
                if tok == "--":
                    i += 1
                    break
                if tok in {"-a", "--arg-file", "-d", "--delimiter", "-E", "-e", "-I", "-i", "-L", "-l", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars"}:
                    i += 2
                    continue
                if tok.startswith("-"):
                    i += 1
                    continue
                break
            cur = cur[i:]
            continue
        if exe in SHELL_INTERPRETERS and len(cur) >= 2:
            i = 1
            while i < len(cur) and cur[i].startswith("-") and cur[i] != "--":
                i += 1
            if i < len(cur) and cur[i] == "--":
                i += 1
            if i < len(cur) and (is_canonical_wrapper(cur[i], cwd) or _looks_like_wrapper_name(cur[i])):
                wrapped = True
                cur = cur[i:]
                continue
        break
    return cur, wrapped


def _extract_nested_shell_cmd(seg: list[str]) -> str | None:
    if not seg:
        return None
    exe = Path(seg[0]).name
    if exe == "eval" and len(seg) > 1:
        return " ".join(seg[1:])
    if exe in SHELL_INTERPRETERS:
        i = 1
        while i < len(seg):
            tok = seg[i]
            if tok == "--":
                return None
            if tok in {"-o", "+o"}:
                i += 2
                continue
            if tok.startswith("-") and "c" in tok[1:]:
                if i + 1 < len(seg):
                    return seg[i + 1]
                return None
            if tok.startswith("-") or tok.startswith("+"):
                i += 1
                continue
            return None
    return None


def _expand_segments(segments: list[list[str]], cwd: str, *, force_wrapped: bool = False, depth: int = 0) -> list[tuple[list[str], bool]]:
    out: list[tuple[list[str], bool]] = []
    for raw_seg in segments:
        seg, wrapped = _unwrap_segment(raw_seg, cwd)
        is_wrapped = force_wrapped or wrapped
        if not seg:
            continue
        nested = _extract_nested_shell_cmd(seg) if depth < 5 else None
        if nested is not None:
            inner_segs = split_shell_segments(nested)
            if inner_segs is None:
                out.append(([nested], True))
            elif inner_segs:
                out.extend(_expand_segments(inner_segs, cwd, force_wrapped=True, depth=depth + 1))
            continue
        out.append((seg, is_wrapped))
    return out


def _find_gh_subcommand(tokens: list[str]) -> tuple[int, bool]:
    """Return (index_of_subcommand, had_leading_global_flags) after gh/wrapper token."""
    i = 1
    had_flags = False
    while i < len(tokens):
        tok = tokens[i]
        if tok == "--":
            i += 1
            break
        if tok in GH_GLOBAL_VALUE_FLAGS:
            had_flags = True
            i += 2
            continue
        if tok.startswith("-"):
            had_flags = True
            i += 1
            continue
        return i, had_flags
    return i, had_flags


def _normalize_shell_newlines(raw: str) -> str:
    """Replace unquoted CR/LF with ` ; ` while preserving newlines inside quotes."""
    out: list[str] = []
    in_single = False
    in_double = False
    i = 0
    while i < len(raw):
        ch = raw[i]
        if ch == "\\" and not in_single and i + 1 < len(raw):
            out.append(ch)
            out.append(raw[i + 1])
            i += 2
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
            out.append(ch)
        elif ch == '"' and not in_single:
            in_double = not in_double
            out.append(ch)
        elif not in_single and not in_double and ch in "\r\n":
            out.append(" ; ")
        else:
            out.append(ch)
        i += 1
    return "".join(out)


def split_shell_segments(cmd: str) -> list[list[str]] | None:
    norm = _normalize_shell_newlines(cmd)
    try:
        lex = shlex.shlex(norm, posix=True, punctuation_chars=";&|(){}")
        lex.whitespace_split = True
        raw_tokens = list(lex)
    except ValueError:
        return None
    segments: list[list[str]] = []
    cur: list[str] = []
    for tok in raw_tokens:
        if tok in CHAIN_SEPS:
            if cur:
                segments.append(cur)
                cur = []
        elif tok in SUBSHELL_SEPS:
            if cur:
                segments.append(cur)
                cur = []
            segments.append(["__SUBSHELL__"])
        else:
            cur.append(tok)
    if cur:
        segments.append(cur)
    return segments


def _is_read_only_segment(tokens: list[str]) -> bool:
    if not tokens:
        return True
    exe = Path(tokens[0]).name
    if exe == "rg":
        if any(t in {"--pre", "--hostname-bin"} or t.startswith(("--pre=", "--hostname-bin=")) for t in tokens[1:]):
            return False
        return True
    if exe in READ_ONLY_CMDS:
        return True
    if exe == "git":
        j = 1
        while j < len(tokens):
            t = tokens[j]
            if t == "-c" or t.startswith("-c") or t == "--config-env" or t.startswith("--config-env="):
                return False
            if t in {"-C", "--git-dir", "--work-tree", "--namespace", "--exec-path"}:
                j += 2
                continue
            if t.startswith("-"):
                j += 1
                continue
            return t in SAFE_GIT_READS
    return False


def _parse_api_merge(tokens: list[str], api_idx: int, cwd: str, *, wrapped: bool) -> dict[str, str]:
    uses_wrapper = not wrapped and api_idx == 1 and is_canonical_wrapper(tokens[0], cwd)
    args = tokens[api_idx + 1 :]
    host = ""
    method = ""
    endpoint = ""
    fields: dict[str, str] = {}
    extra_err = ""
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--hostname" and i + 1 < len(args):
            host = args[i + 1]
            i += 2
        elif a.startswith("--hostname="):
            host = a.split("=", 1)[1]
            i += 1
        elif a in {"--method", "-X"} and i + 1 < len(args):
            method = args[i + 1].upper()
            i += 2
        elif a.startswith("--method="):
            method = a.split("=", 1)[1].upper()
            i += 1
        elif a.startswith("-X") and len(a) > 2:
            method = a[2:].upper()
            i += 1
        elif a in {"-f", "-F", "--field", "--raw-field"} and i + 1 < len(args):
            kv = args[i + 1]
            if "=" not in kv:
                extra_err = f"malformed field: {kv}"
            else:
                k, v = kv.split("=", 1)
                fields[k] = v
            i += 2
        elif a.startswith(("--field=", "--raw-field=", "-f", "-F")) and "=" in a:
            kv = a.split("=", 1)[1] if a.startswith("--") else a[2:]
            k, v = kv.split("=", 1)
            fields[k] = v
            i += 1
        elif a.startswith("-"):
            extra_err = f"unsupported merge API flag: {a}"
            i += 1
        elif not endpoint:
            endpoint = a.lstrip("/")
            i += 1
        else:
            extra_err = f"unexpected merge API argument: {a}"
            i += 1

    m = re.fullmatch(r"repos/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/pulls/([0-9]+)/merge", endpoint)
    repo = m.group(1) if m else ""
    pr_num = m.group(2) if m else ""
    sha = fields.get("sha", "")
    merge_method = fields.get("merge_method", "")
    err = extra_err
    if not err and not uses_wrapper:
        err = "merge must use scripts/gh-with-git-credentials.sh for canonical REST CAS squash merge"
    if not err and host != "github.com":
        err = "merge API call requires --hostname github.com"
    if not err and method != "PUT":
        err = "merge API call requires --method PUT"
    if not err and merge_method != "squash":
        err = "merge API call requires -f merge_method=squash"
    if not err and not re.fullmatch(r"[0-9a-fA-F]{40}", sha):
        err = "merge API call requires -f sha=<40-hex>"
    if not err and set(fields) - {"sha", "merge_method", "commit_title", "commit_message"}:
        err = "unsupported merge API fields"
    return {
        "action": "gh api merge",
        "selector": pr_num,
        "repo": repo,
        "host": host,
        "error": err,
        "expected_head": sha,
    }


def _parse_ruleset_update(tokens: list[str], api_idx: int, *, wrapped: bool) -> dict[str, str] | None:
    args = tokens[api_idx + 1 :]
    endpoint = ""
    host = ""
    method = ""
    input_file = ""
    err = ""
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--hostname" and i + 1 < len(args):
            host = args[i + 1]
            i += 2
        elif a.startswith("--hostname="):
            host = a.split("=", 1)[1]
            i += 1
        elif a in {"--method", "-X"} and i + 1 < len(args):
            method = args[i + 1].upper()
            i += 2
        elif a.startswith("--method="):
            method = a.split("=", 1)[1].upper()
            i += 1
        elif a.startswith("-X") and len(a) > 2:
            method = a[2:].upper()
            i += 1
        elif a == "--input" and i + 1 < len(args):
            input_file = args[i + 1]
            i += 2
        elif a.startswith("--input="):
            input_file = a.split("=", 1)[1]
            i += 1
        elif a.startswith("-"):
            err = f"unsupported native ruleset update argument: {a}"
            i += 1
        elif not endpoint:
            endpoint = a.lstrip("/")
            i += 1
        else:
            err = f"unexpected ruleset update argument: {a}"
            i += 1
    m = re.fullmatch(r"repos/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/rulesets/([0-9]+)", endpoint)
    if not m:
        return None
    if not err and (wrapped or api_idx != 1 or tokens[0] != "gh"):
        err = "ruleset updates need direct native gh invocation"
    if not err and host != "github.com":
        err = "ruleset updates require --hostname github.com"
    if not err and (method != "PUT" or not input_file):
        err = "ruleset updates need --method PUT and --input <abs.json>"
    if not err:
        p = Path(input_file)
        if not p.is_absolute() or p.suffix != ".json" or ".." in p.parts:
            err = "ruleset input must be an absolute physical .json file"
        else:
            try:
                if any(parent.is_symlink() for parent in [p, *p.parents]):
                    err = "ruleset input must not contain symlinked path components"
                else:
                    info = p.lstat()
                    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                        err = "ruleset input must be a single-link regular JSON file"
                    elif info.st_uid != os.getuid() or info.st_mode & 0o022:
                        err = "ruleset input must be owned by the current user and not writable by others"
                    elif not 0 < info.st_size <= 1024 * 1024:
                        err = "ruleset input must contain at most 1 MiB of JSON"
            except OSError:
                err = "ruleset input file is missing or unreadable"
    return {
        "action": "gh api ruleset update",
        "selector": "",
        "repo": m.group(1),
        "host": host or "github.com",
        "error": err,
        "expected_head": "",
    }


def _scan_gh_api(args: list[str]) -> tuple[str, list[str], bool, bool]:
    """Return (endpoint, methods, has_fields_or_input, has_file_input)."""
    endpoint = ""
    methods: list[str] = []
    has_fields = False
    has_file_input = False
    i = 0
    while i < len(args):
        a = args[i]
        if a in {"--method", "-X"} and i + 1 < len(args):
            methods.append(args[i + 1].upper())
            i += 2
        elif a.startswith("--method="):
            methods.append(a.split("=", 1)[1].upper())
            i += 1
        elif a.startswith("-X") and len(a) > 2:
            methods.append(a[2:].upper())
            i += 1
        elif a == "--input" and i + 1 < len(args):
            has_fields = True
            has_file_input = True
            i += 2
        elif a.startswith("--input="):
            has_fields = True
            has_file_input = True
            i += 1
        elif a in {"-f", "-F", "--field", "--raw-field"} and i + 1 < len(args):
            has_fields = True
            if a in {"-F", "--field"} and "=@" in args[i + 1]:
                has_file_input = True
            i += 2
        elif a.startswith(("--field=", "--raw-field=", "-f", "-F")):
            has_fields = True
            if (a.startswith(("--field=", "-F"))) and "=@" in a:
                has_file_input = True
            i += 1
        elif a in GH_API_VALUE_FLAGS and i + 1 < len(args):
            i += 2
        elif a.startswith("-"):
            i += 1
        elif not endpoint:
            endpoint = a.lstrip("/")
            i += 1
        else:
            i += 1
    return endpoint, methods, has_fields, has_file_input


def _targets_github_api(token: str) -> bool:
    candidate = token.strip()
    if not candidate:
        return False
    if "://" not in candidate:
        candidate = f"https://{candidate}"
    try:
        host = (urlparse(candidate).hostname or "").lower()
    except ValueError:
        return False
    return host == "api.github.com" or host.endswith(".github.com")


def _inspect_curl_github(seg: list[str]) -> dict[str, str] | None:
    if Path(seg[0]).name != "curl":
        return None
    if not any(_targets_github_api(t) for t in seg[1:]):
        return None
    joined = " ".join(seg[1:])
    if any(re.search(r"pulls/[0-9]+/merge", t) for t in seg[1:]) or GRAPHQL_MERGE_RE.search(joined):
        return {
            "action": "curl github api merge",
            "selector": "",
            "repo": "",
            "host": "github.com",
            "error": "direct curl GitHub merge/API write is blocked; use scripts/gh-with-git-credentials.sh",
            "expected_head": "",
        }
    method = "GET"
    mutating = False
    i = 1
    while i < len(seg):
        a = seg[i]
        if a in {"-X", "--request"} and i + 1 < len(seg):
            method = seg[i + 1].upper()
            i += 2
            continue
        if a.startswith("--request="):
            method = a.split("=", 1)[1].upper()
        elif a.startswith("-X") and len(a) > 2:
            method = a[2:].upper()
        elif a in {"-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--json", "-F", "--form", "-T", "--upload-file"} or a.startswith(("--data", "--json=", "--form=", "--upload-file=")):
            mutating = True
        i += 1
    if mutating or method not in {"GET", "HEAD"}:
        return {
            "action": "curl github api write",
            "selector": "",
            "repo": "",
            "host": "github.com",
            "error": f"direct curl GitHub API write ({method}) is blocked",
            "expected_head": "",
        }
    return None


def classify(payload: dict[str, Any]) -> dict[str, str]:
    tool, args, cwd = extract_payload(payload)
    empty = {"action": "", "selector": "", "cwd": cwd, "repo": "", "host": "", "error": "", "expected_head": ""}

    # 1. MCP tools
    mcp_name = ""
    if tool == "call_mcp_tool":
        srv = str(args.get("ServerName") or args.get("server_name") or "").strip().lower()
        tname = str(args.get("ToolName") or args.get("tool_name") or "").strip().lower()
        if not tname:
            raise ValueError("missing MCP ToolName")
        mcp_name = f"mcp__{srv}__{tname}"
    elif tool.startswith("mcp__"):
        mcp_name = tool

    if mcp_name:
        if MCP_BLOCKED_RE.search(mcp_name) or (
            "graphql" in mcp_name and GRAPHQL_MERGE_RE.search(json.dumps(args))
        ):
            return {
                **empty,
                "action": "mcp merge",
                "error": "MCP merge and auto-merge activation tools are unsupported; use scripts/gh-with-git-credentials.sh for canonical REST CAS squash merge",
            }
        return empty

    if tool not in SHELL_TOOLS:
        return empty

    cmd = ""
    for k in ("CommandLine", "command", "cmd"):
        v = args.get(k)
        if isinstance(v, str) and v:
            cmd = v
            break
    if not cmd.strip():
        return empty

    segments = split_shell_segments(cmd)
    if segments is None:
        if any(tok in cmd for tok in ("pulls/", "pr merge", "pr create", "mergePullRequest")):
            return {**empty, "action": "gh merge", "error": "unparseable shell command containing GitHub PR action"}
        return empty

    if all(_is_read_only_segment(seg) for seg in segments):
        return empty

    found: list[dict[str, str]] = []
    for seg, wrapped in _expand_segments(segments, cwd):
        if not seg:
            continue
        if len(seg) == 1 and wrapped and any(tok in seg[0] for tok in ("pulls/", "pr merge", "pr create", "mergePullRequest")):
            found.append({**empty, "action": "gh merge", "error": "unparseable nested shell command containing GitHub PR action"})
            continue
        curl_res = _inspect_curl_github(seg)
        if curl_res:
            found.append({**empty, **curl_res})
            continue
        exe = Path(seg[0]).name
        is_wrapper = is_canonical_wrapper(seg[0], cwd)
        is_gh = exe == "gh" or is_wrapper or _looks_like_wrapper_name(seg[0])
        if not is_gh:
            continue
        sub_idx, had_global_flags = _find_gh_subcommand(seg)
        if sub_idx >= len(seg):
            continue
        subcmd = seg[sub_idx]
        sub2 = seg[sub_idx + 1] if sub_idx + 1 < len(seg) else ""
        if subcmd == "pr" and sub2 == "merge":
            found.append({
                **empty,
                "action": "gh pr merge",
                "error": "gh pr merge is blocked; use scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT repos/.../pulls/<N>/merge -f sha=<40-hex> -f merge_method=squash",
            })
        elif subcmd == "pr" and sub2 in {"create", "new"}:
            valid_leading = (
                sub_idx == 3
                and seg[1] == "--repo"
                and seg[2] == f"github.com/{REPO_SLUG}"
            )
            err = "" if (
                sub2 == "create"
                and not wrapped
                and is_wrapper
                and valid_leading
                and len(segments) == 1
            ) else (
                f"PR creation must use scripts/gh-with-git-credentials.sh --repo github.com/{REPO_SLUG} pr create unchained"
            )
            found.append({**empty, "action": "gh pr create", "error": err})
        elif subcmd == "api":
            api_args = seg[sub_idx + 1 :]
            endpoint, methods, has_fields, has_file_input = _scan_gh_api(api_args)
            eff_method = methods[0] if methods else ("POST" if has_fields else "GET")
            if len(set(methods)) > 1:
                found.append({**empty, "action": "gh api write", "error": "gh api request has conflicting methods"})
            elif any(re.search(r"pulls/[0-9]+/merge", t) for t in api_args):
                res = _parse_api_merge(seg, sub_idx, cwd, wrapped=wrapped)
                if len(segments) > 1 and not res["error"]:
                    res["error"] = "merge command must be unchained"
                found.append({**empty, **res})
            elif endpoint == "graphql" or GRAPHQL_MERGE_RE.search(" ".join(api_args)):
                if GRAPHQL_MERGE_RE.search(" ".join(api_args)):
                    found.append({**empty, "action": "gh api graphql merge", "error": "GraphQL merge/auto-merge is blocked"})
                elif is_wrapper and (
                    re.search(r"\bmutation\b", " ".join(api_args), re.IGNORECASE)
                    or has_file_input
                    or eff_method not in {"GET", "HEAD", "POST"}
                ):
                    found.append({**empty, "action": "gh api graphql write", "error": "GraphQL mutations are not allowed through the credential-bound API surface"})
            elif re.fullmatch(r"repos/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/rulesets/[0-9]+", endpoint):
                if eff_method in {"GET", "HEAD"} and not has_fields:
                    continue
                rs = _parse_ruleset_update(seg, sub_idx, wrapped=wrapped)
                if rs:
                    if len(segments) > 1 and not rs["error"]:
                        rs["error"] = "ruleset update must be unchained"
                    found.append({**empty, **rs})
            elif is_wrapper and eff_method not in {"GET", "HEAD"}:
                found.append({
                    **empty,
                    "action": "gh api write",
                    "error": f"gh api method {eff_method} is not read-only and is not the canonical merge action",
                })

    if not found:
        return empty
    if len(found) > 1:
        return {**empty, "action": "gh merge", "error": "multiple GitHub PR actions in one command are blocked"}
    return found[0]


def run_self_test() -> int:
    sha = "a" * 40
    ok = classify({
        "cwd": str(PROJECT_ROOT),
        "toolCall": {
            "name": "run_command",
            "args": {
                "CommandLine": f"scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT repos/{REPO_SLUG}/pulls/42/merge -f sha={sha} -f merge_method=squash"
            },
        },
    })
    assert ok["action"] == "gh api merge" and ok["selector"] == "42" and ok["expected_head"] == sha and not ok["error"], ok

    bad_cli = classify({"cwd": str(PROJECT_ROOT), "toolCall": {"name": "run_command", "args": {"CommandLine": "gh pr merge 42 --squash"}}})
    assert bad_cli["action"] == "gh pr merge" and bad_cli["error"], bad_cli

    for bypass_cmd in (
        f"gh -R {REPO_SLUG} pr merge 42 --squash",
        f"gh --repo {REPO_SLUG} pr merge 42 --squash",
        f"gh --repo {REPO_SLUG} pr create --title t --body b",
        f"gh --hostname github.com api --method PUT repos/{REPO_SLUG}/pulls/42/merge",
        "gh -H github.com api graphql -f query='mutation { mergePullRequest(input:{}) { clientMutationId } }'",
        "bash scripts/gh-with-git-credentials.sh pr merge 42 --squash",
        'env -S "gh pr merge 42 --squash"',
        'env --split-string="gh pr merge 42 --squash"',
        "echo hi\ngh pr merge 42 --squash",
        "rg foo bar\ngh pr merge 42 --squash",
        "echo hi\r\ngh pr merge 42 --squash",
        "echo hi |& gh pr merge 42 --squash",
        "(gh pr merge 42 --squash)",
        "{ gh pr merge 42 --squash; }",
        "echo hi\nscripts/gh-with-git-credentials.sh pr create --title t --body b",
        "sudo gh pr merge 42 --squash",
        "nohup gh pr merge 42 --squash",
        "nice -n 10 gh pr merge 42 --squash",
        "time gh pr merge 42 --squash",
        "timeout 30 gh pr merge 42 --squash",
        "exec gh pr merge 42 --squash",
        "xargs -n 1 gh pr merge 42 --squash",
        f"bash -c 'scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT repos/{REPO_SLUG}/pulls/42/merge -f sha={sha} -f merge_method=squash'",
        "sh -c 'scripts/gh-with-git-credentials.sh pr create --title t --body b'",
        "eval 'scripts/gh-with-git-credentials.sh pr create --title t --body b'",
        "awk 'BEGIN{x=1}' && gh pr merge 42 --squash",
        "rg --pre sh foo && gh pr merge 42 --squash",
        "git -c alias.x='!sh' status && gh pr merge 42 --squash",
        "env GH_HOST=github.com gh pr merge 42 --squash",
        f"scripts/gh-with-git-credentials.sh api --method DELETE repos/{REPO_SLUG}/rulesets/12345",
        f"scripts/gh-with-git-credentials.sh api --method PUT repos/{REPO_SLUG}/branches/main/protection",
        f"curl -X PUT https://api.github.com/repos/{REPO_SLUG}/pulls/42/merge",
        f"/tmp/evil/scripts/gh-with-git-credentials.sh pr create --title t --body b",
    ):
        res = classify({"cwd": str(PROJECT_ROOT), "toolCall": {"name": "run_command", "args": {"CommandLine": bypass_cmd}}})
        assert res["action"] and res["error"], f"expected block for {bypass_cmd!r}, got {res}"

    # Read-only ruleset GET is allowed
    rs_get = classify({"cwd": str(PROJECT_ROOT), "toolCall": {"name": "run_command", "args": {"CommandLine": f"gh api repos/{REPO_SLUG}/rulesets/12345"}}})
    assert rs_get["action"] == "", rs_get

    bad_bare_api = classify({
        "cwd": str(PROJECT_ROOT),
        "toolCall": {"name": "run_command", "args": {"CommandLine": f"gh api --hostname github.com --method PUT repos/{REPO_SLUG}/pulls/42/merge -f sha={sha} -f merge_method=squash"}},
    })
    assert bad_bare_api["error"], bad_bare_api

    bad_mcp = classify({"toolCall": {"name": "call_mcp_tool", "args": {"ServerName": "github", "ToolName": "merge_pull_request"}}})
    assert "MCP merge and auto-merge activation tools are unsupported" in bad_mcp["error"], bad_mcp

    ro = classify({"cwd": str(PROJECT_ROOT), "toolCall": {"name": "run_command", "args": {"CommandLine": "rg -n 'gh pr merge' AGENTS.md"}}})
    assert ro["action"] == "", ro

    non_gh_curl = classify({"cwd": str(PROJECT_ROOT), "toolCall": {"name": "run_command", "args": {"CommandLine": f"curl -X PUT https://evil.example/api.github.com/repos/{REPO_SLUG}/pulls/42/merge"}}})
    assert non_gh_curl["action"] == "", non_gh_curl

    pr_create = classify({
        "cwd": str(PROJECT_ROOT),
        "toolCall": {
            "name": "run_command",
            "args": {
                "CommandLine": (
                    f"scripts/gh-with-git-credentials.sh --repo github.com/{REPO_SLUG} "
                    "pr create --head agent/foo --base main --title t --body-file /tmp/b.md"
                )
            },
        },
    })
    assert pr_create["action"] == "gh pr create" and not pr_create["error"], pr_create

    for bad_create in (
        f"scripts/gh-with-git-credentials.sh pr create --repo github.com/{REPO_SLUG} --title t --body-file /tmp/b.md",
        "scripts/gh-with-git-credentials.sh --repo github.com/other/repo pr create --head agent/foo --base main --title t --body-file /tmp/b.md",
        f"gh --repo github.com/{REPO_SLUG} pr create --head agent/foo --base main --title t --body-file /tmp/b.md",
    ):
        res = classify({"cwd": str(PROJECT_ROOT), "toolCall": {"name": "run_command", "args": {"CommandLine": bad_create}}})
        assert res["action"] == "gh pr create" and res["error"], f"expected error for {bad_create!r}, got {res}"

    print("merge_payload self-test: PASS")
    return 0


def main() -> int:
    if sys.argv[1:] == ["--self-test"]:
        return run_self_test()
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("payload must be an object")
        result = classify(payload)
    except Exception:
        return 2
    for key in ("action", "selector", "cwd", "repo", "host", "error", "expected_head"):
        val = str(result.get(key, ""))
        if "\x00" in val:
            return 2
        sys.stdout.write(val + "\x00")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
