// Deterministic source-boundary contract for the role-pinned OTA gate. Hardware acceptance is a
// separate maintainer operation; this test keeps the fail-closed host and firmware wiring stable.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(process.env.PRODUCTION_OTA_CONTRACT_ROOT || defaultRoot);
const read = rel => fs.readFileSync(path.join(root, rel), "utf8");
const occurrences = (text, token) => text.split(token).length - 1;
const section = (text, start, end) => {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `missing source section ${start}`);
  return text.slice(first, last);
};

const gate = read("scripts/production-ota-gate.py");
const workflow = read(".github/workflows/build.yml");
const ota = read("main/ota_update.cpp");
const httpOta = read("main/http_ota.cpp");
const otaHilFeed = read("main/logic/ota_hil_feed.hpp");
const httpStatus = read("main/http_status.cpp");
const health = read("main/logic/health_gate.hpp");
const mqtt = read("main/mqtt_ha.cpp");
const hook = read("tools/agent-hooks/agent_hook.py");

const abbreviated = spawnSync("python3", [
  path.join(root, "scripts/production-ota-gate.py"), "--manifest", "https://invalid/manifest.json",
], { encoding: "utf8" });
assert.equal(abbreviated.status, 2, "argparse abbreviations must fail before device contact");
assert.match(abbreviated.stderr, /unrecognized arguments: --manifest/);
if (!process.env.PRODUCTION_OTA_CONTRACT_ROOT) {
  const selfTest = spawnSync("python3", [
    "-I", "-B", path.join(root, "scripts/production-ota-gate.py"), "--self-test",
  ], { encoding: "utf8" });
  assert.equal(selfTest.status, 0, `OTA/HIL self-test failed: ${selfTest.stderr}`);

  // Python 3.9 has a socket.timeout class distinct from builtin TimeoutError. Exercise that
  // exception through the actual slow-drip self-test on every interpreter, while the ordinary
  // self-test above retains the real socket/deadline proof. An unrelated transport error must
  // still escape rather than count as the expected deadline expiration.
  const timeoutProbe = `
import runpy, socket, sys
gate = runpy.run_path(sys.argv[1], run_name="timeout_contract_probe")
namespace = gate["self_test"].__globals__
original_reader = namespace["read_compact_json_response"]
original_timeout = socket.timeout
class LegacySocketTimeout(OSError):
    pass
class UnexpectedTransportError(OSError):
    pass
assert not issubclass(LegacySocketTimeout, TimeoutError)
calls = 0
def first_read(*args, **kwargs):
    global calls
    calls += 1
    namespace["read_compact_json_response"] = original_reader
    if sys.argv[2] == "legacy":
        raise LegacySocketTimeout("legacy socket deadline expired")
    if sys.argv[2] == "builtin":
        raise TimeoutError("whole-request deadline expired")
    raise UnexpectedTransportError("unrelated transport failure")
socket.timeout = LegacySocketTimeout
namespace["read_compact_json_response"] = first_read
try:
    gate["self_test"]()
    assert calls == 1
finally:
    socket.timeout = original_timeout
    namespace["read_compact_json_response"] = original_reader
`;
  for (const kind of ["legacy", "builtin"]) {
    const expectedTimeout = spawnSync("python3", [
      "-I", "-B", "-c", timeoutProbe, path.join(root, "scripts/production-ota-gate.py"), kind,
    ], { encoding: "utf8" });
    assert.equal(expectedTimeout.status, 0,
      `${kind} timeout must satisfy the deadline self-test: ${expectedTimeout.stderr}`);
  }
  const unrelatedTransport = spawnSync("python3", [
    "-I", "-B", "-c", timeoutProbe, path.join(root, "scripts/production-ota-gate.py"), "unrelated",
  ], { encoding: "utf8" });
  assert.notEqual(unrelatedTransport.status, 0,
    "the deadline self-test must not swallow unrelated transport errors");
  assert.match(unrelatedTransport.stderr, /UnexpectedTransportError: unrelated transport failure/);
}

// Execute the production branch itself. A healthy new boot must not substitute for the old
// writer's completed verification, heap minima and OTA-task stack evidence. All I/O is replaced
// with fixtures; the real transfer observer and fail-closed verifier remain in the path.
// Keep this probe enabled for isolated mutant trees too.
const productionProbe = `
import contextlib, io, json, runpy, shutil, sys
from types import SimpleNamespace
from unittest.mock import patch
gate = runpy.run_path(sys.argv[1], run_name="production_evidence_probe")
namespace = gate["main"].__globals__
target_version = "2.0.0-dev.2"
target_elf = "abcdef123"
writer_version = "2.0.0-dev.1"
writer_elf = "123abcdef"
app_sha = "a" * 64
args = SimpleNamespace(
    self_test=False, release_hil=False, execute=True, confirm_release_hil=None,
    artifact_manifest=None, artifact_app=None, install_bench=False, confirm_bench=None,
    confirm_production="production", expected_current_version=writer_version,
    manifest_url=namespace["OFFICIAL_MANIFEST_URL"], expected_source_sha="b" * 40,
    expected_version=target_version, expected_app_sha256=app_sha,
)
valid = {
    "state": "done", "heap_min_free_bytes": 32768,
    "heap_min_largest_block_bytes": 16384, "ota_stack_min_free_bytes": 1536,
}
cases = [("valid", valid), ("stack boundary", {**valid, "ota_stack_min_free_bytes": 1024})]
for key, value in (
    ("state", "updating"), ("heap_min_free_bytes", 0),
    ("heap_min_largest_block_bytes", 0), ("ota_stack_min_free_bytes", None),
    ("ota_stack_min_free_bytes", 1023),
):
    cases.append((f"reject {key}={value}", {**valid, key: value}))
cases.append(("reject absent stack", {key: value for key, value in valid.items()
                                    if key != "ota_stack_min_free_bytes"}))
for label, transfer_sample in cases:
    events = []
    old_status = {"version": writer_version, "app_elf_sha256": writer_elf, "uptime_s": 1,
                  "ota": {"channel": "dev"}, "weather_forecast": {"configured": True}}
    target_status = {"version": target_version, "app_elf_sha256": target_elf, "uptime_s": 1,
                     "ota": {"channel": "dev"}, "weather_forecast": {"configured": True}}
    def post_once(endpoint, generation, version, sha, **kwargs):
        assert (endpoint, generation, version, sha) == ("production.invalid", 7, target_version, app_sha)
        events.append("post")
        return 8
    def wait(host, version, elf, endpoint, evidence=None):
        assert (host, version, elf, endpoint) == ("production.invalid", target_version, target_elf,
                                                "production.invalid")
        assert evidence is not None, "production failed to collect the old writer's evidence"
        gate["record_ota_transfer_evidence"](transfer_sample, evidence)
        # The rebooted firmware resets these counters; it must not replace completed evidence.
        gate["record_ota_transfer_evidence"]({"state": "", "heap_min_free_bytes": 0,
            "heap_min_largest_block_bytes": 0, "ota_stack_min_free_bytes": None}, evidence)
        events.append("reboot")
        return target_status
    def verify(host, evidence, **kwargs):
        assert host == "production.invalid"
        assert kwargs == {"phase": "production target", "writer_version": writer_version,
                          "writer_elf": writer_elf}
        gate["require_ota_transfer_evidence"](host, evidence, **kwargs)
        events.append("verified")
    def stress(**kwargs):
        events.append(f"stress {kwargs['host']}")
        return {"uptime_s": 181}
    def status(endpoint, **kwargs):
        assert endpoint == "production.invalid"
        return target_status if "reboot" in events else old_status
    def bench_cycle(**kwargs):
        events.append("stress bench.invalid")
        return {"cold_stress": {"uptime": [1, 181], "counters_after": {}}}
    def verify_checks(source_sha):
        assert source_sha == args.expected_source_sha, "host checks lost the artifact source binding"
    replacements = {
        "parse_args": lambda: args, "request_limited_bytes": lambda *a, **k: b"{}",
        "validate_manifest": lambda *a: "https://feed.invalid/app.bin",
        "require_legacy_bench_restore_manifest": lambda *a: None,
        "require_official_manifest_snapshot": lambda *a: None,
        "verify_local_source": lambda *a: None, "request_bytes": lambda *a, **k: b"image",
        "verify_image": lambda *a: target_elf, "verify_http_range_support": lambda *a: None,
        "run_local_gates": verify_checks,
        "load_inventory": lambda: {role: {"host": f"{role}.invalid", "mac": role}
                                    for role in ("bench", "production")},
        "validate_release_manifest": lambda *a: ("1.0.0", "c" * 64, "https://feed.invalid/release.bin", "d" * 40),
        "verify_release_source_binding": lambda *a: None,
        "request_json": lambda *a: target_status, "validate_identity": lambda *a, **k: None,
        "wait_for_bench_health_window": lambda *a, **k: target_status,
        "exercise_bench_full_download": bench_cycle, "stress_board": stress,
        "resolve_http_endpoint": lambda host: host, "request_status_deadline": status,
        "wait_for_production_promotion_readiness": lambda endpoint, before, **k: before,
        "wait_for_ota_offer": lambda *a, **k: 7, "post_update_once": post_once,
        "wait_for_new_firmware": wait, "require_ota_transfer_evidence": verify,
        "confirm_production_probation": lambda **k: (
            {"image_state": "valid", "rollback_pending": False, "uptime_s": 181}, target_status),
        "verify_retained_x10a": lambda *a: {"rows": 1},
    }
    output = io.StringIO()
    with patch.dict(namespace, replacements), contextlib.redirect_stdout(output):
        try:
            assert gate["main"]() == 0
        except gate["GateError"]:
            assert label.startswith("reject"), label
            assert events == ["stress bench.invalid", "post", "reboot"], events
            assert output.getvalue() == "", "failed production evidence published a success report"
        else:
            assert not label.startswith("reject"), label
            assert events == ["stress bench.invalid", "post", "reboot", "verified",
                              "stress production.invalid"], events
            evidence = json.loads(output.getvalue())["production"]["ota_download_heap"]
            assert evidence["saw_done"] is True
            for key in ("heap_min_free_bytes", "heap_min_largest_block_bytes", "ota_stack_min_free_bytes"):
                assert evidence[key] == transfer_sample[key], (key, evidence)
        finally:
            if namespace["ACTIVE_JOURNAL"] is not None:
                shutil.rmtree(namespace["ACTIVE_JOURNAL"].directory)
`;
const productionEvidence = spawnSync("python3", [
  "-I", "-B", "-c", productionProbe, path.join(root, "scripts/production-ota-gate.py"),
], { encoding: "utf8" });
assert.equal(productionEvidence.status, 0,
  `production must collect, validate and retain writer evidence: ${productionEvidence.stderr}`);

// Executed controller fixtures: no inventory, board, feed or signing key is contacted. Keep this
// standalone probe available to the mutation runner so syntax errors and unrelated failures cannot
// count as a killed regression in cold ordering, privacy or partial receipt behavior.
const coldReceiptProbe = String.raw`
import contextlib, hashlib, io, json, os, runpy, shutil, stat, sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError
# Set the mask in this isolated child so the journal permission test also detects
# a request for group or other access when the parent runs with umask 077.
os.umask(0o022)
gate = runpy.run_path(sys.argv[1], run_name="cold_receipt_probe")
ns = gate["main"].__globals__
def check(condition, label):
    assert condition, "COLD_RECEIPT: " + label
target, writer, elf, old_elf, sha = "2.0.0-dev.2", "2.0.0-dev.1", "abcdef123", "123abcdef", "a" * 64
counters = {"heap_restarts": 0, "mqtt_skipped": 0, "poll_skipped": 0, "crc_err": 0, "timeout_err": 0}
def board(version=target, image=elf, uptime=13):
    return {"version": version, "app_elf_sha256": image, "uptime_s": uptime,
            "sys": {"free_heap": 65536, "max_alloc": 32768, "reset_reason": "sw",
                    **{key: counters[key] for key in ("heap_restarts", "mqtt_skipped", "poll_skipped")}},
            "hp": {"crc_err": 0, "timeout_err": 0}, "ota": {"channel": "dev"},
            "weather_forecast": {"configured": True, "fetching": False},
            "mqtt": {"connected": True}}
stress_receipt = {"uptime": [13, 193], "counters_before": counters, "counters_after": counters,
                  "samples": {"status": 400, "values": 180, "diag": 20},
                  "probation_before": {"image_state": "pending_verify", "rollback_pending": True,
                                       "uptime_s": 13}, "free_heap": 65536, "largest_block": 32768}
transfer = {"saw_done": True, "heap_min_free_bytes": 32768, "heap_min_largest_block_bytes": 16384,
            "ota_stack_min_free_bytes": 1536, "ota_stack_present_at_done": True}

# The real bench installer must enter pressure directly after identity/transfer verification.
events = []
def install_post(*args, **kwargs):
    events.append("post")
    return 8
def install_wait(*args):
    args[-1].update(transfer)
    events.append("returned")
    return board()
def cold_stress(**kwargs):
    check(kwargs.get("require_pending_image") is True, "bench pressure omitted pending witness")
    check(events == ["post", "returned"], "bench pressure warmed up before stress")
    events.append("cold stress")
    return stress_receipt
def warm_health(*args, **kwargs):
    events.append("warm health")
    return board(uptime=105)
def install_confirm(**kwargs):
    check(events == ["post", "returned", "cold stress"], "confirmation preceded cold stress")
    events.append("valid")
    return {"image_state": "valid", "rollback_pending": False, "uptime_s": 194}
common = {"resolve_http_endpoint": lambda host: host, "validate_identity": lambda *a, **k: None,
          "require_official_manifest_snapshot": lambda *a: None,
          "request_status_deadline": lambda *a, **k: board(writer, old_elf),
          "wait_for_ota_offer": lambda *a, **k: 7, "post_update_once": install_post,
          "wait_for_new_firmware": install_wait, "stress_board": cold_stress,
          "wait_for_bench_health_window": warm_health, "confirm_bench_probation": install_confirm}
with patch.dict(ns, common):
    installed = gate["install_bench_target"](host="bench.invalid", mac="bench", current_version=writer,
        target_version=target, target_sha256=sha, target_elf=elf,
        target_source_sha="b" * 40, target_manifest_sha256="c" * 64)
check(events == ["post", "returned", "cold stress", "valid"], "bench acceptance order")
check(installed.get("probation_confirmed") is True, "bench accepted without valid probation")

# Exercise the full release/restore function with one deterministic probe iteration per worker.
events = []
in_worker = [False]
class OneIteration:
    def __init__(self): self.stopped = False
    def is_set(self): return self.stopped
    def wait(self, seconds): self.stopped = True
    def set(self): self.stopped = True
stop = OneIteration()
class Worker:
    name = "fixture-worker"
    def __init__(self, *, target, args, daemon): self.target, self.args = target, args
    def start(self):
        stop.stopped, in_worker[0] = False, True
        try: self.target(*self.args)
        finally: in_worker[0] = False
    def join(self, timeout): pass
    def is_alive(self): return False
def cycle_status(*args, **kwargs):
    if in_worker[0]: raise HTTPError("http://fixture.invalid", 503, "busy", {}, None)
    return board("1.0.2", old_elf) if "release returned" in events else board()
def cycle_values(*args, **kwargs):
    raise HTTPError("http://fixture.invalid", 503, "busy", {}, None)
def cycle_json(*args, **kwargs): return {"ok": True, "generation": 7}
def cycle_wait(host, version, image, endpoint, evidence):
    evidence.update(transfer)
    events.append("release returned" if version == "1.0.2" else "target returned")
    return board(version, image)
def cycle_health(*args, **kwargs):
    check(kwargs.get("phase") == "release", "current restore warmed before cold pressure")
    events.append("release health")
    return board("1.0.2", old_elf, 105)
def cycle_stress(**kwargs):
    check(kwargs.get("require_pending_image") is True, "restore pressure omitted pending witness")
    check(events == ["release returned", "release health", "target returned"], "restore cold order")
    events.append("cold stress")
    return stress_receipt
def cycle_confirm(**kwargs):
    check(events[-1] == "cold stress", "restore confirmed before stress")
    events.append("valid")
    return {"image_state": "valid", "rollback_pending": False, "uptime_s": 194}
with patch.dict(ns, {"resolve_http_endpoint": lambda host: host,
    "validate_identity": lambda *a, **k: None, "require_official_manifest_snapshot": lambda *a: None,
    "wait_for_ota_offer": lambda *a, **k: 7, "post_update_once": lambda *a, **k: 8,
    "request_status_deadline": cycle_status, "request_values_deadline": cycle_values,
    "request_diag_deadline": lambda *a, **k: b"diagnostics", "request_json_deadline": cycle_json,
    "wait_for_new_firmware": cycle_wait, "wait_for_bench_health_window": cycle_health,
    "ota_offer_ready": lambda *a, **k: True, "stress_board": cycle_stress,
    "confirm_bench_probation": cycle_confirm}), patch.object(ns["threading"], "Event", lambda: stop), \
    patch.object(ns["threading"], "Thread", Worker), patch.object(ns["time"], "sleep", lambda seconds: None):
    cycle = gate["exercise_bench_full_download"](host="bench.invalid", mac="bench",
        target_source_sha="b" * 40, target_version=target, target_sha256=sha,
        target_manifest_sha256="c" * 64, target_elf=elf, release_version="1.0.2",
        release_sha256="d" * 64, release_elf=old_elf,
        release_source_sha="e" * 40, release_manifest_sha256="f" * 64)
check(events[-2:] == ["cold stress", "valid"], "restore omitted cold pressure or confirmation")
check(cycle.get("cold_stress") == stress_receipt, "restore dropped completed cold pressure")

# Reach the actual pressure precondition, stopping before any live worker can start.
class PressureStart(RuntimeError): pass
for image_state, rollback_pending, uptime, accepted in (
    ("pending_verify", True, 13, True), ("valid", False, 105, False),
    ("pending_verify", True, 121, False), ("pending_verify", False, 13, False),
):
    virtual_time = [0.0]
    def advance(seconds): virtual_time[0] += max(seconds, 0.001)
    def pressure_checkpoint(phase, **updates):
        witness = updates["test_board"]["stress"].get("probation_before")
        check(witness is not None and witness.get("image_state") == "pending_verify", "pending witness absent")
        raise PressureStart()
    with patch.dict(ns, {"resolve_http_endpoint": lambda host: host,
        "validate_identity": lambda *a, **k: None, "request_status_deadline": lambda *a, **k: board(uptime=uptime),
        "request_json_deadline": lambda *a, **k: {"image_state": image_state, "rollback_pending": rollback_pending},
        "journal_checkpoint": pressure_checkpoint}), \
        patch.object(ns["time"], "monotonic", lambda: virtual_time[0]), \
        patch.object(ns["time"], "sleep", advance):
        try:
            gate["stress_board"](host="bench.invalid", mac="bench", version=target, elf=elf,
                require_x10a=False, require_weather=False, expected_app_sha256=sha, expected_channel="dev",
                require_pending_image=True)
        except PressureStart:
            check(accepted, "warm or unarmed pressure was accepted")
        except gate["GateError"]:
            check(not accepted, "cold armed pressure was rejected")
        else:
            check(False, "pressure precondition did not run")

# Heap readiness may recover during the existing window; exercise the actual admission path,
# ending at its durable checkpoint before pressure workers or any live request can start.
for production in (False, True):
    for scenario in ("free recovery", "block recovery", "both recovery", "threshold boundary",
                     "free shortage", "block shortage", "deadline recovery", "late response",
                     "sleep expiry", "remaining budget", "late boot", "reboot",
                     "heap_restarts", "mqtt_skipped", "poll_skipped", "mac", "version", "elf"):
        label = ("production " if production else "bench ") + scenario
        accepted = scenario in ("free recovery", "block recovery", "both recovery",
                                "threshold boundary", "remaining budget")
        virtual, requests, entered = [0.0], [0], []
        host = "production.invalid" if production else "bench.invalid"
        def readiness_status(endpoint, *, timeout):
            check(endpoint == host, label + ": endpoint changed")
            requests[0] += 1
            check(requests[0] < 1300, label + ": readiness lost its absolute deadline")
            if requests[0] > 1:
                check(0 < timeout <= min(1, 120 - virtual[0]),
                      label + ": status request exceeded its remaining deadline")
            result = board(uptime=10)
            result["wifi"] = {"mac": "02:00:00:00:00:01", "connected": True, "rolled_back": False}
            result["sys"]["safe_mode"] = False
            result["hp"].update(connected=True, values=129)
            result["weather_forecast"]["fetching"] = False
            result["sys"].update(free_heap=ns["MIN_FINAL_FREE_HEAP"],
                                 max_alloc=ns["MIN_FINAL_LARGEST_BLOCK"])
            first = requests[0] == 1
            if scenario == "threshold boundary": return result
            shortage = first or scenario in ("free shortage", "block shortage")
            if scenario == "deadline recovery": shortage = virtual[0] < 120.25
            if scenario == "remaining budget":
                shortage = requests[0] <= 2
                if requests[0] == 2: virtual[0] = 119.75
                if requests[0] == 3:
                    virtual[0], result["uptime_s"] = 119.99, 120
            if shortage:
                field = "max_alloc" if scenario in ("block recovery", "block shortage") else "free_heap"
                result["sys"][field] -= 1
                if scenario == "both recovery": result["sys"]["max_alloc"] -= 1
            elif scenario == "late response": virtual[0] = 120.0
            elif scenario == "late boot": result["uptime_s"] = 121
            elif scenario == "reboot": result["uptime_s"] = 9
            elif scenario in ("heap_restarts", "mqtt_skipped", "poll_skipped"):
                result["sys"][scenario] = 1
            elif scenario == "mac": result["wifi"]["mac"] = "other"
            elif scenario == "version": result["version"] = writer
            elif scenario == "elf": result["app_elf_sha256"] = old_elf
            return result
        def readiness_sleep(seconds):
            check(0 < seconds <= min(0.1, 120 - virtual[0]),
                  label + ": sleep exceeded its remaining deadline")
            virtual[0] += 120 if scenario == "sleep expiry" else seconds
        def readiness_checkpoint(phase, **updates):
            expected = "production_pressure_started" if production else "bench_cold_pressure_started"
            check(phase == expected, label + ": wrong pressure checkpoint")
            entered.append(virtual[0])
            raise PressureStart()
        with patch.dict(ns, {"resolve_http_endpoint": lambda host: host,
            "request_status_deadline": readiness_status,
            "request_json_deadline": lambda *a, **k: {"image_state": "pending_verify", "rollback_pending": True},
            "journal_checkpoint": readiness_checkpoint}), \
            patch.object(ns["time"], "monotonic", lambda: virtual[0]), \
            patch.object(ns["time"], "sleep", readiness_sleep):
            try:
                gate["stress_board"](host=host, mac="02:00:00:00:00:01", version=target, elf=elf,
                    require_x10a=production, require_weather=production,
                    expected_app_sha256=sha, expected_channel="dev", require_pending_image=not production)
            except PressureStart:
                check(accepted, label + ": unsafe readiness admitted pressure")
                check(virtual[0] < 120, label + ": pressure entered after deadline")
                check(requests[0] > 1 or scenario == "threshold boundary",
                      label + ": transient heap was not observed again")
            except gate["GateError"]:
                check(not accepted, label + ": timely heap recovery was rejected")
            else:
                check(False, label + ": pressure checkpoint did not run")
        check(bool(entered) == accepted, label + ": admission result disagrees")

# Confirmation belongs to the same boot, counters and identity that completed pressure.
for uptime, skip, state, pending, timeout_before, timeout_after, accepted in (
    (194, 0, "valid", False, 0, 0, True), (3, 0, "valid", False, 0, 0, False),
    (194, 1, "valid", False, 0, 0, False), (194, 0, "unarmed", False, 0, 0, False),
    (194, 0, "valid", False, 5, 6, True), (194, 0, "valid", False, 5, 9, False),
    (194, 0, "valid", False, 5, 4, False),
):
    status = board(uptime=uptime)
    status["sys"]["mqtt_skipped"] = skip
    status["hp"]["timeout_err"] = timeout_after
    confirmation_stress = {**stress_receipt, "counters_after": {**counters, "timeout_err": timeout_before}}
    with patch.dict(ns, {"resolve_http_endpoint": lambda host: host,
        "validate_identity": lambda *a, **k: check(k["version"] == target and k["elf"] == elf, "confirmation identity"),
        "request_status_deadline": lambda *a, **k: status,
        "request_json_deadline": lambda *a, **k: {"image_state": state, "rollback_pending": pending}}):
        try:
            confirmed = gate["confirm_bench_probation"](host="bench.invalid", mac="bench", version=target,
                                                       elf=elf, stress=confirmation_stress)
        except gate["GateError"]:
            check(not accepted, "healthy confirmation rejected")
        else:
            check(accepted and confirmed["image_state"] == "valid", "unhealthy confirmation accepted")

# A valid compact image response cannot confirm the full status sampled before it. Bind one fresh
# status after that response and reject a new boot, changed identity/counters or lost safe heap.
for defect in (None, "reboot", "heap_restarts", "mqtt_skipped", "poll_skipped", "crc_err",
               "mac", "version", "elf", "free_heap", "largest_block", "timeout regression",
               "timeout excess", "short final budget", "expired before final", "expired final"):
    before, after = board(uptime=194), board(uptime=206)
    before["wifi"] = {"mac": "bench", "connected": True, "rolled_back": False}
    after["wifi"] = dict(before["wifi"])
    before["hp"]["timeout_err"], after["hp"]["timeout_err"] = 6, 7
    confirmation_stress = {**stress_receipt, "counters_after": {**counters, "timeout_err": 5}}
    if defect == "reboot": after["uptime_s"] = 3
    if defect in ("heap_restarts", "mqtt_skipped", "poll_skipped"): after["sys"][defect] = 1
    if defect == "crc_err": after["hp"]["crc_err"] = 1
    if defect == "mac": after["wifi"]["mac"] = "other"
    if defect == "version": after["version"] = writer
    if defect == "elf": after["app_elf_sha256"] = old_elf
    if defect == "free_heap": after["sys"]["free_heap"] = ns["MIN_FINAL_FREE_HEAP"] - 1
    if defect == "largest_block": after["sys"]["max_alloc"] = ns["MIN_FINAL_LARGEST_BLOCK"] - 1
    if defect == "timeout regression": after["hp"]["timeout_err"] = 5
    if defect == "timeout excess": after["hp"]["timeout_err"] = 9
    sequence, virtual = [], [0.0]
    def full_status(endpoint, *, timeout):
        check(endpoint == "bench.invalid", "confirmation changed its pinned endpoint")
        check(0 < timeout <= ns["HTTP_TIMEOUT_S"], "confirmation status exceeded its request bound")
        final = "image" in sequence
        sequence.append("status")
        if final and defect in ("short final budget", "expired final"):
            check(timeout <= 1, "fresh confirmation ignored its remaining absolute deadline")
            virtual[0] = 149.5 if defect == "short final budget" else 150.0
        return after if final else before
    def image_status(endpoint, route, *, timeout):
        check(endpoint == "bench.invalid" and route == "/ota/status", "confirmation compact route")
        sequence.append("image")
        if defect in ("short final budget", "expired final"): virtual[0] = 149.0
        if defect == "expired before final": virtual[0] = 150.0
        return {"image_state": "valid", "rollback_pending": False}
    accepted = defect in (None, "short final budget")
    with patch.dict(ns, {"resolve_http_endpoint": lambda host: host,
        "request_status_deadline": full_status, "request_json_deadline": image_status}), \
        patch.object(ns["time"], "monotonic", lambda: virtual[0]):
        try:
            confirmed = gate["confirm_bench_probation"](host="bench.invalid", mac="BENCH", version=target,
                                                       elf=elf, stress=confirmation_stress)
        except gate["GateError"]:
            check(not accepted, "healthy final confirmation rejected")
        else:
            check(accepted, "unsafe status after valid image observation accepted: " + str(defect))
            check(sequence == ["status", "image", "status"], "fresh status missing after valid image")
            check(confirmed["uptime_s"] == 206, "confirmation returned stale pre-image uptime")

args = SimpleNamespace(self_test=False, release_hil=False, execute=True, confirm_release_hil=None,
    artifact_manifest=None, artifact_app=None, install_bench=False, confirm_bench=None,
    confirm_production="production", expected_current_version=writer,
    manifest_url=ns["OFFICIAL_MANIFEST_URL"], expected_source_sha="b" * 40,
    expected_version=target, expected_app_sha256=sha)
for failing_phase in (None, "ack lost", "compact ack lost", "return", "stress", "retained", "journal before write", "journal on failure"):
    events, syncs = [], []
    failed = [False]
    def stop(error):
        failed[0] = True
        raise error
    def read_status(*args, **kwargs):
        check(not failed[0], "error handler performed a network query")
        return board() if "returned" in events else board(writer, old_elf)
    def read_json(*args, **kwargs):
        check(not failed[0], "error handler performed a network query")
        return board()
    def post(*args, **kwargs):
        check(len([e for e in events if e == "post"]) == 0, "production POST retried")
        saved = json.loads(ns["ACTIVE_JOURNAL"].path.read_text())
        check(saved["phase"] == "production_write_attempted", "attempt was not durable before POST")
        check(saved["receipt"]["production"].get("executed") is None, "uncertain POST claimed false or complete")
        check(len(syncs) == 2 * len(saved["phases"]), "attempt lacked durable file/directory fsync")
        times = saved.get("phase_elapsed_ms", [])
        check(len(times) == len(saved["phases"]) and times == sorted(times) and times[0] >= 0,
              "journal did not retain chronological monotonic phase timings")
        events.append("post")
        if failing_phase == "ack lost": stop(OSError("private-host private-topic private-coordinate"))
        if failing_phase == "compact ack lost": stop(gate["CompactTransportError"]("private-host disconnected before acknowledgment"))
        return 8
    def wait(*args):
        args[-1].update(transfer)
        events.append("returned")
        if failing_phase == "return": stop(gate["GateError"]("private-host private-topic"))
        return board()
    def stress(**kwargs):
        check(kwargs["host"] == "production.invalid", "main repeated warm bench pressure")
        events.append("stress")
        if failing_phase in ("stress", "journal on failure"): stop(gate["GateError"]("private-coordinate"))
        return stress_receipt
    def retained(*args):
        events.append("retained")
        if failing_phase == "retained": stop(gate["GateError"]("private-topic"))
        return {"topic": "private-topic", "retained": True, "bytes": 12, "rows": 1, "groups": 1}
    def checkpoint(journal, phase, **kwargs):
        if (failing_phase == "journal before write" and phase == "production_write_attempted") or \
           (failing_phase == "journal on failure" and phase == "blocked"):
            stop(OSError("fixture journal write failure"))
        return original_checkpoint(journal, phase, **kwargs)
    original_checkpoint, original_fsync = gate["GateJournal"].checkpoint, os.fsync
    def sync(fd):
        syncs.append(fd)
        original_fsync(fd)
    patches = {"parse_args": lambda: args, "request_limited_bytes": lambda *a, **k: b"{}",
        "require_official_manifest_snapshot": lambda *a: None,
        "validate_manifest": lambda *a: "https://feed.invalid/app.bin", "require_legacy_bench_restore_manifest": lambda *a: None,
        "verify_local_source": lambda *a: None, "request_bytes": lambda *a, **k: b"image",
        "verify_image": lambda *a: elf, "verify_http_range_support": lambda *a: None, "run_local_gates": lambda *args: None,
        "load_inventory": lambda: {role: {"host": role + ".invalid", "mac": "private-mac"} for role in ("bench", "production")},
        "validate_release_manifest": lambda *a: ("1.0.2", "c" * 64, "https://feed.invalid/release.bin", "d" * 40),
        "verify_release_source_binding": lambda *a: None, "request_json": read_json,
        "validate_identity": lambda *a, **k: None, "wait_for_bench_health_window": lambda *a, **k: board(uptime=105),
        "exercise_bench_full_download": lambda **k: {"cold_stress": stress_receipt, "target_download_heap": transfer},
        "stress_board": stress, "resolve_http_endpoint": lambda host: host,
        "request_status_deadline": read_status,
        "wait_for_production_promotion_readiness": lambda endpoint, before, **k: before,
        "wait_for_ota_offer": lambda *a, **k: 7, "post_update_once": post, "wait_for_new_firmware": wait,
        "verify_retained_x10a": retained}
    patches["confirm_production_probation"] = lambda **k: (
        {"image_state": "valid", "rollback_pending": False, "uptime_s": 194}, board())
    output, errors = io.StringIO(), io.StringIO()
    journal = None
    try:
        with patch.dict(ns, patches), patch.object(gate["GateJournal"], "checkpoint", checkpoint), \
             patch.object(os, "fsync", sync), contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            try:
                result = gate["cli_main"]()
            except gate["CompactTransportError"]:
                check(False, "compact transport disconnect escaped the blocked receipt")
            journal = ns["ACTIVE_JOURNAL"]
        check(journal is not None, "journal absent: " + errors.getvalue())
        check(stat.S_IMODE(journal.directory.stat().st_mode) == 0o700, "private journal directory mode")
        check(stat.S_IMODE(journal.path.stat().st_mode) == 0o600, "private journal file mode")
        saved = json.loads(journal.path.read_text())
        report = json.loads(output.getvalue())
        if failing_phase is None:
            check(result == 0 and saved["outcome"] == "passed", "successful delivery report")
            check(report["production"].get("retained_passed") is True, "success omitted completed retained proof")
        else:
            check(result == 2 and report.get("outcome") == "blocked", "failed delivery emitted success or wrong code")
            check(all(word not in output.getvalue() for word in (".invalid", "private-", "topic", "coordinate", "host", "mac")), "public partial receipt leaked private data")
            proof = report["receipt"]
            check(proof["test_board"]["full_binary_download"]["target_download_heap"]["saw_done"] is True,
                  "blocked receipt lost completed bench proof")
            production = proof["production"]
            if failing_phase == "journal before write":
                check(events == [], "write proceeded without durable attempt")
            else:
                check(events.count("post") == 1, "failed phase retried POST")
                check(production.get("write_attempted") is True, "blocked report omitted attempt")
                check(production.get("executed") is (None if failing_phase in ("ack lost", "compact ack lost") else True), "false executed after possible write")
                if failing_phase not in ("ack lost", "compact ack lost"):
                    check(production.get("write_acknowledged") is True, "blocked report lost acknowledged write")
                    check(production.get("ota_download_heap", {}).get("saw_done") is True, "blocked report lost completed transfer")
                if failing_phase in ("stress", "retained", "journal on failure"):
                    check(production.get("target_returned") is True, "blocked report lost returned target")
                    check(production.get("transfer_verified") is True, "blocked report lost verified transfer")
                if failing_phase == "retained":
                    check(production.get("stress_passed") is True, "blocked report lost passed stress")
                check(production.get("retained_passed") is not True, "failed delivery claimed retained completion")
        # Even allowed-shaped fields cannot smuggle arbitrary private strings through the projection.
        journal.receipt["test_board"].update({"version": "private-host", "samples": {"status": "private-topic"}})
        journal.phases.append("private-coordinate")
        check("private-" not in json.dumps(gate["public_receipt"](journal)), "projection trusted allowed keys without typed values")
    finally:
        if journal is not None:
            shutil.rmtree(journal.directory)
        ns["ACTIVE_JOURNAL"] = None
for route, expected_route in (("/status?fixture=hidden", "/status"),
                              ("/private-fixture?fixture=hidden", "unclassified")):
    journal = ns["GateJournal"]()
    ns["ACTIVE_JOURNAL"] = journal
    journal.checkpoint("bench_cold_pressure_started")
    class ErrorConnection:
        reads = 0
        def settimeout(self, remaining):
            check(remaining > 0, "failure fixture lost request deadline")
        def recv(self, size):
            self.reads += 1
            check(self.reads == 1, "error path performed a follow-up read")
            return b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n"
    connection = ErrorConnection()
    def fixture_main():
        gate["read_bounded_http_response"](connection, "bench.invalid", route,
            ns["time"].monotonic() + 5, max_body_bytes=1024, allow_chunked=False)
    output, errors = io.StringIO(), io.StringIO()
    try:
        with patch.dict(ns, {"main": fixture_main}), contextlib.redirect_stdout(output), \
                contextlib.redirect_stderr(errors):
            result = gate["cli_main"]()
        check(result == 2, "HTTP 503 did not remain fail-closed")
        saved = json.loads(journal.path.read_text())
        context = saved.get("private_error_context", {})
        check(context.get("previous_phase") == "bench_cold_pressure_started", "lost prior failure phase")
        check(context.get("exception_type") == "HTTPError" and context.get("http_status") == 503,
              "lost typed HTTP failure")
        check(context.get("route") == expected_route, "lost or exposed unclassified route")
        check(context.get("gate_sha256") == hashlib.sha256(Path(sys.argv[1]).read_bytes()).hexdigest(),
              "failure evidence lost executing gate identity")
        frames = context.get("frames", [])
        check(0 < len(frames) <= 6 and any(frame.get("function") == "read_bounded_http_response"
                                        for frame in frames), "lost bounded gate callsite")
        check(all(set(frame) == {"function", "line"} and isinstance(frame["line"], int)
                  for frame in frames), "failure context copied frame paths or locals")
        check(all(value not in json.dumps(context) for value in (".invalid", "hidden", "private-fixture")),
              "private failure context copied URL host/query or arbitrary route")
        report = json.loads(output.getvalue())
        check(report["outcome"] == "blocked" and report["receipt"]["production"]["executed"] is False,
              "failure fixture invented a production write")
        check(all(value not in output.getvalue() for value in
                  ("private_error", "frames", "http_status", "gate_sha256", "hidden", ".invalid")),
              "public blocked receipt exposed private failure context")
        check(connection.reads == 1, "HTTP failure retried its request")
    finally:
        shutil.rmtree(journal.directory)
        ns["ACTIVE_JOURNAL"] = None
print("cold-receipt behavioral fixtures passed")
`;
const coldReceipt = spawnSync("python3", [
  "-I", "-B", "-c", coldReceiptProbe, path.join(root, "scripts/production-ota-gate.py"),
], { encoding: "utf8" });
assert.equal(coldReceipt.status, 0,
  `cold pressure and durable blocked receipts must preserve evidence: ${coldReceipt.stderr}`);

// Executed HIL history fixtures. Every transport, clock, artifact and controller is local/fake.
// The mutation runner executes this probe directly so unrelated errors cannot kill a mutant.
const hilHistoryProbe = String.raw`
import contextlib, copy, hashlib, json, runpy, sys, tempfile
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
gate = runpy.run_path(sys.argv[1], run_name="hil_history_probe")
ns = gate["main"].__globals__
def check(condition, label):
    assert condition, "HIL_HISTORY: " + label
def rejected(call, label):
    try:
        call()
    except (gate["GateError"], gate["CompactTransportError"], TimeoutError):
        return
    check(False, label + " was accepted")
old_boot, new_boot = "a" * 16, "b" * 16
wall, anchor = 1800003000, 1800000060
def status(boot=old_boot, version="2.0.0", elf="123456789"):
    return {"boot_id": boot, "version": version, "app_elf_sha256": elf, "uptime_s": 105,
        "wifi": {"mac": "FIXTURE", "connected": True, "rolled_back": False},
        "ntp": {"synced": True, "time": datetime.fromtimestamp(wall, timezone.utc).isoformat()},
        "hp": {"connected": True, "rx": 44, "tx": 43, "proto": "I", "crc_err": 0, "timeout_err": 0},
        "profile": {"id": "fixture"}, "ota": {"channel": "release"},
        "mqtt": {"base": "canary", "base_custom": True},
        "sys": {"heap_restarts": 0, "mqtt_skipped": 0, "poll_skipped": 0},
        "history": {"epoch": 1, "dt": 300, "persist": "power_cycle",
                    "rows": [{"id": "leaving_water"}, {"id": "return_water"}]}}
def payload(row="leaving_water", boot=old_boot):
    return {"id": row, "source": "x10a", "boot_id": boot, "epoch": 1, "dt": 300,
            "unit": "degC", "t0": anchor, "v": [120, None, 130, 140, 150], "held": []}
def periodic_payload(row="leaving_water", boot=old_boot, offset=0):
    value = payload(row, boot)
    value.update(t0=(wall // 300 - 288) * 300 + 60 + offset,
                 v=([120, 130] if row == "leaving_water" else [220, 230]) * 144)
    return value
identity, _ = gate["hil_history_status"](status())
cells = gate["hil_history_cells"](payload(), "leaving_water", identity, wall)
canary = gate["hil_history_canary"](cells, wall)
check(list(canary["cells"].values()) == [120, None, 130, 140, 150], "baseline discarded gaps")
shifted_seconds = payload(); shifted_seconds["t0"] += 60
gate["compare_hil_history"](canary, gate["hil_history_cells"](
    shifted_seconds, "leaving_water", identity, wall))
appended = payload(); appended["v"] += [None, 160]
gate["compare_hil_history"](canary, gate["hil_history_cells"](
    appended, "leaving_water", identity, wall))
for field, value in [("source", "modbus"), ("id", "flow"), ("boot_id", new_boot),
                     ("epoch", 2), ("dt", True), ("unit", None), ("v", [True]),
                     ("v", [float("nan")]), ("v", [1] * 289), ("held", [[0, 1]])]:
    bad = payload(); bad[field] = value
    rejected(lambda: gate["hil_history_cells"](bad, "leaving_water", identity, wall), "invalid " + field)
for mutation in ("missing", "changed", "gap filled", "bucket shifted", "new only", "unit changed"):
    bad = payload()
    if mutation == "missing": bad["v"] = bad["v"][1:]; bad["t0"] += 300
    if mutation == "changed": bad["v"][0] = 121
    if mutation == "gap filled": bad["v"][1] = 0
    if mutation == "bucket shifted": bad["t0"] += 300
    if mutation == "new only": bad["t0"] = wall - 540; bad["v"] = [120, 130]
    if mutation == "unit changed": bad["unit"] = "bar"
    actual = gate["hil_history_cells"](bad, "leaving_water", identity, wall)
    rejected(lambda: gate["compare_hil_history"](canary, actual), mutation)
constant = payload(); constant["v"] = [120] * 5
rejected(lambda: gate["hil_history_canary"](gate["hil_history_cells"](
    constant, "leaving_water", identity, wall), wall), "uninformative constant canary")

# Concrete subsecond regression: the route floors 0.5 s to zero, the journal subtracts one second.
check(900 // 300 == 3 and (900 - 1) // 300 == 2, "subsecond ambiguity fixture")
ambiguous = payload(); ambiguous.update(t0=900, v=[120, 130])
rejected(lambda: gate["hil_history_cells"](ambiguous, "leaving_water", identity, wall),
         "900 s / 500000 us ambiguous anchor")
margin = ns["HIL_HISTORY_ANCHOR_MARGIN_S"]
for phase in list(range(margin + 1)) + list(range(300 - margin, 300)):
    ambiguous = payload(); ambiguous["t0"] = anchor // 300 * 300 + phase
    rejected(lambda: gate["hil_history_cells"](ambiguous, "leaving_water", identity, wall),
             "uncertain wall phase " + str(phase))

# Real bounded HTTP parser and the new reader, fed an in-memory socket, including chunked framing.
class Wire:
    def __init__(self, raw): self.raw, self.sent, self.write_closed = raw, b"", False
    def settimeout(self, value): check(0 < value <= 5, "transport timeout not bounded")
    def connect(self, address): pass
    def sendall(self, value): self.sent += value
    def recv(self, count):
        value, self.raw = self.raw[:count], self.raw[count:]
        return value
    def shutdown(self, how):
        check(how == ns["socket"].SHUT_WR, "history request did not half-close its write side")
        self.write_closed = True
    def close(self): pass
endpoint = ns["ResolvedHttpEndpoint"](2, 1, 6, ("fixture.invalid", 80), "fixture.invalid")
body = json.dumps(payload()).encode()
wire = Wire(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
    format(len(body), "x").encode() + b"\r\n" + body + b"\r\n0\r\n\r\n")
with patch.object(ns["socket"], "socket", lambda *a: wire):
    check(gate["request_history_deadline"](endpoint, "leaving_water", timeout=5) == payload(),
          "valid chunked history refused")
check(b"GET /history?row=leaving_water&source=x10a HTTP/1.1" in wire.sent, "source query omitted")
check(wire.write_closed, "history request returned before the peer-close handshake")
for raw in (b"HTTP/1.1 200 OK\r\nContent-Length: 8193\r\n\r\n" + b" " * 8191 + b"{}",
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{}",
            b"HTTP/1.1 200 OK\r\nContent-Length: 13\r\n\r\n{\"v\":1,\"v\":2}",
            b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nNaN"):
    with patch.object(ns["socket"], "socket", lambda *a: Wire(raw)):
        rejected(lambda: gate["request_history_deadline"](endpoint, "leaving_water", timeout=5),
                 "oversized/truncated/duplicate/nonfinite transport")

def wait_fixture(*, expected=None, cold=False, change=None, status_change=None, cold_boot=None,
                 periodic=False, host_elapsed=0, wall_step=0):
    clock, reads = [float(host_elapsed)], [0]
    boot = new_boot if cold else old_boot
    if cold_boot is not None: boot = cold_boot
    def read_status(*a, **k):
        reads[0] += 1
        value = status(boot)
        value["ntp"]["time"] = datetime.fromtimestamp(
            wall + int(clock[0]) + wall_step, timezone.utc).isoformat()
        return status_change(value, reads[0]) if status_change else value
    def read_history(_endpoint, row, **kwargs):
        value = periodic_payload(row, boot, int(clock[0] // 300) * 300 + wall_step) if periodic else payload(row, boot)
        return change(value) if change else value
    def sleep(seconds):
        clock[0] += seconds
        check(clock[0] <= host_elapsed + 4, "history wait exceeded its absolute deadline")
    with patch.dict(ns, {"request_status_deadline": read_status,
                        "request_history_deadline": read_history, "HIL_HISTORY_WAIT_S": 2}), \
         patch.object(ns["time"], "monotonic", lambda: clock[0]), \
         patch.object(ns["time"], "sleep", sleep):
        return gate["wait_hil_history"](endpoint, host="fixture.invalid", mac="FIXTURE",
            version="2.0.0", elf="123456789", boot=boot, expected=expected, cold=cold)
baseline = wait_fixture()
restored = wait_fixture(expected=baseline, cold=True)
rejected(lambda: wait_fixture(expected=baseline, cold=True, cold_boot=old_boot),
         "unchanged boot at the cold status boundary")
delayed_reads = [0]
def delayed_restore(p):
    delayed_reads[0] += 1
    return {**p, "v": []} if delayed_reads[0] == 1 else p
wait_fixture(expected=baseline, cold=True, change=delayed_restore)
check(delayed_reads[0] == 3, "delayed scan did not reach a positive bounded restore")
check(gate["hil_history_summary"](restored) == {"restored": True, "raster_s": 300,
    "clock_continuity_checked": True, "clock_continuity_tolerance_s": 2 * margin,
    "anchor_boundary_exclusion_s": margin, "rows": [
    {"id": "leaving_water", "cells": 5, "non_null": 4, "gaps": 1},
    {"id": "return_water", "cells": 5, "non_null": 4, "gaps": 1}]}, "summary lost positive evidence")
check("120" not in json.dumps(gate["hil_history_summary"](restored)), "summary exposed raw values")
for name, change in [
    ("empty", lambda p: {**p, "v": []}),
    ("ambiguous", lambda p: {**p, "t0": anchor // 300 * 300}),
    ("gap filled", lambda p: {**p, "v": [120, 0, 130, 140, 150]}),
    ("new only", lambda p: {**p, "t0": wall - 540, "v": [120, 130]})]:
    rejected(lambda: wait_fixture(expected=baseline, cold=True, change=change), name + " cold restore")
rejected(lambda: wait_fixture(change=lambda p: {**p, "t0": anchor // 300 * 300}),
         "ambiguous preflight")
for name, change in [
    ("changed epoch", lambda s, n: {**s, "history": {**s["history"], "epoch": 2 if n % 2 == 0 else 1}}),
    ("changed source", lambda s, n: {**s, "profile": {"id": "other"}}),
    ("unchanged cold boot", lambda s, n: {**s, "boot_id": old_boot}),
    ("unsynchronized", lambda s, n: {**s, "ntp": {"synced": False}}),
    ("single row", lambda s, n: {**s, "history": {**s["history"], "rows": [{"id": "leaving_water"}]}}),
    ("clock step", lambda s, n: {**s, "ntp": {"synced": True, "time":
        datetime.fromtimestamp(wall + (30 if n % 2 == 0 else 0), timezone.utc).isoformat()}})]:
    rejected(lambda: wait_fixture(expected=baseline, cold=True, status_change=change), name)

# A two-bucket wall-clock step aliases informative alternating data in both 288-cell rasters.
# Older restored reserve supplies the shifted prefix, so comparing cells alone really passes.
periodic_baseline = wait_fixture(periodic=True)
for row, expected in periodic_baseline["series"].items():
    aliased = periodic_payload(row, new_boot, 600)
    cold_identity, _ = gate["hil_history_status"](status(new_boot))
    gate["compare_hil_history"](expected,
        gate["hil_history_cells"](aliased, row, cold_identity, wall + 600))
    check(len(aliased["v"]) == 288 and len(expected["cells"]) > 200,
          "periodic counterexample lacks restored reserve")
def clock_rejected(call, label):
    try:
        call()
    except gate["GateError"] as error:
        check("clock continuity" in str(error), label + " failed without its clock guard")
        return
    check(False, label + " was accepted")
clock_rejected(lambda: wait_fixture(expected=periodic_baseline, cold=True, periodic=True, wall_step=600),
               "periodic 288-cell forward clock step")
clock_rejected(lambda: wait_fixture(expected=periodic_baseline, periodic=True, wall_step=600),
               "bootstrap-to-candidate clock step")
clock_rejected(lambda: wait_fixture(expected=periodic_baseline, cold=True, periodic=True, wall_step=-600),
               "backward clock step")
elapsed_restore = wait_fixture(expected=periodic_baseline, cold=True, periodic=True, host_elapsed=600)
check(elapsed_restore["wall_s"] - periodic_baseline["wall_s"] == 600 and
      elapsed_restore["host_monotonic_s"] - periodic_baseline["host_monotonic_s"] == 600,
      "genuine elapsed time was not retained privately")
public_summary = json.dumps(gate["hil_history_summary"](elapsed_restore))
check("wall_s" not in public_summary and "host_monotonic_s" not in public_summary and
      str(wall) not in public_summary, "receipt exposed raw clock anchors")
# An initially empty acquisition must keep its first clock witness across retries.
retry_history_reads = [0]
def retry_history(value):
    retry_history_reads[0] += 1
    return {**value, "v": []} if retry_history_reads[0] <= 2 else {**value, "t0": value["t0"] + 600}
def retry_clock(value, count):
    if count >= 2:
        instant = datetime.fromisoformat(value["ntp"]["time"]).timestamp() + 600
        value["ntp"]["time"] = datetime.fromtimestamp(instant, timezone.utc).isoformat()
    return value
clock_rejected(lambda: wait_fixture(periodic=True, change=retry_history, status_change=retry_clock),
               "clock step after an unavailable acquisition")
check(retry_history_reads[0] == 2, "witnessed clock step was resampled")
bracket_reads = []
def one_bracket_step(value, count):
    bracket_reads.append(count)
    if count == 2:
        instant = datetime.fromisoformat(value["ntp"]["time"]).timestamp() + 30
        value["ntp"]["time"] = datetime.fromtimestamp(instant, timezone.utc).isoformat()
    return value
rejected(lambda: wait_fixture(expected=periodic_baseline, cold=True, periodic=True,
                              status_change=one_bracket_step), "witnessed bracketed clock step")
check(bracket_reads == [1, 2], "bracketed clock step was forgotten by retry")

# Execute the real HIL orchestrator; all artifact/controller/feed/device dependencies are fake.
def run_hil(*, missing=False, cold_bad=False, periodic=False, clock_step=0, clock_stage="cold",
            elapsed_s=0, bootstrap_schema=1, candidate_schema=1, status_override=None,
            schema_rejection=None):
    events, clock = [], [0.0]
    current = {"version": "2.0.0", "elf": "123456789", "boot": old_boot, "installs": 0, "offset": 0}
    def board():
        value = status(current["boot"], current["version"], current["elf"])
        if current["version"] == "2.0.0":
            schema = bootstrap_schema
            phase = ("bootstrap" if current["installs"] == 0 else
                     "rolled-back bootstrap" if current["installs"] == 1 else "writer bootstrap")
        else:
            schema = candidate_schema
            phase = "first candidate" if current["installs"] == 1 else "candidate"
        if schema == 1:
            value["weather_forecast"] = {"configured": False}
        else:
            value["status_schema_version"] = schema
        value["env3"] = {"enabled": True}
        if status_override and phase == status_override[0]:
            value.update(status_override[1])
        value["ntp"]["time"] = datetime.fromtimestamp(
            wall + int(clock[0]) + current["offset"], timezone.utc).isoformat()
        return value
    def get_status(*a, **k): return board()
    def get_history(_endpoint, row, **kwargs):
        events.append("history")
        value = periodic_payload(row, current["boot"], int(clock[0] // 300) * 300 + current["offset"]) \
            if periodic else payload(row, current["boot"])
        if missing: value["v"] = []
        if cold_bad and "power" in events: value["v"][1] = 0
        return value
    @contextlib.contextmanager
    def feed(*a, **k):
        events.append("feed")
        yield lambda: None
    @contextlib.contextmanager
    def watchdog(*a, **k):
        def trigger():
            events.append("watchdog cycle")
            current.update(version="2.0.0" if current["installs"] == 1 else "2.0.1",
                           elf="123456789" if current["installs"] == 1 else "abcdef123",
                           boot=str(current["installs"]) * 16)
        yield (lambda: None), trigger, (lambda: events.append("approve"))
    def install(**kwargs):
        current["installs"] += 1
        events.append("install" + str(current["installs"]))
        current.update(version=kwargs["version"], elf=kwargs["elf"],
                       boot=str(current["installs"] + 3) * 16)
        if current["installs"] == 2 and clock_stage == "candidate": current["offset"] = clock_step
        return {**board(), "uptime_s": 13}, {}
    def power(*args):
        events.append("power")
        current["boot"] = new_boot
        if clock_stage == "cold": current["offset"] = clock_step
        clock[0] += elapsed_s
    def sleep(seconds):
        clock[0] += seconds
        check(clock[0] <= elapsed_s + 4, "orchestrator history wait exceeded deadline")
    def stress(**kwargs):
        check(kwargs.get("expected_status_schema") == candidate_schema, "stress lost candidate schema pin")
        return {}
    lab = {"host": "fixture.invalid", "mac": "FIXTURE", "bootstrap_version": "2.0.0",
        "bootstrap_elf": "123456789", "bootstrap_app_sha256": "c" * 64,
        "channel": "release", "manifest_url": "https://candidate.invalid/manifest.json",
        "firmware_base_url": "https://candidate.invalid/", "feed_control_url": "https://feed.invalid/",
        "feed_controller_id": "fixture-feed", "bootstrap_manifest_url": "https://bootstrap.invalid/manifest.json",
        "bootstrap_firmware_base_url": "https://bootstrap.invalid/", "require_x10a": True,
        "require_weather": True, "required_stack_tasks": ["httpd", "poll", "mqtt", "weather"],
        "min_stack_free_bytes": 1024, "persistence_paths": ["hp.rx", "hp.tx", "profile.id", "ota.channel",
            "mqtt.base", "mqtt.base_custom", "env3.enabled", "weather_forecast.configured"],
        "persistence_canaries": {"mqtt.base": "canary", "mqtt.base_custom": True}}
    with tempfile.TemporaryDirectory() as folder:
        app = Path(folder) / "app.bin"; app.write_bytes(b"public-fixture")
        sha = hashlib.sha256(app.read_bytes()).hexdigest()
        manifest = Path(folder) / "manifest.json"
        manifest.write_text(json.dumps({"version": "2.0.1", "provenance": {
            "source_sha": "a" * 40, "app_sha256": sha}}))
        replacements = {"verify_release_hil_source": lambda *a: None, "run_checked": lambda *a, **k: "fixture",
            "verify_image": lambda *a: "abcdef123", "load_release_hil_inventory": lambda: lab,
            "verify_release_hil_bootstrap_artifact": lambda *a: {}, "resolve_http_endpoint": lambda *a: endpoint,
            "request_status_deadline": get_status, "request_history_deadline": get_history,
            "leased_release_hil_feed": feed, "require_exact_release_hil_feed": lambda *a: None,
            "pending_image_power_watchdog": watchdog, "release_hil_install_once": install,
            "wait_for_identity": lambda *a: board(), "wait_for_bench_health_window": lambda *a, **k: board(),
            "wait_for_ota_image_state": lambda *a, **k: {"image_state": "valid", "rollback_pending": False},
            "release_hil_power_cycle": power, "stress_board": stress,
            "require_stack_evidence": lambda *a: {}, "HIL_HISTORY_WAIT_S": 2}
        with patch.dict(ns, replacements), patch.object(ns["time"], "monotonic", lambda: clock[0]), \
             patch.object(ns["time"], "sleep", sleep):
            try:
                result = gate["run_release_hil"](manifest_path=manifest, app_path=app,
                    source_sha="a" * 40, version="2.0.1", app_sha256=sha, power_token="fake", feed_token="fake")
            except gate["GateError"] as error:
                if schema_rejection:
                    message, writes, approvals = schema_rejection
                    check(message in str(error), "persistence/schema fixture failed without its guard: " + str(error))
                    check(current["installs"] == writes and events.count("approve") == approvals,
                          "persistence/schema failure reached further firmware actions")
                    if writes == 0:
                        check("feed" not in events, "failed bootstrap status reached feed staging")
                    if message == "candidate-writer bootstrap status schema changed":
                        check(events.count("watchdog cycle") == 1,
                              "failed writer-bootstrap schema reached its regular watchdog cycle")
                    return
                check(missing or cold_bad or clock_step, "valid HIL fixture refused: " + str(error))
                if missing: check("feed" not in events and "install1" not in events, "missing prerequisites reached mutation")
                if cold_bad: check("install3" not in events, "failed restore continued into candidate writer")
                if clock_step:
                    check("clock continuity" in str(error), "periodic clock step failed without its cross-snapshot guard")
                    check("install3" not in events, "periodic clock step continued into candidate writer")
                    if clock_stage == "candidate": check("power" not in events, "candidate clock step continued into cold cycle")
                return
    check(not missing and not cold_bad, "HIL passed without retained history")
    check(not clock_step, "periodic clock step reached an HIL success receipt")
    check(not schema_rejection, "invalid persistence/schema reached an HIL success receipt")
    check(events.index("history") < events.index("feed") < events.index("install1"), "history preflight was late")
    power_index, writer_index = events.index("power"), events.index("install3")
    check("history" in events[events.index("install2"):power_index], "no candidate baseline before cold cycle")
    check("history" in events[power_index:writer_index], "no positive comparison after cold cycle")
    check(result["lab"].get("history_restore", {}).get("restored") is True, "receipt has no positive data proof")
run_hil()
run_hil(missing=True)
run_hil(cold_bad=True)
run_hil(periodic=True, elapsed_s=600)
run_hil(periodic=True, clock_step=600)
run_hil(periodic=True, clock_step=600, clock_stage="candidate")
# A reused inventory still requires legacy Weather, while schema 2 retires just that source.
run_hil(candidate_schema=2)
run_hil(bootstrap_schema=2, candidate_schema=2)
run_hil(status_override=("bootstrap", {"weather_forecast": {}}),
        schema_rejection=("does not expose persistent field weather_forecast.configured", 0, 0))
run_hil(bootstrap_schema=2, candidate_schema=2, status_override=("bootstrap", {"env3": {}}),
        schema_rejection=("does not expose persistent field env3.enabled", 0, 0))
run_hil(bootstrap_schema=2, candidate_schema=2, status_override=("bootstrap", {"status_schema_version": 3}),
        schema_rejection=("unrecognized device status schema", 0, 0))
run_hil(bootstrap_schema=2, candidate_schema=2, status_override=("bootstrap", {"weather_forecast": {}}),
        schema_rejection=("status schema 2 must omit the retired Weather source", 0, 0))
run_hil(status_override=("rolled-back bootstrap", {"weather_forecast": {"configured": True}}),
        schema_rejection=("configuration changed across pending-image rollback", 1, 0))
run_hil(bootstrap_schema=2, candidate_schema=2,
        status_override=("rolled-back bootstrap", {"status_schema_version": 1}),
        schema_rejection=("bootstrap rollback status schema changed", 1, 0))
run_hil(bootstrap_schema=2, schema_rejection=("candidate status schema regressed", 1, 0))
run_hil(candidate_schema=2, status_override=("candidate", {"status_schema_version": 1}),
        schema_rejection=("pending candidate status schema changed", 2, 0))
run_hil(bootstrap_schema=2, candidate_schema=2, status_override=("writer bootstrap", {"status_schema_version": 1}),
        schema_rejection=("candidate-writer bootstrap status schema changed", 3, 1))
print("HIL history behavioral fixtures passed")
`;
const hilHistory = spawnSync("python3", [
  "-I", "-B", "-c", hilHistoryProbe, path.join(root, "scripts/production-ota-gate.py"),
], { encoding: "utf8", timeout: 10000 });
assert.equal(hilHistory.status, 0, `HIL history evidence fixtures failed: ${hilHistory.stderr}`);

// Role, artifact and timing boundaries.
assert.match(gate, /BENCH_ROLE\s*=\s*"bench"[\s\S]{0,100}?PRODUCTION_ROLE\s*=\s*"production"/);
assert.match(gate, /bench and production inventory identities must be distinct/);
assert.doesNotMatch(gate, /192\.168\.|(?:[0-9A-F]{2}:){5}[0-9A-F]{2}/,
  "tracked gate source must contain no private board identity");
assert.match(gate, /STRESS_SECONDS\s*=\s*180/);
assert.ok(Number(gate.match(/OTA_CHECK_TIMEOUT_S\s*=\s*(\d+)/)?.[1]) >= 120);
assert.ok(Number(gate.match(/OTA_TIMEOUT_S\s*=\s*(\d+)/)?.[1]) >= 480);
assert.match(gate, /PROMOTION_READY_STABLE_SAMPLES\s*=\s*2/,
  "production promotion must not trust one potentially straddled MQTT/Weather snapshot");
assert.match(gate, /PROMOTION_READY_SAMPLE_INTERVAL_S\s*=\s*0\.1/);
assert.match(gate, /OFFICIAL_MANIFEST_URL\s*=\s*"https:\/\/0bu\.github\.io\/daikin-altherma-esp32\/dev\/manifest\.json"/);
assert.match(gate, /OFFICIAL_RELEASE_MANIFEST_URL\s*=\s*"https:\/\/0bu\.github\.io\/daikin-altherma-esp32\/manifest\.json"/);
assert.match(gate, /LEGACY_BENCH_RESTORE_MANIFEST_MAX_BYTES\s*=\s*1024/);
assert.match(gate, /LEGACY_RELEASE_VERSION\s*=\s*"1\.0\.2"/);
assert.match(gate, /LEGACY_RELEASE_SOURCE_SHA\s*=\s*"cc29e8c6e593570140e6446b07520216251939ed"/);
assert.match(gate, /LEGACY_RELEASE_APP_SHA256\s*=\s*"c8437cb546175fa9591dcce9e137c35ec6ea3028c64678b08e029392cb9ea4ce"/);
assert.match(gate, /LEGACY_RELEASE_ELF_ID\s*=\s*"123d9f795"/);
assert.match(gate, /hashlib\.sha256\(binary\)\.hexdigest\(\)/);
assert.match(gate, /scripts\/require-signed\.sh/);
assert.match(gate, /"Range": "bytes=0-0"/);
assert.doesNotMatch(gate, /add_argument\([^\n]*(?:skip|short|no[-_]stress)/i,
  "hardware acceptance must expose no skip/short bypass");

const restoreCompatibility = section(
  gate, "def require_legacy_bench_restore_manifest(", "\ndef validate_release_manifest(",
);
assert.match(restoreCompatibility,
  /len\(manifest_bytes\)\s*>\s*LEGACY_BENCH_RESTORE_MANIFEST_MAX_BYTES/);
assert.match(restoreCompatibility, /"artifacts" in manifest/);
assert.match(restoreCompatibility, /manifest_bytes\.decode\("ascii"\)/);
assert.match(restoreCompatibility, /if b"\\\\" in manifest_bytes:/);
const releaseSourceBinding = section(
  gate, "def require_release_source_binding(", "\ndef verify_release_source_binding(",
);
assert.match(releaseSourceBinding,
  /\(version, source_sha, app_sha256\)\s*==\s*\([\s\S]*?LEGACY_RELEASE_VERSION,[\s\S]*?LEGACY_RELEASE_SOURCE_SHA,[\s\S]*?LEGACY_RELEASE_APP_SHA256/);
assert.match(releaseSourceBinding, /if source_sha == tagged_source:/);
const limitedRemoteDocument = section(
  gate, "def request_limited_bytes(", "\ndef request_json(",
);
assert.match(limitedRemoteDocument, /declared_size\s*>\s*max_bytes/);
assert.match(limitedRemoteDocument, /response\.read\(max_bytes \+ 1\)/);
assert.match(limitedRemoteDocument, /len\(payload\)\s*>\s*max_bytes/);
assert.match(limitedRemoteDocument, /threading\.Thread\([\s\S]{0,140}?daemon=True\)\.start\(\)/);
assert.match(limitedRemoteDocument, /if not completed\.wait\(timeout\):/,
  "bounded manifest fetches must have a whole-operation deadline, not only socket inactivity timeouts");
const devManifestSnapshot = section(
  gate, "def require_official_manifest_snapshot(", "\ndef require_legacy_bench_restore_manifest(",
);
assert.match(devManifestSnapshot,
  /manifest_bytes\s*=\s*request_limited_bytes\([\s\S]{0,220}?LEGACY_BENCH_RESTORE_MANIFEST_MAX_BYTES/,
  "every official dev-feed rebind must remain bounded to the legacy parser ceiling");
const ordinaryMain = gate.slice(gate.indexOf("def main()"));
const rawDevManifest = ordinaryMain.indexOf("manifest_bytes = request_limited_bytes(");
const restorePreflight = ordinaryMain.indexOf(
  "require_legacy_bench_restore_manifest(manifest_bytes, manifest)", rawDevManifest,
);
const inventoryRead = ordinaryMain.indexOf("inventory = load_inventory()", restorePreflight);
const releaseSourceCheck = ordinaryMain.indexOf(
  "verify_release_source_binding(release_version, release_source_sha, release_sha256)",
  inventoryRead,
);
const limitedReleaseManifest = ordinaryMain.indexOf(
  "release_manifest_bytes = request_limited_bytes(", inventoryRead,
);
const benchContact = ordinaryMain.indexOf('request_json(bench["host"], "/status")', releaseSourceCheck);
const benchDowngrade = ordinaryMain.indexOf("exercise_bench_full_download(", benchContact);
assert.ok(rawDevManifest >= 0 && restorePreflight > rawDevManifest &&
  inventoryRead > restorePreflight && limitedReleaseManifest > inventoryRead &&
  releaseSourceCheck > limitedReleaseManifest &&
  benchContact > releaseSourceCheck &&
  benchDowngrade > benchContact,
  "restore compatibility and release source binding must precede all bench mutation");

// Exercise stable delivery with the real manifest validators, saved-channel checks, generation
// offer/update handshake, raw-feed rebinds and transfer verifier. Timers, signing and transports
// are fixtures; no inventory, network or device is contacted.
const stableDeliveryProbe = String.raw`
import contextlib, hashlib, io, json, runpy, shutil, sys
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlparse
from unittest.mock import patch
g = runpy.run_path(sys.argv[1], run_name="stable_delivery_probe")
ns = g["main"].__globals__
root, dev = g["OFFICIAL_RELEASE_MANIFEST_URL"], g["OFFICIAL_MANIFEST_URL"]
source, app, other_app = "b" * 40, "a" * 64, "c" * 64
target, other, elf, other_elf = "2.0.0", "2.0.0-dev.5", "abcdef123", "123abcdef"
mac = "02:00:00:00:00:01"
def check(condition, label): assert condition, "STABLE_DELIVERY: " + label
def rejected(action, label):
    try: action()
    except g["GateError"]: return
    raise AssertionError("STABLE_DELIVERY: accepted " + label)
def manifest(version, sha):
    return {"version": version, "provenance": {"source_sha": source, "app_sha256": sha},
            "builds": [{"chipFamily": "ESP32-S3", "parts": [
                {"path": "daikin-altherma-esp32.bin", "offset": 0x20000}]}]}
documents = {root: json.dumps(manifest(target, app), separators=(",", ":")).encode(),
             dev: json.dumps(manifest(other, other_app), separators=(",", ":")).encode()}
digests = {url: hashlib.sha256(raw).hexdigest() for url, raw in documents.items()}
check(g["validate_manifest"](root, manifest(target, app), source, target, app) ==
      root.replace("manifest.json", "daikin-altherma-esp32.bin"), "stable fixed app URL")
for url, version in ((root, other), (dev, target), (root + "?x=1", target),
                     (root.replace("https:", "http:"), target), (root, "02.0.0"),
                     (root, "2.0.0-rc.1"), (dev, "2.0.0-dev.05")):
    rejected(lambda: g["official_artifact_feed"](url, version), "URL/version " + version)
for path in ("app.bin", "../daikin-altherma-esp32.bin", "https://foreign.invalid/app.bin"):
    rejected(lambda: g["official_app_url"](root, path), "host/device binary URL mismatch")
for field, value in (("source_sha", "d" * 40), ("app_sha256", "d" * 64)):
    wrong = manifest(target, app); wrong["provenance"][field] = value
    rejected(lambda: g["validate_manifest"](root, wrong, source, target, app), "manifest " + field)

# A local conflicting tag never decides this binding. Only the canonical remote result is read.
tag = "refs/tags/v" + target
for response, valid in ((source + "\t" + tag + "\n", True),
                        ("d" * 40 + "\t" + tag + "\n" + source + "\t" + tag + "^{}\n", True),
                        ("", False), (source + "\t" + tag + "^{}\n", False),
                        (source + "\t" + tag + "\n" + source + "\t" + tag + "\n", False),
                        ("d" * 40 + "\t" + tag + "\n", False),
                        (source + "\trefs/heads/main\n", False)):
    def remote(argv, **kwargs):
        check(argv == ["git", "ls-remote", "https://github.com/0Bu/daikin-altherma-esp32.git",
                       tag, tag + "^{}"], "release tag used noncanonical repository")
        return response
    with patch.dict(ns, {"run_checked": remote}):
        if valid: g["verify_release_source_binding"](target, source, app, allow_legacy=False)
        else: rejected(lambda: g["verify_release_source_binding"](target, source, app, allow_legacy=False),
                       "missing/ambiguous/wrong official tag")
with patch.dict(ns, {"run_checked": lambda *a, **k: "d" * 40 + "\trefs/tags/v1.0.2\n"}):
    rejected(lambda: g["verify_release_source_binding"](g["LEGACY_RELEASE_VERSION"],
        g["LEGACY_RELEASE_SOURCE_SHA"], g["LEGACY_RELEASE_APP_SHA256"], allow_legacy=False),
        "historical excursion exception as stable target")

# Exercise the real subprocess helper: the remote lookup has one finite whole-process deadline,
# maps timeout to GateError and performs no retry. Existing local subprocess calls stay unbounded.
calls = []
def stalled_tag(argv, **kwargs):
    calls.append((argv, kwargs))
    check(kwargs.get("timeout") == g["RELEASE_TAG_TIMEOUT_S"] and
          0 < kwargs.get("timeout", 0) <= 60, "remote release tag lookup lost its finite deadline")
    raise ns["subprocess"].TimeoutExpired(argv, kwargs["timeout"])
with patch.object(ns["subprocess"], "run", stalled_tag):
    rejected(lambda: g["verify_release_source_binding"](target, source, app, allow_legacy=False),
             "remote tag process timeout")
check(len(calls) == 1, "remote tag timeout retried the lookup")
def local_command(argv, **kwargs):
    check("timeout" not in kwargs, "optional remote timeout changed existing local helper behavior")
    return SimpleNamespace(returncode=0, stdout="fixture", stderr="")
with patch.object(ns["subprocess"], "run", local_command):
    check(g["run_checked"](["git", "rev-parse", "HEAD"], capture=True) == "fixture", "local helper result")

counters = {key: 0 for key in ("heap_restarts", "mqtt_skipped", "poll_skipped", "crc_err", "timeout_err")}
transfer = {"state": "done", "heap_min_free_bytes": 32768,
            "heap_min_largest_block_bytes": 16384, "ota_stack_min_free_bytes": 1536}
for saved in ("dev", "release"):
  for defect, writes_expected in ((None, 2), ("wrong feed", 0), ("wrong generation", 0), ("wrong lease channel", 0),
      ("wrong hash", 0), ("wrong version", 0), ("wrong MAC", 0), ("saved drift", 0),
      ("target drift", 0), ("excursion drift", 0), ("restore target drift", 1),
      ("restore excursion drift", 1), ("legacy restore", 1), ("missing done", 1),
      ("missing stack", 1), ("zero heap", 1), ("restore missing stack", 2),
      ("restore missing done", 2), ("restore wrong feed", 1), ("ack lost", 1),
      ("wrong update generation", 1)):
    events, writes = [], []
    state = {"version": target, "elf": elf, "offer": None, "worker": False, "reads": 0}
    def board():
        channel = "release" if saved == "dev" else "dev"
        return {"version": state["version"], "app_elf_sha256": state["elf"], "uptime_s": 13,
                "wifi": {"mac": "02:00:00:00:00:ff" if defect == "wrong MAC" else mac,
                         "connected": True, "rolled_back": False},
                "ota": {"channel": channel if defect == "saved drift" and state["offer"] else saved},
                "sys": {"free_heap": 65536, "max_alloc": 32768, "reset_reason": "sw", **counters},
                "hp": {"crc_err": 0, "timeout_err": 0}, "mqtt": {"connected": True}}
    def read_manifest(url, *args, **kwargs):
        plain = url.split("?")[0]
        check(plain in documents, "nonofficial manifest requested")
        state["reads"] += 1
        drift = ((defect == "target drift" and plain == root and state["offer"]) or
                 (defect == "excursion drift" and plain == dev and state["offer"]) or
                 (defect == "restore target drift" and plain == root and writes) or
                 (defect == "restore excursion drift" and plain == dev and writes))
        return documents[plain] + (b" " if drift else b"")
    class Stop:
        def __init__(self): self.stopped = False
        def is_set(self): return self.stopped
        def wait(self, seconds): self.stopped = True
        def set(self): self.stopped = True
    stop = Stop()
    class Worker:
        name = "fixture worker"
        def __init__(self, *, target, args, daemon): self.target, self.args = target, args
        def start(self):
            stop.stopped, state["worker"] = False, True
            try: self.target(*self.args)
            finally: state["worker"] = False
        def join(self, timeout): pass
        def is_alive(self): return False
    def status(endpoint, **kwargs):
        check(endpoint == "bench.invalid", "production contacted during bench proof")
        if state["worker"]: raise HTTPError("http://bench.invalid", 503, "busy", {}, None)
        return board()
    def values(*args, **kwargs): raise HTTPError("http://bench.invalid", 503, "busy", {}, None)
    def request(endpoint, route, *, method="GET", extra_headers=None, **kwargs):
        check(endpoint == "bench.invalid", "production contacted during bench proof")
        if route.startswith("/ota/check?"):
            wanted = dev if not writes else root
            check(extra_headers == {g["HIL_MANIFEST_HEADER"]: wanted,
                g["HIL_FIRMWARE_BASE_HEADER"]: wanted.replace("manifest.json", "")},
                "check did not pin exact opposite/target feed")
            if defect == "legacy restore" and writes: return {"ok": True}
            state["offer"] = {"generation": 7, "busy": False, "state": "idle",
                "available": other if not writes else target,
                "available_sha256": other_app if not writes else app,
                "channel": saved, "available_channel": saved, "update_available": bool(writes),
                "downgrade": not writes, "effective_manifest_url": wanted,
                "effective_firmware_base_url": wanted.replace("manifest.json", "")}
            if defect == "wrong feed": state["offer"]["effective_manifest_url"] = root
            if defect == "restore wrong feed" and writes: state["offer"]["effective_manifest_url"] = dev
            if defect == "wrong generation": state["offer"]["generation"] = 8
            if defect == "wrong lease channel": state["offer"]["available_channel"] = "wrong"
            if defect == "wrong hash": state["offer"]["available_sha256"] = "d" * 64
            if defect == "wrong version": state["offer"]["available"] = "9.0.0"
            return {"ok": True, "generation": 7}
        if route == "/ota/status": return state["offer"] or {}
        check(route.startswith("/ota/update?") and method == "POST", "unbound update endpoint")
        query = parse_qs(urlparse(route).query)
        check(query == {"after": ["7"], "channel": [saved],
              "version": [other if not writes else target],
              "sha256": [other_app if not writes else app],
              **({"downgrade": ["1"]} if not writes else {})}, "write lost exact generation/artifact")
        check(events[-1] in ("bench_release_write_attempted", "bench_restore_attempted"),
              "write lacked attempted-write milestone")
        writes.append(query)
        if defect == "ack lost": raise OSError("uncertain write")
        return {"ok": True, "generation": 9 if defect == "wrong update generation" else 8}
    def wait(host, version, image, endpoint, evidence):
        sample = dict(transfer)
        if defect == "missing done": sample["state"] = "updating"
        if defect == "missing stack": sample.pop("ota_stack_min_free_bytes")
        if defect == "zero heap": sample["heap_min_free_bytes"] = 0
        if defect == "restore missing stack" and len(writes) == 2: sample.pop("ota_stack_min_free_bytes")
        if defect == "restore missing done" and len(writes) == 2: sample["state"] = "updating"
        g["record_ota_transfer_evidence"](sample, evidence)
        state["version"], state["elf"] = version, image
        return board()
    def stress(**kwargs):
        check(len(writes) == 2 and state["version"] == target, "stress preceded exact stable restore")
        check(kwargs["require_pending_image"] is True and kwargs["expected_channel"] == saved and
              kwargs["hil_manifest_url"] == root and kwargs["preserve_saved_channel"] is True,
              "cold stress lost pending/root/saved-channel binding")
        events.append("cold stress")
        return {"uptime": [13, 193], "counters_after": counters}
    def confirm(**kwargs):
        check(events[-1] == "bench_restore_stress_passed" and kwargs["saved_channel"] == saved,
              "probation preceded cold stress or lost channel")
        return {"uptime_s": 194, "image_state": "valid", "rollback_pending": False}
    replacements = {"resolve_http_endpoint": lambda host: host, "request_status_deadline": status,
        "request_values_deadline": values, "request_diag_deadline": lambda *a, **k: b"diag",
        "request_json_deadline": request, "request_limited_bytes": read_manifest,
        "wait_for_new_firmware": wait, "wait_for_bench_health_window": lambda *a, **k: board(),
        "stress_board": stress, "confirm_bench_probation": confirm,
        "journal_checkpoint": lambda phase, **kwargs: events.append(phase)}
    with patch.dict(ns, replacements), patch.object(ns["threading"], "Event", lambda: stop), \
         patch.object(ns["threading"], "Thread", Worker), patch.object(ns["time"], "sleep", lambda *a: None):
        try:
            receipt = g["exercise_bench_full_download"](host="bench.invalid", mac=mac,
                target_source_sha=source, target_version=target, target_sha256=app,
                target_manifest_sha256=digests[root], target_elf=elf, release_version=other,
                release_sha256=other_app, release_elf=other_elf, release_source_sha=source,
                release_manifest_sha256=digests[dev], target_manifest_url=root)
        except (g["GateError"], OSError): check(defect is not None, "healthy stable route failed")
        else:
            check(defect is None, "unsafe stable route accepted: " + str(defect))
            check(receipt["artifact_feed"] == "release" and receipt["saved_channel"] == saved,
                  "receipt conflates artifact feed and preference")
        check(len(writes) == writes_expected, "wrong write/retry count for " + str(defect))

# Same-source official dev writers whose numeric core differs from the stable release
# (minor/major jump '1.2.4-dev.1 -> 1.3.0' and post-tag dev '1.0.26 <-> 1.0.27-dev.0') must be
# accepted with exact per-leg downgrade semantics, while foreign-source or non-dev writers fail.
for stable_ver, dev_ver, excursion_is_down, restore_is_down in (
    ("1.3.0", "1.2.4-dev.1", True, False),
    ("1.0.26", "1.0.27-dev.0", False, True),
):
    g["validate_stable_excursion_dev_writer"](dev_ver, source, stable_ver, source)
    rejected(lambda: g["validate_stable_excursion_dev_writer"](dev_ver, "e" * 40, stable_ver, source),
             "foreign source on stable excursion " + dev_ver)
    rejected(lambda: g["validate_stable_excursion_dev_writer"](stable_ver, source, stable_ver, source),
             "non-dev version on stable excursion " + stable_ver)
    pair_docs = {
        root: json.dumps(manifest(stable_ver, app), separators=(",", ":")).encode(),
        dev: json.dumps(manifest(dev_ver, other_app), separators=(",", ":")).encode(),
    }
    pair_digests = {url: hashlib.sha256(raw).hexdigest() for url, raw in pair_docs.items()}
    pair_writes, pair_events = [], []
    pair_state = {"version": stable_ver, "elf": elf, "offer": None, "worker": False}
    def pair_board():
        return {"version": pair_state["version"], "app_elf_sha256": pair_state["elf"], "uptime_s": 13,
                "wifi": {"mac": mac, "connected": True, "rolled_back": False},
                "ota": {"channel": "release"}, "mqtt": {"connected": True},
                "sys": {"free_heap": 65536, "max_alloc": 32768, "reset_reason": "sw", **counters},
                "hp": {"crc_err": 0, "timeout_err": 0}}
    class PairStop:
        def __init__(self): self.stopped = False
        def is_set(self): return self.stopped
        def wait(self, seconds): self.stopped = True
        def set(self): self.stopped = True
    pair_stop = PairStop()
    class PairWorker:
        name = "pair fixture worker"
        def __init__(self, *, target, args, daemon): self.target, self.args = target, args
        def start(self):
            pair_stop.stopped, pair_state["worker"] = False, True
            try: self.target(*self.args)
            finally: pair_state["worker"] = False
        def join(self, timeout): pass
        def is_alive(self): return False
    def pair_status(endpoint, **kwargs):
        if pair_state["worker"]: raise HTTPError("http://bench.invalid", 503, "busy", {}, None)
        return pair_board()
    def pair_request(endpoint, route, *, method="GET", extra_headers=None, **kwargs):
        if route.startswith("/ota/check?"):
            is_restore = bool(pair_writes)
            wanted = root if is_restore else dev
            is_down = restore_is_down if is_restore else excursion_is_down
            pair_state["offer"] = {"generation": 7, "busy": False, "state": "idle",
                "available": stable_ver if is_restore else dev_ver,
                "available_sha256": app if is_restore else other_app,
                "channel": "release", "available_channel": "release",
                "update_available": not is_down, "downgrade": is_down,
                "effective_manifest_url": wanted,
                "effective_firmware_base_url": wanted.replace("manifest.json", "")}
            return {"ok": True, "generation": 7}
        if route == "/ota/status": return pair_state["offer"] or {}
        is_restore = bool(pair_writes)
        is_down = restore_is_down if is_restore else excursion_is_down
        query = parse_qs(urlparse(route).query)
        expected_q = {"after": ["7"], "channel": ["release"],
            "version": [stable_ver if is_restore else dev_ver],
            "sha256": [app if is_restore else other_app],
            **({"downgrade": ["1"]} if is_down else {})}
        check(query == expected_q, f"wrong downgrade flag for {stable_ver}/{dev_ver} restore={is_restore}: {query}")
        pair_writes.append(query)
        return {"ok": True, "generation": 8}
    def pair_wait(host, version, image, endpoint, evidence):
        g["record_ota_transfer_evidence"](dict(transfer), evidence)
        pair_state["version"], pair_state["elf"] = version, image
        return pair_board()
    pair_replacements = {
        "resolve_http_endpoint": lambda host: host, "request_status_deadline": pair_status,
        "request_values_deadline": lambda *a, **k: (_ for _ in ()).throw(HTTPError("http://bench.invalid", 503, "busy", {}, None)),
        "request_diag_deadline": lambda *a, **k: b"diag", "request_json_deadline": pair_request,
        "request_limited_bytes": lambda url, *a, **k: pair_docs[url.split("?")[0]],
        "wait_for_new_firmware": pair_wait, "wait_for_bench_health_window": lambda *a, **k: pair_board(),
        "stress_board": lambda **k: {"uptime": [13, 193], "counters_after": counters},
        "confirm_bench_probation": lambda **k: {"uptime_s": 194, "image_state": "valid", "rollback_pending": False},
        "journal_checkpoint": lambda phase, **k: pair_events.append(phase),
    }
    with patch.dict(ns, pair_replacements), patch.object(ns["threading"], "Event", lambda: pair_stop), \
         patch.object(ns["threading"], "Thread", PairWorker), patch.object(ns["time"], "sleep", lambda *a: None):
        pair_receipt = g["exercise_bench_full_download"](host="bench.invalid", mac=mac,
            target_source_sha=source, target_version=stable_ver, target_sha256=app,
            target_manifest_sha256=pair_digests[root], target_elf=elf, release_version=dev_ver,
            release_sha256=other_app, release_elf=other_elf, release_source_sha=source,
            release_manifest_sha256=pair_digests[dev], target_manifest_url=root)
        check(len(pair_writes) == 2 and pair_receipt["returned_version"] == stable_ver,
              f"cross-core stable excursion {stable_ver}/{dev_ver} failed")

# The first delivery stage is an ordinary stable bench install, independently of promotion's
# round trip above. Keep the real installer, raw-feed checks, offer/update handshake and writer
# telemetry verifier; only transport, elapsed pressure and confirmation are fixtures.
for saved in ("dev", "release"):
  for ambiguous_ack in (False, True):
    events, writes, resolved = [], [], []
    state = {"installed": False}
    def install_board():
        return {"version": target if state["installed"] else other,
                "app_elf_sha256": elf if state["installed"] else other_elf, "uptime_s": 13,
                "wifi": {"mac": mac, "connected": True, "rolled_back": False},
                "ota": {"channel": saved}, "mqtt": {"connected": True},
                "sys": {"free_heap": 65536, "max_alloc": 32768, "reset_reason": "sw", **counters},
                "hp": {"crc_err": 0, "timeout_err": 0}}
    def resolve_install(host):
        resolved.append(host)
        check(host == "bench.invalid", "production resolved during stable bench install")
        return host
    def install_request(endpoint, route, *, method="GET", extra_headers=None, **kwargs):
        check(endpoint == "bench.invalid", "production contacted during stable bench install")
        if route.startswith("/ota/check?"):
            check(extra_headers == {g["HIL_MANIFEST_HEADER"]: root,
                g["HIL_FIRMWARE_BASE_HEADER"]: root.replace("manifest.json", "")},
                "stable installer lost its exact root offer headers")
            events.append("check")
            return {"ok": True, "generation": 7}
        if route == "/ota/status":
            return {"generation": 7, "busy": False, "state": "idle", "channel": saved,
                    "available": target, "available_sha256": app, "available_channel": saved,
                    "update_available": True, "effective_manifest_url": root,
                    "effective_firmware_base_url": root.replace("manifest.json", "")}
        check(route.startswith("/ota/update?") and method == "POST", "stable installer used unbound POST")
        check(events[-1] == "bench_write_attempted", "stable installer omitted pre-write milestone")
        query = parse_qs(urlparse(route).query)
        check(query == {"after": ["7"], "channel": [saved], "version": [target], "sha256": [app]},
              "stable installer POST lost exact feed lease/artifact identity")
        writes.append(query)
        if ambiguous_ack: raise OSError("fixture accepted write lost its acknowledgement")
        return {"ok": True, "generation": 8}
    def install_return(host, version, image, endpoint, evidence):
        check((host, version, image, endpoint) == ("bench.invalid", target, elf, "bench.invalid"),
              "stable installer waited for the wrong return identity")
        g["record_ota_transfer_evidence"](transfer, evidence)
        state["installed"] = True
        events.append("returned")
        return install_board()
    def install_stress(**kwargs):
        check(state["installed"] and len(writes) == 1 and
              events[-1] == "bench_transfer_verified", "stable installer stressed before writer verification")
        check(kwargs["host"] == "bench.invalid" and kwargs["version"] == target and kwargs["elf"] == elf and
              kwargs["expected_app_sha256"] == app and kwargs["expected_channel"] == saved and
              kwargs["require_pending_image"] is True and kwargs["preserve_saved_channel"] is True and
              kwargs["hil_manifest_url"] == root and
              kwargs["hil_firmware_base_url"] == root.replace("manifest.json", ""),
              "stable installer cold stress lost root feed, saved channel or pending-image witness")
        events.append("cold stress")
        return {"uptime": [13, 193], "counters_after": counters}
    def install_confirm(**kwargs):
        check(events[-1] == "bench_stress_passed" and kwargs["saved_channel"] == saved,
              "stable installer confirmation preceded cold stress or lost saved channel")
        return {"uptime_s": 194, "image_state": "valid", "rollback_pending": False}
    with patch.dict(ns, {"resolve_http_endpoint": resolve_install,
        "request_status_deadline": lambda *a, **k: install_board(),
        "request_json_deadline": install_request,
        "request_limited_bytes": lambda url, *a, **k: documents[url.split("?")[0]],
        "wait_for_new_firmware": install_return, "stress_board": install_stress,
        "confirm_bench_probation": install_confirm,
        "journal_checkpoint": lambda phase, **kwargs: events.append(phase)}):
        try:
            installed = g["install_bench_target"](host="bench.invalid", mac=mac,
                current_version=other, target_version=target, target_sha256=app, target_elf=elf,
                target_manifest_url=root, target_source_sha=source, target_manifest_sha256=digests[root])
        except OSError:
            check(ambiguous_ack and not state["installed"] and "cold stress" not in events,
                  "ambiguous stable bench acknowledgment continued acceptance")
        else:
            check(not ambiguous_ack and installed["probation_confirmed"] is True and
                  installed["transfer_verified"] is True and installed["artifact_feed"] == "release" and
                  installed["saved_channel"] == saved and installed["ota_download_heap"]["saw_done"] is True and
                  installed["ota_download_heap"]["ota_stack_min_free_bytes"] == 1536,
                  "stable bench install lost completed writer/confirmation/feed evidence")
        check(len(writes) == 1 and resolved == ["bench.invalid"],
              "stable bench install retried its sole write or resolved production")

# main must stop on a failed bench proof before resolving or reading production.
args = SimpleNamespace(self_test=False, release_hil=False, execute=True, confirm_release_hil=None,
    artifact_manifest=None, artifact_app=None, install_bench=False, confirm_bench=None,
    confirm_production="production", expected_current_version=other, manifest_url=root,
    expected_source_sha=source, expected_version=target, expected_app_sha256=app)
def bench_failed(**kwargs): raise g["GateError"]("fixture bench proof failed")
with patch.dict(ns, {"parse_args": lambda: args,
    "request_limited_bytes": lambda url, *a, **k: documents[url.split("?")[0]],
    "verify_release_source_binding": lambda *a, **k: None, "verify_local_source": lambda *a: None,
    "request_bytes": lambda *a, **k: b"image", "verify_image": lambda *a: elf,
    "verify_http_range_support": lambda *a: None, "run_local_gates": lambda *args: None,
    "load_inventory": lambda: {"bench": {"host": "bench.invalid", "mac": mac},
                               "production": {"host": "production.invalid", "mac": "other"}},
    "request_json": lambda host, route: {"version": target, "app_elf_sha256": elf, "ota": {"channel": "dev"},
        "wifi": {"mac": mac, "connected": True}},
    "wait_for_bench_health_window": lambda *a, **k: {}, "exercise_bench_full_download": bench_failed,
    "resolve_http_endpoint": lambda host: (_ for _ in ()).throw(AssertionError("production contacted"))}), \
    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
    try: rejected(g["main"], "production after failed bench")
    finally:
        if ns["ACTIVE_JOURNAL"] is not None: shutil.rmtree(ns["ACTIVE_JOURNAL"].directory)
`;
const stableDelivery = spawnSync("python3", [
  "-I", "-B", "-c", stableDeliveryProbe, path.join(root, "scripts/production-ota-gate.py"),
], { encoding: "utf8" });
assert.equal(stableDelivery.status, 0,
  `stable delivery must bind feeds, source, preference, writer evidence and role order: ${stableDelivery.stderr}`);

// Execute dev and stable production main paths through the real shared probation verifier. A
// successful canary cannot replace an explicit valid/disarmed image bracketed by fresh full status.
const productionProbationProbe = String.raw`
import contextlib, hashlib, io, json, runpy, shutil, sys
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse
from unittest.mock import patch
g = runpy.run_path(sys.argv[1], run_name="production_probation_probe")
ns = g["main"].__globals__
root, dev = g["OFFICIAL_RELEASE_MANIFEST_URL"], g["OFFICIAL_MANIFEST_URL"]
source, app, other_app = "b" * 40, "a" * 64, "c" * 64
elf, old_elf, writer = "abcdef123", "123abcdef", "1.9.9-dev.1"
bench_mac, prod_mac = "02:00:00:00:00:01", "02:00:00:00:00:02"
counters = {key: 0 for key in ("heap_restarts", "mqtt_skipped", "poll_skipped", "crc_err", "timeout_err")}
def check(condition, label): assert condition, "PRODUCTION_PROBATION: " + label
def manifest(version, sha):
    return {"version": version, "provenance": {"source_sha": source, "app_sha256": sha},
            "builds": [{"chipFamily": "ESP32-S3", "parts": [
                {"path": "daikin-altherma-esp32.bin", "offset": 0x20000}]}]}
for feed in (dev, root):
 for saved in ("dev", "release"):
  legacy_cases = [(True, defect) for defect in (
      None, "pending then valid", "pending forever", "unknown", "missing image", "missing pending",
      "valid armed", "pending disarmed", "reboot", "heap_restarts", "mqtt_skipped", "poll_skipped",
      "crc_err", "timeout regression", "timeout excess", "timeout boundary", "mac", "version", "elf", "channel",
      "mqtt", "x10a", "values", "free_heap", "largest_block", "ack lost", "tag timeout")] + [
      (False, None), (False, "missing weather"), (False, "non-boolean weather"),
      (False, "weather changed during readiness"), (False, "transient weather drift during readiness"),
      (False, "weather changed before write"), (False, "weather changed after boot"),
      (False, "transient weather drift during probation"), (False, "weather changed at final status")]
  schema_cases = [
      (1, 2, True, None), (1, 2, False, None), (2, 2, False, None),
      (1, 2, True, "retired Weather still present"),
      (1, 2, True, "schema changed during probation"),
      (2, 2, False, "schema changed before write"),
      (2, 1, False, "regressed schema after boot"),
  ]
  for writer_schema, target_schema, weather_enabled, defect in (
      [(1, 1, enabled, defect) for enabled, defect in legacy_cases] + schema_cases):
    target = "2.0.0-dev.5" if feed == dev else "2.0.0"
    documents = {feed: json.dumps(manifest(target, app), separators=(",", ":")).encode()}
    other_feed = root if feed == dev else dev
    other_version = "2.0.0" if feed == dev else "2.0.0-dev.5"
    documents[other_feed] = json.dumps(manifest(other_version, other_app), separators=(",", ":")).encode()
    events, writes, sequence, reads, readiness_samples = [], [], [], [], []
    virtual = [0.0]
    def board(version=target, image=elf, uptime=13, mac=prod_mac):
        status = {"version": version, "app_elf_sha256": image, "uptime_s": uptime,
            "wifi": {"mac": mac, "connected": True, "rolled_back": False}, "ota": {"channel": saved},
            "sys": {"free_heap": 65536, "max_alloc": 32768, "reset_reason": "sw", **counters},
            "mqtt": {"connected": True}, "hp": {"connected": True, "values": 129,
                                                 "crc_err": 0, "timeout_err": 5}}
        schema = writer_schema if version == writer else target_schema
        if schema == 2:
            status["status_schema_version"] = 2
        else:
            status["weather_forecast"] = {"configured": weather_enabled, "fetching": False}
        return status
    def present_legacy_weather(status):
        status.pop("status_schema_version")
        status["weather_forecast"] = {"configured": False, "fetching": False}
    baseline = {**counters, "timeout_err": 5}
    stress = {"uptime": [13, 193], "counters_after": baseline}
    args = SimpleNamespace(self_test=False, release_hil=False, execute=True, confirm_release_hil=None,
        artifact_manifest=None, artifact_app=None, install_bench=False, confirm_bench=None,
        confirm_production="production", expected_current_version=writer, manifest_url=feed,
        expected_source_sha=source, expected_version=target, expected_app_sha256=app)
    def verify_tag(*args, **kwargs):
        if defect == "tag timeout": raise g["GateError"]("fixture source lookup timeout")
    def read_manifest(url, *args, **kwargs):
        return documents[url.split("?")[0]]
    def bench_cycle(**kwargs):
        events.append("bench passed")
        return {"cold_stress": stress}
    def resolve(host):
        reads.append(host)
        check(host == "production.invalid" and "bench passed" in events,
              "production resolved before bench proof")
        return host
    def full_status(endpoint, *, timeout):
        check(endpoint == "production.invalid" and 0 < timeout <= g["HTTP_TIMEOUT_S"], "unbounded/wrong status request")
        if "returned" not in events:
            status = board(writer, old_elf)
            if defect == "missing weather": status.pop("weather_forecast")
            if defect == "non-boolean weather": status["weather_forecast"]["configured"] = 0
            if defect == "weather changed before write" and "offer read" in events:
                status["weather_forecast"]["configured"] = True
            if defect == "schema changed before write" and "offer read" in events:
                present_legacy_weather(status)
            if defect == "transient weather drift during readiness" and "offer read" not in events:
                drifted = len(readiness_samples) == 1
                readiness_samples.append(not weather_enabled if drifted else weather_enabled)
                status["weather_forecast"]["configured"] = readiness_samples[-1]
                # This mixed sample cannot count toward a stable pair. Later samples restore the
                # original configuration, so checking only the returned ready sample misses it.
                if drifted: status["mqtt"]["connected"] = False
            return status
        if "stress passed" not in events: return board()
        after_image = bool(sequence) and sequence[-1] == "image"
        transient_probation_drift = (defect == "transient weather drift during probation" and
                                     sequence == ["status", "image"])
        transient_schema_drift = (defect == "schema changed during probation" and
                                  sequence == ["status", "image"])
        sequence.append("status")
        status = board(uptime=206 if after_image else 194)
        if transient_probation_drift: status["weather_forecast"]["configured"] = True
        if transient_schema_drift: present_legacy_weather(status)
        if after_image:
            if defect == "weather changed at final status": status["weather_forecast"]["configured"] = True
            if defect == "reboot": status["uptime_s"] = 3
            if defect in ("heap_restarts", "mqtt_skipped", "poll_skipped"): status["sys"][defect] = 1
            if defect == "crc_err": status["hp"]["crc_err"] = 1
            if defect == "timeout regression": status["hp"]["timeout_err"] = 4
            if defect == "timeout excess": status["hp"]["timeout_err"] = 9
            if defect == "timeout boundary": status["hp"]["timeout_err"] = 8
            if defect == "mac": status["wifi"]["mac"] = bench_mac
            if defect == "version": status["version"] = writer
            if defect == "elf": status["app_elf_sha256"] = old_elf
            if defect == "channel": status["ota"]["channel"] = "other"
            if defect == "mqtt": status["mqtt"]["connected"] = False
            if defect == "x10a": status["hp"]["connected"] = False
            if defect == "values": status["hp"]["values"] = 0
            if defect == "free_heap": status["sys"]["free_heap"] = g["MIN_FINAL_FREE_HEAP"] - 1
            if defect == "largest_block": status["sys"]["max_alloc"] = g["MIN_FINAL_LARGEST_BLOCK"] - 1
        return status
    def offer(endpoint, version, sha, **kwargs):
        check((endpoint, version, sha) == ("production.invalid", target, app) and
              kwargs["expected_channel"] == saved and kwargs["preserve_saved_channel"] is True and
              kwargs["hil_manifest_url"] == feed, "production offer lost feed/preference binding")
        events.append("offer read")
        return 7
    def promotion_readiness(endpoint, before, **kwargs):
        if defect == "weather changed during readiness":
            return {**before, "weather_forecast": {**before["weather_forecast"], "configured": True}}
        return g["wait_for_production_promotion_readiness"](endpoint, before, **kwargs)
    def json_request(endpoint, route, *, method="GET", **kwargs):
        check(endpoint == "production.invalid", "probation contacted another endpoint")
        if route.startswith("/ota/update?"):
            check(method == "POST" and ns["ACTIVE_JOURNAL"].phases[-1] == "production_write_attempted",
                  "production write omitted durable attempt")
            query = parse_qs(urlparse(route).query)
            check(query == {"after": ["7"], "channel": [saved], "version": [target], "sha256": [app]},
                  "production POST lost exact lease")
            writes.append(query)
            if defect == "ack lost": raise OSError("fixture uncertain update acknowledgement")
            return {"ok": True, "generation": 8}
        check(route == "/ota/status" and method == "GET", "probation used a mutating/noncompact route")
        sequence.append("image")
        image = {"image_state": "valid", "rollback_pending": False}
        pending_then_valid = defect in ("pending then valid", "transient weather drift during probation",
                                        "schema changed during probation")
        if defect == "pending forever" or (pending_then_valid and sequence.count("image") == 1):
            image = {"image_state": "pending_verify", "rollback_pending": True}
        if defect == "unknown": image["image_state"] = "unknown"
        if defect == "missing image": image.pop("image_state")
        if defect == "missing pending": image.pop("rollback_pending")
        if defect == "valid armed": image["rollback_pending"] = True
        if defect == "pending disarmed": image = {"image_state": "pending_verify", "rollback_pending": False}
        return image
    def returned(host, version, image, endpoint, evidence):
        g["record_ota_transfer_evidence"]({"state": "done", "heap_min_free_bytes": 32768,
            "heap_min_largest_block_bytes": 16384, "ota_stack_min_free_bytes": 1536}, evidence)
        events.append("returned")
        status = board()
        if defect == "weather changed after boot": status["weather_forecast"]["configured"] = True
        if defect == "retired Weather still present":
            status["weather_forecast"] = {"configured": False, "fetching": False}
        return status
    def canary(**kwargs):
        target_weather = weather_enabled and target_schema == 1
        check(kwargs["require_x10a"] is True and kwargs["require_weather"] is target_weather and
              kwargs.get("pin_weather_config") is True and kwargs["expected_status_schema"] == target_schema and
              kwargs["expected_app_sha256"] == app and
              kwargs["expected_channel"] == saved and kwargs["hil_manifest_url"] == feed,
              "production canary weakened liveness/feed requirements")
        events.append("stress passed")
        return stress
    def retained(status):
        check(sequence[-3:] == ["status", "image", "status"], "retained check preceded bracketed valid image")
        check(ns["ACTIVE_JOURNAL"].phases[-1] == "production_probation_confirmed" and
              ns["ACTIVE_JOURNAL"].receipt["production"]["probation_after"]["image_state"] == "valid",
              "valid/disarmed probation was not durable before retained acceptance")
        events.append("retained")
        return {"retained": True, "rows": 1}
    def read_bench(host, route):
        check(host == "bench.invalid" and route == "/status", "wrong bench bootstrap identity request")
        reads.append(host)
        return board(mac=bench_mac)
    replacements = {"parse_args": lambda: args, "request_limited_bytes": read_manifest,
        "verify_local_source": lambda *a: None, "verify_release_source_binding": verify_tag,
        "request_bytes": lambda *a, **k: b"image", "verify_image": lambda *a: elf,
        "verify_http_range_support": lambda *a: None, "run_local_gates": lambda *args: None,
        "load_inventory": lambda: {"bench": {"host": "bench.invalid", "mac": bench_mac},
                                   "production": {"host": "production.invalid", "mac": prod_mac}},
        "request_json": read_bench,
        "wait_for_bench_health_window": lambda *a, **k: board(mac=bench_mac),
        "exercise_bench_full_download": bench_cycle, "resolve_http_endpoint": resolve,
        "request_status_deadline": full_status, "wait_for_ota_offer": offer,
        "request_json_deadline": json_request, "wait_for_new_firmware": returned,
        "wait_for_production_promotion_readiness": promotion_readiness,
        "stress_board": canary, "verify_retained_x10a": retained}
    output, errors = io.StringIO(), io.StringIO()
    with patch.dict(ns, replacements), patch.object(ns["time"], "monotonic", lambda: virtual[0]), \
         patch.object(ns["os"], "fsync", lambda *a: None), \
         patch.object(ns["time"], "sleep", lambda seconds: virtual.__setitem__(0, virtual[0] + max(seconds, 0.001))), \
         contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
        try:
            result = g["cli_main"]()
            document = json.loads(output.getvalue())
            accepted = defect in (None, "pending then valid", "timeout boundary")
            check(result == (0 if accepted else 2), "unsafe/rejected production probation: " + str(defect))
            blocked_before_write = defect in ("tag timeout", "missing weather", "non-boolean weather",
                "weather changed during readiness", "transient weather drift during readiness",
                "weather changed before write", "schema changed before write")
            check(len(writes) == (0 if blocked_before_write else 1), "production POST count disagreed with the result")
            if accepted:
                probation = document["production"]["probation_after"]
                check(document["production"]["probation_confirmed"] is True and probation == {
                    "image_state": "valid", "rollback_pending": False, "uptime_s": 206},
                    "production success lost explicit probation evidence")
            else:
                check(document["outcome"] == "blocked" and "completed" not in ns["ACTIVE_JOURNAL"].phases,
                      "failed probation published completion")
                check("retained" not in events, "failed probation continued to retained acceptance")
                if defect in ("weather changed after boot", "retired Weather still present",
                              "regressed schema after boot"):
                    check("stress passed" not in events, "post-boot Weather or schema mismatch reached the canary")
                if defect == "transient weather drift during readiness":
                    check(readiness_samples == [False, True] and "offer read" not in events,
                          "transient readiness Weather drift was not rejected at its first sample")
                if defect in ("transient weather drift during probation", "weather changed at final status",
                              "schema changed during probation"):
                    check(sequence == ["status", "image", "status"] and
                          "production_probation_confirmed" not in ns["ACTIVE_JOURNAL"].phases,
                          "probation Weather or schema drift was not rejected before acceptance")
                if defect in ("tag timeout", "ack lost"):
                    check(not sequence, "source/ambiguous write failure continued probation queries")
                if defect == "tag timeout": check(not reads, "source timeout contacted production")
        finally:
            if ns["ACTIVE_JOURNAL"] is not None: shutil.rmtree(ns["ACTIVE_JOURNAL"].directory)
`;
const productionProbation = spawnSync("python3", [
  "-I", "-B", "-c", productionProbationProbe, path.join(root, "scripts/production-ota-gate.py"),
], { encoding: "utf8" });
assert.equal(productionProbation.status, 0,
  `dev/stable production must confirm the same valid and disarmed stressed boot: ${productionProbation.stderr}`);

// One resolved identity owns every pre-write and pressure request.
const boundedTransport = section(gate, "def read_bounded_http_response(", "\ndef verify_http_range_support(");
assert.match(boundedTransport, /HTTP_HEADER_MAX_BYTES/);
assert.match(boundedTransport, /transfer_encodings\[0\]\s*!=\s*b"chunked"/);
assert.match(boundedTransport, /HTTP_CHUNK_LINE_MAX_BYTES/);
assert.match(boundedTransport, /chunk_size\s*>\s*max_body_bytes\s*-\s*len\(body\)/);
assert.match(boundedTransport, /trailers or bytes after its terminator/);
assert.match(boundedTransport, /CompactTransportError/);
assert.match(boundedTransport, /deadline\s*-\s*time\.monotonic\(\)/);
assert.match(gate, /STATUS_MAX_BYTES\s*=\s*64\s*\*\s*1024/);
assert.match(gate, /VALUES_MAX_BYTES\s*=\s*128\s*\*\s*1024/);

const stress = section(gate, "def stress_board(", "\ndef verify_retained_x10a(");
assert.match(stress, /pinned_endpoint\s*=\s*resolve_http_endpoint\(host\)/);
assert.match(stress, /request_status_deadline\(\s*pinned_endpoint/);
assert.match(stress, /request_values_deadline\(pinned_endpoint/);
assert.match(stress, /request_diag_deadline\(pinned_endpoint/);
assert.doesNotMatch(stress, /request_bytes\(f"http:\/\/\{host\}/,
  "pressure evidence must not re-resolve the hostname per sample");
assert.match(stress, /validate_identity\(status, host=host, mac=mac, version=version, elf=elf\)/);
assert.match(stress, /required_uptime\(started/);
assert.match(stress, /required_uptime\(status/);
assert.match(stress, /required_uptime\(finished/);
assert.match(stress, /require_stress_ota_offer\([\s\S]{0,180}?expected_app_sha256[\s\S]{0,100}?expected_channel/);
assert.match(stress, /ready_deadline\s*=\s*time\.monotonic\(\)\s*\+\s*OTA_CHECK_TIMEOUT_S/);
const readinessCounters = stress.indexOf("initial_counters = board_counters(started)");
const readinessLoop = stress.indexOf("ready_deadline = time.monotonic() + OTA_CHECK_TIMEOUT_S");
const readinessBaseline = stress.indexOf("baseline = initial_counters", readinessLoop);
assert.ok(readinessCounters >= 0 && readinessCounters < readinessLoop &&
  readinessBaseline > readinessLoop,
  "the pressure baseline must cover the complete post-reboot readiness wait");
assert.match(stress,
  /if any\(initial_counters\[key\] != 0 for key in readiness_keys\):/,
  "readiness must start without a prior allocation failure");
assert.match(stress, /if ready_uptime < last_ready_uptime:/,
  "readiness must fail closed on a reboot");
assert.match(stress,
  /if any\(ready_counters\[key\] != initial_counters\[key\] for key in readiness_keys\):/,
  "readiness must fail closed when allocation counters change");
assert.match(stress,
  /if int\(ready_system\.get\("free_heap", 0\)\) < MIN_FINAL_FREE_HEAP or \\\s+int\(ready_system\.get\("max_alloc", 0\)\) < MIN_FINAL_LARGEST_BLOCK:\s+fail\(f"\{host\} readiness window ended without safe heap"\)/,
  "readiness must prove free and contiguous heap before pressure");
assert.match(stress,
  /if mqtt_connected is True and \(not require_weather or fetching is False\) and heap_ready:/,
  "every pressure path must jointly wait for MQTT, heap and any required Weather readiness");
assert.match(stress, /MQTT did not connect before the pressure window/);
assert.match(stress, /weather did not become idle before its HIL refresh/);
assert.match(stress, /except HTTPError as error:[\s\S]{0,100}?error\.code != 503/,
  "only 503 may be retried during the explicit weather TLS window");
assert.match(stress,
  /weather_refresh_token, weather_successes_before = request_weather_refresh\([\s\S]{0,100}?pinned_endpoint, host, started/);
assert.match(gate, /"refresh": True/);
assert.match(stress,
  /refresh_fields\["refresh_completed_token"\] == weather_refresh_token[\s\S]{0,420}?refresh_fields\["refresh_requested_token"\] == weather_refresh_token[\s\S]{0,220}?refresh_fields\["refresh_started_token"\] == weather_refresh_token[\s\S]{0,220}?if not exact_attempt:[\s\S]{0,180}?refresh_fields\["refresh_success_token"\] != weather_refresh_token/,
  "live Weather acceptance must require the exact requested, started, completed and successful token");
assert.equal(occurrences(stress, "\n        weather_deadline ="), 1,
  "the under-pressure Weather observation must retain one absolute HIL deadline");
assert.equal((stress.match(/\bweather_deadline\s*[-+]?=/g) || []).length, 1,
  "nothing may move that absolute Weather deadline after it is set");
assert.match(gate, /^CLOCK_SYNC_WAIT_MAX_S = 300$/m,
  "the wait for an unsynchronized board clock must stay bounded");
const clockWait = stress.indexOf("clock_wait_deadline = clock_wait_started + CLOCK_SYNC_WAIT_MAX_S");
for (const allowance of ["scheduled_tls_active.set()", "mqtt_recovery_expected.set()"]) {
  assert.ok(clockWait >= 0 && stress.indexOf(allowance) > clockWait &&
    occurrences(stress, allowance) === 1,
    `the clock wait must end before ${allowance} opens the scheduled TLS window, so refusals and ` +
    "MQTT gaps during it are judged as outside that window (test_ota_weather_clock_contract)");
}
assert.match(stress,
  /remaining = weather_deadline - time\.monotonic\(\)[\s\S]{0,140}?if remaining <= 0:[\s\S]{0,100}?request_status_deadline\([\s\S]{0,100}?timeout=min\(remaining, 1\)/,
  "each Weather status poll must be clamped to the remaining absolute deadline");
assert.match(gate, /POST_STRESS_WEATHER_TIMEOUT_S\s*=\s*120/,
  "the one post-stress Weather recovery needs its own fixed deadline");
assert.match(gate, /POST_STRESS_HEADROOM_TIMEOUT_S\s*=\s*420/,
  "post-stress recovery must have a bounded passive headroom wait");
assert.match(gate, /POST_STRESS_HEADROOM_STABLE_SAMPLES\s*=\s*2/,
  "one transient heap sample must not trigger the sole recovery attempt");
assert.match(gate, /POST_STRESS_MIN_FREE_HEAP\s*=\s*48 \* 1024/);
assert.match(gate, /POST_STRESS_MIN_LARGEST_BLOCK\s*=\s*20 \* 1024/);
assert.doesNotMatch(gate, /WEATHER_HEADROOM_RETRY_DELAY_S/,
  "a headroom refusal must not be re-armed while the pressure workers are active");
assert.match(stress,
  /refresh_fields\["refresh_success_token"\] != weather_refresh_token:[\s\S]{0,900}?weather_candidate\.get\("fetching"\) is False[\s\S]{0,180}?weather_candidate\.get\("state"\) == "waiting"[\s\S]{0,180}?weather_candidate\.get\("reason"\) == "heap_headroom"[\s\S]{0,220}?weather_headroom_deferred = True[\s\S]{0,80}?break/,
  "only an exact completed heap-headroom refusal may be deferred until after stress");
assert.match(stress,
  /remaining = max\(0\.0, deadline - time\.monotonic\(\)\)[\s\S]{0,120}?worker\.join\(remaining \+ HTTP_TIMEOUT_S \+ 1\)[\s\S]{0,120}?if worker\.is_alive\(\):[\s\S]{0,140}?fail/,
  "every pressure worker must consume the shared stress deadline and be proven stopped");
const workerJoin = stress.indexOf("if worker.is_alive():");
const stressValidation = stress.indexOf("live stress produced too few successful samples");
const postStressRearm = stress.indexOf("next_token, next_successes = request_weather_refresh(");
assert.ok(workerJoin >= 0 && workerJoin < stressValidation && stressValidation < postStressRearm,
  "the sole headroom re-arm must follow worker shutdown and complete stress validation");
assert.match(stress, /if require_weather and weather_headroom_deferred:/,
  "post-stress recovery must not be conditional on a still-running worker");
assert.match(stress,
  /deferred_weather\.get\("refresh_requested_token"\) != failed_weather_refresh_token[\s\S]{0,220}?deferred_weather\.get\("refresh_started_token"\) != failed_weather_refresh_token[\s\S]{0,220}?deferred_weather\.get\("refresh_completed_token"\) != failed_weather_refresh_token[\s\S]{0,220}?deferred_weather\.get\("refresh_success_token"\) == failed_weather_refresh_token/,
  "a natural retry may change ordinary state but must not alter the exact failed HIL token");
assert.equal(occurrences(stress, "post_stress_headroom_deadline ="), 1,
  "the passive headroom deadline must never reset");
assert.match(stress,
  /remaining = post_stress_headroom_deadline - time\.monotonic\(\)[\s\S]{0,180}?request_status_deadline\([\s\S]{0,100}?timeout=min\(remaining, 1\)/,
  "every passive headroom poll must consume the remaining absolute deadline");
assert.match(stress,
  /int\(ready_system\.get\("free_heap", 0\)\) >= POST_STRESS_MIN_FREE_HEAP[\s\S]{0,160}?int\(ready_system\.get\("max_alloc", 0\)\) >= POST_STRESS_MIN_LARGEST_BLOCK[\s\S]{0,180}?stable_headroom_samples >= POST_STRESS_HEADROOM_STABLE_SAMPLES/,
  "the sole post-stress trigger must follow stable aggregate and contiguous headroom");
assert.match(stress,
  /next_token, next_successes = request_weather_refresh\([\s\S]{0,220}?if next_token == failed_weather_refresh_token:[\s\S]{0,180}?weather_refresh_token = next_token[\s\S]{0,120}?weather_successes_before = next_successes[\s\S]{0,180}?post_stress_weather_deadline = time\.monotonic\(\) \+ POST_STRESS_WEATHER_TIMEOUT_S/,
  "the sole post-stress re-arm must use a different token, success baseline and deadline");
assert.equal(occurrences(stress, "request_weather_refresh("), 2,
  "Weather HIL may issue only the initial refresh and one post-stress headroom recovery");
assert.equal(occurrences(stress, "post_stress_weather_deadline ="), 1,
  "the post-stress recovery deadline must never reset");
assert.match(stress,
  /remaining = post_stress_weather_deadline - time\.monotonic\(\)[\s\S]{0,180}?request_status_deadline\([\s\S]{0,100}?timeout=min\(remaining, 1\)/,
  "every post-stress Weather poll must consume the remaining absolute deadline");
assert.match(stress,
  /refresh_fields\["refresh_completed_token"\] == weather_refresh_token:[\s\S]{0,300}?refresh_fields\["refresh_success_token"\] == weather_refresh_token[\s\S]{0,300}?successes_after <= weather_successes_before[\s\S]{0,180}?weather_candidate\.get\("state"\) != "ok"[\s\S]{0,220}?fail\(f"\{host\} post-stress weather recovery failed"\)/,
  "a second refusal or any non-causal completion must remain terminal");
const postStressRecovery = stress.slice(postStressRearm);
assert.match(postStressRecovery, /MQTT did not recover after post-stress Weather TLS/,
  "post-stress success must prove MQTT recovery");
assert.match(postStressRecovery, /if recovered\.get\("mqtt", \{\}\)\.get\("connected"\):/,
  "post-stress recovery must wait for a genuinely connected MQTT snapshot");
assert.match(postStressRecovery,
  /for key in \("heap_restarts", "mqtt_skipped", "poll_skipped", "crc_err"\):[\s\S]{0,120}?if final\[key\] != baseline\[key\]:/,
  "post-stress recovery must recheck every allocation and protocol counter");
assert.match(postStressRecovery,
  /if require_x10a and \\\s+\(not final_hp\.get\("connected"\) or int\(final_hp\.get\("values", 0\)\) <= 0\):/,
  "post-stress recovery must recheck live X10A and positive values");
assert.match(postStressRecovery, /final_hp = finished\.get\("hp", \{\}\)/,
  "final X10A evidence must come from the recovered device snapshot");
assert.match(postStressRecovery, /changed during post-stress Weather recovery/,
  "post-stress success must retain the allocation and protocol counters");
assert.match(postStressRecovery, /rebooted during post-stress Weather recovery/,
  "post-stress success must retain monotonic uptime evidence");
const statusStress = section(stress, "    def status_loop()", "\n    def json_loop(");
assert.match(statusStress,
  /request_status_deadline\(\s*pinned_endpoint,\s*timeout=HTTP_TIMEOUT_S/,
  "the full chunked /status surface needs the ordinary HTTP deadline, not the compact OTA one");
assert.doesNotMatch(statusStress, /OTA_STATUS_REQUEST_TIMEOUT_S/,
  "the one-second deadline is reserved for compact /ota/status observation");
const jsonStress = section(stress, "    def json_loop(", "\n    workers = [");
assert.match(jsonStress,
  /time\.sleep\(min\(interval, max\(0\.0, deadline - time\.monotonic\(\)\)\)\)/,
  "the 15-second diagnostic cadence must not outlive the shared worker deadline");
assert.match(stress, /busy_503\["status"\][\s\S]{0,120}?busy_503\["values"\]/);
assert.match(stress, /disconnected \+= mqtt_recovery\.finish\(\)/);
const promotionSnapshot = section(
  gate, "def production_promotion_snapshot_ready(",
  "\ndef wait_for_production_promotion_readiness(",
);
assert.match(promotionSnapshot, /if uptime < last_uptime:/,
  "pre-write readiness must fail closed on a reboot");
assert.match(promotionSnapshot,
  /for key in \("heap_restarts", "mqtt_skipped", "poll_skipped", "crc_err"\):[\s\S]{0,140}?counters\[key\] != baseline_counters\[key\]/,
  "pre-write readiness must retain allocation and protocol counters");
assert.match(promotionSnapshot,
  /counters\["timeout_err"\] - baseline_counters\["timeout_err"\] > MAX_X10A_TIMEOUT_DELTA/,
  "pre-write readiness must retain the bounded X10A timeout delta");
assert.match(promotionSnapshot,
  /not hp\.get\("connected"\) or int\(hp\.get\("values", 0\)\) <= 0/,
  "pre-write readiness must retain live X10A with positive values");
assert.match(promotionSnapshot,
  /status\.get\("mqtt", \{\}\)\.get\("connected"\) is not True/);
assert.match(promotionSnapshot, /legacy_weather and weather\["fetching"\] is not False/);
const promotionWait = section(
  gate, "def wait_for_production_promotion_readiness(", "\ndef require_stress_ota_offer(",
);
assert.match(promotionWait,
  /deadline = time\.monotonic\(\) \+ MQTT_RECOVERY_TIMEOUT_S/,
  "the pre-write recovery allowance must remain absolute and bounded");
assert.equal(occurrences(promotionWait, "deadline = time.monotonic() + MQTT_RECOVERY_TIMEOUT_S"), 1,
  "the pre-write recovery deadline must never reset");
assert.match(promotionWait, /status: dict\[str, Any\] \| None = initial/,
  "the initial readiness response must be represented as single-use evidence");
assert.match(promotionWait,
  /if status is not None:[\s\S]{0,900}?status = None[\s\S]{0,500}?time\.sleep/,
  "each successful readiness response must be invalidated before the next fetch");
assert.match(promotionWait, /validate_identity\(status, host=host, mac=mac, version=version, elf=elf\)/,
  "every successful pre-write status snapshot must retain the old production identity");
assert.match(promotionWait,
  /stable_samples = stable_samples \+ 1 if ready else 0[\s\S]{0,120}?stable_samples >= PROMOTION_READY_STABLE_SAMPLES/,
  "promotion needs consecutive quiescent samples");
assert.match(promotionWait,
  /request_status_deadline\([\s\S]{0,100}?endpoint, timeout=min\(remaining, HTTP_TIMEOUT_S\)/,
  "each pre-write status read must consume the remaining absolute deadline");
assert.match(promotionWait,
  /time\.sleep\(min\(PROMOTION_READY_SAMPLE_INTERVAL_S, remaining\)\)[\s\S]{0,140}?if remaining <= 0:[\s\S]{0,220}?fail\(/,
  "deadline expiry during the inter-sample wait must fail rather than reuse evidence");
assert.doesNotMatch(promotionWait, /if remaining <= 0:\s+continue/,
  "deadline expiry must never loop back to a consumed readiness sample");
assert.match(promotionWait, /if error\.code != 503:/,
  "only expected TLS-busy HTTP refusal may be retried before promotion");
assert.match(promotionWait,
  /except HTTPError as error:[\s\S]{0,180}?continue[\s\S]{0,120}?except \(CompactTransportError, OSError, TimeoutError\) as error:[\s\S]{0,160}?continue/,
  "a retryable transport gap must not reclassify the previous status snapshot");

const fullDownload = section(gate, "def exercise_bench_full_download(", "\ndef require_ota_transfer_evidence(");
for (const helper of ["request_status_deadline", "request_values_deadline", "request_diag_deadline"]) {
  assert.match(fullDownload, new RegExp(`${helper}\\(status_endpoint`),
    `bench binary pressure must use pinned ${helper}`);
}
assert.match(fullDownload,
  /pinned_release\s*=\s*request_status_deadline\(status_endpoint[\s\S]{0,240}?validate_identity\([\s\S]{0,180}?require_saved_channel\(pinned_release, saved_channel\)[\s\S]*?restore_generation = wait_for_ota_offer\(/,
  "the endpoint must be revalidated after the hostname-only health dwell and before restore");
assert.equal(occurrences(fullDownload, "require_official_manifest_snapshot("), 2,
  "the shared rebind must validate both raw target and excursion feeds");
assert.equal(occurrences(fullDownload, "rebind_feeds()"), 5,
  "both feeds must be rebound before outbound selection/write and each restore write");
assert.match(fullDownload,
  /wait_for_ota_offer\([\s\S]{0,260}?expected_channel=saved_channel[\s\S]{0,220}?preserve_saved_channel=True, \*\*official_feed_override\(release_manifest_url\)/);
assert.match(fullDownload,
  /post_update_once\([\s\S]{0,180}?expected_channel=saved_channel[\s\S]{0,80}?allow_downgrade=excursion_downgrade/,
  "the excursion write must consume the accepted transient HIL generation with exact version-derived downgrade semantics");
assert.match(fullDownload,
  /post_update_once\([\s\S]{0,180}?expected_channel=saved_channel[\s\S]{0,80}?allow_downgrade=restore_downgrade/,
  "the restore write must consume the accepted transient HIL generation with exact version-derived downgrade semantics");
assert.doesNotMatch(fullDownload, /set_update_channel/,
  "the bench release exercise must not persist a channel change before its sole write");
assert.match(fullDownload, /finally:[\s\S]{0,180}?stop\.set\(\)[\s\S]{0,180}?worker\.join/);

const transferObserver = section(
  gate, "def record_ota_transfer_evidence(", "\ndef wait_for_new_firmware(",
);
assert.match(transferObserver,
  /evidence\.get\("saw_done"\) is True and state != "done"/,
  "new-boot reset counters must not overwrite completed writer evidence");
assert.doesNotMatch(transferObserver,
  /if False and evidence\.get\("saw_done"\) is True and state != "done"/);
assert.match(transferObserver,
  /\("ota_stack_min_free_bytes",\s*"ota_stack_min_free_bytes"\)/,
  "the compact writer observer must retain OTA task evidence");
assert.match(transferObserver, /if isinstance\(value, int\) and not isinstance\(value, bool\):/,
  "numeric transfer evidence, including zero and negatives, must reach the verifier");
assert.match(transferObserver, /evidence\[f"\{target\}_invalid"\] = True/,
  "null, booleans and malformed transfer evidence must be retained as invalid");
assert.match(transferObserver, /ota_stack_present_at_done/);
assert.match(transferObserver, /ota_stack_absent_at_done/);
const rebootWait = section(gate, "def wait_for_new_firmware(", "\ndef wait_for_bench_health_window(");
assert.match(rebootWait, /request_json_deadline\([\s\S]{0,100}?"\/ota\/status"/);
assert.match(rebootWait, /request_status_deadline\([\s\S]{0,100}?status_endpoint/);
assert.doesNotMatch(rebootWait, /request_json\(host,\s*"\/status"\)/,
  "post-write identity must remain on the prevalidated endpoint");
assert.match(rebootWait, /except \(CompactTransportError, OSError, TimeoutError\):/);
assert.match(rebootWait, /record_ota_transfer_evidence\(ota, ota_evidence\)/);
assert.doesNotMatch(rebootWait, /JSONDecodeError/,
  "complete malformed JSON must remain a hard failure");
const identityWait = section(gate, "def wait_for_identity(", "\ndef wait_for_ota_image_state(");
assert.match(identityWait, /endpoint\s*=\s*resolve_http_endpoint\(host\)/,
  "each post-cycle identity attempt must resolve and pin one endpoint");
assert.match(identityWait,
  /request_status_deadline\([\s\S]{0,120}?endpoint, timeout=min\(remaining, HTTP_TIMEOUT_S\)/,
  "post-cycle status must consume the remaining whole-attempt deadline");
assert.doesNotMatch(identityWait, /request_json\(|request_bytes\(/,
  "post-cycle identity must never fall back to an unbounded status reader");
const healthWait = section(
  gate, "def wait_for_bench_health_window(", "\ndef wait_for_legacy_offer(",
);
assert.match(healthWait, /endpoint\s*=\s*resolve_http_endpoint\(host\)/);
assert.match(healthWait,
  /request_status_deadline\([\s\S]{0,120}?timeout=min\(remaining, HTTP_TIMEOUT_S\)/);
assert.doesNotMatch(healthWait, /request_json\(|request_bytes\(/,
  "release-HIL health dwell must use bounded status reads");
const transferEvidence = section(
  gate, "def require_ota_transfer_evidence(", "\ndef install_bench_target(",
);
assert.match(transferEvidence, /ota_stack_min_free_bytes/);
assert.match(transferEvidence, /ota_stack\s*<\s*1024/,
  "every accepted current-image OTA must retain at least 1 KiB task stack");
assert.match(transferEvidence,
  /phase == "bench target"[\s\S]{0,300}?not stack_present_at_done[\s\S]{0,160}?stack_absent_at_done[\s\S]{0,160}?ota_stack is None[\s\S]{0,220}?writer_version, writer_elf[\s\S]{0,220}?LEGACY_RELEASE_VERSION, LEGACY_RELEASE_ELF_ID/,
  "only the exact historical writer may omit an OTA-task stack field");
assert.match(transferEvidence,
  /and\s+\\[\s\S]{0,80}?not legacy_writer_without_stack/,
  "a numeric legacy stack measurement below the floor must still fail");

// Exact offer/write and production ordering.
assert.match(gate,
  /def post_update_once\([\s\S]{0,1800}?"after": check_generation[\s\S]{0,300}?"channel": expected_channel[\s\S]{0,300}?"version": expected_version[\s\S]{0,300}?"sha256": expected_app_sha256/);
assert.match(gate, /expected_generation\s*=\s*1 if check_generation == 0xFFFFFFFF else check_generation \+ 1/);
assert.match(gate, /did not settle on the exact gated artifact within \{OTA_CHECK_TIMEOUT_S\} seconds/);
assert.match(httpOta, /available_sha256[\s\S]{0,180}?available_channel/);
const feedHttpOta = section(httpOta, "static esp_err_t ota_check(", "\nstatic int upload_read(");
assert.equal(occurrences(feedHttpOta, "503 Service Unavailable"), 2,
  "both original feed check/update admissions retain their explicit refusal; binary upload is separate");

const production = gate.slice(gate.indexOf("if args.confirm_production != PRODUCTION_ROLE"));
assert.equal(occurrences(production, "post_update_once("), 1,
  "production execution must contain exactly one update write");
assert.doesNotMatch(production, /set_update_channel|legacy bench/);
const prodResolve = production.indexOf("production_status_endpoint = resolve_http_endpoint(");
const prodIdentity = production.indexOf("validate_identity(", prodResolve);
const prodReadiness = production.indexOf(
  "production_before = wait_for_production_promotion_readiness(", prodIdentity,
);
const prodOffer = production.indexOf("check_generation = wait_for_ota_offer(", prodReadiness);
const prodPost = production.indexOf("post_update_once(", prodOffer);
const prodReturn = production.indexOf("wait_for_new_firmware(", prodPost);
const prodStress = production.indexOf("production_evidence = stress_board(", prodReturn);
const finalIdentity = production.indexOf("validate_identity(", prodStress);
const retained = production.indexOf("verify_retained_x10a(final_status)", finalIdentity);
assert.ok(prodResolve >= 0 && prodIdentity > prodResolve && prodReadiness > prodIdentity &&
  prodOffer > prodReadiness &&
  prodPost > prodOffer && prodReturn > prodPost && prodStress > prodReturn &&
  finalIdentity > prodStress && retained > finalIdentity,
  "production must preserve resolve/identity/readiness/offer/write/reboot/stress/final-identity/X10A order");

// Release-HIL feed, bootstrap, persistence and hard-cancel boundaries.
assert.match(gate, /RELEASE_HIL_POLICY_PATH\s*=\s*Path\("\/etc\/daikin-altherma-esp32\/release-hil-policy\.json"\)/);
assert.match(gate, /release-HIL root policy must be schema_version 3/);
assert.match(gate, /release-HIL inventory must be a schema_version 3 object/);
const inventoryLoader = section(
  gate, "def load_release_hil_inventory(", "\ndef run_checked(",
);
assert.match(inventoryLoader,
  /allowed_tasks\s*=\s*\{[^}]*"weather"[^}]*\}[\s\S]*?if lab\["require_weather"\]:[\s\S]*?required_tasks\.add\("weather"\)/,
  "a mandatory Weather stress run must make Weather stack evidence mandatory too");
const stackEvidence = section(
  gate, "def require_stack_evidence(", "\n\nclass NoRedirect",
);
assert.match(stackEvidence, /for task in tasks:[\s\S]*?value = stack\.get\(task\)[\s\S]*?value < minimum/,
  "every inventory-required stack, including Weather, must meet the live floor");
const policyLoader = section(
  gate, "def load_release_hil_policy(", "\ndef load_release_hil_inventory(",
);
const policyFields = section(policyLoader, "fields = {", "\n    }");
for (const field of ["bootstrap_version", "bootstrap_elf", "bootstrap_app_sha256",
  "bootstrap_manifest_url", "bootstrap_firmware_base_url", "manifest_url",
  "firmware_base_url", "feed_controller_id", "power_controller_id", "power_outlet"]) {
  assert.match(policyFields, new RegExp(`"${field}"`), `release-HIL policy must bind ${field}`);
}
assert.match(httpOta, /effective_manifest_url/);
assert.match(httpOta, /effective_firmware_base_url/);
assert.match(httpOta, /X-Daikin-HIL-Manifest-URL/);
assert.match(httpOta, /X-Daikin-HIL-Firmware-Base-URL/);
const hilHeaders = section(gate, "def release_hil_request_headers(", "\ndef load_release_hil_policy(");
assert.match(hilHeaders, /HIL_MANIFEST_HEADER/);
assert.match(hilHeaders, /HIL_FIRMWARE_BASE_HEADER/);
assert.match(gate, /extra_headers=hil_headers/);
assert.match(gate, /status\.get\("effective_manifest_url"\)\s*!=\s*expected_manifest_url[\s\S]{0,180}?status\.get\("effective_firmware_base_url"\)\s*!=\s*expected_firmware_base_url/);
assert.match(otaHilFeed, /struct OtaOfferBinding[\s\S]{0,500}?uint32_t\s+generation[\s\S]{0,500}?OtaFeedUrls\s+feed/);
assert.match(otaHilFeed, /ota_offer_binding_copy_feed\([\s\S]{0,900}?binding\.generation\s*!=\s*generation[\s\S]{0,500}?binding\.feed/);
assert.match(gate,
  /old_version\s*!=\s*lab\["bootstrap_version"\][\s\S]{0,160}?old_elf\s*!=\s*lab\["bootstrap_elf"\]/);
assert.match(gate,
  /require_exact_release_hil_feed\([\s\S]{0,180}?lab\["manifest_url"\][\s\S]{0,120}?lab\["firmware_base_url"\]/);
const bootstrapVerifier = section(
  gate, "def verify_release_hil_bootstrap_artifact(", "\ndef require_release_hil_channel(",
);
assert.match(bootstrapVerifier, /bootstrap_app_sha256/);
assert.match(bootstrapVerifier, /candidates\s*!=\s*\["daikin-altherma-esp32\.bin"\]/);
assert.match(bootstrapVerifier, /hashlib\.sha256\(app\)\.hexdigest\(\)/);
assert.match(bootstrapVerifier, /verify_image\(app,[\s\S]{0,100}?bootstrap_version/);
assert.match(bootstrapVerifier, /elf\s*!=\s*lab\["bootstrap_elf"\]/);
assert.match(bootstrapVerifier, /verify_http_range_support\(app_url, app\)/);
assert.match(gate, /persistence_canaries[\s\S]{0,500}?"mqtt\.base"[\s\S]{0,120}?"mqtt\.base_custom"/);
assert.match(gate, /history[\s\S]{0,100}?persist[\s\S]{0,100}?power_cycle/);

const controllerTransport = section(gate, "def control_json(", "\ndef validate_feed_lease(");
assert.match(controllerTransport, /method not in \("GET", "POST", "DELETE"\)/,
  "the controller method allowlist must admit the watchdog status GET");
assert.match(controllerTransport, /if method == "GET" and payload is not None:/,
  "controller GET requests must reject every entity payload");
assert.match(controllerTransport, /if method != "GET" and not isinstance\(payload, dict\):/,
  "mutating controller requests must retain an explicit object payload");
assert.match(controllerTransport,
  /if method != "GET":[\s\S]{0,220}?Content-Type: application\/json[\s\S]{0,120}?Content-Length:/,
  "GET requests must omit entity headers as well as entity bytes");

const commitWindow = Number(ota.match(/kHealthBaseWindowS\s*=\s*(\d+)/)?.[1]);
const watchdogTtl = Number(gate.match(/PENDING_IMAGE_WATCHDOG_TTL_S\s*=\s*(\d+)/)?.[1]);
assert.ok(watchdogTtl > 0 && watchdogTtl < commitWindow,
  "the non-renewable rollback deadline must expire before PENDING_VERIFY can commit");
const watchdog = section(gate, "def pending_image_power_watchdog(", "\ndef wait_for_identity(");
assert.match(watchdog, /cycle-watchdogs/);
assert.doesNotMatch(watchdog, /\/renew/,
  "a sliding renewal could extend the recovery cycle beyond the commit boundary");
assert.match(watchdog, /\/trigger/);
assert.match(watchdog, /\/release/);
assert.match(watchdog, /if not triggered and not released:[\s\S]{0,900}?emergency trigger/);
const install = section(gate, "def release_hil_install_once(", "\ndef run_release_hil(");
assert.equal(occurrences(install, "allow_downgrade=allow_downgrade"), 2,
  "the exact offer and its sole write must share the downgrade decision");
const pendingWitness = install.indexOf(
  "pending = wait_for_ota_image_state(endpoint, rollback_pending=True)",
);
const freshStatus = install.indexOf(
  "post_witness_status = request_status_deadline(endpoint, timeout=HTTP_TIMEOUT_S)",
  pendingWitness,
);
const freshIdentity = install.indexOf("validate_identity(", freshStatus);
const freshChannel = install.indexOf(
  "require_release_hil_channel(post_witness_status, channel)", freshIdentity,
);
const freshReturn = install.indexOf("return post_witness_status, transfer", freshChannel);
assert.ok(pendingWitness >= 0 && freshStatus > pendingWitness && freshIdentity > freshStatus &&
  freshChannel > freshIdentity && freshReturn > freshChannel,
  "the 45-second decision must consume an exact post-pending-witness status snapshot");
const hil = section(gate, "def run_release_hil(", "\ndef self_test(");
assert.match(hil, /bootstrap_artifact\s*=\s*verify_release_hil_bootstrap_artifact\(lab\)/);
assert.doesNotMatch(hil, /request_json\(host,\s*"\/status"\)/,
  "release-HIL bootstrap/final identity must use bounded status reads");
assert.match(hil,
  /initial_endpoint\s*=\s*resolve_http_endpoint\(host\)[\s\S]{0,100}?before\s*=\s*request_status_deadline\(initial_endpoint, timeout=HTTP_TIMEOUT_S\)/);
assert.match(hil,
  /final_endpoint\s*=\s*resolve_http_endpoint\(host\)[\s\S]{0,100}?final\s*=\s*request_status_deadline\(final_endpoint, timeout=HTTP_TIMEOUT_S\)/);
const watchdogArm = hil.indexOf("with pending_image_power_watchdog(");
const firstInstall = hil.indexOf("first_status, first_transfer = release_hil_install_once(", watchdogArm);
const firstUptime = hil.indexOf("required_uptime(first_status", firstInstall);
const firstActive = hil.indexOf("require_watchdog_active()", firstInstall);
const watchdogTrigger = hil.indexOf("trigger_watchdog_cycle()", firstActive);
const rollbackWait = hil.indexOf("rolled_back = wait_for_identity(", watchdogTrigger);
assert.ok(watchdogArm >= 0 && firstInstall > watchdogArm && firstUptime > firstInstall &&
  firstActive > firstUptime && watchdogTrigger > firstActive && rollbackWait > watchdogTrigger,
  "watchdog must arm before the first write and own the intentional rollback cycle");
const secondWatchdog = hil.indexOf("with pending_image_power_watchdog(", watchdogArm + 1);
const secondInstall = hil.indexOf("second_status, second_transfer = release_hil_install_once(", secondWatchdog);
const secondUptime = hil.indexOf("required_uptime(second_status", secondInstall);
const secondActive = hil.indexOf("require_commit_watchdog_active()", secondInstall);
const approval = hil.indexOf("approve_commit_candidate()", secondActive);
const healthWindow = hil.indexOf("health = wait_for_bench_health_window(", approval);
const committedValid = hil.indexOf(
  "wait_for_ota_image_state(committed_endpoint, rollback_pending=False)", healthWindow,
);
const committedColdCycle = hil.indexOf("release_hil_power_cycle(lab, power_token)", committedValid);
assert.ok(secondWatchdog > rollbackWait && secondInstall > secondWatchdog &&
  secondUptime > secondInstall && secondActive > secondUptime && approval > secondActive &&
  healthWindow > approval && committedValid > healthWindow && committedColdCycle > committedValid,
  "phase 2 must explicitly release the hard watchdog before commit and cold-cycle only after valid");
const thirdWatchdog = hil.indexOf("with pending_image_power_watchdog(", secondWatchdog + 1);
const writerInstall = hil.indexOf(
  "bootstrap_status, candidate_writer_transfer = release_hil_install_once(", thirdWatchdog,
);
const writerCallEnd = hil.indexOf("\n            )", writerInstall);
const writerCall = hil.slice(writerInstall, writerCallEnd);
assert.match(writerCall, /host=host,\s*mac=mac,\s*current_version=version,\s*current_elf=elf/);
assert.match(writerCall, /version=lab\["bootstrap_version"\]/);
assert.match(writerCall,
  /app_sha256=lab\["bootstrap_app_sha256"\],\s*elf=lab\["bootstrap_elf"\]/);
assert.match(writerCall, /channel=lab\["channel"\]/);
assert.match(writerCall, /manifest_url=lab\["bootstrap_manifest_url"\]/);
assert.match(writerCall, /firmware_base_url=lab\["bootstrap_firmware_base_url"\]/);
assert.match(writerCall, /allow_downgrade=True/);
const writerDowngrade = hil.indexOf("allow_downgrade=True", writerInstall);
const writerUptime = hil.indexOf("required_uptime(", writerDowngrade);
const writerActive = hil.indexOf("require_writer_watchdog_active()", writerUptime);
const writerTrigger = hil.indexOf("trigger_writer_watchdog_cycle()", writerActive);
const writerRollback = hil.indexOf("writer_rollback = wait_for_identity(", writerTrigger);
const writerIdentity = hil.indexOf("validate_identity(writer_pinned", writerRollback);
const writerValid = hil.indexOf(
  "writer_image_state = wait_for_ota_image_state(", writerIdentity,
);
const finalStress = hil.indexOf("stress = stress_board(", writerValid);
assert.ok(thirdWatchdog > committedColdCycle && writerInstall > thirdWatchdog &&
  writerCallEnd > writerInstall &&
  writerDowngrade > writerInstall && writerUptime > writerDowngrade &&
  writerActive > writerUptime && writerTrigger > writerActive && writerRollback > writerTrigger &&
  writerIdentity > writerRollback && writerValid > writerIdentity && finalStress > writerValid,
  "the valid candidate must write a pinned bootstrap and roll back to itself before final stress");
assert.match(hil,
  /writer_image_state\s*=\s*wait_for_ota_image_state\([\s\S]{0,100}?writer_endpoint, rollback_pending=False/);

// A legacy firmware requires its weather witness. The new schema explicitly retires it.
assert.match(httpStatus, /ufield\("\{\\"status_schema_version\\":", 2\);/);
assert.doesNotMatch(httpStatus, /\\"weather_forecast\\":/);
assert.match(stress, /require_weather = require_weather and schema == 1/);
assert.match(health, /OTA_HEALTH_MIN_FREE_BYTES\s*=\s*24u\s*\*\s*1024u/);
assert.match(health, /OTA_HEALTH_MIN_LARGEST_BLOCK_BYTES\s*=\s*16u\s*\*\s*1024u/);
assert.match(health, /!service\.allocation_failures/);
assert.match(mqtt, /s_x10a_publish_proven\.store\(true,\s*std::memory_order_release\)/);
assert.match(ota, /HealthVerdict::GiveUp[\s\S]{0,700}?esp_restart\(\);/);

// CI trust split and agent mutation guard remain explicit.
assert.match(workflow,
  /mechanical_gates:\s*\n[\s\S]*?if:\s*\(github\.event_name != 'workflow_dispatch' \|\| inputs\.release != true\) && \(github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.state == 'open'\)/);
assert.match(workflow,
  /trusted_build:[\s\S]{0,500}?always\(\)[\s\S]{0,300}?github\.event_name == 'workflow_dispatch' && inputs\.release == true/);
assert.match(workflow, /publish:[\s\S]{0,120}?needs:\s*\[trusted_build\]/);
assert.doesNotMatch(workflow, /require_release_hil|release_hil:|daikin-release-lab|--release-hil/);
assert.match(hook, /direct OTA writes are forbidden; run scripts\/production-ota-gate\.py/);
assert.match(hook, /canonical_production_ota_command/);

console.log("OTA gate: transport, exact artifact, HIL feed, rollback and cancel boundaries pinned");
