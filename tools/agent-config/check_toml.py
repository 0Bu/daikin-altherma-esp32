#!/usr/bin/env python3
"""Parse and validate the project-local canonical Antigravity Markdown reviewer contract."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import sys


def fail(message: str, code: int = 1) -> None:
    print(f"agent-config: {message}", file=sys.stderr)
    raise SystemExit(code)


root = Path(os.environ.get("AGENT_CONFIG_ROOT") or Path(__file__).resolve().parents[2]).resolve()


def parse_frontmatter(path: Path, relative: str) -> tuple[dict[str, str], str]:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        fail(f"cannot read {relative}: {exc}", 2)
    lines = text.splitlines()
    if not lines or lines[0] != "---":
        fail(f"{relative} must start with YAML frontmatter '---'")
    try:
        end = lines.index("---", 1)
    except ValueError:
        fail(f"{relative} has unterminated YAML frontmatter")
    values: dict[str, str] = {}
    for line in lines[1:end]:
        if not line.strip():
            continue
        match = re.match(r"^([A-Za-z0-9_-]+):\s*(.+)$", line)
        if not match:
            fail(f"{relative} has invalid YAML frontmatter line: {line}")
        key, val = match.group(1), match.group(2).strip()
        if key in values:
            fail(f"{relative} duplicates frontmatter key: {key}")
        values[key] = val
    body = "\n".join(lines[end + 1 :]).strip()
    return values, body


def unquote(raw: str, relative: str) -> str:
    if raw.startswith('"'):
        try:
            val = json.loads(raw)
            if isinstance(val, str):
                return val
        except json.JSONDecodeError:
            fail(f"{relative} has invalid quoted scalar: {raw}")
    return raw


agent_root = root / ".agents" / "agents"
try:
    all_files = sorted(p for p in agent_root.iterdir() if p.is_file() or p.is_symlink())
except OSError as exc:
    fail(f"cannot enumerate .agents/agents: {exc}", 2)

legacy_toml = [p.name for p in all_files if p.suffix == ".toml"]
if legacy_toml:
    fail(f".agents/agents must not contain legacy TOML profiles: {', '.join(legacy_toml)}")

agent_files = [p for p in all_files if p.suffix == ".md"]
expected_files = {
    "doc_drift_checker.md",
    "heap_safety_reviewer.md",
    "x10a_decode_reviewer.md",
}
if {p.name for p in agent_files} != expected_files or len(all_files) != len(expected_files):
    fail(".agents/agents must contain exactly the three mapped project reviewers")

names: set[str] = set()
required_keys = {
    "name",
    "description",
    "mainAgent",
    "subagent",
    "commandExecutionPolicy",
    "inheritMcp",
    "tools",
}
for path in agent_files:
    relative = path.relative_to(root).as_posix()
    if path.is_symlink():
        fail(f"{relative} must be a regular file, not a symlink")
    fm, body = parse_frontmatter(path, relative)
    if "model" in fm:
        fail(f"{relative} must not pin a model")
    if set(fm) != required_keys:
        fail(f"{relative} must contain exactly {', '.join(sorted(required_keys))}")
    name = unquote(fm["name"], relative)
    if name != path.stem:
        fail(f"{relative} name must be {path.stem}")
    if fm["mainAgent"] != "false" or fm["subagent"] != "true":
        fail(f"{relative} must declare mainAgent: false and subagent: true")
    if unquote(fm["commandExecutionPolicy"], relative) != "off":
        fail(f"{relative} commandExecutionPolicy must be off")
    if fm["inheritMcp"] != "false":
        fail(f"{relative} must set inheritMcp: false")
    if fm["tools"] != "[read_file]":
        fail(f"{relative} tools must be [read_file]")
    if not unquote(fm["description"], relative).strip():
        fail(f"{relative} needs a non-empty description")
    if not body:
        fail(f"{relative} needs non-empty reviewer instructions")
    if name in names:
        fail(f"duplicate subagent name: {name}")
    names.add(name)

print(
    f"agent-config: parsed canonical config and {len(agent_files)} read-only reviewer declarations; "
    "runtime permissions need separate proof"
)
