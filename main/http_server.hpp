#pragma once
// esp_http_server on :80. Every handler runs under the handle_all try/catch OOM guard (returns
// 503 instead of crashing — memory is the binding constraint). Route registration is split
// across http_status.cpp (GET UI/status/values/models/diag/scan), http_config.cpp (POST
// /set_*), http_ota.cpp (/ota/*) and mcp_server.cpp (/mcp).

#include "esp_http_server.h"
#include "logic/http_surface.hpp"

namespace daik {

void           http_start();
bool           http_stop();
httpd_handle_t http_server_handle();
bool           http_recovery_ready(HttpSurface expected_surface) noexcept;

} // namespace daik
