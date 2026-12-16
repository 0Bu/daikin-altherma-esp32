#pragma once
// Shared allocation-free IPv4 network reachability probes (TCP connect + NTP UDP-123).
// Used by syslog.cpp, sntp_time.cpp, and http_config.cpp so all service checks share one
// non-blocking socket implementation without duplicating select()/errno/DNS plumbing.
#include "logic/conn_probe.hpp"
#include <cstdint>
#include <netinet/in.h>
#include <sys/socket.h>

namespace daik {

using ProbeAbortFn = bool (*)();

ConnProbeResult net_probe_resolve_ipv4(const char* host, int port, int socktype,
                                       struct in_addr& out_ip) noexcept;

ConnProbeResult net_probe_tcp_connect(const struct in_addr& ip, int port, int timeout_ms,
                                      ProbeAbortFn abort_fn = nullptr) noexcept;

ConnProbeResult net_probe_tcp_host(const char* host, int port, int timeout_ms,
                                   struct in_addr* out_ip   = nullptr,
                                   ProbeAbortFn    abort_fn = nullptr) noexcept;

ConnProbeResult net_probe_ntp_udp(const char* server, int timeout_ms, uint32_t nonce_sec,
                                  uint32_t nonce_frac, ProbeAbortFn abort_fn = nullptr) noexcept;

} // namespace daik
