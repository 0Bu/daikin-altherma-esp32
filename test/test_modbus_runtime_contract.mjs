// Compile the entire current production Modbus component and execute it over real POSIX sockets.
// SDK-shaped adapters provide an explicit clock and task schedule; see modbus_runtime/README.md.
import assert from "node:assert/strict";
import { semanticMutations } from "./modbus_runtime/semantic_mutations.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = path.join(root, "test/modbus_runtime/fixture.cpp");
const sourcePath = path.join(root, "main/hp_modbus.cpp");
const source = fs.readFileSync(sourcePath, "utf8");
const sourceHash = createHash("sha256").update(source).digest("hex");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daikin-modbus-runtime-"));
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
  const binary = path.join(dir, name);
  const result = execute(compiler, [
    "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
    `-DHUB_PRODUCTION_SOURCE=${JSON.stringify(production)}`,
    `-I${path.join(root, "test/modbus_runtime/stubs")}`,
    `-I${path.join(root, "main")}`, fixture, "-o", binary,
  ]);
  assert.equal(result.status, 0, `${name}: full production TU must compile\n${result.stdout}${result.stderr}`);
  return binary;
}

function mutateOnce(before, after, name, input = source) {
  const count = typeof before === "string"
    ? input.split(before).length - 1
    : [...input.matchAll(new RegExp(before.source, before.flags + "g"))].length;
  assert.equal(count, 1, `${name}: mutation anchor must be unique`);
  const mutated = path.join(dir, `${name}.cpp`);
  fs.writeFileSync(mutated, input.replace(before, after));
  return mutated;
}

try {
  // Status message formatting can allocate after a completed sweep. Even if it throws, the
  // committed fast or full tick must already have advanced.
  assert.match(source, /s_cycle_tick\+\+;\s*report_cycle_result\(final_current_session\);\s*return;/);
  assert.match(source, /s_cycle_tick = profile_promoted \? 0 : s_cycle_tick \+ 1;\s*report_cycle_result\(final_current_session\);/);

  const binary = compile(sourcePath, "production");
  const baseline = execute(binary, [], 20000);
  assert.equal(baseline.status, 0, `production runtime cases\n${baseline.stdout}${baseline.stderr}`);
  assert.match(baseline.stdout, /PASS total=44\b/);
  console.log(baseline.stdout.trim());

  const injected = mutateOnce(
    /status_error\(std::string\(code\),\s*failure_message\(first_failure\),/,
    "if (first_failure.reg == 30) throw std::bad_alloc();\n                $&",
    "poll-error-format-allocation-failure");
  const allocationFailure = execute(compile(injected, "poll-error-oom"), ["completed_poll_error_reporting"]);
  assert.equal(allocationFailure.status, 0, allocationFailure.stdout + allocationFailure.stderr);
  const escaped = mutateOnce(
    /\} catch \(const std::bad_alloc&\) \{\s*\/\/ The readings already committed\./,
    "} catch (const std::bad_alloc&) { throw; // The readings already committed.",
    "poll-error-escapes-to-gap", fs.readFileSync(injected, "utf8"));
  const escapedFailure = execute(compile(escaped, "poll-error-escape"), ["completed_poll_error_reporting"]);
  assert.equal(escapedFailure.status, 1);
  assert.match(escapedFailure.stderr, /^FAIL completed_poll_error_reporting:/m);
  console.log("completed poll stays visible when its error message cannot allocate; escaped error rejected");

  // Injected std::bad_alloc inside status_socket_open() during a target switch must
  // close the new socket via SocketGuard and leave s_sock < 0 / s_have_req == false so the next
  // retry cleanly initializes the new target.
  const injectedConnectOom = mutateOnce(
    /static bool status_socket_open\(std::string host, int port, int unit,\s*uint32_t expected_target_generation\) \{/,
    "$&\n    static int oom_once = 0; if (++oom_once == 2) throw std::bad_alloc();",
    "connect-status-socket-open-oom");
  const connectOomRes = execute(compile(injectedConnectOom, "connect-oom"), ["target_switch_connect_oom_cleanup"]);
  assert.equal(connectOomRes.status, 0, connectOomRes.stdout + connectOomRes.stderr);
  console.log("target switch connect OOM inside status_socket_open closes socket and rolls back cleanly");

  // A successfully compiled mutation must fail its particular behavioral oracle. A crash,
  // compilation failure or another test failure cannot count as evidence that the oracle works.
  const mutations = [
    {
      name: "ignore-discovery-lease-change", scenario: "initial_discovery_interrupted_lease",
      before: "!net_is_up() || net_lease_generation() != lease_generation",
      after: "!net_is_up() || (void(lease_generation), false)",
    },
    ...semanticMutations,
    {
      name: "receive-deadline", scenario: "deadline",
      before: "if (esp_timer_get_time() >= deadline_us) {",
      after: "if (((void)deadline_us, false)) {",
    },
    {
      name: "transaction-echo", scenario: "transaction",
      before: "mb_parse_response(io.adu, got, txn, unit, space, qty, out)",
      after: "mb_parse_response(io.adu, got, static_cast<uint16_t>((io.adu[0] << 8) | io.adu[1]), unit, space, qty, out)",
    },
    {
      name: "session-generation", scenario: "snapshot_generation",
      before: "cache_generation, target_generation,",
      after: "((void)cache_generation, s_link_generation), target_generation,",
    },
    {
      name: "target-profile", scenario: "profile_cutover",
      before: /^ {8}s_status\.profile\s*= ModbusProfile::Auto;$/m,
      after: "/* mutation: retain the previous target's profile */",
    },
    {
      name: "target-profile-basis", scenario: "profile_cutover",
      before: /^ {8}s_status\.profile_basis\s*= ModbusProfileBasis::Probing;$/m,
      after: "/* mutation: retain the previous target's profile basis */",
    },
    {
      name: "public-profile-authority", scenario: "reconfigure_generations",
      before: "return s_status.profile;",
      after: "return s_active_profile.load(std::memory_order_acquire);",
    },
    ...[{ name: "full", indent: 8 }, { name: "fast", indent: 12 }].map(({ name, indent }) => ({
      name: `${name}-status-target-generation`, scenario: "poll_cutover",
      before: new RegExp(`^ {${indent}}if \\(s_target_generation\\.load\\(std::memory_order_acquire\\) == cycle_target_generation\\) \\{\n {${indent + 4}}s_status\\.profile[^\n]+`, "m"),
      after: match => match.replace("if (s_target_generation.load(std::memory_order_acquire) == cycle_target_generation)", "if (true)"),
    })),
    {
      name: "zero-cache-time", scenario: "zero_cache_commit",
      before: "logic::modbus_observation_age_s(s_cache_commit_ms, esp_timer_get_time() / 1000)",
      after: "(s_cache_commit_ms == 0 ? UINT32_MAX : logic::modbus_observation_age_s(s_cache_commit_ms, esp_timer_get_time() / 1000))",
    },
    {
      name: "status-cache-age", scenario: "cache_count",
      before: "logic::modbus_observation_age_s(s_full_cache_status_ms, now_ms)",
      after: "0",
    },
    {
      name: "fallback-watchdog", scenario: "fallback_watchdog",
      before: "esp_task_wdt_reset();\n    int err = 0;",
      after: "int err = 0;",
    },
    ...["s_plant_gate_ms", "s_heating_mode_ms", "s_plant_outdoor_ms"].map(timestamp => ({
      name: `observation-age-${timestamp}`, scenario: "gate_age",
      before: `logic::modbus_observation_age_s(${timestamp}, now_ms)`,
      after: "logic::modbus_observation_age_s(s_last_reply_ms, now_ms)",
    })),
    {
      name: "space-route-polarity", scenario: "space_route_values",
      before: /gates\.space_route_active\s*= raw == 0;/,
      after: "gates.space_route_active = raw == 1;",
    },
    {
      name: "space-route-unknown-word", scenario: "space_route_values",
      before: "r.offset == 37 && !mb_is_special(raw) && raw <= 1",
      after: "r.offset == 37 && !mb_is_special(raw)",
    },
    {
      name: "space-route-reply-age", scenario: "space_route_age",
      before: "logic::modbus_observation_age_s(s_space_route_ms, now_ms)",
      after: "logic::modbus_observation_age_s(s_last_reply_ms, now_ms)",
    },
    {
      name: "space-route-session-reset", scenario: "space_route_cutover",
      before: /^ {4}s_space_route_ms\s*= -1;$/m,
      after: "/* mutation: retain the preceding session's input37 response timestamp */",
    },
    ...[{ name: "full", indent: 8 }, { name: "fast", indent: 12 }].flatMap(({ name, indent }) => [
      {
        name: `${name}-space-route-known`, scenario: "space_route_values",
        before: new RegExp(`^ {${indent}}s_status\\.space_route_known\\s*= final_current_session && gates\\.space_route_known;`, "m"),
        after: "s_status.space_route_known = false;",
      },
      {
        name: `${name}-space-route-active`, scenario: "space_route_values",
        before: new RegExp(`^ {${indent}}s_status\\.space_route_active\\s*= final_current_session && gates\\.space_route_active;`, "m"),
        after: "s_status.space_route_active = false;",
      },
      {
        name: `${name}-space-route-session`, scenario: "space_route_cutover",
        before: new RegExp(`^ {${indent}}s_status\\.space_route_known\\s*= final_current_session && gates\\.space_route_known;`, "m"),
        after: "s_status.space_route_known = gates.space_route_known;",
      },
      {
        name: `${name}-space-route-time`, scenario: "space_route_age",
        before: new RegExp(`^ {${indent}}s_space_route_ms\\s*= final_current_session \\? gates\\.space_route_ms : -1;`, "m"),
        after: "s_space_route_ms = final_current_session ? esp_timer_get_time() / 1000 : -1;",
      },
      {
        name: `${name}-space-route-time-session`, scenario: "space_route_cutover",
        before: new RegExp(`^ {${indent}}s_space_route_ms\\s*= final_current_session \\? gates\\.space_route_ms : -1;`, "m"),
        after: "s_space_route_ms = gates.space_route_ms;",
      },
    ]),
    ...[{ member: "s_heating_mode_ms", local: "gates\\.heating_mode_ms" },
      { member: "s_plant_outdoor_ms", local: "gates\\.plant_outdoor_ms" }].map(({ member, local }) => ({
      name: `completed-sweep-${member}`, scenario: "gate_age",
      before: new RegExp(`^ {8}${member}\\s*= final_current_session \\? ${local} : -1;`, "m"),
      after: `${member} = final_current_session ? cache_commit_ms : -1;`,
    })),
    {
      name: "discovery-attempt-budget", scenario: "discovery_budget",
      before: /const int\s+lookup_ms = remaining_ms > 2000 \? 2000 : static_cast<int>\(remaining_ms\);/,
      after: "const int lookup_ms = ((void)remaining_ms, 2000);",
    },
    {
      name: "flow-scale-always-verified", scenario: "probe_0x00_and_flow_scale",
      before: /fresh\[static_cast<size_t>\(gates\.flow_idx\)\]\.modbus_flow_scale_unverified =\s*flow_scale_unverified;/,
      after: "fresh[static_cast<size_t>(gates.flow_idx)].modbus_flow_scale_unverified = ((void)flow_scale_unverified, false);",
    },
    {
      name: "checkup-omits-resolved-basis", scenario: "probe_0x00_and_flow_scale",
      before: "cycle_target_generation, consent_epoch, true, resolved_basis);",
      after: "cycle_target_generation, consent_epoch, true, ModbusProfileBasis::Affirmative);",
    },
    {
      name: "ota-recheck-ignores-exhausted-cap", scenario: "ota_holdoff_cap_resumes",
      before: "if (!ota_exhausted) {\n                if (ota_download_active()) ota_recheck_hold = true;\n            }",
      after: "if (ota_download_active()) ota_recheck_hold = true;",
    },
    {
      name: "ota-recheck-skipped-before-cap", scenario: "ota_holdoff_cap_resumes",
      before: "if (ota_download_active()) ota_recheck_hold = true;",
      after: "if (false && ota_download_active()) ota_recheck_hold = true;",
    },
    {
      name: "retry-clears-unchanged-target-error", scenario: "retry_retains_error_episode",
      before: "if (s_status.host != host || s_status.port != port || s_status.unit_id != unit) {",
      after: "if (true) {",
    },
  ];
  for (const mutation of mutations) {
    const mutated = mutateOnce(mutation.before, mutation.after, mutation.name);
    const mutant = compile(mutated, mutation.name);
    const result = execute(mutant, [mutation.scenario], 10000);
    assert.equal(result.status, 1, `${mutation.name}: behavioral oracle must reject the mutation\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, new RegExp(`^FAIL ${mutation.scenario}:`, "m"),
      `${mutation.name}: only its specific assertion failure counts`);
    console.log(`negative control ${mutation.name}: rejected by ${mutation.scenario}`);
  }
  console.log(`production Modbus runtime: 44 cases, ${mutations.length + 1} negative controls; source sha256=${sourceHash}`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
