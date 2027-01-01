#pragma once
// Home Assistant MQTT-Discovery bridge. Its own task: connects to mqtt_uri (mqtts + CA-verified
// when credentials are present — no silent plaintext fallback), streams one discovery config
// per value on (re)connect (logic/discovery.hpp), republishes retained heat-pump state when its
// value set changes, and publishes each fresh ENV III sample on its own retained topic with three
// discovery entities (temperature, humidity, pressure). Read-only: no command subscriptions.
// No-op if mqtt_uri is empty.
#include <cstdint>
#include <string>

namespace daik {

struct Config;

void mqtt_ha_start();
// Board-specific MQTT client identity derived from the STA eFuse MAC (empty on read failure).
// Shared by the live publisher and /set_mqtt preflight so broker client-ID ACLs see one identity.
std::string mqtt_board_client_id();

// For /status.mqtt
struct MqttStatus { bool configured=false, connected=false, tls=false; std::string broker, error; };
MqttStatus mqtt_status();

// Allocation-free boot/journal evidence; docs/API.md defines the bit mask. Loaded predecessor
// evidence is set only by a successful NVS load in this boot, never by a same-boot save.
uint32_t mqtt_retirement_evidence() noexcept;

// Publish cycles that produced nothing, since boot — the heartbeat's mqtt_skipped/mqtt_quiesced
// (legacy-380). `skipped` threw and lost the reading; `quiesced` stood aside on purpose while an
// OTA operation owned the heap (logic/ota_quiesce.hpp). Reported on /status too,
// and not only on the heartbeat, because the heartbeat needs a BROKER: an installation whose MQTT
// is misconfigured — or one being debugged over the LAN with nothing subscribed — is exactly where
// a reader is asking why values keep disappearing, and it is the one place that could not answer.
struct MqttSkipStats { uint32_t skipped = 0, quiesced = 0; };
MqttSkipStats mqtt_skip_stats();

// True after the current boot/profile has produced one X10A payload that esp-mqtt accepted. The
// OTA rollback health gate uses this only when the bus is live; an installation without X10A is not
// made un-updatable. Lock-free and allocation-free because it is sampled under heap pressure.
bool mqtt_x10a_publish_proven();

// Whether this boot has a configured MQTT publisher and therefore owes the rollback gate a real
// X10A publish when the bus is live. False keeps broker-free installations OTA-updatable.
bool mqtt_x10a_publish_required();

// Has the firmware publish cycle left its allocating work, with no esp-mqtt TLS handshake/reconnect
// in flight? True when no publisher task exists. OTA uses this acknowledgement before TLS.
bool mqtt_publish_network_quiesced();

// OTA raises this lock-free request before waiting for heap ownership. The MQTT publish task
// cleanly stops esp-mqtt on its own (never from the event callback), which releases an existing
// MQTTS transport/task and prevents keepalive/subscription I/O from allocating dynamic TLS records
// after admission. Resume is asynchronous after the network owner clears its activity flag.
void mqtt_transport_pause_for_network_heap();
void mqtt_transport_resume_after_network_heap();
bool mqtt_transport_network_quiesced();
// Lock-free and allocation-free: true once this boot configured an MQTTS/WSS broker transport.
// OTA feed checks read this to keep a healthy plaintext broker connected while still stopping TLS
// transports before opening a competing HTTPS session.
bool mqtt_transport_uses_tls();
// Immediately before a pause that may reboot without reconnecting (OTA install or /set_mqtt
// broker switch): a connected publisher retains `offline` ahead of the clean stop so the old
// broker is not left stuck `online` when the clean DISCONNECT discards the LWT
// (logic/mqtt_publish_gate.hpp). Local refusal keeps the transport running until a retry or
// timeout.
void mqtt_transport_withdraw_online_on_pause();
// The current pause could not publish retained offline on its connected client.
bool mqtt_transport_offline_refused();

// Explicit source/consent changes own these retained-topic tombstones independently of X10A.
// Requests stay pending across broker outages and are
// reconstructed when MQTT starts a replacement client.
void mqtt_request_modbus_cleanup();

} // namespace daik
