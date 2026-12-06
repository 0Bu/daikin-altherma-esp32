// Feed updates and dev-only binary uploads — thin HTTP layer over ota_update.cpp.
#include "http_handlers.hpp"
#include "ota_update.hpp"
#include "config.hpp"
#include "logic/ota_upload.hpp"
#include "logic/json.hpp" // json_append_quoted — the ONE RFC 8259 encoder every payload uses
#include "logic/redact.hpp"
#include "logic/query_flag.hpp" // query_flag_on — a flag fires on "1" and nothing else
#include "esp_http_server.h"
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <string_view>

namespace daik {

namespace {

bool read_optional_header(httpd_req_t* req, const char* name,
                          std::array<char, OTA_FEED_URL_CAPACITY>& out, bool& present,
                          size_t& length) {
    length = httpd_req_get_hdr_value_len(req, name);
    if (length >= out.size()) {
        present = true;
        out.fill('\0');
        return false;
    }

    const esp_err_t result = httpd_req_get_hdr_value_str(req, name, out.data(), out.size());
    if (result == ESP_ERR_NOT_FOUND) {
        present = false;
        length  = 0;
        out.fill('\0');
        return true;
    }
    present = true; // includes an explicitly empty header, which is an invalid URL, not "absent"
    if (result != ESP_OK) {
        out.fill('\0');
        return false;
    }
    return true;
}

[[gnu::noinline]] esp_err_t send_ota_json_err(httpd_req_t* req, const char* status,
                                              const char* body) {
    httpd_resp_set_status(req, status);
    return http_send_json(req, body);
}

[[gnu::noinline]] esp_err_t send_ota_text_err(httpd_req_t* req, const char* status,
                                              const char* msg) {
    httpd_resp_set_status(req, status);
    return httpd_resp_send(req, msg, HTTPD_RESP_USE_STRLEN);
}

} // namespace

static esp_err_t ota_check(httpd_req_t* req) {
    char    q[48];
    int64_t ms = 0;
    if (httpd_req_get_url_query_str(req, q, sizeof(q)) == ESP_OK) {
        char v[24];
        if (httpd_query_key_value(q, "ms", v, sizeof(v)) == ESP_OK) {
            errno                  = 0;
            char*           end    = nullptr;
            const long long parsed = std::strtoll(v, &end, 10);
            if (errno != 0 || end == v || *end != '\0' || parsed < 0)
                return send_ota_json_err(req, "400 Bad Request",
                                         "{\"ok\":false,\"error\":\"invalid ms parameter\"}");
            ms = static_cast<int64_t>(parsed);
        }
    }
    OtaFeedUrls hil_feed{};
    bool        manifest_present      = false;
    bool        firmware_base_present = false;
    size_t      manifest_len          = 0;
    size_t      firmware_base_len     = 0;
    if (!read_optional_header(req, "X-Daikin-HIL-Manifest-URL", hil_feed.manifest, manifest_present,
                              manifest_len) ||
        !read_optional_header(req, "X-Daikin-HIL-Firmware-Base-URL", hil_feed.firmware_base,
                              firmware_base_present, firmware_base_len)) {
        return send_ota_json_err(req, "400 Bad Request",
                                 "{\"ok\":false,\"error\":\"invalid release HIL feed headers\"}");
    }

    const OtaHilFeedHeaderResult feed_result = ota_hil_feed_headers(
        manifest_present, std::string_view(hil_feed.manifest.data(), manifest_len),
        firmware_base_present, std::string_view(hil_feed.firmware_base.data(), firmware_base_len),
        hil_feed);
    if (feed_result == OtaHilFeedHeaderResult::PartialPair ||
        feed_result == OtaHilFeedHeaderResult::InvalidUrl) {
        return send_ota_json_err(req, "400 Bad Request",
                                 "{\"ok\":false,\"error\":\"invalid release HIL feed headers\"}");
    }

    // SECURITY / SSRF BOUNDARY: these headers intentionally let the isolated release-HIL runner or
    // the inventory-pinned production-promotion bench release leg select an arbitrary HTTPS origin
    // for one check+install lease.  This is not a public API or an authentication mechanism: the
    // routes are withheld from the open setup AP and the common HTTP guard admits only trusted-LAN
    // requests.  Authenticity still comes solely from the manifest SHA plus Secure-Boot-v2 image
    // signature; the override never persists and never relaxes either.
    const OtaFeedUrls* override_feed =
        feed_result == OtaHilFeedHeaderResult::OverrideFeed ? &hil_feed : nullptr;
    const uint32_t generation = ota_check_async(ms, override_feed);
    if (!generation) {
        httpd_resp_set_status(req, "503 Service Unavailable");
        return http_send_json(req, "{\"ok\":false,\"error\":\"ota operation not accepted\"}");
    }
    char response[48];
    snprintf(response, sizeof(response), "{\"ok\":true,\"generation\":%lu}",
             static_cast<unsigned long>(generation));
    return http_send_json(req, response);
}

// POST /ota/update?after=...&channel=...&version=...&sha256=...[&downgrade=1] — atomically
// consume one completed check's exact artifact lease and start its download.
//
// For feed updates, ?downgrade=1 permits a build older than the running one (dev -> the last
// release). It is a query FLAG rather than a body field on purpose and
// passes through the host-tested query_flag_on, so ?downgrade=0 cannot mean the same thing as
// ?downgrade=1. The permission travels with THIS POST only — it is never stored, so a later
// automatic check can never inherit it — and it relaxes nothing but the version ordering
// (logic/version_cmp.hpp). Evidence deletion is kept out of query flags entirely: /diag/clear and
// /coredump/clear are explicit POST routes.
static esp_err_t ota_do(httpd_req_t* req) {
    char q[192];
    char after_text[16]    = {0};
    char channel[8]        = {0};
    char version[32]       = {0};
    char app_sha256[65]    = {0};
    char downgrade_text[8] = {0};
    bool downgrade         = false;
    if (httpd_req_get_url_query_str(req, q, sizeof(q)) != ESP_OK ||
        httpd_query_key_value(q, "after", after_text, sizeof(after_text)) != ESP_OK ||
        httpd_query_key_value(q, "channel", channel, sizeof(channel)) != ESP_OK ||
        httpd_query_key_value(q, "version", version, sizeof(version)) != ESP_OK ||
        httpd_query_key_value(q, "sha256", app_sha256, sizeof(app_sha256)) != ESP_OK) {
        return send_ota_json_err(
            req, "400 Bad Request",
            "{\"ok\":false,\"error\":\"checked OTA artifact identity required\"}");
    }
    if (httpd_query_key_value(q, "downgrade", downgrade_text, sizeof(downgrade_text)) == ESP_OK)
        downgrade = query_flag_on(downgrade_text);
    char*                    after_end   = nullptr;
    const unsigned long long after_value = std::strtoull(after_text, &after_end, 10);
    if (!after_value || after_value > UINT32_MAX || !after_end || *after_end != '\0') {
        return send_ota_json_err(req, "400 Bad Request",
                                 "{\"ok\":false,\"error\":\"invalid OTA check generation\"}");
    }
    const uint32_t generation = ota_update_async(static_cast<uint32_t>(after_value), channel,
                                                 version, app_sha256, downgrade);
    if (!generation) {
        httpd_resp_set_status(req, "503 Service Unavailable");
        return http_send_json(req, "{\"ok\":false,\"error\":\"ota operation not accepted\"}");
    }
    char response[48];
    snprintf(response, sizeof(response), "{\"ok\":true,\"generation\":%lu}",
             static_cast<unsigned long>(generation));
    return http_send_json(req, response);
}

static int upload_read(void* context, char* bytes, size_t size) {
    // Any timeout or disconnect fails this one upload. There is no implicit retry/write loop.
    return httpd_req_recv(static_cast<httpd_req_t*>(context), bytes, size);
}

static void upload_complete(void* context, bool installed, uint32_t generation) noexcept {
    auto* req = static_cast<httpd_req_t*>(context);
    char  response[64];
    snprintf(response, sizeof(response), "{\"ok\":%s,\"generation\":%lu}",
             installed ? "true" : "false", static_cast<unsigned long>(generation));
    httpd_resp_set_status(req, installed ? "200 OK" : "422 Unprocessable Entity");
    httpd_resp_set_hdr(req, "Connection", "close");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    (void)http_send_json(req, response);
    http_complete_ota_upload(req);
}

static esp_err_t ota_upload(httpd_req_t* req) {
    if (config_ota_channel() != OtaChannel::Dev) {
        return send_ota_json_err(req, "403 Forbidden",
                                 "{\"ok\":false,\"error\":\"dev channel required\"}");
    }
    char query[80] = {}, sha256[65] = {};
    if (httpd_req_get_url_query_str(req, query, sizeof(query)) != ESP_OK ||
        httpd_query_key_value(query, "sha256", sha256, sizeof(sha256)) != ESP_OK ||
        !ota_sha256_hex_valid(sha256) || req->content_len == 0) {
        return send_ota_json_err(req, "400 Bad Request",
                                 "{\"ok\":false,\"error\":\"image length and SHA-256 required\"}");
    }

    httpd_req_t* copy = nullptr;
    if (http_begin_ota_upload(req, &copy) != ESP_OK) {
        return send_ota_json_err(req, "503 Service Unavailable",
                                 "{\"ok\":false,\"error\":\"upload worker unavailable\"}");
    }
    const OtaUploadSource source{copy, req->content_len, upload_read, upload_complete};
    if (!ota_upload_async(source, sha256)) {
        (void)send_ota_json_err(copy, "503 Service Unavailable",
                                "{\"ok\":false,\"error\":\"upload not accepted\"}");
        http_complete_ota_upload(copy);
    }
    return HTTP_ASYNC_ACCEPTED;
}

static esp_err_t ota_stat(httpd_req_t* req) {
    // Never fall back to raw URLs when a requested redaction query exceeds the buffer.
    char query[48] = {0};
    if (httpd_req_get_url_query_len(req) >= sizeof(query))
        return httpd_resp_send_err(req, HTTPD_414_URI_TOO_LONG, "query too long");
    const esp_err_t query_result = httpd_req_get_url_query_str(req, query, sizeof(query));
    if (query_result != ESP_OK && query_result != ESP_ERR_NOT_FOUND)
        return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "query could not be read");
    char            flag[4]     = {0};
    const esp_err_t flag_result = httpd_query_key_value(query, "redact", flag, sizeof(flag));
    if (flag_result == ESP_ERR_HTTPD_RESULT_TRUNC)
        return httpd_resp_send_err(req, HTTPD_414_URI_TOO_LONG, "redaction flag too long");
    const bool      redact = flag_result == ESP_OK && query_flag_on(flag);
    OtaFeedUrls     effective_feed{};
    const OtaStatus s = ota_status(&effective_feed);
    // Every string field goes through json_append_quoted (json.hpp), not raw concatenation:
    // `message` and
    // `available` ARE network-derived now that the manifest check has landed (a version parsed from
    // a remote manifest, an error string chosen from a fetch failure), and one '"' or control byte
    // there would break JSON.parse in the UI's update flow. `state`/`current` remain internal, but
    // routing every string through the one encoder is what meant the OTA work did not have to
    // remember. Keep the progress surface allocation-free: it is polled while X509 owns the heap.
    // The 4 KiB stack bound covers the worst-case RFC-8259 expansion of every fixed-capacity text
    // field and fails closed rather than reallocating if that contract ever grows.
    FixedBuffer<4096> j;
    auto              number = [&j](uint32_t value) {
        char      text[16];
        const int n = snprintf(text, sizeof(text), "%lu", static_cast<unsigned long>(value));
        if (n > 0) j += std::string_view(text, static_cast<size_t>(n));
    };
    j += "{\"state\":";
    json_append_quoted(j, std::string_view(s.state));
    j += ",\"progress\":";
    number(static_cast<uint32_t>(s.progress));
    j += ",\"message\":";
    json_append_quoted(j, std::string_view(s.message));
    j += ",\"update_available\":";
    j += s.update_available ? "true" : "false";
    // `downgrade` says the offered build is installable but OLDER — the dev -> release direction.
    j += ",\"downgrade\":";
    j += s.downgrade ? "true" : "false";
    j += ",\"channel\":";
    json_append_quoted(j, std::string_view(s.channel));
    j += ",\"busy\":";
    j += s.busy ? "true" : "false";
    j += ",\"generation\":";
    number(s.generation);
    j += ",\"heap_min_free_bytes\":";
    number(s.heap_min_free_bytes);
    j += ",\"heap_min_largest_block_bytes\":";
    number(s.heap_min_largest_block_bytes);
    j += ",\"ota_stack_min_free_bytes\":";
    if (s.ota_stack_min_free_bytes)
        number(s.ota_stack_min_free_bytes);
    else
        j += "null";
    j += ",\"available\":";
    json_append_quoted(j, std::string_view(s.available));
    j += ",\"available_sha256\":";
    json_append_quoted(j, s.available_sha256.data());
    j += ",\"available_channel\":";
    json_append_quoted(j, std::string_view(s.available_channel));
    j += ",\"current\":";
    json_append_quoted(j, std::string_view(s.current));
    j += ",\"effective_manifest_url\":";
    json_append_quoted(j, redact_identifier_view(effective_feed.manifest.data(), redact));
    j += ",\"effective_firmware_base_url\":";
    json_append_quoted(j, redact_identifier_view(effective_feed.firmware_base.data(), redact));
    j += ",\"image_state\":";
    json_append_quoted(j, std::string_view(s.image_state));
    j += ",\"rollback_pending\":";
    if (s.rollback_pending_known)
        j += s.rollback_pending ? "true" : "false";
    else
        j += "null";
    j += '}';
    if (!j.ok()) {
        httpd_resp_set_status(req, "500 Internal Server Error");
        return http_send_json(req, "{\"error\":\"OTA status exceeds its fixed buffer\"}");
    }
    return http_send_json(req, j.data());
}

// Stream the optional build notes separately from /ota/status.  The latter is polled at 1 Hz while
// TLS and the signed-image verifier own the scarce contiguous heap; carrying 1 KiB of courtesy copy
// through that hot JSON path would turn presentation into an OTA reliability cost.  The generation
// lease prevents a delayed browser request from showing notes belonging to a replaced offer.
static esp_err_t ota_changelog(httpd_req_t* req) {
    char query[32]      = {0};
    char after_text[16] = {0};
    if (httpd_req_get_url_query_str(req, query, sizeof(query)) != ESP_OK ||
        httpd_query_key_value(query, "after", after_text, sizeof(after_text)) != ESP_OK) {
        return send_ota_text_err(req, "400 Bad Request", "OTA check generation required");
    }
    char*                    after_end   = nullptr;
    const unsigned long long after_value = std::strtoull(after_text, &after_end, 10);
    if (!after_value || after_value > UINT32_MAX || !after_end || *after_end != '\0') {
        return send_ota_text_err(req, "400 Bad Request", "Invalid OTA check generation");
    }

    const uint32_t generation = static_cast<uint32_t>(after_value);
    size_t         total      = 0;
    size_t         copied     = 0;
    if (!ota_changelog_chunk(generation, 0, nullptr, 0, total, copied)) {
        return send_ota_text_err(req, "409 Conflict", "OTA offer changed");
    }
    // Notes are one-shot courtesy data. Whichever response path follows — success, 204, or a broken
    // client connection — releases the exact retained text; a static 60 s timer covers clients that
    // never request it at all. The signed artifact lease itself is independent and remains valid.
    struct ChangelogLeaseRelease {
        uint32_t generation;
        ~ChangelogLeaseRelease() { ota_changelog_release(generation); }
    } release{generation};
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_set_type(req, "text/plain; charset=utf-8");
    if (total == 0) {
        httpd_resp_set_status(req, "204 No Content");
        return httpd_resp_send(req, nullptr, 0);
    }

    char chunk[128];
    http_set_nodelay(req, false);
    for (size_t offset = 0; offset < total; offset += copied) {
        if (!ota_changelog_chunk(generation, offset, chunk, sizeof(chunk), total, copied) ||
            copied == 0)
            return ESP_FAIL;
        if (httpd_resp_send_chunk(req, chunk, copied) != ESP_OK) return ESP_FAIL;
    }
    http_set_nodelay(req, true);
    return httpd_resp_send_chunk(req, nullptr, 0);
}

void http_register_ota(httpd_handle_t s, HttpSurface surface) {
    // OTA is trusted-LAN only — never exposed on the open setup AP (F01). http_register_on
    // withholds all five on the SetupAp surface.
    http_register_on(s, surface, "/ota/check", HTTP_GET, ota_check);
    http_register_on(s, surface, "/ota/update", HTTP_POST, ota_do);
    http_register_on(s, surface, "/ota/upload", HTTP_POST, ota_upload);
    http_register_on(s, surface, "/ota/status", HTTP_GET, ota_stat);
    http_register_on(s, surface, "/ota/changelog", HTTP_GET, ota_changelog);
}

} // namespace daik
