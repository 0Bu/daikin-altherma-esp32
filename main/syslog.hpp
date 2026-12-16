#pragma once
#include <cstddef>
#include <cstdint>
#include <string>

namespace daik {

struct SyslogStatus {
    bool configured;   // syslog_host is set
    bool resolved;     // DNS resolved → a destination is known and lines are being forwarded
    bool reachable;    // ADVISORY: last TCP connect probe on host:port succeeded. Never gates
                       // delivery (syslog is best-effort UDP) — surfaced on /status and UI.
    uint32_t queue_dropped = 0; // boot total of failed nonblocking enqueues; not UDP delivery proof
    std::string host;
    int port;
    std::string error;
};

void syslog_init();
void syslog_send(const char* msg, size_t len);
SyslogStatus syslog_status();

// Lock-free acknowledgement for OTA heap ownership. True means the Syslog task is outside its
// Config/DNS/probe/socket allocation region; the fixed diagnostic queue may still accept messages.
bool syslog_network_quiesced();

} // namespace daik
