#!/usr/bin/env python3
"""Run complete production History TU with local SDK/NOR transport ports."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import re
import shlex
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOURCE = ROOT / "main/history.cpp"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--out", type=Path)
parser.add_argument("--sanitizer", choices=["none", "undefined"], default="undefined")
args = parser.parse_args()
if args.out:
    OUT = args.out.resolve()
    OUT.mkdir(parents=True, mode=0o700, exist_ok=False)
else:
    OUT = Path(tempfile.mkdtemp(prefix="daikin-history-journal-runtime-")).resolve()
compiler = ["c++"]
flags = ["-std=c++17", "-O0", "-g", "-fno-omit-frame-pointer", "-Wall", "-Wextra",
         "-I", str(HERE / "stubs"), "-I", str(ROOT / "main")]
if args.sanitizer == "undefined":
    flags += ["-fsanitize=undefined", "-fno-sanitize-recover=all"]
commands = []


def run(argv, timeout=90):
    commands.append(shlex.join([str(value) for value in argv]))
    (OUT / "commands.json").write_text(json.dumps(commands, indent=2) + "\n")
    return subprocess.run(argv, cwd=ROOT, text=True, capture_output=True, timeout=timeout)


def checked(argv):
    result = run(argv)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


dependency_target = "history-journal-runtime"


def dependency_paths(path):
    line = path.read_text().replace("\\\n", " ").strip()
    target, separator, names = line.partition(":")
    if target != dependency_target or not separator or not names or "\n" in names:
        raise RuntimeError("Invalid or empty compiler dependency file: " + str(path))
    words = re.findall(r"(?:\\[ \t#\\]|[^\s])+", names)
    return {(ROOT / re.sub(r"\\([ \t#\\])", r"\1", word).replace("$$", "$")).resolve(strict=True)
            for word in words}


def verify_hashes(expected, label):
    for path, sha in expected.items():
        if digest(path) != sha:
            raise RuntimeError(f"Compiler input changed during {label}: {path}")


version = checked([*compiler, "--version"])
sources = [HERE / "fixture.cpp"]
preflight_dependencies = []
for index, source in enumerate(sources):
    dependency = OUT / f"preflight-{index}.d"
    checked([*compiler, *flags, "-MM", "-MF", str(dependency), "-MT", dependency_target,
             "-DHISTORY_PRODUCTION_SOURCE=" + json.dumps(str(SOURCE)), str(source)])
    paths = dependency_paths(dependency)
    if source not in paths:
        raise RuntimeError("Compiler preflight omitted its translation unit: " + str(source))
    preflight_dependencies.append(paths)
if SOURCE not in preflight_dependencies[0]:
    raise RuntimeError("Compiler preflight did not bind History through the fixture")
inputs = {Path(__file__).resolve(), HERE / "README.md"}.union(*preflight_dependencies)
input_hashes = {path: digest(path) for path in sorted(inputs)}
hashes = {str(path.relative_to(ROOT)): sha for path, sha in input_hashes.items()}
(OUT / "inputs.json").write_text(json.dumps(hashes, indent=2) + "\n")
(OUT / "history-production-baseline.cpp").write_bytes(SOURCE.read_bytes())
(OUT / "history-persist-baseline.hpp").write_bytes(
    (ROOT / "main/logic/history_persist.hpp").read_bytes())
results = []
mutants = []
dependency_checks = {}
mutation_hashes = {}


def build(source, name):
    expected_deps = [
        {source if path == SOURCE else path for path in paths} for paths in preflight_dependencies
    ]
    if source != SOURCE:
        mutation_hashes[source] = digest(source)
    expected_hashes = {path: input_hashes[path] for path in inputs if path != SOURCE or source == SOURCE}
    if source != SOURCE:
        expected_hashes[source] = mutation_hashes[source]
    verify_hashes(expected_hashes, name + " pre-compile")
    objects = []
    compiled_deps = []
    for index, (translation_unit, expected) in enumerate(zip(sources, expected_deps)):
        obj = OUT / f"{name}-{index}.o"
        dependency = OUT / f"{name}-{index}.d"
        result = run([*compiler, *flags, "-MMD", "-MF", str(dependency), "-MT", dependency_target,
                      "-DHISTORY_PRODUCTION_SOURCE=" + json.dumps(str(source)), "-c",
                      str(translation_unit), "-o", str(obj)], timeout=120)
        (OUT / f"{name}-{index}.compile.txt").write_text(
            commands[-1] + "\n" + result.stdout + result.stderr)
        if result.returncode:
            raise RuntimeError("Compilation failed: " + name + "\n" + result.stdout + result.stderr)
        actual = dependency_paths(dependency)
        if actual != expected:
            missing = sorted(str(path) for path in expected - actual)
            unexpected = sorted(str(path) for path in actual - expected)
            raise RuntimeError(f"Compiler dependency mismatch for {name}-{index}: "
                               f"missing={missing}, unexpected={unexpected}")
        verify_hashes(expected_hashes, f"{name}-{index} compile")
        compiled_deps.append({"mmd": dependency.name, "sha256": digest(dependency),
                              "paths": sorted(str(path) for path in actual)})
        objects.append(obj)
    binary = OUT / name
    checked([*compiler, *flags, *(str(path) for path in objects), "-o", str(binary)])
    verify_hashes(expected_hashes, name + " link")
    dependency_checks[name] = {"history_source": str(source),
                               "history_source_sha256": expected_hashes[source],
                               "translation_units": compiled_deps}
    return binary


def execute(binary, case, label, extra=()):
    result = run([str(binary), case, *(str(value) for value in extra)])
    (OUT / (label + ".stdout.txt")).write_text(result.stdout)
    (OUT / (label + ".stderr.txt")).write_text(result.stderr)
    return result


def oracle_failed(result, case, oracle):
    return result.returncode == 1 and (
        "FAIL oracle=" + oracle + " case=" + case + " ") in result.stdout and not result.stderr


baseline = build(SOURCE, "baseline")
cases = [
    "legacy_checkup_skip", "comp_starts_persist_across_ota", "nor_contract",
    "restore_before_pending_bucket",
    "sequence_rejections", "trend_sequence_prepare", "trend_sequence_readback",
    "trend_sequence_commit_error",
    "forget_before_start", "forget_during_lookup", "forget_during_scan",
    "forget_missing_partition", "forget_wrong_address", "forget_wrong_size",
    "forget_missing_history_mutex", "forget_missing_flash_mutex", "forget_ready",
    "forget_incomplete_scan",
]
for case in cases:
    result = execute(baseline, case, case)
    expected = result.returncode == 0 and "PASS case=" + case + " " in result.stdout
    results.append({"case": case, "exit_code": result.returncode,
                    "stdout": result.stdout, "stderr": result.stderr, "pass": expected})
    print(result.stdout, end="", flush=True)
    if not expected:
        (OUT / "failure.json").write_text(json.dumps(results[-1], indent=2) + "\n")
        raise RuntimeError("Unexpected semantic outcome: " + case)

unknowns = []
for case in ["unknown_case"]:
    result = execute(baseline, case, case)
    ok = oracle_failed(result, case, "unknown_case")
    unknowns.append({"case": case, "pass": ok})
    if not ok:
        raise RuntimeError("Unknown-case guard failed: " + case)

text = SOURCE.read_text()
forget_start = text.index("bool history_flash_forget()")
forget_end = text.index("\nstatic void history_flash_start()", forget_start)
forget_body = text[forget_start:forget_end]
ready_check = "    if (!s_flash_forget_ready.load(std::memory_order_acquire)) return false;\n"
erase_lock = "    Lock flash_lk(s_flash_mtx);\n"
if forget_body.count(ready_check) != 1 or forget_body.count(erase_lock) != 1:
    raise RuntimeError("Expected one Forget readiness check and flash lock")
old_forget = forget_body.replace(ready_check, "").replace(
    erase_lock, "    if (!s_flash_part) return wipe_ram_and_index();\n"
    "    if (!s_flash_mtx) return false;\n" + erase_lock)
readiness_publication = "    if (s_mtx) s_flash_forget_ready.store(true, std::memory_order_release);"
startup_scan = "    s_flash_scan_ok = flash_journal_scan();"
seed_start = text.index("bool seed_source_timeline_locked(")
seed_end = text.index("\n\nbool splice_locked(", seed_start)
seed_body = text[seed_start:seed_end]
seed_boundary = re.search(r"^    const int64_t +commit_us\s*=.+;$", seed_body, re.M).group(0)
mutations = [
    ("ignore_retired_checkup_on_scan",
     "logic::history_journal_retired_checkup_header_matches(h)",
     "false",
     ["legacy_checkup_skip"], "scan_advances_sequence_and_slot_past_retired_checkup"),
    ("anchor_at_late_fold",
     "return wall_bucket_of_instant_locked(logic::history_raster_boundary_us(commit_us));",
     "return wall_bucket_of_instant_locked(commit_us);",
     ["restore_before_pending_bucket"], "late_first_commit_keeps_its_journal_bucket"),
    ("seed_past_pending_bucket", seed_body, seed_body.replace(
        seed_boundary, "    bucket = logic::history_bucket(now_us);\n" + seed_boundary),
     ["restore_before_pending_bucket"], "restore_keeps_pending_bucket_open"),
    ("trust_write_error_over_valid_readback",
     "const bool      committed = read_e == ESP_OK && flash_record_physically_valid(verify) &&",
     "const bool      committed = e == ESP_OK && read_e == ESP_OK && flash_record_physically_valid(verify) &&",
     ["trend_sequence_commit_error"], "verified_readback_is_commit_authority"),
    ("treat_null_partition_as_erased", forget_body, old_forget,
     ["forget_during_lookup", "forget_missing_partition", "forget_wrong_address",
      "forget_wrong_size", "forget_missing_flash_mutex"], "unready_forget_refuses"),
    ("publish_erase_ready_before_scan", startup_scan,
     readiness_publication + "\n" + startup_scan, ["forget_during_scan"],
     "unready_forget_refuses"),
    ("publish_erase_ready_without_history_mutex", readiness_publication,
     "    s_flash_forget_ready.store(true, std::memory_order_release);",
     ["forget_missing_history_mutex"], "unready_forget_preserves_nor"),
    ("report_forget_without_erase", "e = esp_partition_erase_range(s_flash_part, 0, s_flash_part->size);",
     "e = ESP_OK;", ["forget_ready", "forget_incomplete_scan"],
     "successful_forget_erases_entire_journal"),
]
for name, before, after, controls, oracle in mutations:
    if text.count(before) != 1:
        raise RuntimeError("Expected one mutation anchor: " + name)
    source = OUT / (name + ".cpp")
    source.write_text(text.replace(before, after, 1))
    binary = build(source, name)
    for case in controls:
        result = execute(binary, case, name + "-" + case)
        ok = oracle_failed(result, case, oracle)
        mutants.append({"mutation": name, "case": case, "compiled": True,
                        "oracle": oracle, "stdout": result.stdout,
                        "stderr": result.stderr, "exit_code": result.returncode,
                        "binary_sha256": digest(binary), "pass": ok})
        if not ok:
            (OUT / "mutation-failure.json").write_text(json.dumps(mutants[-1], indent=2) + "\n")
            raise RuntimeError("Mutation escaped named semantic oracle: " + name + " " + case)
        print("PASS compiling control=" + name + " case=" + case, flush=True)

name = "reuse_sequence_until_verified_success"
reserve = "    if (!logic::history_journal_reserve_sequence(s_flash_next_sequence, r.header.sequence)) {\n" \
          "        s_flash_seq_rejected = true;\n" \
          "        return ESP_ERR_INVALID_ARG;\n" \
          "    }\n"
success = "    s_flash_next_slot = (slot + 1) % logic::HISTORY_JOURNAL_SLOT_COUNT;\n"
if text.count(reserve) != 1 or text.count(success) != 1:
    raise RuntimeError("Expected unique sequence timing mutation anchors")
source = OUT / (name + ".cpp")
source.write_text(text.replace(reserve, "", 1).replace(
    success, success + "    s_flash_next_sequence++;\n", 1))
binary = build(source, name)
mutations.append((name,))
for case in ["trend_sequence_readback"]:
    result = execute(binary, case, name + "-" + case)
    oracle = "every_append_attempt_consumes_one_sequence"
    ok = oracle_failed(result, case, oracle)
    mutants.append({"mutation": name, "case": case, "compiled": True, "oracle": oracle,
                    "stdout": result.stdout, "stderr": result.stderr,
                    "exit_code": result.returncode, "binary_sha256": digest(binary), "pass": ok})
    if not ok:
        raise RuntimeError("Sequence timing mutation escaped oracle: " + case)
    print("PASS compiling control=" + name + " case=" + case, flush=True)

unchanged = all(digest(path) == value
                for path, value in (input_hashes | mutation_hashes).items())
receipt = {"utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
           "compiler": version, "sanitizer": args.sanitizer,
           "whole_history_translation_unit": True,
           "baseline_production_body_rewrite": False,
           "source_hashes": hashes, "baseline_binary_sha256": digest(baseline),
           "preflight_dependencies": [sorted(str(path) for path in paths)
                                      for paths in preflight_dependencies],
           "compile_dependency_checks": dependency_checks,
           "cases": results, "compiling_controls": mutants, "unknown_guards": unknowns,
           "inputs_unchanged": unchanged,
           "pass": unchanged and all(r["pass"] for r in results + mutants + unknowns)}
(OUT / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
if not receipt["pass"]:
    raise RuntimeError("Runtime inputs changed or an oracle failed")
print(f"PASS {len(results)} cases / {len(mutations)} compiling mutants / {len(mutants)} mutation oracles")
