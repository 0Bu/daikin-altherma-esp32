#!/usr/bin/env node
// Mutation-test the production OTA source contracts in an isolated throwaway tree.  The board,
// controller, network and signing key are never contacted.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const centralContract = path.join(root, "test/test_production_ota_gate_contract.mjs");
const centralSource = fs.readFileSync(centralContract, "utf8");
const coldProbeStart = centralSource.indexOf("const coldReceiptProbe = String.raw`");
const coldProbeEnd = centralSource.indexOf("\n`;", coldProbeStart);
assert.ok(coldProbeStart >= 0 && coldProbeEnd > coldProbeStart, "missing executed cold-receipt probe");
const coldProbe = centralSource.slice(coldProbeStart + "const coldReceiptProbe = String.raw`".length, coldProbeEnd);
const historyProbeStart = centralSource.indexOf("const hilHistoryProbe = String.raw`");
const historyProbeEnd = centralSource.indexOf("\n`;", historyProbeStart);
assert.ok(historyProbeStart >= 0 && historyProbeEnd > historyProbeStart, "missing executed HIL-history probe");
const historyProbe = centralSource.slice(historyProbeStart + "const hilHistoryProbe = String.raw`".length, historyProbeEnd);
const stableProbeStart = centralSource.indexOf("const stableDeliveryProbe = String.raw`");
const stableProbeEnd = centralSource.indexOf("\n`;", stableProbeStart);
assert.ok(stableProbeStart >= 0 && stableProbeEnd > stableProbeStart, "missing executed stable-delivery probe");
const stableProbe = centralSource.slice(stableProbeStart + "const stableDeliveryProbe = String.raw`".length, stableProbeEnd);
const productionProbeStart = centralSource.indexOf("const productionProbationProbe = String.raw`");
const productionProbeEnd = centralSource.indexOf("\n`;", productionProbeStart);
assert.ok(productionProbeStart >= 0 && productionProbeEnd > productionProbeStart, "missing executed production-probation probe");
const productionProbe = centralSource.slice(productionProbeStart + "const productionProbationProbe = String.raw`".length, productionProbeEnd);
const files = [
  "scripts/production-ota-gate.py",
  "tools/agent-hooks/agent_hook.py",
  "main/logic/health_gate.hpp",
  "main/logic/ota_hil_feed.hpp",
  "main/logic/ota_quiesce.hpp",
  "main/ota_update.cpp",
  "main/http_ota.cpp",
  "main/http_config.cpp",
  "main/http_status.cpp",
  "main/stack_watch.hpp",
  "main/logic/heartbeat.hpp",
  "main/mqtt_ha.cpp",
  ".github/workflows/build.yml",
];
const pristine = new Map(files.map(rel => [rel, fs.readFileSync(path.join(root, rel), "utf8")]));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "daikin-production-ota-contract-"));

const restore = () => {
  for (const [rel, contents] of pristine) {
    const target = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
};

const replaceOnce = (rel, before, after) => {
  const target = path.join(tmp, rel);
  const old = fs.readFileSync(target, "utf8");
  const changed = old.replace(before, after);
  assert.notEqual(changed, old, `mutation no longer reaches ${rel}: ${String(before)}`);
  fs.writeFileSync(target, changed);
};

const replaceNth = (rel, before, after, wanted) => {
  assert.ok(typeof before === "string" && before.length > 0);
  const target = path.join(tmp, rel);
  const old = fs.readFileSync(target, "utf8");
  let offset = 0;
  let found = -1;
  for (let current = 1; current <= wanted; current++) {
    found = old.indexOf(before, offset);
    assert.ok(found >= 0, `mutation no longer reaches occurrence ${wanted} in ${rel}: ${before}`);
    offset = found + before.length;
  }
  const changed = old.slice(0, found) + after + old.slice(found + before.length);
  fs.writeFileSync(target, changed);
};

const readTmp = rel => fs.readFileSync(path.join(tmp, rel), "utf8");
const section = (text, start, end) => {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `missing source section ${start}`);
  return text.slice(first, last);
};

// These assertions supplement the central contract with narrow implementation boundaries whose
// removal used to pass shape-only review.  Every seeded mutation below must fail at least one
// executable contract.
const supplementalContract = () => {
  const gate = readTmp("scripts/production-ota-gate.py");
  const httpOta = readTmp("main/http_ota.cpp");
  const feed = readTmp("main/logic/ota_hil_feed.hpp");

  const transport = section(gate, "def read_bounded_http_response(", "\ndef verify_http_range_support(");
  assert.match(transport, /transfer_encodings\[0\]\s*!=\s*b"chunked"/);
  assert.match(transport, /re\.fullmatch\(rb"\[0-9A-Fa-f\]\+", size_text\)/);
  assert.match(transport, /chunk_size\s*>\s*max_body_bytes\s*-\s*len\(body\)/);
  assert.match(transport, /trailers or bytes after its terminator/);
  assert.match(transport,
    /if status < 200 or status >= 300:\s*\n\s*error = HTTPError\([^)]*\)\s*\n(?:\s*#[^\n]*\n)*\s*error\.gate_text = printable_error_text\(bytes\(body\)\)\s*\n\s*raise error\n/);
  assert.ok(
    transport.indexOf("if status < 200 or status >= 300:") >
      transport.indexOf("chunked HTTP response has trailers or bytes after its terminator"),
    "HTTP 503 may be classified only after complete strict framing",
  );

  const pressureFailure = section(
    gate, "def record_bench_pressure_failure(", "\ndef exercise_bench_full_download(",
  );
  assert.match(pressureFailure, /isinstance\(error, HTTPError\)[\s\S]*?error\.code == 503/);
  assert.match(pressureFailure, /isinstance\(error, \(CompactTransportError, OSError, TimeoutError\)\)/);
  assert.match(pressureFailure, /unexpected\.append/);
  const fullDownload = section(
    gate, "def exercise_bench_full_download(", "\ndef require_ota_transfer_evidence(",
  );
  assert.match(fullDownload, /except BaseException as error:/);
  assert.match(fullDownload, /if kind == "status":\s*\n\s*request_status_deadline\(status_endpoint/);
  assert.match(fullDownload, /elif kind == "values":\s*\n\s*request_values_deadline\(status_endpoint/);
  assert.match(fullDownload, /record_bench_pressure_failure\(kind, error, counts, unexpected, lock\)/);
  assert.match(fullDownload, /worker\.join[\s\S]*?worker\.is_alive\(\)/);
  assert.match(fullDownload, /if unexpected:[\s\S]*?fail\(/);
  assert.equal((fullDownload.match(/require_official_manifest_snapshot\(/g) || []).length, 2);
  assert.equal((fullDownload.match(/rebind_feeds\(\)/g) || []).length, 5);
  assert.match(fullDownload,
    /wait_for_ota_offer\([\s\S]{0,260}?expected_channel=saved_channel[\s\S]{0,220}?preserve_saved_channel=True, \*\*official_feed_override\(release_manifest_url\)/);
  assert.match(fullDownload,
    /post_update_once\([\s\S]{0,180}?expected_channel=saved_channel[\s\S]{0,80}?allow_downgrade=excursion_downgrade/);
  assert.match(fullDownload,
    /post_update_once\([\s\S]{0,180}?expected_channel=saved_channel[\s\S]{0,80}?allow_downgrade=restore_downgrade/);
  assert.doesNotMatch(fullDownload, /set_update_channel/);
  const limitedRemoteDocument = section(
    gate, "def request_limited_bytes(", "\ndef request_json(",
  );
  assert.match(limitedRemoteDocument,
    /threading\.Thread\([\s\S]{0,140}?daemon=True\)\.start\(\)/);
  assert.match(limitedRemoteDocument, /if not completed\.wait\(timeout\):/);
  const transferObserver = section(
    gate, "def record_ota_transfer_evidence(", "\ndef wait_for_new_firmware(",
  );
  assert.match(transferObserver, /\("ota_stack_min_free_bytes",\s*"ota_stack_min_free_bytes"\)/);
  assert.match(transferObserver, /ota_stack_present_at_done/);
  assert.match(transferObserver, /ota_stack_absent_at_done/);
  assert.match(transferObserver, /not isinstance\(value, bool\)/);
  assert.doesNotMatch(transferObserver,
    /if False and evidence\.get\("saw_done"\) is True and state != "done"/);
  const rebootWait = section(gate, "def wait_for_new_firmware(", "\ndef wait_for_bench_health_window(");
  assert.match(rebootWait, /record_ota_transfer_evidence\(ota, ota_evidence\)/);
  const identityWait = section(
    gate, "def wait_for_identity(", "\ndef wait_for_ota_image_state(",
  );
  assert.match(identityWait, /endpoint\s*=\s*resolve_http_endpoint\(host\)/);
  assert.match(identityWait,
    /request_status_deadline\([\s\S]{0,120}?timeout=min\(remaining, HTTP_TIMEOUT_S\)/);
  assert.doesNotMatch(identityWait, /request_json\(|request_bytes\(/);
  const healthWait = section(
    gate, "def wait_for_bench_health_window(", "\ndef wait_for_legacy_offer(",
  );
  assert.match(healthWait, /request_status_deadline\([\s\S]{0,140}?timeout=min\(remaining, HTTP_TIMEOUT_S\)/);
  assert.doesNotMatch(healthWait, /request_json\(|request_bytes\(/);
  const transferEvidence = section(
    gate, "def require_ota_transfer_evidence(", "\ndef install_bench_target(",
  );
  assert.match(transferEvidence, /ota_stack\s*<\s*1024/);

  const controller = section(gate, "def control_json(", "\ndef validate_feed_lease(");
  assert.match(controller, /method not in \("GET", "POST", "DELETE"\)/);
  assert.match(controller, /if method == "GET" and payload is not None:/);
  assert.match(controller, /if method != "GET" and not isinstance\(payload, dict\):/);
  assert.match(controller,
    /if method != "GET":[\s\S]{0,220}?Content-Type: application\/json[\s\S]{0,120}?Content-Length:/);
  assert.match(controller, /deadline\s*=\s*time\.monotonic\(\) \+ HTTP_TIMEOUT_S/);
  assert.match(controller, /def remaining\(\)/);
  assert.match(controller, /resolution_done\.wait\(remaining\(\)\)/);
  assert.match(controller, /candidate\.settimeout\(remaining\(\)\)[\s\S]*?candidate\.connect\(sockaddr\)/);
  assert.match(controller, /wrap_socket\([\s\S]*?server_hostname=parsed\.hostname,[\s\S]*?do_handshake_on_connect=False/);
  assert.match(controller, /tls_socket\.settimeout\(remaining\(\)\)\s*\n\s*tls_socket\.do_handshake\(\)/);
  assert.match(controller, /read_bounded_http_response\([\s\S]*?deadline,[\s\S]*?allow_chunked=True/);

  const canonical = section(gate, "def canonical_https_url(", "\ndef load_release_hil_policy(");
  for (const guard of [
    "parsed.port is not None", '"%" in parsed.path', '"//" in parsed.path',
    'any(segment in (".", "..") for segment in parsed.path.split("/"))',
    "parsed.query", "parsed.fragment",
  ]) assert.ok(canonical.includes(guard), `canonical HTTPS URL guard missing: ${guard}`);
  assert.match(canonical, /not parsed\.path\.startswith\(base\.path\)/);

  assert.match(gate, /release-HIL root policy must be schema_version 3/);
  assert.match(gate, /release-HIL inventory must be a schema_version 3 object/);
  const policyLoader = section(
    gate, "def load_release_hil_policy(", "\ndef load_release_hil_inventory(",
  );
  const policyFields = section(policyLoader, "fields = {", "\n    }");
  for (const field of [
    "bootstrap_version", "bootstrap_elf", "bootstrap_app_sha256",
    "bootstrap_manifest_url", "bootstrap_firmware_base_url",
  ]) assert.match(policyFields, new RegExp(`"${field}"`));

  const hilHeaders = section(gate, "def release_hil_request_headers(", "\ndef load_release_hil_policy(");
  assert.match(hilHeaders, /HIL_MANIFEST_HEADER:\s*manifest_url/);
  assert.match(hilHeaders, /HIL_FIRMWARE_BASE_HEADER:\s*firmware_base_url/);
  const boundedRequest = section(gate, "def request_bytes_deadline(", "\ndef request_json_deadline(");
  assert.match(boundedRequest, /set\(extra_headers\)\s*!=\s*HIL_FEED_HEADERS/);
  assert.match(boundedRequest, /method\s*!=\s*"GET"/);
  assert.match(boundedRequest, /not path\.startswith\("\/ota\/check\?"\)/);
  const offer = section(gate, "def ota_offer_ready(", "\ndef post_update_once(");
  assert.match(offer, /extra_headers=hil_headers/);
  assert.match(offer, /status\.get\("effective_manifest_url"\)\s*!=\s*expected_manifest_url/);
  assert.match(offer, /status\.get\("effective_firmware_base_url"\)\s*!=\s*expected_firmware_base_url/);
  assert.match(offer, /status\.get\("available_sha256"\)\s*!=\s*expected_app_sha256/);
  assert.match(offer, /status\.get\("available_channel"\)\s*!=\s*expected_channel/);
  assert.match(offer, /generation\s*!=\s*expected_generation/);
  const stress = section(gate, "def stress_board(", "\ndef verify_retained_x10a(");
  const pressureIdentity = section(stress, "    def validate_pressure_identity(", "\n    pinned_endpoint = ");
  assert.match(pressureIdentity, /require_status_schema\(status, schema,/);
  assert.match(pressureIdentity, /if pin_weather_config:\s*\n\s+production_weather_configured\(status, require_weather\)/);
  const statusReads = Array.from(stress.matchAll(/^\s*(\w+) = request_status_deadline\(/gm), match => match[1]);
  for (const sample of new Set(statusReads)) {
    const validations = stress.match(new RegExp(`validate_pressure_identity\\(${sample}\\)`, "g")) || [];
    assert.equal(validations.length, statusReads.filter(name => name === sample).length,
      `every pressure status read into ${sample} must retain the Weather pin`);
  }
  const mqttRecovery = section(gate, "def wait_for_post_stress_mqtt_recovery(", "\ndef stress_board(");
  assert.match(mqttRecovery,
    /if expected_weather_configured is not None:\s*\n\s+production_weather_configured\(recovered, expected_weather_configured\)/);
  assert.match(stress,
    /wait_for_post_stress_mqtt_recovery\([\s\S]{0,260}?expected_weather_configured=require_weather if pin_weather_config else None/);
  assert.match(stress, /request_json_deadline\([\s\S]{0,260}?"\/ota\/check\?ms=[\s\S]{0,220}?extra_headers=hil_headers/);
  assert.match(stress, /require_stress_ota_offer\([\s\S]{0,260}?manifest_url=hil_manifest_url[\s\S]{0,120}?firmware_base_url=hil_firmware_base_url/);
  const feedLease = section(gate, "def validate_feed_lease(", "\n@contextmanager\ndef leased_release_hil_feed(");
  assert.match(feedLease, /result\.get\("manifest_url"\)\s*!=\s*manifest_url/);
  assert.match(feedLease, /result\.get\("firmware_base_url"\)\s*!=\s*firmware_base_url/);
  const bootstrapVerifier = section(
    gate, "def verify_release_hil_bootstrap_artifact(", "\ndef require_release_hil_channel(",
  );
  assert.match(bootstrapVerifier, /bootstrap_app_sha256/);
  assert.match(bootstrapVerifier, /hashlib\.sha256\(app\)\.hexdigest\(\)/);
  assert.match(bootstrapVerifier, /verify_image\(app,/);
  assert.match(bootstrapVerifier, /verify_http_range_support\(app_url, app\)/);

  assert.match(httpOta, /X-Daikin-HIL-Manifest-URL/);
  assert.match(httpOta, /X-Daikin-HIL-Firmware-Base-URL/);
  assert.match(httpOta, /OtaHilFeedHeaderResult::PartialPair/);
  assert.match(httpOta, /OtaHilFeedHeaderResult::InvalidUrl/);
  assert.match(httpOta, /ota_check_async\(ms, override_feed\)/);
  assert.match(httpOta, /effective_manifest_url/);
  assert.match(httpOta, /effective_firmware_base_url/);
  assert.ok(httpOta.includes('j += ",\\"image_state\\":"'));
  assert.ok(httpOta.includes('j += ",\\"rollback_pending\\":"'));
  assert.match(feed, /binding\.generation != generation/);
  assert.match(feed, /bound_channel != channel/);
  assert.match(feed, /bound_version != version/);
  assert.match(feed, /std::memcmp\(binding\.app_sha256/);
  assert.match(feed, /out\s*=\s*binding\.feed/);

  const hil = section(gate, "def run_release_hil(", "\ndef self_test(");
  assert.match(hil, /bootstrap_artifact\s*=\s*verify_release_hil_bootstrap_artifact\(lab\)/);
  assert.equal((hil.match(/with pending_image_power_watchdog\(/g) || []).length, 3,
    "both candidate installs and the candidate-writer rollback need hard watchdogs");
  assert.doesNotMatch(hil, /request_json\(host,\s*"\/status"\)/);
  assert.match(hil, /before\s*=\s*request_status_deadline\(initial_endpoint/);
  assert.match(hil, /final\s*=\s*request_status_deadline\(final_endpoint/);
  const firstWatchdog = hil.indexOf("with pending_image_power_watchdog(");
  const firstInstall = hil.indexOf("release_hil_install_once(", firstWatchdog);
  const rollbackTrigger = hil.indexOf("trigger_watchdog_cycle()", firstInstall);
  const secondWatchdog = hil.indexOf("with pending_image_power_watchdog(", firstWatchdog + 1);
  const secondInstall = hil.indexOf("release_hil_install_once(", secondWatchdog);
  const approval = hil.indexOf("approve_commit_candidate()", secondInstall);
  const health = hil.indexOf("wait_for_bench_health_window(", approval);
  const coldTrigger = hil.indexOf("release_hil_power_cycle(lab, power_token)", health);
  assert.ok(firstWatchdog >= 0 && firstInstall > firstWatchdog && rollbackTrigger > firstInstall);
  assert.ok(secondWatchdog > rollbackTrigger && secondInstall > secondWatchdog &&
    approval > secondInstall && health > approval && coldTrigger > health);
  const thirdWatchdog = hil.indexOf("with pending_image_power_watchdog(", secondWatchdog + 1);
  const writerInstall = hil.indexOf("candidate_writer_transfer = release_hil_install_once(", thirdWatchdog);
  const writerCallEnd = hil.indexOf("\n            )", writerInstall);
  const writerCall = hil.slice(writerInstall, writerCallEnd);
  assert.match(writerCall,
    /host=host,\s*mac=mac,\s*current_version=version,\s*current_elf=elf/);
  assert.match(writerCall, /version=lab\["bootstrap_version"\]/);
  assert.match(writerCall,
    /app_sha256=lab\["bootstrap_app_sha256"\],\s*elf=lab\["bootstrap_elf"\]/);
  assert.match(writerCall, /manifest_url=lab\["bootstrap_manifest_url"\]/);
  assert.match(writerCall, /firmware_base_url=lab\["bootstrap_firmware_base_url"\]/);
  assert.match(writerCall, /allow_downgrade=True/);
  const writerDowngrade = hil.indexOf("allow_downgrade=True", writerInstall);
  const writerTrigger = hil.indexOf("trigger_writer_watchdog_cycle()", writerDowngrade);
  const writerRollback = hil.indexOf("writer_rollback = wait_for_identity(", writerTrigger);
  const writerValid = hil.indexOf("writer_image_state = wait_for_ota_image_state(", writerRollback);
  assert.ok(thirdWatchdog > coldTrigger && writerInstall > thirdWatchdog &&
    writerCallEnd > writerInstall &&
    writerDowngrade > writerInstall && writerTrigger > writerDowngrade &&
    writerRollback > writerTrigger && writerValid > writerRollback);
  const watchdog = section(
    gate, "def pending_image_power_watchdog(", "\ndef wait_for_identity(",
  );
  assert.doesNotMatch(watchdog, /\/renew/);
  assert.match(watchdog, /\/release/);
  assert.match(hil, /wait_for_ota_image_state\(committed_endpoint, rollback_pending=False\)/);
  assert.match(hil, /wait_for_ota_image_state\(cold_endpoint, rollback_pending=False\)/);
  const install = section(gate, "def release_hil_install_once(", "\ndef run_release_hil(");
  assert.equal((install.match(/allow_downgrade=allow_downgrade/g) || []).length, 2);
  assert.match(install, /hil_manifest_url=manifest_url/);
  assert.match(install, /hil_firmware_base_url=firmware_base_url/);
  assert.match(install, /wait_for_ota_image_state\(endpoint, rollback_pending=True\)/);
  assert.match(install,
    /wait_for_ota_image_state\(endpoint, rollback_pending=True\)[\s\S]{0,180}?post_witness_status\s*=\s*request_status_deadline\(endpoint, timeout=HTTP_TIMEOUT_S\)/);
  assert.match(install,
    /validate_identity\([\s\S]{0,100}?post_witness_status[\s\S]{0,180}?require_release_hil_channel\(post_witness_status, channel\)/);
  assert.match(install, /return post_witness_status, transfer/);

  const production = gate.slice(gate.indexOf("if args.confirm_production != PRODUCTION_ROLE"));
  const productionStress = section(production, "production_evidence = stress_board(",
    '\n    journal_checkpoint("production_stress_passed"');
  assert.match(productionStress, /\brequire_x10a=True,/);
  assert.match(productionStress, /\brequire_weather=target_weather_configured,/);
  assert.match(productionStress, /\bpin_weather_config=True,/);
  assert.match(productionStress, /\bexpected_status_schema=target_schema,/);
  assert.match(productionStress, /\bexpected_app_sha256=args\.expected_app_sha256,/);
  assert.match(productionStress, /\*\*official_feed_override\(args\.manifest_url\)/);
  assert.match(production,
    /production_weather_configured\(final_status, target_weather_configured\)[\s\S]{0,120}?verify_retained_x10a\(final_status\)/);
};

const runCentral = () => spawnSync(process.execPath, [centralContract], {
  cwd: root,
  env: { ...process.env, PRODUCTION_OTA_CONTRACT_ROOT: tmp },
  encoding: "utf8",
});

const runContracts = () => {
  const central = runCentral();
  if (central.status !== 0) return central;
  try {
    supplementalContract();
    return { status: 0, stdout: central.stdout, stderr: central.stderr };
  } catch (error) {
    return { status: 1, stdout: central.stdout, stderr: `${central.stderr}${error.stack}\n` };
  }
};

const runColdReceipt = () => spawnSync("python3", [
  "-I", "-B", "-c", coldProbe, path.join(tmp, "scripts/production-ota-gate.py"),
], { encoding: "utf8", timeout: 10000 });
const runHilHistory = () => spawnSync("python3", [
  "-I", "-B", "-c", historyProbe, path.join(tmp, "scripts/production-ota-gate.py"),
], { encoding: "utf8", timeout: 10000 });
const runStableDelivery = () => spawnSync("python3", [
  "-I", "-B", "-c", stableProbe, path.join(tmp, "scripts/production-ota-gate.py"),
], { encoding: "utf8", timeout: 10000 });
const runProductionProbation = () => spawnSync("python3", [
  "-I", "-B", "-c", productionProbe, path.join(tmp, "scripts/production-ota-gate.py"),
], { encoding: "utf8", timeout: 10000 });

try {
  restore();
  const baseline = runContracts();
  if (baseline.status !== 0) {
    process.stderr.write(baseline.stdout + baseline.stderr);
    throw new Error("production OTA contracts are already red on the unmodified tree");
  }
  const coldBaseline = runColdReceipt();
  assert.equal(coldBaseline.status, 0, `cold receipt baseline failed: ${coldBaseline.stderr}`);
  const historyBaseline = runHilHistory();
  assert.equal(historyBaseline.status, 0, `HIL-history baseline failed: ${historyBaseline.stderr}`);
  const stableBaseline = runStableDelivery();
  assert.equal(stableBaseline.status, 0, `stable-delivery baseline failed: ${stableBaseline.stderr}`);
  const productionBaseline = runProductionProbation();
  assert.equal(productionBaseline.status, 0, `production-probation baseline failed: ${productionBaseline.stderr}`);

  const cases = [
    ["production acceptance omits explicit valid/disarmed probation", () =>
      replaceOnce("scripts/production-ota-gate.py",
        /production_probation, final_status = confirm_production_probation\([\s\S]*?\n    \)/,
        'production_probation, final_status = ({}, returned)'), "production-probation"],
    ["production probation omits MQTT and X10A liveness", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'saved_channel=saved_channel, require_x10a=True,',
        'saved_channel=saved_channel, require_x10a=False,'), "production-probation"],
    ["production probation is not journaled before final acceptance", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'journal_checkpoint("production_probation_confirmed", production={',
        'journal_checkpoint("probation_milestone_bypassed", production={'), "production-probation"],
    ["remote release tag lookup loses its finite subprocess deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        '], capture=True, timeout=RELEASE_TAG_TIMEOUT_S)',
        '], capture=True)'), "stable-delivery"],
    ["stable target accepts the historical excursion tag exception", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if not allow_legacy and source_sha != tagged_source:',
        'if False:'), "stable-delivery"],
    ["official host image can differ from the device's fixed binary path", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if path != "daikin-altherma-esp32.bin":', 'if False:'), "stable-delivery"],
    ["stable bench write ignores saved-channel drift after its accepted check", () =>
      replaceOnce("scripts/production-ota-gate.py",
        '        require_saved_channel(before_write, saved_channel)',
        '        pass  # seeded channel drift bypass'), "stable-delivery"],
    ["stable delivery accepts replaced raw feed bytes with the same identity", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if hashlib.sha256(manifest_bytes).hexdigest() != expected_manifest_sha256:',
        'if False:'), "stable-delivery"],
    ["stable restore skips completed writer heap and stack validation", () =>
      replaceOnce("scripts/production-ota-gate.py",
        '    if not legacy_restore:\n        require_ota_transfer_evidence(',
        '    if False:\n        require_ota_transfer_evidence('), "stable-delivery"],
    ["HIL history accepts an aliased cross-snapshot clock step", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'require_hil_history_clock_continuity(clock_reference, wall, started)',
        'pass  # seeded cross-snapshot clock continuity omission'), "hil-history"],
    ["HIL history retries away a witnessed clock discontinuity", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'fail("release-HIL history clock changed during snapshot")',
        'raise HistoryEvidenceUnavailable("release-HIL history clock changed during snapshot")'), "hil-history"],
    ["HIL history accepts an unchanged cold-cycle boot identity", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if identity[0] != boot or (cold and identity[0] == expected["boot"]):',
        'if identity[0] != boot:'), "hil-history"],
    ["HIL history accepts ambiguous wall buckets", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "if min(phase, HIL_HISTORY_DT_S - phase) <= HIL_HISTORY_ANCHOR_MARGIN_S:",
        "if False:"), "hil-history"],
    ["HIL history loses the exact value and gap comparison", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if bucket not in actual["cells"] or actual["cells"][bucket] != value:',
        'if bucket not in actual["cells"]:'), "hil-history"],
    ["HIL history omits its positive cold restore comparison", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'compare_hil_history(expected["series"][row], series)',
        'pass  # seeded positive-restore omission'), "hil-history"],
    ["HIL history accepts a response from another epoch", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'payload.get("epoch") != identity[1]', 'False'), "hil-history"],
    ["HIL history accepts a changed measurement unit", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if actual["unit"] != expected["unit"]:', 'if False:'), "hil-history"],
    ["HIL history loses its response-size bound", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'max_body_bytes=HIL_HISTORY_MAX_BYTES,', 'max_body_bytes=STATUS_MAX_BYTES,'), "hil-history"],
    ["HIL history waits without an absolute restore deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'deadline = time.monotonic() + HIL_HISTORY_WAIT_S', 'deadline = float("inf")'), "hil-history"],
    ["HIL history preflight starts after a mutating feed lease", () => {
      const preflight = '    history_preflight = wait_hil_history(\n' +
        '        initial_endpoint, host=host, mac=mac, version=old_version, elf=old_elf,\n' +
        '        boot=before.get("boot_id"),\n    )\n';
      replaceOnce("scripts/production-ota-gate.py", preflight, "");
      replaceOnce("scripts/production-ota-gate.py", '    ) as require_feed_active:\n',
        '    ) as require_feed_active:\n' + preflight.split("\n").filter(Boolean).map(line => "    " + line).join("\n") + "\n");
    }, "hil-history"],
    ["blocked journal loses the HTTP route and callsite", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'error_context=private_failure_context(error, ACTIVE_JOURNAL)',
        'error_context=None'), "cold-receipt"],
    ["private failure context stores the full query", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'context["route"] = route if route in (',
        'context["route"] = url if route in ('), "cold-receipt"],
    ["private failure context loses its script callsites", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'context["frames"] = context["frames"][-6:]',
        'context["frames"] = []'), "cold-receipt"],
    ["bench install delays pressure until its image is warm", () =>
      replaceOnce("scripts/production-ota-gate.py",
        '    journal_checkpoint("bench_transfer_verified", test_board=evidence)\n    stress = stress_board(',
        '    journal_checkpoint("bench_transfer_verified", test_board=evidence)\n    wait_for_bench_health_window(host, mac, target_version, target_elf, phase="target")\n    stress = stress_board('), "cold-receipt"],
    ["bench restore delays pressure until its image is warm", () =>
      replaceOnce("scripts/production-ota-gate.py", '    cold_stress = stress_board(',
        '    wait_for_bench_health_window(host, mac, target_version, target_elf, phase="target")\n    cold_stress = stress_board('), "cold-receipt"],
    ["bench restore omits its pending-image witness", () =>
      replaceOnce("scripts/production-ota-gate.py", 'expected_channel=saved_channel, require_pending_image=True,',
        'expected_channel=saved_channel, require_pending_image=False,'), "cold-receipt"],
    ["bench pressure accepts an already confirmed image", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if probation_before.get("image_state") != "pending_verify" or \\\n           probation_before.get("rollback_pending") is not True:',
        'if False:'), "cold-receipt"],
    ["bench pressure permits a late boot", () =>
      replaceOnce("scripts/production-ota-gate.py", "MAX_TEST_START_UPTIME_S = 120", "MAX_TEST_START_UPTIME_S = 180"), "cold-receipt"],
    ["readiness admits pressure before heap recovery", () =>
      replaceOnce("scripts/production-ota-gate.py", "and heap_ready:", ":"), "cold-receipt"],
    ["readiness ignores free heap", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'int(ready_system.get("free_heap", 0)) >= MIN_FINAL_FREE_HEAP', 'True'), "cold-receipt"],
    ["readiness ignores contiguous heap", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'int(ready_system.get("max_alloc", 0)) >= MIN_FINAL_LARGEST_BLOCK', 'True'), "cold-receipt"],
    ["readiness renews its deadline on every sample", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'remaining = ready_deadline - time.monotonic()\n        if remaining <= 0:',
        'remaining = OTA_CHECK_TIMEOUT_S\n        if remaining <= 0:'), "cold-receipt"],
    ["readiness accepts responses after the deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'remaining = ready_deadline - time.monotonic()\n        if remaining <= 0:',
        'remaining = ready_deadline - time.monotonic()\n        if remaining <= 0 and not heap_ready:'), "cold-receipt"],
    ["readiness status request exceeds the remaining budget", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'started = request_status_deadline(pinned_endpoint, timeout=min(1, remaining))',
        'started = request_status_deadline(pinned_endpoint, timeout=1)'), "cold-receipt"],
    ["readiness requests status after sleep expired", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'remaining = ready_deadline - time.monotonic()\n        if remaining <= 0:\n            continue',
        'remaining = ready_deadline - time.monotonic()\n        if False:\n            continue'), "cold-receipt"],
    ["main repeats warm bench pressure after restore", () =>
      replaceOnce("scripts/production-ota-gate.py", '    test_evidence = full_download_evidence["cold_stress"]',
        '    test_evidence = stress_board(host=bench["host"])'), "cold-receipt"],
    ["an uncertain production POST is reported as unexecuted", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'journal_checkpoint("production_write_attempted", production={\n        "executed": None,',
        'journal_checkpoint("production_write_attempted", production={\n        "executed": False,'), "cold-receipt"],
    ["the production attempt is not durably identified before POST", () =>
      replaceOnce("scripts/production-ota-gate.py", 'journal_checkpoint("production_write_attempted", production={',
        'journal_checkpoint("ignored_attempt", production={'), "cold-receipt"],
    ["an acknowledged production write is reported as unexecuted", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'journal_checkpoint("production_write_acknowledged", production={\n        "executed": True,',
        'journal_checkpoint("production_write_acknowledged", production={\n        "executed": False,'), "cold-receipt"],
    ["blocked output drops the returned target milestone", () =>
      replaceOnce("scripts/production-ota-gate.py", 'production={"target_returned": True}',
        'production={"target_returned": False}'), "cold-receipt"],
    ["blocked output drops verified transfer completion", () =>
      replaceOnce("scripts/production-ota-gate.py", 'production={"transfer_verified": True}',
        'production={"transfer_verified": False}'), "cold-receipt"],
    ["blocked output drops completed stress", () =>
      replaceOnce("scripts/production-ota-gate.py", '"stress_passed": True, "stress": production_evidence',
        '"stress_passed": False, "stress": production_evidence'), "cold-receipt"],
    ["blocked output leaks the private receipt", () =>
      replaceOnce("scripts/production-ota-gate.py", '"receipt": public_receipt(ACTIVE_JOURNAL)',
        '"receipt": ACTIVE_JOURNAL.receipt'), "cold-receipt"],
    ["error handler queries a possibly updated board", () =>
      replaceOnce("scripts/production-ota-gate.py", '    except (GateError, OSError, CompactTransportError) as error:\n',
        '    except (GateError, OSError, CompactTransportError) as error:\n        request_json("production.invalid", "/status")\n'), "cold-receipt"],
    ["error handler retries a possible production write", () =>
      replaceOnce("scripts/production-ota-gate.py", '    except (GateError, OSError, CompactTransportError) as error:\n',
        '    except (GateError, OSError, CompactTransportError) as error:\n        post_update_once("production.invalid", 7, "2.0.0-dev.2", "a" * 64)\n'), "cold-receipt"],
    ["compact POST disconnect escapes its blocked receipt", () =>
      replaceOnce("scripts/production-ota-gate.py", 'except (GateError, OSError, CompactTransportError) as error:',
        'except (GateError, OSError) as error:'), "cold-receipt"],
    ["bench confirmation reuses status from before the valid image observation", () =>
      replaceOnce("scripts/production-ota-gate.py", 'confirmed = request_status_deadline(endpoint, timeout=min(remaining, HTTP_TIMEOUT_S))',
        'confirmed = status'), "cold-receipt"],
    ["public receipt trusts untyped allowed fields", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'elif key in number_fields and isinstance(value, int) and not isinstance(value, bool):',
        'elif key in number_fields:'), "cold-receipt"],
    ["private journal file is world-readable", () =>
      replaceOnce("scripts/production-ota-gate.py", 'os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600',
        'os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644'), "cold-receipt"],
    ["private journal directory is accessible to others", () =>
      replaceOnce("scripts/production-ota-gate.py", 'self.directory.chmod(0o700)',
        'self.directory.chmod(0o755)'), "cold-receipt"],
    ["journal omits durable file fsync", () =>
      replaceOnce("scripts/production-ota-gate.py", 'os.fsync(stream.fileno())', 'pass  # seeded missing file sync'), "cold-receipt"],
    ["journal omits durable directory fsync", () =>
      replaceOnce("scripts/production-ota-gate.py", 'os.fsync(directory_descriptor)', 'pass  # seeded missing directory sync'), "cold-receipt"],
    ["bench confirmation accepts a hidden reboot", () =>
      replaceOnce("scripts/production-ota-gate.py", 'if uptime < last_uptime:\n            fail(f"{host} rebooted after its pressure window")',
        'if False:\n            fail(f"{host} rebooted after its pressure window")'), "cold-receipt"],
    ["bench confirmation ignores changed failure counters", () =>
      replaceOnce("scripts/production-ota-gate.py", 'if any(current[key] != baseline[key]\n               for key in ("heap_restarts", "mqtt_skipped", "poll_skipped", "crc_err")):',
        'if False:'), "cold-receipt"],
    ["bench confirmation accepts excessive X10A timeouts", () =>
      replaceOnce("scripts/production-ota-gate.py", 'current["timeout_err"] - baseline["timeout_err"] > MAX_X10A_TIMEOUT_DELTA',
        'False'), "cold-receipt"],
    ["bench confirmation accepts a regressed X10A counter", () =>
      replaceOnce("scripts/production-ota-gate.py", 'current["timeout_err"] < last_timeout',
        'False'), "cold-receipt"],
    ["bench confirmation accepts an unarmed image", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if image.get("image_state") == "valid" and image.get("rollback_pending") is False:',
        'if True:'), "cold-receipt"],
    ["the bench role is redirected to production", () =>
      replaceOnce("scripts/production-ota-gate.py", 'BENCH_ROLE = "bench"', 'BENCH_ROLE = "production"')],
    ["the pressure window is shortened", () =>
      replaceOnce("scripts/production-ota-gate.py", "STRESS_SECONDS = 180", "STRESS_SECONDS = 60")],
    ["the manifest observer is shorter than firmware's bounded check", () =>
      replaceOnce("scripts/production-ota-gate.py", "OTA_CHECK_TIMEOUT_S = 120", "OTA_CHECK_TIMEOUT_S = 30")],
    ["the sole-write observer is shorter than firmware's install", () =>
      replaceOnce("scripts/production-ota-gate.py", "OTA_TIMEOUT_S = 480", "OTA_TIMEOUT_S = 180")],
    ["chunked framing accepts an unsupported transfer coding", () =>
      replaceOnce("scripts/production-ota-gate.py", 'transfer_encodings[0] != b"chunked"', "False")],
    ["chunk sizes are no longer strict hexadecimal", () =>
      replaceOnce("scripts/production-ota-gate.py", 're.fullmatch(rb"[0-9A-Fa-f]+", size_text)', "True")],
    ["chunk bodies can exceed their fixed bound", () =>
      replaceOnce("scripts/production-ota-gate.py", "chunk_size > max_body_bytes - len(body)", "False")],
    ["chunk trailers and trailing bytes are accepted", () =>
      replaceOnce("scripts/production-ota-gate.py", "chunked HTTP response has trailers or bytes after its terminator", "ignored trailing chunk bytes")],
    ["malformed HTTP 503 responses bypass full framing classification", () =>
      replaceOnce("scripts/production-ota-gate.py", "if status < 200 or status >= 300:", "if False:")],
    ["status pressure re-resolves the board hostname", () =>
      replaceNth("scripts/production-ota-gate.py", "request_status_deadline(status_endpoint, timeout=HTTP_TIMEOUT_S)", 'request_json(host, "/status")', 2)],
    ["full status stress reuses the compact OTA deadline", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        /(def status_loop\(\)[\s\S]{0,360}?request_status_deadline\(\s*pinned_endpoint, timeout=)HTTP_TIMEOUT_S,/,
        "$1OTA_STATUS_REQUEST_TIMEOUT_S,",
      )],
    ["values pressure re-resolves the board hostname", () =>
      replaceOnce("scripts/production-ota-gate.py", "request_values_deadline(status_endpoint, timeout=HTTP_TIMEOUT_S)", 'request_json(host, "/values")')],
    ["offer polling ignores the exact application SHA", () =>
      replaceOnce("scripts/production-ota-gate.py", 'status.get("available_sha256") != expected_app_sha256', "False")],
    ["offer polling ignores the exact channel", () =>
      replaceOnce("scripts/production-ota-gate.py", 'status.get("available_channel") != expected_channel', "False")],
    ["offer polling ignores the accepted generation", () =>
      replaceOnce("scripts/production-ota-gate.py", "generation != expected_generation", "False")],
    ["the sole update write omits its exact SHA", () =>
      replaceOnce("scripts/production-ota-gate.py", '"sha256": expected_app_sha256', '"ignored": expected_app_sha256')],
    ["the update no longer requires the successor generation", () =>
      replaceOnce("scripts/production-ota-gate.py", "check_generation + 1", "check_generation")],
    ["post-reboot bench pressure no longer waits for MQTT", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "if mqtt_connected is True and (not require_weather or fetching is False) and heap_ready:",
        "if require_weather and mqtt_connected is True and fetching is False and heap_ready:",
      )],
    ["post-reboot readiness absorbs allocation failures", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "if any(ready_counters[key] != initial_counters[key] for key in readiness_keys):",
        "if False:",
      )],
    ["post-reboot readiness accepts an uptime regression", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "if ready_uptime < last_ready_uptime:",
        "if False:",
      )],
    ["post-reboot readiness bypasses its final heap guard", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'fail(f"{host} readiness window ended without safe heap")',
        "pass  # seeded readiness heap bypass",
      )],
    ["production promotion trusts one straddled MQTT/Weather snapshot", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "PROMOTION_READY_STABLE_SAMPLES = 2",
        "PROMOTION_READY_STABLE_SAMPLES = 1",
      )],
    ["production promotion bypasses bounded network readiness", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "production_before = wait_for_production_promotion_readiness(",
        "production_before = bypass_production_promotion_readiness(",
      )],
    ["production promotion accepts disconnected MQTT", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'if status.get("mqtt", {}).get("connected") is not True:',
        "if False:",
      )],
    ["new firmware still requires the retired Weather task", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "require_weather = require_weather and schema == 1", "require_weather = require_weather")],
    ["production promotion ignores active Weather TLS", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'if legacy_weather and weather["fetching"] is not False:',
        "if False:",
      )],
    ["production promotion resets its absolute readiness deadline", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        /remaining = deadline - time\.monotonic\(\)\n        if remaining <= 0:\n            fail\(\n                "production did not reach stable MQTT\/Weather readiness/,
        "deadline = time.monotonic() + MQTT_RECOVERY_TIMEOUT_S\n        remaining = deadline - time.monotonic()\n        if remaining <= 0:\n            fail(\n                \"production did not reach stable MQTT/Weather readiness",
      )],
    ["production promotion reuses a consumed readiness response", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "            status = None\n        remaining = deadline - time.monotonic()",
        "            status = status  # seeded stale-response reuse\n        remaining = deadline - time.monotonic()",
      )],
    ["production promotion reuses evidence after the deadline expires", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "time.sleep(min(PROMOTION_READY_SAMPLE_INTERVAL_S, remaining))\n        remaining = deadline - time.monotonic()\n        if remaining <= 0:\n            fail(",
        "time.sleep(min(PROMOTION_READY_SAMPLE_INTERVAL_S, remaining))\n        remaining = deadline - time.monotonic()\n        if remaining <= 0:\n            continue\n        if False:\n            fail(",
      )],
    ["production promotion accepts an uptime regression", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "if uptime < last_uptime:",
        "if False:",
      )],
    ["production promotion absorbs allocation failures", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "if counters[key] != baseline_counters[key]:",
        "if False:",
      )],
    ["production promotion trusts fabricated X10A state", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'if not hp.get("connected") or int(hp.get("values", 0)) <= 0:',
        "if False:",
      )],
    ["production promotion ignores the X10A timeout delta", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'if counters["timeout_err"] - baseline_counters["timeout_err"] > MAX_X10A_TIMEOUT_DELTA:',
        "if False:",
      )],
    ["the deterministic weather refresh no longer waits for idle", () =>
      replaceOnce("scripts/production-ota-gate.py", "weather did not become idle before its HIL refresh", "weather idle wait bypassed")],
    ["the deterministic weather refresh call is removed", () =>
      replaceNth("scripts/production-ota-gate.py", "request_weather_refresh(", "ignore_weather_refresh(", 2)],
    ["the weather refresh becomes persistent", () =>
      replaceOnce("scripts/production-ota-gate.py", '"refresh": True', '"refresh": False')],
    ["Weather HIL accepts a foreign success edge", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'refresh_fields["refresh_completed_token"] == weather_refresh_token',
        'weather_candidate.get("successes", 0) > weather_successes_before')],
    ["Weather HIL defers failures other than exact heap headroom refusal", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'weather_candidate.get("reason") == "heap_headroom"',
        'weather_candidate.get("reason") != ""')],
    ["Weather HIL re-arms headroom while pressure workers are still active", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "if require_weather and weather_headroom_deferred:",
        "if require_weather and weather_headroom_deferred and any(worker.is_alive() for worker in workers):")],
    ["Weather HIL reuses the failed refresh token", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "weather_refresh_token = next_token",
        "weather_refresh_token = weather_refresh_token")],
    ["Weather HIL post-stress recovery resets its absolute deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "remaining = post_stress_weather_deadline - time.monotonic()",
        "post_stress_weather_deadline = time.monotonic() + POST_STRESS_WEATHER_TIMEOUT_S\n            remaining = post_stress_weather_deadline - time.monotonic()")],
    ["Weather HIL passive headroom wait resets its absolute deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "remaining = post_stress_headroom_deadline - time.monotonic()",
        "post_stress_headroom_deadline = time.monotonic() + POST_STRESS_HEADROOM_TIMEOUT_S\n            remaining = post_stress_headroom_deadline - time.monotonic()")],
    ["Weather HIL accepts one transient post-stress headroom sample", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "POST_STRESS_HEADROOM_STABLE_SAMPLES = 2",
        "POST_STRESS_HEADROOM_STABLE_SAMPLES = 1")],
    ["Weather HIL bypasses passive aggregate headroom", () =>
      replaceOnce("scripts/production-ota-gate.py",
        ">= POST_STRESS_MIN_FREE_HEAP",
        ">= 0")],
    ["Weather HIL bypasses passive contiguous headroom", () =>
      replaceOnce("scripts/production-ota-gate.py",
        ">= POST_STRESS_MIN_LARGEST_BLOCK",
        ">= 0")],
    ["Weather HIL accepts a second post-stress headroom refusal", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'refresh_fields["refresh_success_token"] == weather_refresh_token',
        "True")],
    ["Weather HIL skips post-stress MQTT recovery", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if recovered.get("mqtt", {}).get("connected"):',
        "if True:")],
    ["Weather HIL skips final post-stress allocation counters", () =>
      replaceNth("scripts/production-ota-gate.py",
        "if final[key] != baseline[key]:",
        "if False:", 2)],
    ["Weather HIL trusts fabricated final X10A state", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'final_hp = finished.get("hp", {})',
        'final_hp = {"connected": True, "values": 1}')],
    ["Weather HIL status poll exceeds its remaining absolute deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "timeout=min(remaining, 1)",
        "timeout=1")],
    ["mandatory Weather stress no longer requires Weather stack evidence", () =>
      replaceOnce("scripts/production-ota-gate.py", 'required_tasks.add("weather")', 'required_tasks.add("poll")')],
    ["pressure workers stop catching parser GateError", () =>
      replaceOnce("scripts/production-ota-gate.py", /(def probe\([\s\S]{0,1400}?)except BaseException as error:/, "$1except Exception as error:")],
    ["pressure workers discard unexpected parser failures", () =>
      replaceOnce("scripts/production-ota-gate.py", 'unexpected.append(f"{kind}: {error}")', "pass  # unexpected parser failure discarded")],
    ["pressure workers may outlive the gate", () =>
      replaceOnce("scripts/production-ota-gate.py", "if worker.is_alive():", "if False:")],
    ["the diagnostic worker sleeps beyond the shared deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "time.sleep(min(interval, max(0.0, deadline - time.monotonic())))",
        "time.sleep(interval)")],
    ["the root release-HIL policy falls back to schema 2", () =>
      replaceOnce("scripts/production-ota-gate.py", "release-HIL root policy must be schema_version 3", "release-HIL root policy must be schema_version 2")],
    ["the release-HIL inventory falls back to schema 2", () =>
      replaceOnce("scripts/production-ota-gate.py", "release-HIL inventory must be a schema_version 3 object", "release-HIL inventory must be a schema_version 2 object")],
    ["the root policy no longer pins the bootstrap application SHA", () =>
      replaceOnce("scripts/production-ota-gate.py", '"bootstrap_app_sha256",', "")],
    ["the bootstrap version identity is dropped", () =>
      replaceOnce("scripts/production-ota-gate.py", 'old_version != lab["bootstrap_version"]', "False")],
    ["the bootstrap ELF identity is dropped", () =>
      replaceOnce("scripts/production-ota-gate.py", 'old_elf != lab["bootstrap_elf"]', "False")],
    ["schema-2 release-HIL bootstrap preflight still requires retired Weather fields", () =>
      replaceOnce("scripts/production-ota-gate.py", 'before, bootstrap_paths, lab["persistence_canaries"]',
        'before, lab["persistence_paths"], lab["persistence_canaries"]'), "hil-history"],
    ["schema-2 release-HIL bootstrap rollback still requires retired Weather fields", () =>
      replaceOnce("scripts/production-ota-gate.py", 'rolled_back, bootstrap_paths, lab["persistence_canaries"]',
        'rolled_back, lab["persistence_paths"], lab["persistence_canaries"]'), "hil-history"],
    ["release-HIL accepts a changed bootstrap schema after pending-image rollback", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'require_status_schema(rolled_back, bootstrap_schema, "release-HIL bootstrap rollback")',
        "pass"), "hil-history"],
    ["release-HIL approves a second pending image with a changed schema", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'require_status_schema(second_status, candidate_schema, "release-HIL pending candidate")',
        "pass"), "hil-history"],
    ["release-HIL checks the writer-bootstrap schema only after the regular watchdog cycle", () => {
      const check = 'require_status_schema(bootstrap_status, bootstrap_schema, "release-HIL candidate-writer bootstrap")';
      replaceOnce("scripts/production-ota-gate.py", check, "pass");
      replaceOnce("scripts/production-ota-gate.py", "writer_rollback = wait_for_identity(host, mac, version, elf)",
        "writer_rollback = wait_for_identity(host, mac, version, elf)\n        " + check);
    }, "hil-history"],
    ["the pinned bootstrap artifact is not verified before hardware mutation", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "bootstrap_artifact = verify_release_hil_bootstrap_artifact(lab)",
        "bootstrap_artifact = {}",
      )],
    ["the pinned bootstrap application SHA is not checked", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'hashlib.sha256(app).hexdigest() != lab["bootstrap_app_sha256"]', "False",
      )],
    ["canonical controller URLs accept percent encoding", () =>
      replaceOnce("scripts/production-ota-gate.py", '"%" in parsed.path', "False")],
    ["canonical controller URLs accept dot segments", () =>
      replaceOnce("scripts/production-ota-gate.py", 'any(segment in (".", "..") for segment in parsed.path.split("/"))', "False")],
    ["derived controller URLs may escape their authorized prefix", () =>
      replaceOnce("scripts/production-ota-gate.py", "not parsed.path.startswith(base.path)", "False")],
    ["the watchdog status GET is removed from the controller allowlist", () =>
      replaceOnce("scripts/production-ota-gate.py", '("GET", "POST", "DELETE")', '("POST", "DELETE")')],
    ["controller GET requests may carry an entity payload", () =>
      replaceOnce(
        "scripts/production-ota-gate.py", 'if method == "GET" and payload is not None:',
        "if False:",
      )],
    ["controller GET requests emit JSON entity headers", () =>
      replaceOnce("scripts/production-ota-gate.py", 'if method != "GET":', "if True:")],
    ["mutating controller requests may omit their object payload", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'if method != "GET" and not isinstance(payload, dict):', "if False:",
      )],
    ["the gate omits the HIL manifest request header", () =>
      replaceOnce("scripts/production-ota-gate.py", "HIL_MANIFEST_HEADER: manifest_url", '"X-Ignored-Manifest": manifest_url')],
    ["the gate omits the HIL firmware-base request header", () =>
      replaceOnce("scripts/production-ota-gate.py", "HIL_FIRMWARE_BASE_HEADER: firmware_base_url", '"X-Ignored-Firmware": firmware_base_url')],
    ["extra headers are no longer restricted to HIL OTA checks", () =>
      replaceOnce("scripts/production-ota-gate.py", "set(extra_headers) != HIL_FEED_HEADERS", "False")],
    ["the HIL header pair is not sent on the accepted check", () =>
      replaceNth("scripts/production-ota-gate.py", "extra_headers=hil_headers", "extra_headers=None", 2)],
    ["the HIL header pair is not sent during combined stress", () =>
      replaceNth("scripts/production-ota-gate.py", "extra_headers=hil_headers", "extra_headers=None", 1)],
    ["the accepted generation no longer binds effective HIL URLs", () =>
      replaceOnce("scripts/production-ota-gate.py", 'status.get("effective_manifest_url") != expected_manifest_url', "False")],
    ["the release-HIL install omits its transient manifest URL", () =>
      replaceOnce("scripts/production-ota-gate.py", "hil_manifest_url=manifest_url", "hil_manifest_url=None")],
    ["the feed-controller acknowledgement ignores the leased manifest URL", () =>
      replaceOnce("scripts/production-ota-gate.py", 'result.get("manifest_url") != manifest_url', "False")],
    ["the HIL manifest override header is removed", () =>
      replaceOnce("main/http_ota.cpp", "X-Daikin-HIL-Manifest-URL", "X-Ignored-HIL-Manifest-URL")],
    ["the HIL firmware-base override header is removed", () =>
      replaceOnce("main/http_ota.cpp", "X-Daikin-HIL-Firmware-Base-URL", "X-Ignored-HIL-Firmware-Base-URL")],
    ["partial HIL header pairs are accepted", () =>
      replaceOnce("main/http_ota.cpp", "feed_result == OtaHilFeedHeaderResult::PartialPair", "false")],
    ["the HIL override is not passed to the OTA check", () =>
      replaceOnce("main/http_ota.cpp", "ota_check_async(ms, override_feed)", "ota_check_async(ms, nullptr)")],
    ["effective manifest URL evidence is omitted", () =>
      replaceOnce("main/http_ota.cpp", 'j += ",\\"effective_manifest_url\\":"', 'j += ",\\"ignored_manifest_url\\":"')],
    ["effective firmware-base URL evidence is omitted", () =>
      replaceOnce("main/http_ota.cpp", 'j += ",\\"effective_firmware_base_url\\":"', 'j += ",\\"ignored_firmware_base_url\\":"')],
    ["pending-image status evidence is omitted", () =>
      replaceOnce("main/http_ota.cpp", 'j += ",\\"image_state\\":"', 'j += ",\\"ignored_image_state\\":"')],
    ["the offer lease ignores generation replacement", () =>
      replaceOnce("main/logic/ota_hil_feed.hpp", "binding.generation != generation", "false")],
    ["the offer lease ignores the exact channel", () =>
      replaceOnce("main/logic/ota_hil_feed.hpp", "bound_channel != channel", "false")],
    ["the offer lease ignores the exact version", () =>
      replaceOnce("main/logic/ota_hil_feed.hpp", "bound_version != version", "false")],
    ["the offer lease ignores the exact application SHA", () =>
      replaceOnce("main/logic/ota_hil_feed.hpp", "std::memcmp(binding.app_sha256.data(), app_sha256, binding.app_sha256.size()) != 0", "false")],
    ["the offer lease drops its effective feed", () =>
      replaceOnce("main/logic/ota_hil_feed.hpp", "out = binding.feed;", "ota_feed_urls_clear(out);")],
    ["the first pending-image watchdog is bypassed", () =>
      replaceNth("scripts/production-ota-gate.py", "with pending_image_power_watchdog(", "with bypassed_pending_image_watchdog(", 1)],
    ["the committed candidate's pending-image watchdog is bypassed", () =>
      replaceNth("scripts/production-ota-gate.py", "with pending_image_power_watchdog(", "with bypassed_pending_image_watchdog(", 2)],
    ["the candidate-writer rollback watchdog is bypassed", () =>
      replaceNth("scripts/production-ota-gate.py", "with pending_image_power_watchdog(", "with bypassed_pending_image_watchdog(", 3)],
    ["the rollback watchdog is not triggered after the first install", () =>
      replaceOnce("scripts/production-ota-gate.py", "trigger_watchdog_cycle()", "rollback_cycle_bypassed()")],
    ["the committed candidate is not explicitly approved before autonomous commit", () =>
      replaceOnce("scripts/production-ota-gate.py", "approve_commit_candidate()", "candidate_approval_bypassed()")],
    ["the committed candidate is not cold-cycled after health", () =>
      replaceOnce("scripts/production-ota-gate.py", "release_hil_power_cycle(lab, power_token)", "cold_cycle_bypassed()")],
    ["the hard watchdog deadline extends beyond firmware commit", () =>
      replaceOnce("scripts/production-ota-gate.py", "PENDING_IMAGE_WATCHDOG_TTL_S = 80", "PENDING_IMAGE_WATCHDOG_TTL_S = 100")],
    ["the first candidate is not proved rollback-pending", () =>
      replaceOnce("scripts/production-ota-gate.py", "wait_for_ota_image_state(endpoint, rollback_pending=True)", "{}")],
    ["the rollback boundary reuses the pre-witness candidate status", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "post_witness_status = request_status_deadline(endpoint, timeout=HTTP_TIMEOUT_S)",
        "post_witness_status = status",
      )],
    ["the release-HIL install returns the pre-witness candidate status", () =>
      replaceOnce(
        "scripts/production-ota-gate.py", "return post_witness_status, transfer",
        "return status, transfer",
      )],
    ["the committed candidate is not proved valid before cold cycle", () =>
      replaceOnce("scripts/production-ota-gate.py", "wait_for_ota_image_state(committed_endpoint, rollback_pending=False)", "committed_image_state_bypassed()")],
    ["the candidate writer is not allowed to select the older pinned bootstrap", () =>
      replaceOnce("scripts/production-ota-gate.py", "allow_downgrade=True", "allow_downgrade=False")],
    ["the candidate-writer source identity is not the committed candidate", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "current_version=version, current_elf=elf",
        'current_version=lab["bootstrap_version"], current_elf=elf',
      )],
    ["the candidate writer targets the wrong bootstrap version", () =>
      replaceOnce(
        "scripts/production-ota-gate.py", 'version=lab["bootstrap_version"]',
        "version=version",
      )],
    ["the candidate writer targets the wrong bootstrap application", () =>
      replaceOnce(
        "scripts/production-ota-gate.py", 'app_sha256=lab["bootstrap_app_sha256"]',
        "app_sha256=app_sha256",
      )],
    ["the candidate writer checks the candidate manifest instead of the bootstrap manifest", () =>
      replaceOnce(
        "scripts/production-ota-gate.py", 'manifest_url=lab["bootstrap_manifest_url"]',
        'manifest_url=lab["manifest_url"]',
      )],
    ["the candidate writer downloads from the candidate base instead of the bootstrap base", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        'firmware_base_url=lab["bootstrap_firmware_base_url"]',
        'firmware_base_url=lab["firmware_base_url"]',
      )],
    ["the candidate-writer rollback does not prove the candidate is valid", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "writer_image_state = wait_for_ota_image_state(",
        "writer_image_state = writer_image_state_bypassed(",
      )],
    ["the OTA task stack sample is dropped before reboot", () =>
      replaceOnce("scripts/production-ota-gate.py", '("ota_stack_min_free_bytes", "ota_stack_min_free_bytes"),', '("ignored_ota_stack", "ignored_ota_stack"),')],
    ["production stops collecting its completed writer receipt", () =>
      replaceOnce("scripts/production-ota-gate.py",
        '        production_transfer,\n    )', '    )')],
    ["production skips completed writer receipt verification", () =>
      replaceOnce("scripts/production-ota-gate.py",
        '    require_ota_transfer_evidence(\n        production["host"], production_transfer, phase="production target",\n        writer_version=args.expected_current_version,\n        writer_elf=str(production_before.get("app_elf_sha256", "")),\n    )',
        '    # seeded production receipt verification removal')],
    ["production drops the completed writer receipt from its report", () =>
      replaceOnce("scripts/production-ota-gate.py",
        '        "ota_download_heap": production_transfer,\n', '')],
    ["invalid numeric OTA evidence is mistaken for an absent legacy field", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "if isinstance(value, int) and not isinstance(value, bool):",
        "if isinstance(value, int) and not isinstance(value, bool) and value > 0:")],
    ["new-boot reset counters overwrite completed writer evidence", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if evidence.get("saw_done") is True and state != "done":',
        'if False and evidence.get("saw_done") is True and state != "done":')],
    ["the OTA task stack floor is bypassed", () =>
      replaceOnce("scripts/production-ota-gate.py", "ota_stack < 1024", "ota_stack < 0")],
    ["controller requests lose their whole-operation deadline", () =>
      replaceNth("scripts/production-ota-gate.py", "deadline = time.monotonic() + HTTP_TIMEOUT_S", "deadline = float('inf')", 2)],
    ["controller DNS no longer consumes the whole-operation deadline", () =>
      replaceOnce("scripts/production-ota-gate.py", "resolution_done.wait(remaining())", "resolution_done.wait(HTTP_TIMEOUT_S)")],
    ["controller connect no longer consumes the remaining deadline", () =>
      replaceOnce("scripts/production-ota-gate.py", "candidate.settimeout(remaining())", "candidate.settimeout(HTTP_TIMEOUT_S)")],
    ["controller TLS handshake is no longer explicitly deadline-bound", () =>
      replaceOnce("scripts/production-ota-gate.py", "do_handshake_on_connect=False", "do_handshake_on_connect=True")],
    ["post-cycle identity falls back to an unbounded status reader", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "status = request_status_deadline(\n                    endpoint, timeout=min(remaining, HTTP_TIMEOUT_S),\n                )",
        'status = request_json(host, "/status")',
      )],
    ["the release-HIL health dwell falls back to an unbounded status reader", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "status = request_status_deadline(\n            endpoint, timeout=min(remaining, HTTP_TIMEOUT_S),\n        )",
        'status = request_json(host, "/status")',
      )],
    ["the release-HIL bootstrap snapshot uses an unbounded status reader", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "before = request_status_deadline(initial_endpoint, timeout=HTTP_TIMEOUT_S)",
        'before = request_json(host, "/status")',
      )],
    ["the release-HIL final snapshot uses an unbounded status reader", () =>
      replaceOnce(
        "scripts/production-ota-gate.py",
        "final = request_status_deadline(final_endpoint, timeout=HTTP_TIMEOUT_S)",
        'final = request_json(host, "/status")',
      )],
    ["the signature verifier is bypassed", () =>
      replaceOnce("scripts/production-ota-gate.py", 'ROOT / "scripts/require-signed.sh"', 'ROOT / "scripts/signature-check-bypassed.sh"')],
    ["the legacy bench restore manifest ceiling is weakened", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "LEGACY_BENCH_RESTORE_MANIFEST_MAX_BYTES = 1024",
        "LEGACY_BENCH_RESTORE_MANIFEST_MAX_BYTES = 2048")],
    ["the missing OTA-stack exception accepts another legacy ELF", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'LEGACY_RELEASE_ELF_ID = "123d9f795"',
        'LEGACY_RELEASE_ELF_ID = "deadbeef0"')],
    ["the missing OTA-stack exception accepts every 1.0.2-labelled writer", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "writer_version, writer_elf,\n    ) == (\n        LEGACY_RELEASE_VERSION, LEGACY_RELEASE_ELF_ID,",
        "writer_version, LEGACY_RELEASE_ELF_ID,\n    ) == (\n        LEGACY_RELEASE_VERSION, LEGACY_RELEASE_ELF_ID,")],
    ["the legacy exception accepts a reported stack below the floor", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'legacy_writer_without_stack = phase == "bench target" and not stack_invalid and \\\n        not stack_present_at_done and stack_absent_at_done and ota_stack is None and (',
        'legacy_writer_without_stack = phase == "bench target" and (')],
    ["release HIL reuses the ordinary bench legacy stack exception", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'legacy_writer_without_stack = phase == "bench target" and not stack_invalid and \\\n        not stack_present_at_done and stack_absent_at_done and ota_stack is None and (',
        'legacy_writer_without_stack = phase in ("bench target", "release-HIL") and \\\n        not stack_invalid and not stack_present_at_done and stack_absent_at_done and \\\n        ota_stack is None and (')],
    ["the official dev manifest fetch is no longer host-memory bounded", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "manifest_bytes = request_limited_bytes(",
        "manifest_bytes = request_bytes(")],
    ["the first official dev snapshot rebind is bypassed", () =>
      replaceNth("scripts/production-ota-gate.py",
        "    rebind_feeds()\n",
        "    rebind_feeds_bypassed()\n", 1)],
    ["the final official dev snapshot rebind is bypassed", () =>
      replaceNth("scripts/production-ota-gate.py",
        "        rebind_feeds()\n",
        "        rebind_feeds_bypassed()\n", 1)],
    ["the ordinary release leg drops its transient manifest binding", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "preserve_saved_channel=True, **official_feed_override(release_manifest_url),",
        "preserve_saved_channel=True,")],
    ["the ordinary release write expects a persisted release channel", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "expected_channel=saved_channel, allow_downgrade=excursion_downgrade,\n        )\n        evidence[\"release_write_acknowledged\"] = True\n        journal_checkpoint(\"bench_release_write_acknowledged\")\n        release_status = wait_for_new_firmware(",
        "expected_channel=\"release\", allow_downgrade=excursion_downgrade,\n        )\n        evidence[\"release_write_acknowledged\"] = True\n        journal_checkpoint(\"bench_release_write_acknowledged\")\n        release_status = wait_for_new_firmware(")],
    ["the official release manifest fetch is no longer host-memory bounded", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "release_manifest_bytes = request_limited_bytes(",
        "release_manifest_bytes = request_bytes(")],
    ["the bounded remote reader grows to the entire response", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "payload = response.read(max_bytes + 1)",
        "payload = response.read()")],
    ["the bounded remote reader loses its whole-operation deadline", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "if not completed.wait(timeout):",
        "if False and not completed.wait(timeout):")],
    ["the legacy restore preflight is bypassed before bench access", () =>
      replaceNth("scripts/production-ota-gate.py",
        "require_legacy_bench_restore_manifest(manifest_bytes, manifest)",
        "legacy_bench_restore_preflight_bypassed(manifest_bytes, manifest)", 2)],
    ["the legacy restore preflight accepts escaped identities", () =>
      replaceOnce("scripts/production-ota-gate.py",
        'if b"\\\\" in manifest_bytes:',
        'if False and b"\\\\" in manifest_bytes:')],
    ["future releases are no longer bound to their version tag", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "if source_sha == tagged_source:",
        "if True:")],
    ["the historical restore release app identity is ignored", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "if (version, source_sha, app_sha256) == (",
        "if (version, source_sha, LEGACY_RELEASE_APP_SHA256) == (")],
    ["the official release source binding is bypassed before bench access", () =>
      replaceOnce("scripts/production-ota-gate.py",
        "verify_release_source_binding(release_version, release_source_sha, release_sha256)",
        "release_source_binding_bypassed(release_version, release_source_sha, release_sha256)")],
    ["the official release feed is replaced", () =>
      replaceOnce("scripts/production-ota-gate.py", 'OFFICIAL_RELEASE_MANIFEST_URL = "https://0bu.github.io/daikin-altherma-esp32/manifest.json"', 'OFFICIAL_RELEASE_MANIFEST_URL = "https://example.invalid/manifest.json"')],
    ["the production canary disables X10A", () =>
      replaceOnce("scripts/production-ota-gate.py", /(production_evidence = stress_board\([\s\S]{0,220}?)require_x10a=True,/, "$1require_x10a=False,")],
    ["the production canary skips configured Weather TLS", () =>
      replaceOnce("scripts/production-ota-gate.py", "require_weather=target_weather_configured,",
        "require_weather=False,"), "production-probation"],
    ["the production canary requires Weather TLS even when Weather is disabled", () =>
      replaceOnce("scripts/production-ota-gate.py", "require_weather=target_weather_configured,",
        "require_weather=True,"), "production-probation"],
    ["the production canary no longer pins the accepted target status schema", () =>
      replaceOnce("scripts/production-ota-gate.py", "expected_status_schema=target_schema,",
        "expected_status_schema=None,"), "production-probation"],
    ["the production canary no longer pins the Weather configuration in stress samples", () =>
      replaceOnce("scripts/production-ota-gate.py", "pin_weather_config=True,",
        "pin_weather_config=False,"), "production-probation"],
    ["production stress readiness no longer checks the pinned Weather configuration", () =>
      replaceNth("scripts/production-ota-gate.py", "validate_pressure_identity(started)",
        "validate_identity(started, host=host, mac=mac, version=version, elf=elf)", 2)],
    ["production stress samples no longer check the pinned Weather configuration", () =>
      replaceOnce("scripts/production-ota-gate.py", "validate_pressure_identity(status)",
        "validate_identity(status, host=host, mac=mac, version=version, elf=elf)")],
    ["production final pressure status no longer checks the pinned Weather configuration", () =>
      replaceOnce("scripts/production-ota-gate.py", "validate_pressure_identity(finished)",
        "validate_identity(finished, host=host, mac=mac, version=version, elf=elf)")],
    ["production MQTT recovery no longer checks the pinned Weather configuration", () =>
      replaceOnce("scripts/production-ota-gate.py", "production_weather_configured(recovered, expected_weather_configured)",
        "production_weather_configured(recovered)")],
    ["production readiness samples ignore transient Weather configuration drift", () =>
      replaceNth("scripts/production-ota-gate.py", "production_weather_configured(status, expected_weather_configured)",
        "production_weather_configured(status)", 1), "production-probation"],
    ["production probation samples ignore transient Weather configuration drift", () =>
      replaceOnce("scripts/production-ota-gate.py", "expected_weather_configured=weather_configured,",
        "expected_weather_configured=None,"), "production-probation"],
    ["production ignores a Weather configuration change during readiness", () =>
      replaceOnce("scripts/production-ota-gate.py", "production_weather_configured(production_before, weather_configured)",
        "production_weather_configured(production_before)"), "production-probation"],
    ["production ignores a Weather configuration change at the last pre-write status", () =>
      replaceOnce("scripts/production-ota-gate.py", "production_weather_configured(before_write, weather_configured)",
        "production_weather_configured(before_write)"), "production-probation"],
    ["production ignores a Weather configuration change across boot", () =>
      replaceOnce("scripts/production-ota-gate.py", "production_weather_configured(returned, target_weather_configured)",
        "production_weather_configured(returned)"), "production-probation"],
    ["production ignores a Weather configuration change at the final status", () =>
      replaceOnce("scripts/production-ota-gate.py", "production_weather_configured(final_status, target_weather_configured)",
        "production_weather_configured(final_status)")],
    ["production accepts a regressed status schema across boot", () =>
      replaceOnce("scripts/production-ota-gate.py", "if target_schema < writer_schema:",
        "if False:"), "production-probation"],
    ["production accepts status schema drift immediately before its sole write", () =>
      replaceOnce("scripts/production-ota-gate.py", 'require_status_schema(before_write, writer_schema, "production pre-write")',
        "# removed writer schema validation"), "production-probation"],
    ["production no longer uses the accepted target schema during probation", () =>
      replaceOnce("scripts/production-ota-gate.py", "expected_status_schema=status_schema,",
        "expected_status_schema=None,"), "production-probation"],
    ["raw OTA writes are no longer routed through the gate", () =>
      replaceOnce("tools/agent-hooks/agent_hook.py", "direct OTA writes are forbidden; run scripts/production-ota-gate.py", "direct OTA writes are allowed")],
    ["a failed health cap no longer forces rollback", () =>
      replaceOnce("main/ota_update.cpp", /(HealthVerdict::GiveUp[\s\S]{0,700}?)esp_restart\(\);/, "$1ota_rollback_restart_bypassed();")],
  ];

  let caught = 0;
  for (const [name, mutate, executedProbe] of cases) {
    restore();
    mutate();
    const result = executedProbe === "cold-receipt" ? runColdReceipt() :
      executedProbe === "hil-history" ? runHilHistory() :
      executedProbe === "stable-delivery" ? runStableDelivery() :
      executedProbe === "production-probation" ? runProductionProbation() : runContracts();
    if (result.status === 0) throw new Error(`production OTA contracts missed mutation: ${name}`);
    if (["cold-receipt", "hil-history", "stable-delivery", "production-probation"].includes(executedProbe)) {
      assert.equal(result.status, 1, `mutation failed without its behavioral assertion: ${name}\n${result.stderr}`);
      assert.match(result.stderr, executedProbe === "cold-receipt" ? /AssertionError: COLD_RECEIPT:/ :
        executedProbe === "stable-delivery" ? /AssertionError: STABLE_DELIVERY:/ :
        executedProbe === "production-probation" ? /AssertionError: PRODUCTION_PROBATION:/ : /AssertionError: HIL_HISTORY:/,
        `syntax, timeout, signal or unrelated error cannot kill ${name}`);
    }
    caught++;
    console.log(`production OTA selftest: detected — ${name}`);
  }
  console.log(`production OTA selftest: all ${caught} seeded regressions caught`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
