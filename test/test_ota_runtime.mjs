// Execute the entire production OTA TU. Never count an uncompilable mutant or a crash as a kill.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = path.join(root, "test/ota_runtime/fixture.cpp");
const sourcePath = path.join(root, "main/ota_update.cpp");
const source = fs.readFileSync(sourcePath, "utf8");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daikin-ota-runtime-"));
const compiler = process.env.CXX || "c++";

function execute(command, args, timeout = 30000) {
  const result = spawnSync(command, args, {
    cwd: root, encoding: "utf8", timeout, maxBuffer: 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, `${command} was terminated: ${result.stdout}${result.stderr}`);
  return result;
}
function compile(production, name) {
  const binary = path.join(dir, `${name}.bin`);
  const result = execute(compiler, [
    "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
    `-DOTA_PRODUCTION_SOURCE=${JSON.stringify(production)}`,
    `-I${path.join(root, "test/ota_runtime/stubs")}`,
    `-I${path.dirname(production)}`,
    `-I${path.join(root, "main")}`, fixture, "-o", binary,
  ]);
  assert.equal(result.status, 0, `${name}: full production TU must compile\n${result.stdout}${result.stderr}`);
  return binary;
}
function replaceOnce(text, before, after, name) {
  const count = typeof before === "string"
    ? text.split(before).length - 1
    : [...text.matchAll(new RegExp(before.source, before.flags + "g"))].length;
  assert.equal(count, 1, `${name}: mutation anchor must be unique`);
  return text.replace(before, after);
}

try {
  const baseline = execute(compile(sourcePath, "production"), []);
  assert.equal(baseline.status, 0, `production OTA cases\n${baseline.stdout}${baseline.stderr}`);
  assert.match(baseline.stdout, /PASS total=98\b/);
  console.log(baseline.stdout.trim());

  const mutations = [
    {
      name: "third-range-resume", scenario: "three_resumes", header: "ota_transport.hpp",
      before: "OTA_TRANSFER_MAX_RESUMES = 3", after: "OTA_TRANSFER_MAX_RESUMES = 2",
    },
    {
      name: "range-resume-cap", scenario: "resume_budget_exhausted", header: "ota_transport.hpp",
      before: "OTA_TRANSFER_MAX_RESUMES = 3", after: "OTA_TRANSFER_MAX_RESUMES = 4",
    },
    {
      name: "worker-null-prime", scenario: "worker_prime_null",
      before: "thread_sem == nullptr || sys_thread_sem_get() != thread_sem",
      after: "(static_cast<void>(thread_sem), false)",
    },
    {
      name: "worker-retained-prime", scenario: "worker_prime_unregistered",
      before: "sys_thread_sem_get() != thread_sem",
      after: "(static_cast<void>(sys_thread_sem_get()), false)",
    },
    {
      name: "worker-publish-before-prime", scenario: "worker_prime_ready",
      before: "sys_sem_t* const thread_sem = sys_thread_sem_get();",
      after: "s_ota_lwip_ready.store(true, std::memory_order_release);\n"
        + "    sys_sem_t* const thread_sem = sys_thread_sem_get();",
    },
    {
      name: "worker-unprimed-handoff", scenario: "worker_unprimed",
      before: "if (!s_ota_task || !s_ota_lwip_ready.load(std::memory_order_acquire)) return 0;",
      after: "if (!s_ota_task) return 0;",
    },
    {
      name: "worker-failed-prime-park", scenario: "worker_prime_null",
      before: "vTaskSuspend(nullptr);",
      after: "return; /* mutation: a failed worker exits instead of parking */",
    },
    ...["upload_buffer", "upload_quiesce"].map(scenario => ({
      name: `worker-discard-prime-${scenario}`, scenario,
      before: "s_ota_lwip_ready.store(true, std::memory_order_release);",
      after: "s_ota_lwip_ready.store(true, std::memory_order_release);\n"
        + "    sys_thread_sem_deinit(); /* mutation: defer semaphore allocation until response */",
    })),
    {
      name: "upload-channel-admission", scenario: "upload_admission", header: "ota_upload.hpp",
      before: "channel == OtaChannel::Dev && length >= 4096",
      after: "(static_cast<void>(channel), true) && length >= 4096",
    },
    {
      name: "upload-channel-handoff", scenario: "upload_channel_changed",
      before: "ota_upload_allowed(config_ota_channel(), request.upload.length,",
      after: "ota_upload_allowed(OtaChannel::Dev, request.upload.length,",
    },
    {
      name: "upload-sha-binding", scenario: "upload_sha",
      before: "!ota_sha256_matches(digest, request.offer.app_sha256.data())",
      after: "(static_cast<void>(ota_sha256_matches(digest, request.offer.app_sha256.data())), false)",
    },
    {
      name: "upload-signature-before-selection", scenario: "upload_signature",
      before: /e\s*= esp_ota_end\(ota_handle\);\n\s*if \(e != ESP_OK\) \{/,
      after: "e = esp_ota_end(ota_handle);\n    if ((static_cast<void>(e), false)) {",
    },
    {
      name: "upload-complete-once", scenario: "upload_success",
      before: "source.context = nullptr;",
      after: "/* mutation: keep a completed ingress owned */",
    },
    {
      name: "upload-project-binding", scenario: "upload_project",
      before: "std::memcmp(image.project_name, running->project_name, sizeof(image.project_name)) != 0",
      after: "(static_cast<void>(std::memcmp(image.project_name, running->project_name, sizeof(image.project_name))), false)",
    },
    {
      name: "mutex-heap-allocation", scenario: "mutex_storage",
      before: "SemaphoreHandle_t s_mtx = xSemaphoreCreateMutexStatic(&s_mtx_storage);",
      after: "[[maybe_unused]] int fixture_storage_use = (static_cast<void>(s_mtx_storage), 0);\nSemaphoreHandle_t s_mtx = xSemaphoreCreateMutex();",
    },
    {
      name: "health-runtime-stack", scenario: "health_static_storage",
      before: /!xTaskCreateStatic\(health_gate_task,\s*"ota_health",\s*kHealthTaskStack,\s*nullptr,\s*TASK_PRIO_OTA_GATE,\s*s_ota_health_task_stack,\s*&s_ota_health_task_storage\)/,
      after: '(static_cast<void>(s_ota_health_task_stack), static_cast<void>(s_ota_health_task_storage), xTaskCreate(health_gate_task, "ota_health", kHealthTaskStack, nullptr, TASK_PRIO_OTA_GATE, nullptr) != pdPASS)',
    },
    {
      name: "health-storage-rearm", scenario: "health_static_storage",
      before: "if (s_health_gate_armed.exchange(true, std::memory_order_acq_rel)) return;",
      after: "/* mutation: allow a second task to reuse health storage */",
    },
    {
      name: "health-stack-budget", scenario: "health_static_storage",
      before: "static constexpr int kHealthTaskStack = 4096;",
      after: "static constexpr int kHealthTaskStack = 3072;",
    },
    {
      name: "unwind-buffer", scenario: "header_exception",
      before: /(~OtaUpdateResources\(\)\s*\{\s*)release_buffer\(\);/,
      after: "$1/* mutation: omit final buffer release */",
    },
    {
      name: "unwind-http", scenario: "header_exception",
      before: /(~OtaUpdateResources\(\)[\s\S]*?)close_http_client\(client, socket_deadline\);/,
      after: "$1/* mutation: omit final HTTP release */",
    },
    {
      name: "unwind-hash", scenario: "hash_exception",
      before: "if (hash_active) psa_hash_abort(&hash_operation);",
      after: "/* mutation: omit final PSA abort */",
    },
    {
      name: "unwind-ota", scenario: "header_exception",
      before: "if (ota_open) esp_ota_abort(ota_handle);",
      after: "/* mutation: omit final OTA abort */",
    },
    {
      name: "join-before-cleanup", scenario: "header_exception",
      before: "(void)deadline.disarm();",
      after: "(void)deadline; /* mutation: release the client before joining its deadline */",
    },
    {
      name: "network-lease", scenario: "header_exception",
      before: "s_network_active.store(false, std::memory_order_release);",
      after: "/* mutation: retain the network lease */",
    },
    {
      name: "mqtt-resume", scenario: "header_exception",
      before: "mqtt_transport_resume_after_network_heap();",
      after: "/* mutation: omit MQTT resume */",
    },
    {
      name: "held-install-restart", scenario: "reset_hold",
      before: "record_installed_image_held();\n        return;",
      after: "record_installed_image_held(); /* mutation: restart anyway */",
    },
    {
      name: "held-install-latch", scenario: "reset_hold",
      before: "s_install_held   = true;",
      after: "/* mutation: a held install does not refuse later operations */",
    },
    {
      name: "health-giveup-latch", scenario: "health_timeout_held",
      before: "gave_up = true;",
      after: "/* mutation: a held give-up may still commit a late healthy sample */",
    },
    {
      name: "latched-start", scenario: "reset_latched",
      before: "if (s_install_held || nvs_factory_reset_latched()) return 0;",
      after: "if (s_install_held) return 0; /* mutation: start while a reset erases */",
    },
    {
      name: "busy-tail", scenario: "header_exception",
      before: /^ {12}s_busy = false;$/m,
      after: "/* mutation: retain busy after the worker catches OOM */",
    },
    {
      name: "consumed-end-handle", scenario: "validation_error",
      before: /ota_open = false;\n\s*e\s*= esp_ota_end\(ota_handle\);/,
      after: "e = esp_ota_end(ota_handle); /* mutation: retain a consumed OTA handle */",
    },
    {
      name: "embedded-version-binding", scenario: "image_binding",
      before: "if (!ota_artifact_versions_match(avail, imgver)) {",
      after: "if ((ota_artifact_versions_match(avail, imgver), false)) {",
    },
    {
      name: "resumed-range-binding", scenario: "wrong_range",
      before: "if (!range_ok || esp_http_client_is_chunked_response(client)",
      after: "if ((static_cast<void>(range_ok), false) || esp_http_client_is_chunked_response(client)",
    },
    {
      name: "health-minimum", scenario: "health_commit",
      before: /kHealthBaseWindowS\s*= 90;/,
      after: "kHealthBaseWindowS = 0;",
    },
    {
      name: "health-hard-cap", scenario: "health_timeout",
      before: /kHealthHardCapS\s*= 600;/,
      after: "kHealthHardCapS = 300;",
    },
    {
      name: "health-heap-wiring", scenario: "health_low_block",
      before: "ota_health_heap_ready(free_bytes, largest)",
      after: "(ota_health_heap_ready(free_bytes, largest), true)",
    },
    ...[
      ["heap_guard_restarts() != 0", "health_heap_restart"],
      ["mqtt_skips.skipped != 0", "health_mqtt_skip"],
      ["hp_skipped_cycles() != 0", "health_poll_skip"],
    ].map(([term, scenario]) => ({
      name: scenario, scenario, before: term, after: `(static_cast<void>(${term}), false)`,
    })),
    {
      name: "health-x10a-wiring", scenario: "health_x10a_missing",
      before: "hp_link_connected() && mqtt_x10a_publish_required()",
      after: "(static_cast<void>(hp_link_connected() && mqtt_x10a_publish_required()), false)",
    },
    {
      name: "health-publish-wiring", scenario: "health_x10a_missing",
      before: "= mqtt_x10a_publish_proven(),",
      after: "= (mqtt_x10a_publish_proven(), true),",
    },
    {
      name: "health-recovery-wiring", scenario: "health_ap_recovery",
      before: ".recovery_surface = ap_active,",
      after: ".recovery_surface = (static_cast<void>(ap_active), false),",
    },
    {
      name: "health-http-wiring", scenario: "health_http_missing",
      before: "http_recovery_ready(http_surface_for(ap_active))",
      after: "(static_cast<void>(http_recovery_ready(http_surface_for(ap_active))), true)",
    },
    {
      name: "health-ota-worker-wiring", scenario: "health_ota_worker_failed",
      before: ".ota_ready        = ota_worker_ready(),",
      after: ".ota_ready        = (static_cast<void>(ota_worker_ready()), true),",
    },
    {
      name: "health-ota-deadline-wiring", scenario: "health_ota_deadline_missing",
      before: "if (!http_deadline_ready() || !s_ota_lwip_ready.load(std::memory_order_acquire)) return false;",
      after: "if (!s_ota_lwip_ready.load(std::memory_order_acquire)) return false;",
    },
    ...["poll", "mqtt", "modbus", "syslog"].map((owner) => {
      const idx = { poll: 1, mqtt: 2, modbus: 4, syslog: 5 }[owner];
      return {
        name: `owner-ack-${owner}`, scenario: `quiesce_${idx}`,
        before: `if (!wait_for_${owner}_quiesce()) {`,
        after: `if ((wait_for_${owner}_quiesce(), false)) {`,
      };
    }),
    {
      name: "owner-ack-mqtt_transport", scenario: "quiesce_3",
      before: "if (active.mqtt_transport_paused() && !wait_for_mqtt_transport_quiesce()) {",
      after: "if (active.mqtt_transport_paused() && (wait_for_mqtt_transport_quiesce(), false)) {",
    },
    {
      name: "check-plaintext-always-pauses", scenario: "check_plaintext_keeps_mqtt",
      before: "OtaNetworkFlag active(update);",
      after: "OtaNetworkFlag active((static_cast<void>(update), true));",
    },
    {
      name: "check-tls-skips-pause", scenario: "check_tls_pauses_mqtt",
      before: "ota_check_requires_mqtt_transport_pause(install_or_reboot_, mqtt_transport_uses_tls(),",
      after: "ota_check_requires_mqtt_transport_pause(install_or_reboot_, (static_cast<void>(mqtt_transport_uses_tls()), false),",
    },
    {
      name: "check-low-heap-skips-pause", scenario: "check_plaintext_low_free_pauses_mqtt",
      before: "headroom_ok)) {",
      after: "(static_cast<void>(headroom_ok), true))) {",
    },
    {
      name: "check-boot-race-no-recheck", scenario: "check_tls_boot_race_pauses_mqtt",
      before: "active.apply_mqtt_transport_policy();\n                    if (active.mqtt_transport_paused()",
      after: "/* mutation: omit post-quiesce TLS policy recheck */\n                    if (active.mqtt_transport_paused()",
    },
    {
      name: "manifest-root-close", scenario: "manifest_bounds", header: "ota_manifest.hpp",
      before: /(Only the closing-brace path above may publish an accepted identity\.\n\s*)return false;/,
      after: "$1return i == len && have_version && have_provenance && have_sha;",
    },
    {
      name: "manifest-depth", scenario: "manifest_bounds", header: "ota_manifest.hpp",
      before: "MAX_JSON_DEPTH = 8;", after: "MAX_JSON_DEPTH = 9;",
    },
    {
      name: "allocating-artifact-helper", scenario: "helpers_no_allocation", header: "version_cmp.hpp",
      before: "inline bool ota_artifact_versions_match(const char* manifest, const char* image) {",
      after: "inline bool ota_artifact_versions_match(const char* manifest, const char* image) {\n"
        + "    const std::string temporary(image); (void)temporary;",
    },
    {
      name: "allocating-order-helper", scenario: "helpers_no_allocation", header: "version_cmp.hpp",
      before: "inline bool ota_install_allowed(const char* running, const char* candidate, bool allow_downgrade) {",
      after: "inline bool ota_install_allowed(const char* running, const char* candidate, bool allow_downgrade) {\n"
        + "    const std::string temporary(candidate); (void)temporary;",
    },
  ];
  for (const mutation of mutations) {
    const mainDir = path.join(dir, mutation.name, "main");
    fs.mkdirSync(path.join(mainDir, "logic"), { recursive: true });
    const production = path.join(mainDir, "ota_update.cpp");
    if (mutation.header) {
      // Quoted transitive includes must see the same mutant header, before #pragma once pins it.
      // Copy the project header closure, never load both the original and mutant definitions.
      fs.cpSync(path.join(root, "main"), mainDir, {
        recursive: true,
        filter: (file) => fs.statSync(file).isDirectory() || /\.(hpp|h)$/.test(file),
      });
      fs.writeFileSync(production, source);
      const header = fs.readFileSync(path.join(root, "main/logic", mutation.header), "utf8");
      fs.writeFileSync(path.join(mainDir, "logic", mutation.header),
        replaceOnce(header, mutation.before, mutation.after, mutation.name));
    } else {
      fs.writeFileSync(production, replaceOnce(source, mutation.before, mutation.after, mutation.name));
    }
    const result = execute(compile(production, mutation.name), [mutation.scenario]);
    assert.equal(result.status, 1,
      `${mutation.name}: its behavioral oracle must reject the mutation\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, new RegExp(`^ASSERT ${mutation.scenario}:`, "m"),
      `${mutation.name}: only the specific assertion failure counts`);
    console.log(`negative control ${mutation.name}: rejected by ${mutation.scenario}`);
  }
  console.log(`production OTA runtime: 92 cases, ${mutations.length} negative controls; source sha256=`
    + createHash("sha256").update(source).digest("hex"));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
