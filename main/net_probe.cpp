#include "net_probe.hpp"
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <netdb.h>
#include <unistd.h>

namespace daik {

namespace {

constexpr int kProbeSliceMs    = 200;
constexpr int kNtpMaxAddresses = 2;

} // namespace

[[gnu::noinline]] ConnProbeResult net_probe_resolve_ipv4(const char* host, int port, int socktype,
                                                         struct in_addr& out_ip) noexcept {
    if (!host || host[0] == '\0' || !conn_probe_port_valid(port))
        return ConnProbeResult::InvalidArg;

    struct addrinfo hints {};
    hints.ai_family   = AF_INET;
    hints.ai_socktype = socktype;
    char port_str[16];
    std::snprintf(port_str, sizeof(port_str), "%d", port);

    struct addrinfo* res = nullptr;
    const int        err = getaddrinfo(host, port_str, &hints, &res);
    if (err != 0 || res == nullptr || res->ai_addr == nullptr ||
        res->ai_addrlen < sizeof(struct sockaddr_in)) {
        if (res != nullptr) freeaddrinfo(res);
        return ConnProbeResult::DnsFailed;
    }

    struct sockaddr_in addr {};
    std::memcpy(&addr, res->ai_addr, sizeof(addr));
    freeaddrinfo(res);
    out_ip = addr.sin_addr;
    return ConnProbeResult::Ok;
}

[[gnu::noinline]] ConnProbeResult net_probe_tcp_connect(const struct in_addr& ip, int port,
                                                        int          timeout_ms,
                                                        ProbeAbortFn abort_fn) noexcept {
    if (!conn_probe_port_valid(port)) return ConnProbeResult::InvalidArg;
    if (abort_fn && abort_fn()) return ConnProbeResult::Aborted;
    if (timeout_ms < 1) timeout_ms = 1;

    const int sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock < 0) return conn_probe_classify_errno(errno);

    const int flags = fcntl(sock, F_GETFL, 0);
    if (flags < 0 || fcntl(sock, F_SETFL, flags | O_NONBLOCK) < 0) {
        const int ferr = errno;
        close(sock);
        return conn_probe_classify_errno(ferr);
    }

    struct sockaddr_in addr {};
    addr.sin_family = AF_INET;
    addr.sin_port   = htons(static_cast<uint16_t>(port));
    addr.sin_addr   = ip;

    const int rc = connect(sock, reinterpret_cast<const struct sockaddr*>(&addr), sizeof(addr));
    const int connect_err = (rc < 0) ? errno : 0;
    int       sel         = 0;
    int       so_err      = 0;
    if (rc < 0 && connect_err == EINPROGRESS) {
        for (int waited_ms = 0; waited_ms < timeout_ms; waited_ms += kProbeSliceMs) {
            if (abort_fn && abort_fn()) {
                close(sock);
                return ConnProbeResult::Aborted;
            }
            fd_set fdsw;
            FD_ZERO(&fdsw);
            FD_SET(sock, &fdsw);
            const int      rem      = timeout_ms - waited_ms;
            const int      slice_ms = rem < kProbeSliceMs ? rem : kProbeSliceMs;
            struct timeval tv {};
            tv.tv_sec  = slice_ms / 1000;
            tv.tv_usec = (slice_ms % 1000) * 1000;
            sel        = select(sock + 1, nullptr, &fdsw, nullptr, &tv);
            if (sel > 0) break;
            if (sel < 0) {
                if (errno == EINTR) {
                    sel = 0;
                    continue;
                }
                break;
            }
        }
        if (sel > 0) {
            socklen_t len = sizeof(so_err);
            if (getsockopt(sock, SOL_SOCKET, SO_ERROR, &so_err, &len) != 0) {
                so_err = errno ? errno : EIO;
            }
        }
    }

    close(sock);
    return conn_probe_classify_tcp(rc, connect_err, sel, so_err);
}

[[gnu::noinline]] ConnProbeResult net_probe_tcp_host(const char* host, int port, int timeout_ms,
                                                     struct in_addr* out_ip,
                                                     ProbeAbortFn    abort_fn) noexcept {
    if (abort_fn && abort_fn()) return ConnProbeResult::Aborted;
    struct in_addr        ip {};
    const ConnProbeResult dns = net_probe_resolve_ipv4(host, port, SOCK_STREAM, ip);
    if (dns != ConnProbeResult::Ok) return dns;
    if (out_ip != nullptr) *out_ip = ip;
    return net_probe_tcp_connect(ip, port, timeout_ms, abort_fn);
}

[[gnu::noinline]] ConnProbeResult net_probe_ntp_udp(const char* server, int timeout_ms,
                                                    uint32_t nonce_sec, uint32_t nonce_frac,
                                                    ProbeAbortFn abort_fn) noexcept {
    if (!server || server[0] == '\0') return ConnProbeResult::InvalidArg;
    if (abort_fn && abort_fn()) return ConnProbeResult::Aborted;
    if (timeout_ms < 200) timeout_ms = 200;

    struct addrinfo hints {};
    hints.ai_family   = AF_INET;
    hints.ai_socktype = SOCK_DGRAM;

    struct addrinfo* res = nullptr;
    const int        err = getaddrinfo(server, "123", &hints, &res);
    if (err != 0 || res == nullptr) {
        if (res != nullptr) freeaddrinfo(res);
        return ConnProbeResult::DnsFailed;
    }

    uint8_t req_pkt[kNtpPacketBytes];
    ntp_probe_build_request(req_pkt, nonce_sec, nonce_frac);

    ConnProbeResult final_res = ConnProbeResult::DnsFailed;
    int             tried     = 0;

    for (struct addrinfo* p = res; p != nullptr && tried < kNtpMaxAddresses; p = p->ai_next) {
        if (p->ai_addr == nullptr || p->ai_addrlen < sizeof(struct sockaddr_in)) continue;
        ++tried;

        const bool has_next = (p->ai_next != nullptr) && (tried < kNtpMaxAddresses);
        const int  attempt_timeout_ms =
            has_next ? ((timeout_ms / 2) > 400 ? (timeout_ms / 2) : 400) : timeout_ms;

        struct sockaddr_in cand {};
        std::memcpy(&cand, p->ai_addr, sizeof(cand));
        cand.sin_family = AF_INET;
        cand.sin_port   = htons(123);

        const int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
        if (sock < 0) {
            final_res = conn_probe_classify_errno(errno);
            continue;
        }

        const int flags = fcntl(sock, F_GETFL, 0);
        if (flags < 0 || fcntl(sock, F_SETFL, flags | O_NONBLOCK) < 0) {
            final_res = conn_probe_classify_errno(errno);
            close(sock);
            continue;
        }

        const ssize_t sent = sendto(sock, req_pkt, sizeof(req_pkt), 0,
                                    reinterpret_cast<const struct sockaddr*>(&cand), sizeof(cand));
        if (sent != static_cast<ssize_t>(sizeof(req_pkt))) {
            const int serr = errno;
            close(sock);
            if (final_res != ConnProbeResult::InvalidReply)
                final_res = conn_probe_classify_errno(serr);
            continue;
        }

        bool attempt_done = false;
        for (int waited_ms = 0; waited_ms < attempt_timeout_ms; waited_ms += kProbeSliceMs) {
            if (abort_fn && abort_fn()) {
                close(sock);
                freeaddrinfo(res);
                return ConnProbeResult::Aborted;
            }
            fd_set fdsr;
            FD_ZERO(&fdsr);
            FD_SET(sock, &fdsr);
            const int      rem      = attempt_timeout_ms - waited_ms;
            const int      slice_ms = rem < kProbeSliceMs ? rem : kProbeSliceMs;
            struct timeval tv {};
            tv.tv_sec     = slice_ms / 1000;
            tv.tv_usec    = (slice_ms % 1000) * 1000;
            const int sel = select(sock + 1, &fdsr, nullptr, nullptr, &tv);
            if (sel < 0) {
                if (errno == EINTR) continue;
                final_res    = conn_probe_classify_errno(errno);
                attempt_done = true;
                break;
            }
            if (sel == 0) continue;

            uint8_t            resp[kNtpPacketBytes + 16];
            struct sockaddr_in from {};
            socklen_t          from_len = sizeof(from);
            const ssize_t      n        = recvfrom(sock, resp, sizeof(resp), 0,
                                                   reinterpret_cast<struct sockaddr*>(&from), &from_len);
            if (n < 0) {
                if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) continue;
                final_res    = conn_probe_classify_errno(errno);
                attempt_done = true;
                break;
            }
            if (from_len < sizeof(struct sockaddr_in) || from.sin_family != AF_INET ||
                from.sin_addr.s_addr != cand.sin_addr.s_addr || from.sin_port != htons(123)) {
                continue;
            }
            if (ntp_probe_validate_reply(resp, static_cast<size_t>(n), nonce_sec, nonce_frac)) {
                close(sock);
                freeaddrinfo(res);
                return ConnProbeResult::Ok;
            }
            final_res    = ConnProbeResult::InvalidReply;
            attempt_done = true;
            break;
        }

        if (!attempt_done && final_res != ConnProbeResult::InvalidReply) {
            final_res = ConnProbeResult::Timeout;
        }
        close(sock);
    }

    freeaddrinfo(res);
    return final_res;
}

} // namespace daik
