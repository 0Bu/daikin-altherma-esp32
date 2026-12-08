// /mcp — read-only Model Context Protocol server for AI agents. Streamable HTTP, one stateless
// JSON-RPC 2.0 message per POST; GET serves the self-documenting dashboard (not SSE). logic/mcp.hpp
// owns all parsing, dispatch and fixed result envelopes; this device glue only supplies the same
// snapshots as /status and /values.
#include "http_handlers.hpp"
#include "logic/mcp.hpp"
#include "logic/http_request.hpp"
#include "ota_update.hpp"
#include "config.hpp"
#include "esp_app_desc.h"
#include "esp_http_server.h"
#include <string>

extern const unsigned char mcp_html_gz_start[] asm("_binary_mcp_html_gz_start");
extern const unsigned char mcp_html_gz_end[]   asm("_binary_mcp_html_gz_end");

namespace daik {

static esp_err_t mcp_transport_error(httpd_req_t* req, const char* status, const char* message) {
    httpd_resp_set_status(req, status);
    const std::string response = mcp_error("null", -32600, message);
    return http_send_json(req, response.c_str());
}

static esp_err_t mcp_post(httpd_req_t* req) {
    // get_status streams the full status object inside the JSON-RPC envelope. Refuse the whole MCP
    // request before parsing/starting that stream while OTA owns TLS; get_hp_values already reaches
    // the shared values gate, but parsing first would still allocate its framing beside X509.
    if (ota_download_active()) {
        httpd_resp_set_status(req, "503 Service Unavailable");
        httpd_resp_set_type(req, "text/plain");
        return httpd_resp_sendstr(req, "Network TLS operation in progress; retry shortly");
    }
    // Stateless operation requires the negotiated version on every post-initialize message.
    // The headerless compatibility default predates structuredContent and is unsupported here.
    const size_t    version_len = httpd_req_get_hdr_value_len(req, "MCP-Protocol-Version");
    char            version[24] = {};
    const esp_err_t version_result =
        version_len < sizeof(version)
            ? httpd_req_get_hdr_value_str(req, "MCP-Protocol-Version", version, sizeof(version))
            : ESP_ERR_HTTPD_RESULT_TRUNC;
    const bool version_present = version_result != ESP_ERR_NOT_FOUND;
    if (version_present && (version_result != ESP_OK || !mcp_protocol_supported(version)))
        return mcp_transport_error(req, "400 Bad Request", "Unsupported MCP-Protocol-Version");

    char       body[1024];
    const int  n = http_read_body(req, body, sizeof(body));
    McpRequest r = mcp_parse(n >= 0 ? body : nullptr, n);

    if (!version_present && r.method != McpMethod::Initialize)
        return mcp_transport_error(req, "400 Bad Request", "MCP-Protocol-Version required");

    // Streamable HTTP accepts notifications with 202 and no body. There is deliberately no session
    // state to mutate; notifications/initialized is accepted in the same way as any valid notice.
    if (r.notification) {
        httpd_resp_set_status(req, "202 Accepted");
        return httpd_resp_send(req, nullptr, 0);
    }

    if (r.error) {
        // Parse/Request failures are malformed HTTP inputs. Method/param/tool errors are valid
        // JSON-RPC calls and therefore ride in a normal application/json response.
        if (r.error == -32700 || r.error == -32600)
            httpd_resp_set_status(req, "400 Bad Request");
        const std::string response = mcp_error(r.id_raw, r.error, mcp_error_message(r));
        return http_send_json(req, response.c_str());
    }

    std::string response;
    mcp_result_begin(response, r.id_raw);
    switch (r.method) {
        case McpMethod::Initialize:
            response += mcp_initialize_result(r.protocol_version,
                                              esp_app_get_description()->version);
            break;
        case McpMethod::Ping:
            response += "{}";
            break;
        case McpMethod::ToolsList:
            response += mcp_tools_list_result();
            break;
        case McpMethod::ToolsCall:
            if (r.tool == "get_status") {
                mcp_tool_result_begin(response, "Current device and heat-pump status.");
                std::string suffix;
                mcp_tool_result_end(suffix);
                mcp_result_end(suffix);
                return http_send_status_json(req, response, suffix, false);
            } else if (r.tool == "get_ota_info") {
                mcp_tool_result_begin(
                    response,
                    "Signed HTTP upload for explicitly authorized local tests on the dev channel.");
                mcp_append_ota_info(response, config_ota_channel() == OtaChannel::Dev, ota_busy());
                mcp_tool_result_end(response);
                break;
            } else {
                // The complete reference-profile values object is larger than the target's normal
                // largest contiguous heap block. Keep only the small JSON-RPC framing strings here;
                // http_send_values_json() streams the structuredContent through the same bounded
                // serializer as GET /values.
                mcp_tool_result_begin(response, "Current decoded heat-pump readings.");
                std::string suffix;
                mcp_tool_result_end(suffix);
                mcp_result_end(suffix);
                return http_send_values_json(req, response, suffix);
            }
        default:
            response += "{}";  // unreachable: mcp_parse maps an unknown method to -32601
            break;
    }
    mcp_result_end(response);
    return http_send_json(req, response.c_str());
}

static esp_err_t mcp_get(httpd_req_t* req) {
    // Human HTML help and an MCP event-stream request share the URL. This server has no SSE;
    // refuse clients asking for that transport instead of returning an HTML protocol response.
    const size_t accept_len = httpd_req_get_hdr_value_len(req, "Accept");
    if (accept_len) {
        char accept[192];
        if (accept_len >= sizeof(accept) ||
            httpd_req_get_hdr_value_str(req, "Accept", accept, sizeof(accept)) != ESP_OK)
            return mcp_transport_error(req, "400 Bad Request", "Invalid Accept header");
        if (http_accepts_media_type(accept, "text/event-stream") &&
            !http_accepts_media_type(accept, "text/html")) {
            httpd_resp_set_status(req, "405 Method Not Allowed");
            httpd_resp_set_hdr(req, "Allow", "POST");
            return httpd_resp_send(req, nullptr, 0);
        }
    }
    // One URL, method-selected: a person gets local setup help; an MCP client POSTs the protocol.
    // The static page has no external assets or network activity. Inline CSS/JS is unavoidable
    // because the asset is deliberately one pre-gzipped response in flash.
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_set_hdr(req, "X-Content-Type-Options", "nosniff");
    httpd_resp_set_hdr(req, "X-Frame-Options", "DENY");
    httpd_resp_set_hdr(req, "Referrer-Policy", "no-referrer");
    httpd_resp_set_hdr(req, "Content-Security-Policy",
                       "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                       "connect-src 'none'; img-src 'self' data:; base-uri 'none'; form-action 'none'");
    return http_send_gzip(req, "text/html", mcp_html_gz_start, mcp_html_gz_end);
}

void http_register_mcp(httpd_handle_t s, HttpSurface surface) {
    // MCP is trusted-LAN only — never exposed on the open setup AP (F01).
    http_register_on(s, surface, "/mcp", HTTP_POST, mcp_post);
    http_register_on(s, surface, "/mcp", HTTP_GET, mcp_get);
}

} // namespace daik
