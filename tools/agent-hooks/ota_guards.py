"""OTA and gate inspection guards for agent hooks."""

from __future__ import annotations

import filecmp
import fnmatch
import os
from pathlib import Path
import re
import shlex
from typing import Any
from urllib.parse import unquote

from merge_payload import literal_source_metadata_inspection
from merge_payload import normalized_tool
from merge_payload import shell_executes_stdin
from shell_guards import (
    DEFAULT_HOOK_ROOT,
    SHELL_TOOLS,
    command_from,
    effective_shell_cwd,
    expand_static_braces,
    is_sensitive_path,
    shell_token_sets,
    token_may_name_command,
)


def canonical_production_ota_command(
    payload: dict[str, Any], command: str, *, hook_root: Path | None = None
) -> bool:
    """Only an exact reviewed gate shape may own a bench or production OTA write."""
    root = DEFAULT_HOOK_ROOT if hook_root is None else hook_root
    if "\n" in command or re.search(r"[;&|`<>]|\$\(", command):
        return False
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return False
    if not tokens:
        return False
    effective_cwd, cwd_error = effective_shell_cwd(payload)
    if cwd_error:
        return False
    executable = Path(tokens[0]).expanduser()
    if not executable.is_absolute():
        executable = effective_cwd / executable
    canonical = root / "scripts/production-ota-gate.py"
    # Normalize dot components without resolving a foreign symlink onto the canonical file.
    if Path(os.path.abspath(executable)) != canonical:
        return False
    if tokens[1:] == ["--self-test"]:
        return True
    core = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
    feed_versions = {
        "https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json": core + r"-dev\.(?:0|[1-9][0-9]*)",
        "https://0bu.github.io/daikin-altherma-esp32/manifest.json": core,
    }
    exact_values: dict[str, str] = {}
    patterns = {
        "--expected-source-sha": r"[0-9a-f]{40}",
        "--expected-app-sha256": r"[0-9a-f]{64}",
    }
    flags: set[str] = set()
    if "--install-bench" in tokens:
        flags = {"--install-bench"}
        exact_values["--confirm-bench"] = "bench"
        patterns["--expected-current-version"] = r"[0-9A-Za-z._+-]+"
    elif "--execute" in tokens:
        flags = {"--execute"}
        exact_values["--confirm-production"] = "production"
        patterns["--expected-current-version"] = r"[0-9A-Za-z._+-]+"
    else:
        return False  # production staging without execution already performs bench writes

    expected_options = set(exact_values) | set(patterns) | {"--manifest-url", "--expected-version"}
    seen_options: dict[str, str] = {}
    seen_flags: set[str] = set()
    index = 1
    while index < len(tokens):
        token = tokens[index]
        if token in flags and token not in seen_flags:
            seen_flags.add(token)
            index += 1
            continue
        if token not in expected_options or token in seen_options or index + 1 >= len(tokens):
            return False
        seen_options[token] = tokens[index + 1]
        index += 2
    if set(seen_options) != expected_options or seen_flags != flags:
        return False
    if any(seen_options[option] != expected for option, expected in exact_values.items()):
        return False
    version_pattern = feed_versions.get(seen_options["--manifest-url"])
    if version_pattern is None or re.fullmatch(version_pattern, seen_options["--expected-version"]) is None:
        return False
    if seen_options.get("--expected-current-version") == seen_options["--expected-version"]:
        return False
    return all(
        re.fullmatch(pattern, seen_options[option]) is not None
        for option, pattern in patterns.items()
    )


def valid_dev_ota_target(target: str, expected_mac: str | None) -> bool:
    if re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?", target) is None or ".." in target:
        return False
    if target.lower() in {"localhost", "daikin-altherma-esp32-setup", "daikin-altherma-esp32-setup.local"}:
        return False
    if target.lower() in {"daikin-altherma-esp32", "daikin-altherma-esp32.local"} and expected_mac is None:
        return False
    return True


def canonical_dev_ota_command(
    payload: dict[str, Any], command: str, *, hook_root: Path | None = None
) -> bool:
    """Only the reviewed target- and artifact-bound local-test uploader may use /ota/upload."""
    root = DEFAULT_HOOK_ROOT if hook_root is None else hook_root
    if "\n" in command or re.search(r"[;&|`<>$*?\[\]{}]", command):
        return False
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return False
    effective_cwd, cwd_error = effective_shell_cwd(payload)
    if cwd_error or not tokens:
        return False
    executable = Path(tokens[0]).expanduser()
    if not executable.is_absolute():
        executable = effective_cwd / executable
    canonical = root / "scripts/dev-ota-upload.py"
    if Path(os.path.abspath(executable)) != canonical or canonical.is_symlink():
        return False
    if tokens[1:] == ["--help"]:
        return True
    required = {"--target", "--image", "--expected-app-sha256"}
    optional = {"--expected-mac"}
    allowed = required | optional
    values: dict[str, str] = {}
    execute = False
    index = 1
    while index < len(tokens):
        token = tokens[index]
        if token == "--execute" and not execute:
            execute = True
            index += 1
            continue
        if token not in allowed or token in values or index + 1 >= len(tokens):
            return False
        values[token] = tokens[index + 1]
        index += 2
    expected_mac = values.get("--expected-mac")
    if expected_mac is not None and re.fullmatch(r"(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}", expected_mac) is None:
        return False
    return required.issubset(values) and valid_dev_ota_target(values["--target"], expected_mac) and \
        Path(values["--image"]).is_absolute() and Path(values["--image"]).suffix == ".bin" and \
        re.fullmatch(r"[0-9a-f]{64}", values["--expected-app-sha256"]) is not None


def possible_ota_update_route(command: str) -> bool:
    """Recognize literal OTA routes and common shell-built equivalents."""
    decoded = unquote(unquote(command))
    compact = re.sub(r"[\s'\"+\\]", "", decoded.lower())
    if any("ota/" + action in compact for action in ("update", "upload")):
        return True
    if re.search(r"https?://[^'\";&|]*[$`][\s\S]{0,160}/(?:update|upload)", decoded, re.IGNORECASE):
        return True
    for token in shell_syntax_tokens(decoded):
        if any("/" + action in token.lower() for action in ("update", "upload")) and re.search(r"[$`]", token):
            return True
        for expanded in expand_static_braces(token):
            if expanded == "__AGENT_AMBIGUOUS_BRACE__":
                return "ota" in token.lower() and any(action in token.lower() for action in ("update", "upload"))
            candidate = unquote(unquote(expanded)).lower()
            segments = candidate.split("/")
            for index in range(len(segments) - 1):
                route = segments[index]
                action = re.split(r"[?#]", segments[index + 1], maxsplit=1)[0]
                if fnmatch.fnmatchcase("ota", route) and any(
                    fnmatch.fnmatchcase(expected, action) for expected in ("update", "upload")
                ):
                    return True
    return False


def shell_syntax_tokens(command: str) -> list[str]:
    """Return quote-aware shell tokens while retaining control and redirection operators."""
    from shell_guards import normalize_ansi_c_quotes

    try:
        lexer = shlex.shlex(
            normalize_ansi_c_quotes(command).replace("\n", " ; "),
            posix=True,
            punctuation_chars=";&|()!<>",
        )
        lexer.whitespace_split = True
        lexer.commenters = ""
        return list(lexer)
    except ValueError:
        return []


def shell_client_receives_stdin(command: str, client: str) -> bool:
    """Recognize an upstream pipe or input redirection for a named client token."""
    tokens = shell_syntax_tokens(command)
    for index, token in enumerate(tokens):
        if Path(token).name.lower() != client:
            continue
        previous_control = next(
            (candidate for candidate in reversed(tokens[:index]) if re.fullmatch(r"[;&|()!<>]+", candidate)),
            "",
        )
        if "|" in previous_control:
            return True
        for candidate in tokens[index + 1 :]:
            if re.fullmatch(r"[;&|()!]+", candidate):
                break
            if re.fullmatch(r"<{1,3}", candidate):
                return True
    return False


def shell_argument_may_be_post(argument: str) -> bool:
    """Recognize literal, brace-expanded or glob-shaped POST method arguments."""
    for expanded in expand_static_braces(argument.lower()):
        if expanded == "__AGENT_AMBIGUOUS_BRACE__":
            return True
        if any(fnmatch.fnmatchcase(target, expanded) for target in ("post", "-xpost", "--request=post", "--method=post")):
            return True
    return False


def curl_short_option_effects(argument: str, following: str = "") -> tuple[str, bool, bool, bool, bool]:
    """Return (method, GET flag, body, next transfer, ambiguous write) for a curl short cluster."""
    if not argument.startswith("-") or argument.startswith("--") or argument == "-":
        return "", False, False, False, False
    consumes_value = set("AbcCDeEFHKmoPQrTtuUwXxyz")
    no_value = set("012346aBfgGhIiJkLlMnNOpqRsSvVZ#")
    cluster = argument[1:]
    saw_get = False
    for index, option in enumerate(cluster):
        remainder = cluster[index + 1 :]
        if option == "G":
            saw_get = True
            continue
        if option == ":":
            return "", saw_get, False, True, False
        if option == "X":
            return remainder or following, saw_get, False, False, False
        if option in {"d", "F", "T"}:
            return "", saw_get, True, False, False
        if option in consumes_value:
            return "", saw_get, False, False, False
        if option not in no_value:
            return "", saw_get, False, False, any(candidate in remainder for candidate in "XdFT:")
    return "", saw_get, False, False, False


def wget_argument_may_write(argument: str) -> bool:
    """Recognize GNU Wget write controls, including clusters and unique long abbreviations."""
    if argument.startswith("--"):
        name = argument[2:].split("=", 1)[0].lower()
        if not name:
            return False
        if any(target.startswith(name) for target in ("config", "execute", "post-file", "post-data")):
            return True
        return name != "method" and "method".startswith(name)
    if not argument.startswith("-") or argument == "-":
        return False
    value_options = set("aABDiIloOPQRtTUwX")
    for option in argument[1:]:
        if option == "e":
            return True
        if option in value_options:
            return False
    return False


def shell_sets_wgetrc(command: str, tokens: list[str]) -> bool:
    """Recognize explicit WGETRC assignment before or inside ordinary shell launchers."""
    return re.search(r"(?:^|[\s;&|])wgetrc(?:\+)?\s*=", command, re.IGNORECASE) is not None or any(
        re.match(r"^wgetrc(?:\+)?=", token, re.IGNORECASE) is not None for token in tokens
    )


def direct_ota_update_write(command: str) -> bool:
    """Recognize ordinary shell/client write shapes aimed at the OTA update route."""
    decoded = unquote(unquote(command))
    compact = re.sub(r"[\s'\"+\\]", "", decoded.lower())
    if not possible_ota_update_route(command):
        return False
    raw_tokens = shell_syntax_tokens(decoded)
    has_raw_network_client = any(
        Path(argument).name.lower() in {"nc", "ncat", "netcat", "openssl", "socat", "telnet"}
        for argument in raw_tokens
    ) or re.search(r"/dev/(?:tcp|udp)/", decoded, re.IGNORECASE) is not None
    if has_raw_network_client:
        return True
    if any(marker in compact for marker in (
        "-xpost", "--requestpost", "--request=post", ".post(", ".request(post,",
        "-methodpost",
    )):
        return True
    if re.search(r",method=post(?:[,)]|$)", compact) or \
       re.search(r"(?:^|[,{])method:post(?:[,}]|$)", compact):
        return True
    if "request(" in compact and ("data=" in compact or "json=" in compact):
        return True
    if "urlopen(" in compact and "data=" in compact:
        return True
    if re.search(r"(?:request|urlopen)\([^,]+,[^)]+", compact):
        return True
    for tokens, _ in shell_token_sets(decoded):
        if not tokens:
            continue
        for client_index, token in enumerate(tokens):
            executable = Path(token).name.lower()
            if executable not in {"curl", "http", "xh", "wget"}:
                continue
            raw_arguments = tokens[client_index + 1 :]
            arguments = [argument.lower() for argument in raw_arguments]
            dynamic_client_arguments = any(re.search(r"[$`]", argument) for argument in raw_arguments)
            if executable == "curl":
                if "--next" in arguments:
                    return True
                explicit_method = ""
                has_get_flag = False
                has_body = False
                for index, argument in enumerate(arguments):
                    if argument in {"-x", "--request"} and index + 1 < len(arguments):
                        explicit_method = arguments[index + 1]
                        if shell_argument_may_be_post(arguments[index + 1]):
                            return True
                    elif re.match(r"^(?:-x|--request=).+", argument):
                        explicit_method = re.sub(r"^(?:-x|--request=)", "", argument)
                        if shell_argument_may_be_post(argument):
                            return True
                    method, cluster_get, cluster_body, cluster_next, cluster_ambiguous = curl_short_option_effects(
                        raw_arguments[index], raw_arguments[index + 1] if index + 1 < len(raw_arguments) else "",
                    )
                    has_get_flag = has_get_flag or cluster_get
                    has_body = has_body or cluster_body
                    if cluster_next:
                        return True
                    if cluster_ambiguous:
                        return True
                    if method:
                        explicit_method = method.lower()
                        if shell_argument_may_be_post(method):
                            return True
                forces_get = explicit_method in {"get", "head"} or (
                    not explicit_method and (
                        has_get_flag or any(argument in {"-g", "--get"} for argument in arguments)
                    )
                )
                if dynamic_client_arguments and not forces_get:
                    return True
                if has_body and not forces_get:
                    return True
                for index, argument in enumerate(arguments):
                    if argument in {"-x", "--request"} and index + 1 < len(arguments) and \
                       arguments[index + 1] == "post":
                        return True
                    if not forces_get and (argument in {
                        "-d", "--data", "--data-ascii", "--data-binary", "--data-raw", "--json",
                        "--data-urlencode", "--form", "--form-string", "--upload-file",
                    } or raw_arguments[index] in {"-F", "-T"} or \
                       raw_arguments[index].startswith(("-F", "-T")) or \
                       argument.startswith(("--data", "--form", "--json=", "--upload-file=")) or \
                       re.match(r"^(?:-xpost|-d.+|--request=post)", argument)):
                        return True
            elif executable in {"http", "xh"}:
                explicit_methods = {
                    argument for argument in arguments
                    if argument in {"delete", "get", "head", "options", "patch", "post", "put"}
                }
                if any(shell_argument_may_be_post(argument) for argument in arguments):
                    return True
                if dynamic_client_arguments and explicit_methods not in ({"get"}, {"head"}):
                    return True
                has_body = shell_client_receives_stdin(decoded, executable) or any(
                    argument == "--raw" or argument.startswith("--raw=") or
                    argument in {"--form", "--multipart"} or
                    not argument.startswith("-") and (
                        ":=" in argument or
                        ("=" in argument and "==" not in argument) or
                        "@" in argument
                    )
                    for argument in arguments
                    if "://" not in argument
                )
                if explicit_methods in ({"get"}, {"head"}):
                    continue
                if explicit_methods or has_body:
                    return True
            elif executable == "wget":
                if any(shell_argument_may_be_post(argument) for argument in arguments):
                    return True
                if shell_sets_wgetrc(decoded, raw_tokens):
                    return True
                if any(wget_argument_may_write(argument) for argument in raw_arguments):
                    return True
                effective_method = ""
                for index, argument in enumerate(arguments):
                    if argument == "--method" and index + 1 < len(arguments):
                        effective_method = arguments[index + 1]
                    elif argument.startswith("--method="):
                        effective_method = argument.split("=", 1)[1]
                literal_safe_method = effective_method in {"get", "head"}
                if dynamic_client_arguments and not literal_safe_method:
                    return True
                for index, argument in enumerate(arguments):
                    if argument in {"--post-data", "--post-file"} or \
                       argument.startswith(("--post-data=", "--post-file=")):
                        return True
                    if argument == "--method" and index + 1 < len(arguments) and arguments[index + 1] == "post":
                        return True
                    if argument == "--method=post":
                        return True
    return False


def canonical_ota_source_staging(
    payload: dict[str, Any], command: str, *, hook_root: Path | None = None
) -> bool:
    """Naming a source in literal Git staging does not execute an OTA client."""
    root = DEFAULT_HOOK_ROOT if hook_root is None else hook_root
    if re.search(r"[;$`|&<>\\\r\n]", command):
        return False
    cwd, error = effective_shell_cwd(payload)
    if error or cwd != root:
        return False
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return False
    if not tokens or tokens[0] not in {"git", "/usr/bin/git"}:
        return False
    args = tokens[1:]
    while args:
        if args[:2] == ["-c", "core.fsmonitor=false"]:
            args = args[2:]
        elif args[0] in {"--no-optional-locks", "--no-pager"}:
            args = args[1:]
        else:
            break
    if args[:2] != ["add", "--"] or len(args) < 3:
        return False
    for path in args[2:]:
        if re.fullmatch(r"[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*", path) is None or \
           path.startswith("-") or any(part in {".", "..", ".git", ".ssh", ".aws", ".gnupg"}
                                       for part in Path(path).parts) or is_sensitive_path(path):
            return False
        candidate = root / path
        try:
            if candidate.is_symlink() or not candidate.is_file() or \
               not candidate.resolve().is_relative_to(root):
                return False
        except OSError:
            return False
    return True


def read_only_ota_git_inspection(tokens: list[str]) -> bool:
    """Literal Git inventory/diffs may name an OTA source without executing it or a converter."""
    if not tokens or tokens[0] not in {"git", "/usr/bin/git"}:
        return False
    args = tokens[1:]
    while args:
        if args[:2] == ["-c", "core.fsmonitor=false"]:
            args = args[2:]
        elif args[0] in {"--no-optional-locks", "--no-pager"}:
            args = args[1:]
        else:
            break
    if not args or "--" not in args:
        return False
    boundary = args.index("--")
    options, paths = args[1:boundary], args[boundary + 1 :]
    if not paths or any(not path or path.startswith("-") or Path(path).is_absolute() or
                        ".." in Path(path).parts or "\\" in path for path in paths):
        return False
    if args[0] == "ls-files":
        return all(option in {"--others", "--exclude-standard", "--cached", "--stage"}
                   for option in options)
    if args[0] != "diff" or not {"--no-ext-diff", "--no-textconv"}.issubset(options):
        return False
    allowed = {"--cached", "--staged", "--stat", "--numstat", "--shortstat", "--name-only",
               "--name-status", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv",
               "--check", "--raw"}
    sha = r"(?:[0-9a-f]{40}|[0-9a-f]{64})"
    refs = 0
    for option in options:
        if option in allowed or re.fullmatch(r"(?:--unified=|-U)(?:[0-9]|1[0-9]|20)", option):
            continue
        if option == "HEAD" or re.fullmatch(sha + r"(?:\.{2,3}" + sha + r")?", option):
            refs += 1
            if refs <= 1:
                continue
        return False
    return True


def read_only_gate_inspection(command: str) -> bool:
    """Allow source inspection to name the gate without allowing an execution wrapper."""
    # Session coordination only needs PIDs. Do not admit pgrep flags that expose argv/env,
    # executable wrappers, substitutions, redirections, or additional shell commands.
    if re.fullmatch(r"pgrep -f (?:production-ota-gate\.py|'production-ota-gate\.py')", command):
        return True
    if re.search(r"[$`<>]", command):
        return False
    token_sets = [tokens for tokens, _ in shell_token_sets(command) if tokens]
    if not token_sets:
        return False
    for tokens in token_sets:
        executable = Path(tokens[0]).name
        args = tokens[1:]
        if executable == "git":
            try:
                literal = shlex.split(command, posix=True)
            except ValueError:
                return False
            if not literal or literal[0] not in {"git", "/usr/bin/git"}:
                return False
            if read_only_ota_git_inspection(tokens):
                continue
            return False
        if executable in {"shasum", "sha256sum", "stat"}:
            if literal_source_metadata_inspection(command):
                continue
            return False
        if executable not in {"cat", "diff", "grep", "head", "nl", "rg", "sed", "tail"}:
            return False
        if executable == "diff" and any(
            arg == "--output" or arg.startswith("--output=") for arg in args
        ):
            return False
        if executable == "rg" and any(
            arg in {"--pre", "--hostname-bin"} or arg.startswith(("--pre=", "--hostname-bin="))
            for arg in args
        ):
            return False
        if executable == "sed":
            # sed also executes commands and writes files without -i. Source inspection needs
            # only a literal print selector; unknown scripts must not inherit reader permission.
            if args and args[0] in {"-n", "--quiet", "--silent"}:
                args = args[1:]
            if not args or re.fullmatch(r"(?:[0-9]+|\$)?(?:,(?:[0-9]+|\$))?p", args[0]) is None:
                return False
            if any(arg.startswith("-") for arg in args[1:]):
                return False
    return True


def aliases_canonical_ota_gate(
    payload: dict[str, Any], command: str,
    script_name: str = "production-ota-gate.py",
    *, hook_root: Path | None = None,
) -> bool:
    """Reject renamed aliases or exact copies, including launcher arguments."""
    root = DEFAULT_HOOK_ROOT if hook_root is None else hook_root
    effective_cwd, cwd_error = effective_shell_cwd(payload)
    if cwd_error:
        return False
    canonical = root / "scripts" / script_name
    token_sets = shell_token_sets(command)
    raw_tokens = shell_syntax_tokens(command)
    if raw_tokens:
        token_sets.append((raw_tokens, False))
    nested_tokens = []
    for tokens, _ in token_sets:
        for token in tokens:
            if any(character.isspace() for character in token):
                nested = token.split("=", 1)[1] if "=" in token else token
                nested_tokens.extend(shell_token_sets(nested))
    for tokens, _ in [*token_sets, *nested_tokens]:
        if not tokens:
            continue
        for token in tokens:
            candidate = Path(token).expanduser()
            if not candidate.is_absolute():
                candidate = effective_cwd / candidate
            lexical = Path(os.path.abspath(candidate))
            if lexical == canonical or not lexical.is_file():
                continue
            try:
                if os.path.samefile(lexical, canonical) or filecmp.cmp(lexical, canonical, shallow=False):
                    return True
            except OSError:
                pass
    return False


def production_ota_violation(
    payload: dict[str, Any],
    *,
    hook_root: Path | None = None,
    direct_ota_message: str | None = None,
) -> str | None:
    root = DEFAULT_HOOK_ROOT if hook_root is None else hook_root
    if normalized_tool(payload.get("tool_name")) not in SHELL_TOOLS:
        return None
    command = command_from(payload)
    if not command:
        return None
    if canonical_production_ota_command(payload, command, hook_root=root):
        return None
    if canonical_dev_ota_command(payload, command, hook_root=root):
        return None
    if canonical_ota_source_staging(payload, command, hook_root=root):
        return None
    compact = re.sub(r"[\s'\"+\\]", "", unquote(unquote(command)).lower())
    names_gate = "production-ota-gate.py" in compact or any(
        token_may_name_command(token, "production-ota-gate.py")
        for tokens, _ in shell_token_sets(command)
        for token in tokens
    )
    names_upload = "dev-ota-upload.py" in compact or any(
        token_may_name_command(token, "dev-ota-upload.py")
        for tokens, _ in shell_token_sets(command)
        for token in tokens
    )
    names_upload = names_upload or (
        re.search(r"[$`]", command) is not None and
        (all(option in compact for option in ("--target", "--image", "--expected-app-sha256")) or
         ("dev-ota-" in compact and "upload.py" in compact))
    )
    names_gate = names_gate or (
        re.search(r"[$`]", command) is not None
        and (
            ("production-ota-" in compact and "gate.py" in compact)
            or all(
                option in compact
                for option in (
                    "--manifest-url", "--expected-source-sha", "--expected-version",
                    "--expected-app-sha256",
                )
            )
            or any(
                re.search(r"[$`]", token) is not None and "/scripts/" in f"/{token}"
                for tokens, _ in shell_token_sets(command)
                for token in tokens
            )
        )
    )
    read_only_inspection = read_only_gate_inspection(command)
    if (names_upload or aliases_canonical_ota_gate(payload, command, "dev-ota-upload.py", hook_root=root)) and \
       not read_only_inspection:
        return "local dev OTA requires the canonical direct, unchained target- and artifact-bound uploader"
    if (aliases_canonical_ota_gate(payload, command, hook_root=root) and not read_only_inspection) or \
       (names_gate and not read_only_inspection):
        return "the OTA gate is not a canonical direct, unchained, role- and artifact-bound command"
    if direct_ota_update_write(command):
        return (
            direct_ota_message
            or "direct OTA writes are forbidden; direct HTTP OTA bypasses the canonical gate"
        )
    return None
