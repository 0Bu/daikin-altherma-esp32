#!/usr/bin/env python3
"""Fail when measured ESP32-S3 stack frames exceed reviewed budgets.

The check consumes demangled Xtensa objdump output. It deliberately names the
high-risk paths instead of pretending a static call graph can resolve function
pointers, callbacks, or compiler-generated thunks. Missing required symbols fail
closed, so an optimizer or rename cannot silently disable the gate.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from typing import Any


REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "tools/stack"))
import heater_context as heater_stack
import stop_observation as stop_stack
from packed_config import CONFIG_PACKED_SYMBOLS, restore_packed_config, self_test as packed_config_self_test
DEFAULT_BUDGETS = REPO / "tools/stack/budgets.json"
FUNCTION_RE = re.compile(r"^\s*([0-9a-fA-F]+)\s+<(.+)>:\s*$")
INSTRUCTION_RE = re.compile(r"^\s*([0-9a-fA-F]+):\s+([0-9a-fA-F]+)(?:\s+(.*))?$")
SECTION_RE = re.compile(r"^Disassembly of section .+:$")
STACK_MOVSP_RE = re.compile(r"movsp\s+a1,")
# Only these reviewed functions may use objdump's packed-word rendering, which appears where the
# link leaves a body without .xt.prop instruction coverage. A symbol's first instruction must
# still be at its entry address and contain the Xtensa ENTRY opcode. The four first-party entries
# from mqtt_ha.cpp, mcp_post and dns_task render this way in some link layouts; the packed word
# carries the same ENTRY immediate as the decoded `entry` of an unpacked link (32 bytes, 48 for
# mqtt_enqueue_id, 1264 for mcp_post, 608 for dns_task), and each stays within its separate first-
# frame budget in tools/stack/budgets.json. A packed body hides any `movsp a1` from
# validate_dynamic_stack; none of the ten uses alloca or a variable-length array.
PACKED_ENTRY_SYMBOLS = frozenset({
    'esp_http_client_open',
    'esp_http_client_connect',
    'esp_http_client_fetch_headers',
    'esp_http_client_read',
    'lwip_shutdown',
    'netconn_shutdown',
    'httpd_recv_with_opt',
    'httpd_recv',
    'httpd_resp_send',
    'httpd_resp_send_chunk',
    'httpd_default_send',
    'httpd_req_recv',
    'httpd_req_async_handler_begin',
    'httpd_req_async_handler_complete',
    'mbedtls_psa_rsa_import_key',
    '_ZN4daikL15mqtt_enqueue_idERKNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEEPKciii$constprop$0$isra$0',
    '__wrap_mbedtls_ssl_handshake_client_step',
    '__wrap_mbedtls_ssl_read',
    '__wrap_mbedtls_ssl_write',
    '__wrap_mbedtls_ssl_write_client_hello',
    '_lock_acquire',
    '_read_r',
    '_ws_write$constprop$0',
    'add_sub_mpi',
    'aes_crypt_ecb_wrap',
    'cJSON_Delete',
    'cJSON_ParseWithLengthOpts',
    'calculate_rinv',
    'calloc',
    'ccm_auth_crypt',
    'void daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)',
    'daik::discovery_owner_block()',
    'daik::do_detect(httpd_req*)',
    'daik::dwell_forget()',
    'daik::http_send_values_json(httpd_req*, std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >)',
    'daik::dns_task(void*)',
    'daik::dwell_forget()',
    'daik::mcp_post(httpd_req*)',
    'daik::reboot_soon()',
    'daik::request_periodic_discovery_retirement()',
    'daik::retirement_store_note(unsigned long, char const*)',
    'ecp_add_mixed',
    'ecp_double_jac',
    'ecp_mul_comb_after_precomp$isra$0',
    'ecp_mul_restartable_internal$isra$0',
    'esp_aes_acquire_hardware',
    'esp_aes_cipher_update',
    'esp_aes_crypt_cbc',
    'esp_aes_crypt_ctr',
    'esp_aes_crypt_ecb',
    'esp_aes_dma_start',
    'esp_aes_gcm_auth_decrypt',
    'esp_aes_gcm_crypt_and_tag',
    'esp_aes_gcm_update',
    'esp_aes_process_dma',
    'esp_cache_get_alignment',
    'esp_clk_apb_freq',
    'esp_clk_cpu_freq',
    'esp_crt_check_signature',
    'esp_crt_verify_callback',
    'esp_crypto_aes_gcm_decrypt',
    'esp_crypto_sha_aes_lock_acquire',
    'esp_crypto_shared_gdma_start_axi_ahb',
    'esp_fill_random',
    'esp_heap_adjust_alignment_to_hw',
    'esp_hmac_compute_transparent',
    'esp_hmac_setup_transparent',
    'esp_log_timestamp',
    'esp_mbedtls_handshake',
    'esp_mbedtls_read',
    'esp_mbedtls_write',
    'esp_mqtt_client_publish',
    'esp_mqtt_client_enqueue',
    'esp_mqtt_client_subscribe_multiple',
    'esp_mqtt_client_subscribe_single',
    'esp_mqtt_client_unsubscribe',
    'esp_mqtt_task',
    'esp_mqtt_write',
    'esp_random',
    'esp_sha256_driver_compute',
    'esp_sha256_finish',
    'esp_sha256_update',
    'esp_sha512_driver_compute',
    'esp_sha512_finish',
    'esp_sha512_update',
    'esp_sha_acquire_hardware',
    'esp_sha_dma',
    'esp_sha_dma_start',
    'esp_sha_hash_compute',
    'esp_tls_conn_new_sync',
    'esp_tls_conn_read',
    'esp_tls_conn_write',
    'esp_tls_low_level_conn',
    'esp_transport_connect',
    'esp_transport_read',
    'esp_transport_read_exact_size',
    'esp_transport_read_internal',
    'esp_transport_write',
    'gcm_mask',
    'gdma_new_ahb_channel',
    'heap_caps_aligned_alloc',
    'heap_caps_aligned_calloc',
    'lock_init_generic',
    'lwip_read',
    'lwip_read_r_wrapper',
    'lwip_recv_tcp',
    'lwip_recvfrom',
    'lwip_send',
    'lwip_write',
    'lwip_write_r_wrapper',
    'mbedtls_aes_crypt_ecb',
    'mbedtls_calloc',
    'mbedtls_ccm_auth_decrypt',
    'mbedtls_ccm_update',
    'mbedtls_cipher_update',
    'mbedtls_ecdsa_verify',
    'mbedtls_ecdsa_verify_restartable',
    'mbedtls_ecp_group_load',
    'mbedtls_ecp_mul',
    'mbedtls_ecp_mul_restartable',
    'mbedtls_ecp_mul_shortcuts$isra$0',
    'mbedtls_ecp_muladd_restartable',
    'mbedtls_gcm_auth_decrypt',
    'mbedtls_gcm_crypt_and_tag',
    'mbedtls_gcm_update',
    'mbedtls_mpi_add_abs',
    'mbedtls_mpi_add_mpi',
    'mbedtls_mpi_copy',
    'mbedtls_mpi_div_mpi',
    'mbedtls_mpi_exp_mod',
    'mbedtls_mpi_exp_mod_unsafe',
    'mbedtls_mpi_fill_random',
    'mbedtls_mpi_grow',
    'mbedtls_mpi_mod_mpi',
    'mbedtls_mpi_mul_int',
    'mbedtls_mpi_mul_mod',
    'mbedtls_mpi_mul_mpi',
    'mbedtls_mpi_random',
    'mbedtls_mpi_sub_int',
    'mbedtls_mpi_sub_mpi',
    'mbedtls_net_recv',
    'mbedtls_net_send',
    'mbedtls_pk_ecc_set_pubkey',
    'mbedtls_pk_parse_subpubkey',
    'mbedtls_pk_verify_ext',
    'mbedtls_psa_aead_decrypt',
    'mbedtls_psa_ecdsa_verify_hash',
    'mbedtls_psa_ecp_export_key',
    'mbedtls_psa_ecp_export_public_key',
    'mbedtls_psa_ecp_generate_key',
    'mbedtls_psa_ecp_import_key',
    'mbedtls_psa_external_get_random',
    'mbedtls_psa_get_random',
    'mbedtls_psa_key_agreement_ecdh',
    'mbedtls_psa_rsa_verify_hash',
    'mbedtls_rsa_pkcs1_verify',
    'mbedtls_rsa_public',
    'mbedtls_rsa_rsassa_pkcs1_v15_verify',
    'mbedtls_rsa_rsassa_pss_verify_ext',
    'mbedtls_ssl_decrypt_buf',
    'mbedtls_ssl_derive_keys',
    'mbedtls_ssl_fetch_input',
    'mbedtls_ssl_finish_handshake_msg',
    'mbedtls_ssl_flush_output',
    'mbedtls_ssl_handshake',
    'mbedtls_ssl_handshake_client_step',
    'mbedtls_ssl_handshake_step',
    'mbedtls_ssl_parse_certificate',
    'mbedtls_ssl_read',
    'mbedtls_ssl_read_record',
    'mbedtls_ssl_renegotiate',
    'mbedtls_ssl_start_renegotiation',
    'mbedtls_ssl_verify_certificate',
    'mbedtls_ssl_write',
    'mbedtls_ssl_write_client_hello',
    'mbedtls_ssl_write_handshake_msg_ext',
    'mbedtls_ssl_write_record',
    'mbedtls_x509_crt_parse_der_internal',
    'mbedtls_x509_crt_parse_der_nocopy',
    'mbedtls_x509_crt_verify_restartable',
    'mpi_mult_mpi_overlong$isra$0',
    'mqtt_client_enqueue_publish',
    'mqtt_message_receive',
    'mqtt_msg_publish',
    'outbox_enqueue',
    'netconn_apimsg',
    'netconn_recv_data_tcp',
    'netconn_recv_tcp_pbuf_flags',
    'netconn_write_partly',
    'netconn_write_vectors_partly',
    'parse_string',
    'parse_value',
    'psa_aead_decrypt',
    'psa_cipher_update',
    'psa_driver_wrapper_export_public_key',
    'psa_driver_wrapper_import_key',
    'psa_driver_wrapper_mac_compute',
    'psa_export_public_key',
    'psa_export_public_key_internal',
    'psa_generate_key',
    'psa_generate_key_custom',
    'psa_generate_key_internal',
    'psa_generate_random',
    'psa_generate_random_internal',
    'psa_import_key',
    'psa_import_key_into_slot',
    'psa_key_agreement_raw_builtin',
    'psa_key_derivation_output_bytes',
    'psa_mac_setup',
    'psa_mac_verify_setup',
    'psa_raw_key_agreement',
    'psa_verify_hash',
    'psa_verify_hash_builtin',
    'pthread_setspecific',
    'pvPortMalloc',
    'read',
    'ssl_check_ctr_renegotiate',
    'ssl_connect',
    'ssl_read',
    'ssl_write',
    'sys_mbox_post',
    'sys_thread_sem_get',
    'sys_thread_sem_init',
    'tcpip_send_msg_wait_sem',
    'tls_prf_generic',
    'tls_prf_sha256',
    'tls_prf_sha384',
    'ws_connect',
    'ws_read',
    'ws_write',
    'x509_crt_verify_restartable_ca_cb$constprop$0$isra$0',
    'xQueueCreateMutex',
    'xQueueGenericCreate',
    'xTaskGetTickCountFromISR',
})
PACKED_ENTRY_SYMBOLS = PACKED_ENTRY_SYMBOLS | CONFIG_PACKED_SYMBOLS
SDK_TLS_LIMIT = 4608
SDK_TLS_ROM = 192
SDK_TRANSPORT_PREFIX_LIMIT = 880
SDK_TLS_PROFILES = frozenset({
    "certificate_ecdsa", "certificate_rsa_pss_adding", "certificate_rsa_pss_recursive",
    "certificate_rsa_v15_adding", "certificate_rsa_v15_recursive",
    "certificate_ecdsa_subtract", "ecdhe_generate_key", "ecdhe_export_public", "ecdhe_shared_secret",
    "record_ccm", "record_gcm_software", "prf_hmac_sha256",
    'ecdhe_rng_cpu',
    'ecdhe_rng_apb',
    'certificate_der_import',
    'record_gcm_hardware',
    'record_cbc_dma',
    'record_gcm_descriptor',
    'prf_hmac_sha384',
    'prefix_initial_wss',
    'prefix_wss_read',
    'prefix_wss_upgrade_read',
    'prefix_wss_write',
    'prefix_wss_upgrade_write',
    'bio_recv',
    'bio_recv_specific', 'bio_send', 'bio_send_ipc',
    'prf_dma_sha256',
    'prf_dma_sha384',
    'record_cbc_hmac_sha256',
    'record_cbc_hmac_sha384',
})
SDK_RECURSION_SYMBOLS = {
    "mpi_mult_mpi_overlong": "mpi_mult_mpi_overlong$isra$0",
    "ecp_mul_restartable_internal": "ecp_mul_restartable_internal$isra$0",
    "ecp_mul_comb_after_precomp": "ecp_mul_comb_after_precomp$isra$0",
    "x509_crt_verify_restartable_ca_cb": "x509_crt_verify_restartable_ca_cb$constprop$0$isra$0",
}
HTTP_STACK_RE = re.compile(r"\bcfg\.stack_size\s*=\s*([0-9]+)\s*;")
ENTRY_RE = re.compile(r"\bentry\s+a1,\s*(0x[0-9a-fA-F]+|[0-9]+)\b")
RULE_NAME_RE = re.compile(r"^[a-z][a-z0-9_]*$")
RETIRED_DOUBLE_FORMATTERS = ("__gnu_cxx::__to_xstring<", "std::__cxx11::to_string(double)")
INTEGER_APPEND_SYMBOL = (
    "daik::json_append_integer_field_impl(std::__cxx11::basic_string<char, std::char_traits<char>, "
    "std::allocator<char> >&, std::basic_string_view<char, std::char_traits<char> >, "
    "unsigned long long, bool, bool)")
INTEGER_LENGTH_SYMBOL = (
    "unsigned int std::__detail::__to_chars_len<unsigned long long>(unsigned long long, int)")
INTEGER_DIGITS_SYMBOL = (
    "void std::__detail::__to_chars_10_impl<unsigned long long>(char*, unsigned int, unsigned long long)")
INTEGER_TO_CHARS_SYMBOL = (
    "std::to_chars_result std::__detail::__to_chars_10<unsigned long long>(char*, char*, unsigned long long)")
INTEGER_FUSED_FRAME = 240
INTEGER_BUILDERS = {
    "daik::build_heartbeat_json[abi:cxx11](daik::HeartbeatFields const&, unsigned int)": 41,
}
STATUS_HEALTH_NUMBER_SYMBOL = (
    "daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >"
    "(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)"
    "::{lambda(char const*, int)\x231}::operator()(char const*, int) const")
STATUS_UNSIGNED_NUMBER_SYMBOL = (
    "void daik::append_json_uint<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >"
    "(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, unsigned long long)")
TASK_ALLOCATIONS = {
    "httpd": ("main/http_server.cpp", r"\bcfg\.stack_size\s*=\s*([0-9]+)\s*;"),
    "main": ("sdkconfig.defaults", r"(?m)^CONFIG_ESP_MAIN_TASK_STACK_SIZE=([0-9]+)$"),
    "mqtt": ("main/mqtt_ha.cpp", r'xTaskCreate\s*\(\s*mqtt_task,\s*"mqtt_pub",\s*([0-9]+)\s*,'),
    "sdk_mqtt": ("main/mqtt_ha.cpp", r"\bcfg\.task\.stack_size\s*=\s*([0-9]+)\s*;"),
    "poll": ("main/hp_poll.cpp", r'xTaskCreate\s*\(\s*poll_task,\s*"hp_poll",\s*([0-9]+)\s*,'),
    "modbus": ("main/hp_modbus.cpp", r'xTaskCreate\s*\(\s*mb_task,\s*"hp_modbus",\s*([0-9]+)\s*,'),
    "syslog": ("main/syslog.cpp", r'"syslog_task",\s*([0-9]+)\s*,'),
    "env3": ("main/env3.cpp", r'xTaskCreate\s*\(\s*task,\s*"env3",\s*([0-9]+)\s*,'),
    "led": ("main/status_led.cpp", r'xTaskCreate\s*\(\s*status_led_task,\s*"status_led",\s*([0-9]+)\s*,'),
    "button": ("main/recovery_button.cpp", r'xTaskCreate\s*\(\s*button_task,\s*"recovery_btn",\s*([0-9]+)\s*,'),
    "wifi": ("main/wifi.cpp", r'xTaskCreate\s*\(\s*wifi_watchdog_task,\s*"wifi_wd",\s*([0-9]+)\s*,'),
    "eth": ("main/net.cpp", r'xTaskCreate\s*\(\s*eth_fallback_task,\s*"eth_fb",\s*([0-9]+)\s*,'),
    "dns": ("main/captive_dns.cpp", r'xTaskCreate\s*\(\s*dns_task,\s*"captive_dns",\s*([0-9]+)\s*,'),
    "ota": ("main/ota_update.cpp", r'xTaskCreateStatic\s*\(\s*ota_task,\s*"ota",\s*(kTaskStack)\s*,'),
    "ota_health": ("main/ota_update.cpp", r'xTaskCreateStatic\s*\(\s*health_gate_task,\s*"ota_health",\s*(kHealthTaskStack)\s*,'),
    "deadline": ("main/http_deadline.cpp", r'xTaskCreateStatic\s*\(\s*socket_deadline_watchdog_task,\s*"http_abs_dl",\s*(kWatchdogStackBytes)\s*,'),
}
SHUTDOWN_HTTP_CALLERS = {
    "wifi": "config_wifi", "mqtt": "config_mqtt", "syslog": "config_syslog",
    "ntp": "config_ntp", "board": "config_board", "env3": "config_env3",
}
SHUTDOWN_CALLERS = {
    **{f"httpd_shutdown_{name}": [symbol, "config_document", "http_reboot", "sdk_restart"]
       for name, symbol in SHUTDOWN_HTTP_CALLERS.items()},
    "poll_shutdown": ["poll_task", "heap_guard", "sdk_restart"],
    "eth_shutdown": ["eth_task", "sdk_restart"],
    "ota_shutdown": ["ota_task", "ota_activate", "sdk_restart"],
    "ota_health_shutdown": ["ota_health_task", "sdk_restart"],
}
SDK_PUBLIC_FILES = (
    "esp_http_client/esp_http_client.c",
    "app_update/esp_ota_ops.c",
    "bootloader_support/src/esp_image_format.c",
    "bootloader_support/src/secure_boot_v2/secure_boot_signatures_app.c",
    "bootloader_support/src/secure_boot_v2/secure_boot_rsa_signature.c",
    "esp_http_server/src/httpd_txrx.c",
    "mbedtls/mbedtls/tf-psa-crypto/include/psa/crypto_sizes.h",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/psa_crypto_rsa.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/psa_crypto_ecp.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/rsa.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/ecp.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/bignum.c",
    "mbedtls/mbedtls/library/ssl_msg.c",
    "mbedtls/mbedtls/library/ssl_tls.c",
    "mbedtls/mbedtls/library/ssl_tls12_client.c",
    "mbedtls/mbedtls/library/x509_crt.c",
    "mbedtls/port/bignum/esp_bignum.c",
    "mbedtls/port/include/mbedtls/esp_config.h",
    "mbedtls/port/esp_mem.c",
    "mbedtls/port/dynamic/esp_mbedtls_dynamic_impl.c",
    "mbedtls/esp_crt_bundle/esp_crt_bundle.c",
    "esp-tls/esp_tls_mbedtls.c",
    "tcp_transport/transport_ssl.c", "tcp_transport/transport_ws.c",
    "tcp_transport/transport.c", "esp-tls/esp_tls.c",
    "esp_driver_i2c/i2c_master.c", "esp_driver_i2c/include/driver/i2c_types.h",
    "esp_driver_i2c/i2c_private.h",
    "mbedtls/mbedtls/library/ssl_ciphersuites.c", "mbedtls/mbedtls/library/ssl_misc.h",
    "mbedtls/mbedtls/library/x509.c",
    "mbedtls/mbedtls/tf-psa-crypto/core/psa_crypto.c",
    "mbedtls/mbedtls/tf-psa-crypto/core/psa_crypto_random.c",
    "mbedtls/mbedtls/tf-psa-crypto/core/psa_crypto_driver_wrappers_no_static.c",
    "mbedtls/mbedtls/tf-psa-crypto/extras/pk_ecc.c",
    "mbedtls/mbedtls/tf-psa-crypto/extras/pkparse.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/ecdsa.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/psa_crypto_aead.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/psa_crypto_mac.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/psa_crypto_cipher.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/cipher.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/ccm.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/gcm.c",
    "mbedtls/port/esp_hardware.c",
    "mbedtls/port/psa_driver/esp_mac/psa_crypto_driver_esp_hmac_transparent.c",
    "mbedtls/port/psa_driver/esp_aes/psa_crypto_driver_esp_aes.c",
    "mbedtls/port/aes/esp_aes.c", "mbedtls/port/aes/esp_aes_gcm.c",
    "mbedtls/port/aes/dma/esp_aes_dma_core.c",
    "esp_hw_support/hw_random.c", "esp_hw_support/heap_align_hw.c",
    "heap/heap_caps_base.c", "esp_security/src/esp_crypto_lock.c",
    "mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/src/cipher_wrap.c",
    "mbedtls/port/psa_driver/esp_sha/psa_crypto_driver_esp_sha.c",
    "mbedtls/port/psa_driver/esp_sha/core/psa_crypto_driver_esp_sha256.c",
    "mbedtls/port/psa_driver/esp_sha/core/psa_crypto_driver_esp_sha512.c",
    "mbedtls/port/sha/esp_sha.c", "mbedtls/port/sha/core/esp_sha_gdma_impl.c",
    "mbedtls/port/aes/dma/esp_aes_gdma_impl.c", "mbedtls/port/crypto_shared_gdma/esp_crypto_shared_gdma.c",
    "esp_libc/src/locks.c", "freertos/heap_idf.c",
    "freertos/FreeRTOS-Kernel/queue.c", "freertos/FreeRTOS-Kernel/tasks.c",
    "esp_driver_dma/src/gdma.c",
    "mbedtls/port/net_sockets.c", "lwip/lwip/src/api/sockets.c",
    "lwip/lwip/src/api/api_lib.c", "lwip/lwip/src/api/tcpip.c",
    "lwip/port/freertos/sys_arch.c", "mbedtls/port/sha/core/sha.c",
    "vfs/vfs.c", "vfs/vfs_calls.c", "lwip/port/esp32xx/vfs_lwip.c",
    "pthread/pthread.c", "pthread/pthread_local_storage.c",
    "esp_system/esp_system.c",
    "nvs_flash/src/nvs_api.cpp", "nvs_flash/src/nvs_storage.cpp",
    "nvs_flash/src/nvs_storage.hpp", "nvs_flash/src/nvs_page.cpp",
    "nvs_flash/src/nvs_page.hpp", "nvs_flash/src/nvs_pagemanager.cpp",
    "nvs_flash/src/nvs_pagemanager.hpp", "nvs_flash/src/nvs_partition.cpp",
    "nvs_flash/src/nvs_partition.hpp", "nvs_flash/src/nvs_partition_manager.cpp",
    "nvs_flash/src/nvs_handle_simple.cpp", "nvs_flash/src/nvs_handle_simple.hpp",
    "nvs_flash/src/nvs_memory_management.hpp", "esp_partition/partition.c",
    "spi_flash/esp_flash_api.c", "spi_flash/spi_flash_chip_generic.c",
    "spi_flash/spi_flash_chip_winbond.c", "spi_flash/memspi_host_driver.c",
    "spi_flash/spi_flash_os_func_app.c",
)
SDK_MQTT_FILES = ("mqtt_client.c", "lib/mqtt_outbox.c", "lib/mqtt_msg.c")
SDK_PUBLIC_MACROS = (
    "CONFIG_ESP_MAIN_TASK_STACK_SIZE", "CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG",
    "CONFIG_LOG_VERSION", "CONFIG_LOG_DEFAULT_LEVEL",
    "CONFIG_MBEDTLS_INTERNAL_MEM_ALLOC", "CONFIG_MBEDTLS_CUSTOM_MEM_ALLOC",
    "CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC", "CONFIG_MBEDTLS_SSL_RENEGOTIATION",
    "CONFIG_MBEDTLS_HARDWARE_MPI", "CONFIG_MBEDTLS_LARGE_KEY_SOFTWARE_MPI",
    "CONFIG_MBEDTLS_MPI_USE_INTERRUPT", "CONFIG_MBEDTLS_MPI_INTERRUPT_LEVEL",
    "CONFIG_MBEDTLS_ECP_C", "CONFIG_MBEDTLS_ECP_DP_SECP521R1_ENABLED",
    "CONFIG_MBEDTLS_ECP_NIST_OPTIM", "CONFIG_MBEDTLS_ECDSA_C",
    "CONFIG_MBEDTLS_SSL_PROTO_TLS1_2", "CONFIG_MBEDTLS_SSL_PROTO_TLS1_3",
    "CONFIG_MBEDTLS_DYNAMIC_BUFFER", "CONFIG_MBEDTLS_CERTIFICATE_BUNDLE",
    "CONFIG_MBEDTLS_CERTIFICATE_BUNDLE_CROSS_SIGNED_VERIFY",
    "CONFIG_MBEDTLS_X509_TRUSTED_CERT_CALLBACK",
    "CONFIG_MBEDTLS_CIPHER_MODE_CFB", "CONFIG_MBEDTLS_CIPHER_MODE_OFB",
    "CONFIG_MBEDTLS_CIPHER_MODE_XTS", "CONFIG_MBEDTLS_X509_CRL_PARSE_C",
    "CONFIG_MBEDTLS_PKCS5_C", "CONFIG_MBEDTLS_PK_PARSE_EC_EXTENDED",
    "CONFIG_MBEDTLS_SSL_MAX_FRAGMENT_LENGTH", "CONFIG_MBEDTLS_SSL_ALL_ALERT_MESSAGES",
    "CONFIG_MBEDTLS_SSL_IN_CONTENT_LEN", "CONFIG_MBEDTLS_SSL_OUT_CONTENT_LEN",
    "CONFIG_MBEDTLS_DHM_C", "CONFIG_MBEDTLS_KEY_EXCHANGE_PSK",
    "CONFIG_MBEDTLS_KEY_EXCHANGE_ECDHE_PSK", "CONFIG_MBEDTLS_KEY_EXCHANGE_DHE_PSK",
    "CONFIG_MBEDTLS_KEY_EXCHANGE_RSA_PSK", "CONFIG_MBEDTLS_KEY_EXCHANGE_DHE_RSA",
    "CONFIG_MBEDTLS_KEY_EXCHANGE_ECJPAKE", "CONFIG_MBEDTLS_KEY_EXCHANGE_RSA",
    "CONFIG_MBEDTLS_KEY_EXCHANGE_ELLIPTIC_CURVE", "CONFIG_MBEDTLS_KEY_EXCHANGE_ECDHE_RSA",
    "CONFIG_MBEDTLS_KEY_EXCHANGE_ECDHE_ECDSA", "CONFIG_MBEDTLS_ECDH_C",
    "CONFIG_MBEDTLS_ECP_DP_SECP256R1_ENABLED", "CONFIG_MBEDTLS_ECP_DP_SECP384R1_ENABLED",
    "CONFIG_MBEDTLS_ECP_DP_SECP256K1_ENABLED", "CONFIG_MBEDTLS_ECP_DP_BP256R1_ENABLED",
    "CONFIG_MBEDTLS_ECP_DP_BP384R1_ENABLED", "CONFIG_MBEDTLS_ECP_DP_BP512R1_ENABLED",
    "CONFIG_MBEDTLS_ECP_DP_CURVE25519_ENABLED", "CONFIG_MBEDTLS_ECP_DP_CURVE448_ENABLED",
    "CONFIG_MBEDTLS_AES_C", "CONFIG_MBEDTLS_AES_FEWER_TABLES", "CONFIG_MBEDTLS_HARDWARE_AES", "CONFIG_MBEDTLS_AES_USE_INTERRUPT",
    "CONFIG_MBEDTLS_AES_INTERRUPT_LEVEL", "CONFIG_MBEDTLS_CIPHER_MODE_CBC",
    "CONFIG_MBEDTLS_GCM_C", "CONFIG_MBEDTLS_CCM_C", "CONFIG_MBEDTLS_CHACHA20_C",
    "CONFIG_MBEDTLS_CAMELLIA_C", "CONFIG_MBEDTLS_ARIA_C", "CONFIG_MBEDTLS_DES_C",
    "CONFIG_MBEDTLS_SHA1_C", "CONFIG_MBEDTLS_SHA256_C", "CONFIG_MBEDTLS_SHA384_C",
    "CONFIG_MBEDTLS_SHA512_C", "CONFIG_MBEDTLS_HARDWARE_SHA", "CONFIG_MBEDTLS_CTR_DRBG_C",
    "CONFIG_MBEDTLS_HMAC_DRBG_C", "CONFIG_MBEDTLS_RSA_C", "CONFIG_MBEDTLS_PKCS1_V15",
    "CONFIG_MBEDTLS_PKCS1_V21", "CONFIG_MBEDTLS_AES_HW_SMALL_DATA_LEN_OPTIM",
    "CONFIG_MBEDTLS_ECP_DP_SECP192R1_ENABLED", "CONFIG_MBEDTLS_ECP_DP_SECP224R1_ENABLED",
    "CONFIG_MBEDTLS_ECP_DP_SECP192K1_ENABLED", "CONFIG_MBEDTLS_ECP_DP_SECP224K1_ENABLED",
    "CONFIG_MBEDTLS_ECP_RESTARTABLE", "CONFIG_MBEDTLS_ECP_FIXED_POINT_OPTIM",
    "CONFIG_I2C_ISR_IRAM_SAFE",
    "CONFIG_LWIP_TCPIP_CORE_LOCKING", "CONFIG_LWIP_NETCONN_SEM_PER_THREAD",
    "CONFIG_NVS_ENCRYPTION", "CONFIG_NVS_ASSERT_ERROR_CHECK", "CONFIG_NVS_COMPATIBLE_PRE_V4_4",
    "CONFIG_SPI_FLASH_ROM_DRIVER_PATCH", "CONFIG_SPI_FLASH_VERIFY_WRITE",
    "CONFIG_SPI_FLASH_VERIFY_ERASE", "CONFIG_SPI_FLASH_WARN_SETTING_ZERO_TO_ONE",
    "CONFIG_SPI_FLASH_AUTO_SUSPEND", "CONFIG_SPI_FLASH_SOFTWARE_RESUME",
    "CONFIG_SPI_FLASH_WRITE_CHUNK_SIZE", "CONFIG_SPI_FLASH_YIELD_DURING_ERASE",
    "CONFIG_ESPTOOLPY_FLASHMODE_DIO", "CONFIG_ESPTOOLPY_FLASHMODE_OPI",
    "CONFIG_ESPTOOLPY_FLASHMODE_QIO",
)
INLINED_MQTT_HELPERS = (
    "publish_modbus_state", "publish_env3_state", "publish_env3_discovery",
    "service_periodic_discovery_retirement",
    "mqtt_retirement_record_make",
)
INLINED_DISCOVERY_HELPERS = (
    r"^daik::mqtt_discovery_payload_owned\(",
    r"^daik::discovery_owner_detail::(?:topic_owned|Parser::availability)\(",
)


class BudgetError(ValueError):
    """Disassembly or budget data cannot establish the required stack bound."""


def public_sdkconfig(header: Path) -> dict[str, int | None]:
    """Extract only the named public size/crypto macros; never return other header fields."""
    values: dict[str, int | None] = dict.fromkeys(SDK_PUBLIC_MACROS)
    seen: set[str] = set()
    try:
        with header.open(encoding="utf-8") as source:
            for line in source:
                match = re.match(r"\s*#define\s+(CONFIG_[A-Z0-9_]+)\s+(.+?)\s*$", line)
                if match is None or match.group(1) not in values:
                    continue
                name, value = match.groups()
                if name in seen or not re.fullmatch(r"(?:0x[0-9a-fA-F]+|[0-9]+)", value):
                    raise BudgetError(f"SDK public macro {name}: duplicate or non-integer definition")
                seen.add(name)
                values[name] = int(value, 0)
    except (OSError, UnicodeError) as exc:
        raise BudgetError(f"cannot extract public SDK configuration from {header}: {exc}") from exc
    return values


def validate_sdk_contract(budgets: dict[str, Any], components: Path, header: Path,
                          mqtt_root: Path | None = None) -> None:
    """Re-review changed SDK code or active build flags before reusing the TLS/ROM envelope."""
    for name in SDK_PUBLIC_FILES:
        try:
            digest = hashlib.sha256((components / name).read_bytes()).hexdigest()
        except OSError as exc:
            raise BudgetError(f"SDK source {name}: unavailable ({exc})") from exc
        if digest != budgets["sdk"]["source_sha256"][name]:
            raise BudgetError(f"SDK source {name}: reviewed fingerprint changed; source-bound budgets need review")
    mqtt_root = mqtt_root or REPO / "managed_components/espressif__mqtt"
    for name in SDK_MQTT_FILES:
        try:
            digest = hashlib.sha256((mqtt_root / name).read_bytes()).hexdigest()
        except OSError as exc:
            raise BudgetError(f"MQTT SDK source {name}: unavailable ({exc})") from exc
        if digest != budgets["sdk"]["mqtt_source_sha256"][name]:
            raise BudgetError(f"MQTT SDK source {name}: reviewed fingerprint changed; enqueue budgets need review")
    actual = public_sdkconfig(header)
    for name, expected in budgets["sdk"]["config_macros"].items():
        if actual[name] != expected:
            raise BudgetError(f"SDK public macro {name}: active build differs from reviewed configuration")
    if actual["CONFIG_ESP_MAIN_TASK_STACK_SIZE"] != budgets["tasks"]["main"]["stack_bytes"]:
        raise BudgetError("main task: active SDK stack allocation differs from source-bound budget")


def function_instructions(disassembly: str) -> dict[str, list[str]]:
    blocks: dict[str, list[str]] = {}
    current: list[str] | None = None
    for line in disassembly.splitlines():
        if SECTION_RE.match(line):
            current = None
            continue
        header = FUNCTION_RE.match(line)
        if header:
            current = blocks.setdefault(header.group(2), [])
        elif current is not None and (instruction := INSTRUCTION_RE.match(line)):
            current.append((instruction.group(3) or "").strip())
    return blocks


def validate_dynamic_stack(disassembly: str, frames: dict[str, int],
                           required: tuple[re.Pattern[str], ...]) -> None:
    """Bind the SDK I2C alloca caller; never treat ENTRY as its whole frame."""
    blocks = function_instructions(disassembly)
    if any(any(symbol in name for symbol in RETIRED_DOUBLE_FORMATTERS) for name in blocks):
        raise BudgetError("double formatter: retired dynamic conversion is linked")
    dynamic = [name for name, instructions in blocks.items()
               if any(STACK_MOVSP_RE.match(text) for text in instructions)
               and any(pattern.search(name) for pattern in required)]
    for name in dynamic:
        if name != "s_i2c_start_end_command":
            raise BudgetError(f"symbol {name}: unreviewed dynamic stack adjustment")
    if "s_i2c_start_end_command" in frames:
        body = "\n".join(blocks["s_i2c_start_end_command"])
        sequence = (
            r"addi\.n\s+a10,\s*a5,\s*15\nsrli\s+a10,\s*a10,\s*4\n"
            r"slli\s+a10,\s*a10,\s*4\nsub\s+a8,\s*a1,\s*a10\nmovsp\s+a1,\s*a8\n"
            r"s32i\.n\s+a9,\s*a7,\s*4\nsub\s+a8,\s*a1,\s*a10\n"
            r"mov\.n\s+a4,\s*a1\nmovsp\s+a1,\s*a8")
        lengths = re.findall(r"\bmovi(?:\.n)?\s+a5,\s*([0-9]+)\b", body)
        if (frames["s_i2c_start_end_command"] != 64 or lengths != ["1", "0", "2"]
                or len(re.findall(r"\bmovsp\s+a1,", body)) != 2 or not re.search(sequence, body)):
            raise BudgetError("I2C address formatter: ENTRY64 / 0..2 bytes / two align16 allocations changed")
        frames["s_i2c_start_end_command"] += 32


def exact_symbol_name(pattern: str) -> str:
    # JSON follows the existing audit-safe spelling of literal ELF lambda ordinals.
    return re.sub(r"\\(.)", r"\1", pattern[1:-1].replace(r"\x23", "#"))


def validate_integer_formatter(disassembly: str, frames: dict[str, int]) -> None:
    """Keep the uint64 decimal conversion and its two callers in the reviewed fixed paths."""
    blocks = function_instructions(disassembly)
    for name in blocks:
        if ("daik::json_append_integer_field" in name
                and name != INTEGER_APPEND_SYMBOL):
            raise BudgetError(f"integer formatter: newly outlined or cloned continuation {name}")
    if INTEGER_APPEND_SYMBOL not in blocks:
        return  # The required symbol inventory reports a missing helper.
    callers: dict[str, int] = {}
    for caller, instructions in blocks.items():
        for instruction in instructions:
            if f"<{INTEGER_APPEND_SYMBOL}>" not in instruction:
                continue
            if not re.match(r"call8\s", instruction):
                raise BudgetError("integer formatter: indirect helper reference requires review")
            callers[caller] = callers.get(caller, 0) + 1
    if callers != INTEGER_BUILDERS:
        raise BudgetError("integer formatter: reviewed builder caller counts changed")

    def calls(name: str) -> list[str]:
        result = []
        for index, instruction in enumerate(blocks.get(name, [])):
            if not re.match(r"call", instruction):
                continue
            direct = re.fullmatch(r"call8\s+[0-9a-f]+\s+<(.+)>", instruction)
            if direct:
                result.append(direct.group(1))
                continue
            indirect = re.fullmatch(r"callx8\s+(a[0-9]+)", instruction)
            previous = blocks[name][index - 1] if index else ""
            literal = re.fullmatch(
                r"l32r\s+" + (indirect.group(1) if indirect else "INVALID")
                + r",\s+[^\n]+\([0-9a-f]+\s+<(.+)>\)", previous)
            if indirect is None or literal is None:
                raise BudgetError(f"integer formatter: unreviewed call dispatch in {name}")
            result.append(literal.group(1))
        return result

    string = "std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >"
    digits_inlined = INTEGER_DIGITS_SYMBOL not in blocks
    digit_calls = ["memcpy", "__umoddi3", "__udivdi3"]
    expected = {
        INTEGER_APPEND_SYMBOL: [
            string + "::append(char const*, unsigned int)",
            "_ZNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEpLEPKc$isra$0",
            string + "::push_back(char)", string + "::append(char const*, unsigned int)",
            INTEGER_TO_CHARS_SYMBOL,
        ],
        INTEGER_TO_CHARS_SYMBOL: [INTEGER_LENGTH_SYMBOL] + (
            digit_calls if digits_inlined else [INTEGER_DIGITS_SYMBOL]),
        INTEGER_LENGTH_SYMBOL: ["__udivdi3"],
        INTEGER_DIGITS_SYMBOL: digit_calls,
    }
    for name, targets in expected.items():
        if name in blocks and calls(name) != targets:
            raise BudgetError(f"integer formatter: decimal/append/ROM continuation changed in {name}")
    helper = "\n".join(blocks[INTEGER_APPEND_SYMBOL])
    wrapper = "\n".join(blocks.get(INTEGER_TO_CHARS_SYMBOL, []))
    if digits_inlined and (frames.get(INTEGER_TO_CHARS_SYMBOL) != INTEGER_FUSED_FRAME
            or not re.search(r"movi\s+a12,\s*201\nmov\.n\s+a10,\s*a1\nadd\.n\s+a3,\s*a2,\s*a6\n"
                             r"l32r\s+a8,[^\n]+\(400011f4 <memcpy>\)\ncallx8\s+a8\b", wrapper)):
        raise BudgetError("integer formatter: inlined digits need the reviewed 240-byte frame and 201-byte copy")
    length_args = (r"or\s+a10,\s*a4,\s*a4\nor\s+a11,\s*a5,\s*a5\n"
                   if digits_inlined else r"[^\n]+\n")
    if (not re.search(r"movi(?:\.n)?\s+a12,\s*10\n" + length_args + r"call8\s+[0-9a-f]+\s+<"
                      + re.escape(INTEGER_LENGTH_SYMBOL) + r">", wrapper)
            or not re.search(r"addi\s+a11,\s*a1,\s*20\nor\s+a10,\s*a1,\s*a1\ncall8\s+[0-9a-f]+\s+<"
                             + re.escape(INTEGER_TO_CHARS_SYMBOL) + r">", helper)):
        raise BudgetError("integer formatter: decimal base / fixed 20-byte destination changed")
    stop_number = exact_symbol_name(stop_stack.SYMBOLS["stop_json_mqtt_number"]["pattern"])
    wrapper_callers = {}
    for caller, instructions in blocks.items():
        references = [line for line in instructions if "<" + INTEGER_TO_CHARS_SYMBOL + ">" in line]
        if references:
            if any(not re.fullmatch(r"call8\s+[0-9a-f]+\s+<" + re.escape(INTEGER_TO_CHARS_SYMBOL) + r">", line)
                   for line in references):
                raise BudgetError("integer formatter: unreviewed indirect charconv wrapper reference")
            wrapper_callers[caller] = len(references)
    if wrapper_callers != {INTEGER_APPEND_SYMBOL: 1, stop_number: 1}:
        raise BudgetError("integer formatter: exact append/MQTT wrapper caller inventory changed")


def validate_shutdown_inlining(disassembly: str, budgets: dict[str, Any]) -> None:
    """Bind omitted nominal helper frames to the measured task-level restart instructions."""
    blocks: dict[str, list[str]] = {}
    current = None
    for line in disassembly.splitlines():
        if header := FUNCTION_RE.match(line):
            current = header.group(2)
            blocks[current] = []
        elif current is not None:
            blocks[current].append(line)
    for name, lines in blocks.items():
        # run_update's chunk lambda is emitted separately, but it returns before the task's
        # restart. A nominal helper/cloned helper would need its own newly reviewed frame.
        nominal = ("{lambda" not in name
                   and re.search(r"\b(?:factory_reset|run_update|run_upload)\(", name))
        raw_clone = re.match(r"^_Z.*(?:13factory_reset|10run_update|10run_upload)E", name)
        if nominal or raw_clone:
            raise BudgetError(f"shutdown inlining: outlined helper {name} needs frame accounting")
        if ("{lambda" in name and any(part in name for part in ("run_update", "run_upload"))
                and any("<esp_restart" in line for line in lines)):
            raise BudgetError("shutdown inlining: update lambda now contains a restart")
    direct = re.compile(r"^\s*[0-9a-f]+:\s+[0-9a-f]+\s+call8\s+[0-9a-f]+\s+<esp_restart>\s*$")
    for key in ("button_task", "ota_activate"):
        pattern = re.compile(budgets["symbols"][key]["pattern"])
        matches = [lines for name, lines in blocks.items() if pattern.search(name)]
        if (len(matches) != 1
                or sum(bool(direct.match(line)) for line in matches[0]) != 1
                or sum("<esp_restart" in line for line in matches[0]) != 1):
            raise BudgetError(f"shutdown inlining: {key} must contain its sole direct restart")
    task = re.compile(budgets["symbols"]["ota_task"]["pattern"])
    activation = re.compile(budgets["symbols"]["ota_activate"]["pattern"])
    calls = []
    for caller, lines in blocks.items():
        for line in lines:
            target = re.search(r"<(.+)>", line)
            if target and activation.search(target[1]):
                if not task.search(caller) or not re.search(r"\bcall8\b", line):
                    raise BudgetError("shutdown inlining: activation has an unreviewed ELF caller")
                calls.append(line)
        if task.search(caller) and any("<esp_restart" in line for line in lines):
            raise BudgetError("shutdown inlining: OTA restart bypasses activation")
    if len(calls) != 2:
        raise BudgetError("shutdown inlining: both task transports must call measured activation")


def validate_poll_inlining(disassembly: str) -> None:
    """Keep sweep and detection embedded in poll_task, and defrost in its modeled callers."""
    for line in disassembly.splitlines():
        if header := FUNCTION_RE.match(line):
            name = header.group(2)
            nominal = re.match(r"^daik::(?:\(anonymous namespace\)::)?poll_(?:once|detect)\(", name)
            raw_clone = re.match(r"^_ZN4daik(?:12_GLOBAL__N_1)?L?(?:9poll_once|11poll_detect)E", name)
            if "{lambda" not in name and (nominal or raw_clone):
                raise BudgetError(f"poll inlining: outlined sweep {name} needs frame accounting")
            if re.search(r"DefrostStartTracker|defrost_start_route", name):
                raise BudgetError(f"defrost inlining: outlined helper {name} needs frame accounting")


def validate_status_numeric_calls(disassembly: str, budgets: dict[str, Any]) -> None:
    """Keep the outlined nullable-number helper on its sole serializer caller."""
    references: list[tuple[str, str]] = []
    current = None
    for line in disassembly.splitlines():
        if header := FUNCTION_RE.match(line):
            current = header.group(2)
        elif current is not None and "<" + STATUS_HEALTH_NUMBER_SYMBOL + ">" in line:
            references.append((current, line))
    serializer = re.compile(budgets["symbols"]["status_serializer"]["pattern"])
    direct = re.compile(r"^\s*[0-9a-f]+:\s+[0-9a-f]+\s+call8\s+[0-9a-f]+\s+<"
                        + re.escape(STATUS_HEALTH_NUMBER_SYMBOL) + r">\s*$")
    # All 37 source invocations remain distinct direct calls.
    if (len(references) != 37
            or any(not serializer.search(caller) or not direct.match(line)
                   for caller, line in references)):
        raise BudgetError("diagnosis numeric calls: 37 direct serializer calls require review")


@lru_cache(maxsize=4)
def _compiled_frame_patterns(patterns: tuple[str, ...]) -> tuple[re.Pattern[str], ...]:
    return tuple(re.compile(pattern) for pattern in patterns)


@lru_cache(maxsize=4)
def _frame_rule_matcher(patterns: tuple[str, ...]) -> Callable[[str], tuple[int, ...]]:
    compiled = _compiled_frame_patterns(patterns)

    @lru_cache(maxsize=8192)
    def match(name: str) -> tuple[int, ...]:
        # Recorded sizes and frame presence are read from each evaluator input, including mutants.
        return tuple(index for index, pattern in enumerate(compiled) if pattern.search(name))

    return match


def parse_frames(disassembly: str, budgets: dict[str, Any] | None = None) -> dict[str, int]:
    validate_poll_inlining(disassembly)
    stop_stack.validate_inlining(disassembly, BudgetError)
    heater_stack.validate_inlining(disassembly, BudgetError)
    if budgets is None:
        budgets = load_budgets(DEFAULT_BUDGETS)
    required = _compiled_frame_patterns(tuple(rule["pattern"] for rule in budgets["symbols"].values()))
    frames: dict[str, int] = {}
    current: str | None = None
    symbol_address = 0
    strict = False
    # Report every undecodable required prologue of one link at once; the parse still fails.
    undecodable: list[str] = []
    for line in disassembly.splitlines():
        if SECTION_RE.match(line):
            if current is not None and strict:
                raise BudgetError(f"symbol {current}: missing first prologue before section boundary")
            current = None
            strict = False
            continue
        header = FUNCTION_RE.match(line)
        if header:
            if current is not None and strict:
                raise BudgetError(f"symbol {current}: missing first prologue")
            current = header.group(2)
            symbol_address = int(header.group(1), 16)
            # Check symbol headers even when their first instruction is not recognized.
            if any(helper in current for helper in ("flash_build_for_service",
                                                    "cycling_run_journal_entry_valid",
                                                    "flash_index_cycling_page",
                                                    "flash_cycling_appended",
                                                    "flash_decode_cycling_group",
                                                    "cycling_trace_decode_part",
                                                    "flash_index_fault_page",
                                                    "flash_fault_appended",
                                                    "flash_decode_fault_page",
                                                    "fault_trace_encode_page")):
                raise BudgetError(f"cycling journal: unmodeled outlined helper {current}")
            for helper, key in (*CYCLING_TRACKED_HELPERS.items(), *FAULT_TRACKED_HELPERS.items()):
                if helper not in current:
                    continue
                matches = (re.search(r"\b" + helper + r"\b", current) or
                           (current.startswith("_Z") and f"{len(helper)}{helper}" in current))
                if matches and not re.fullmatch(budgets["symbols"][key]["pattern"], current):
                    raise BudgetError(f"cycling journal: unmodeled helper clone {current}")
            for name in INLINED_MQTT_HELPERS:
                if (re.match(r"^daik::(?:\(anonymous namespace\)::)?" + name + r"\(", current)
                        or re.match(r"^_Z[ZN]+4daik(?:12_GLOBAL__N_1)?L?"
                                    + str(len(name)) + name, current)):
                    raise BudgetError(f"symbol {current}: newly outlined MQTT continuation needs budget review")
            if any(re.match(pattern, current) for pattern in INLINED_DISCOVERY_HELPERS):
                raise BudgetError(f"symbol {current}: newly outlined discovery continuation needs budget review")
            if "{lambda" not in current and current.startswith((
                    "daik::logic::dhw_loss_aggregate(", "_ZN4daik5logic18dhw_loss_aggregate",
                    "daik::logic::checkup_apply_freshness(", "_ZN4daik5logic23checkup_apply_freshness")):
                raise BudgetError(f"symbol {current}: newly outlined diagnosis continuation needs budget review")
            if re.match(r"^parse_(?:array|object)(?:[.$]|$)", current):
                raise BudgetError(f"symbol {current}: out-of-line cJSON container needs budget review")
            if re.match(r"^(?:parse_value|parse_string|cJSON_Delete|cJSON_ParseWithLengthOpts)[.$]", current):
                raise BudgetError(f"symbol {current}: cloned cJSON recursion needs budget review")
            for base, reviewed in SDK_RECURSION_SYMBOLS.items():
                if re.match(re.escape(base) + r"(?:[.$]|$)", current) and current != reviewed:
                    raise BudgetError(f"symbol {current}: newly outlined SDK recursion needs budget review")
            strict = current in PACKED_ENTRY_SYMBOLS or any(p.search(current) for p in required)
            if strict and current in frames:
                raise BudgetError(f"duplicate required symbol {current}")
            continue
        if current is None:
            continue
        if strict:
            instruction = INSTRUCTION_RE.match(line)
            if not instruction:
                if re.match(r"^\s*[0-9a-fA-F]+:", line):
                    raise BudgetError(f"symbol {current}: truncated first prologue")
                continue
            if int(instruction.group(1), 16) != symbol_address:
                raise BudgetError(f"symbol {current}: first instruction is not at symbol address")
            mnemonic = (instruction.group(3) or "").strip()
            entry = ENTRY_RE.fullmatch(mnemonic)
            if entry:
                frame = int(entry.group(1), 0)
            elif (current in PACKED_ENTRY_SYMBOLS and len(instruction.group(2)) == 8 and
                  (not mnemonic or re.fullmatch(r"\.word\s+0x[0-9a-fA-F]{8}", mnemonic))):
                if current in CONFIG_PACKED_SYMBOLS:
                    raise BudgetError(f"symbol {current}: packed config needs complete ELF/body decoding")
                # Standard SDK objdump can print a packed word with no mnemonic; raw objdump
                # can label it .word. Decode only reviewed first words at their exact symbol
                # addresses. A later ENTRY cannot supply a bound.
                word = int(instruction.group(2), 16)
                raw24 = word & 0xFFFFFF
                if (mnemonic and word != int(mnemonic.split()[1], 16)) or raw24 & 0xFFF != 0x136:
                    raise BudgetError(f"symbol {current}: wrong packed first prologue")
                frame = (raw24 >> 12) * 8
            else:
                undecodable.append(f"symbol {current}: undecodable first prologue ({line.strip()})")
                current = None
                continue
            if frame == 0:
                raise BudgetError(f"symbol {current}: empty first stack frame")
            frames[current] = frame
            current = None
            continue
        entry = ENTRY_RE.search(line)
        if entry:
            frame = int(entry.group(1), 0)
            frames[current] = max(frame, frames.get(current, 0))
            current = None
    if current is not None and strict:
        raise BudgetError(f"symbol {current}: missing first prologue")
    if undecodable:
        raise BudgetError("; ".join(undecodable))
    validate_dynamic_stack(disassembly, frames, required)
    validate_integer_formatter(disassembly, frames)
    return frames


def validate_http_stack(budgets: dict[str, Any], source: str) -> None:
    matches = HTTP_STACK_RE.findall(source)
    if len(matches) != 1:
        raise BudgetError("HTTP stack must have one machine-readable cfg.stack_size literal")
    stack_size = int(matches[0])
    for name, rule in budgets["paths"].items():
        if name.startswith("httpd_") and rule["max_bytes"] > stack_size - 2048:
            raise BudgetError(f"path {name}: ceiling must retain 2048 B on HTTP stack {stack_size}")


def validate_status_diagnosis_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    """Keep diagnosis frames on their actual HTTP and MQTT callers."""
    report = ["http_send_status_json", "status_serializer", "checkup_report"]
    # Sealing calls the layout fingerprint and stored-record CRC sequentially. Both call
    # config_crc32_update, with a separate encoded-word frame only under the fingerprint.
    expire = ["cycling_expire", "cycling_seal"]
    expire_crc = [*expire, "cycling_crc", "history_config_crc"]
    expire_fingerprint = [*expire, "cycling_layout_fingerprint", "checkup_schema_crc",
                          "history_config_crc"]
    # Report descendants run sequentially. The pure chart builder and clock are also siblings
    # within the same locked snapshot, while the evaluator keeps its summarizer and evidence
    # classifier nested. Reuse the same aggregate and fold frames that the MQTT evidence uses.
    report_tails = {
        "checkup": expire_crc,
        "checkup_expire_fingerprint": expire_fingerprint,
        "checkup_aggregate": ["cycling_aggregate", "cycling_fold"],
        "checkup_evaluate": ["checkup_evaluate", "checkup_summarize", "checkup_evidence_name"],
        "checkup_dhw_progress": ["checkup_dhw_progress", "checkup_dhw_age"],
        # These two wrappers are inlined into the report. Only their outlined descendants add
        # stack below that frame.
        "checkup_dhw_fold": ["checkup_dhw_fold"],
        "checkup_freshness": ["checkup_summarize", "checkup_evidence_name"],
        "cycling_hours": ["checkup_cycling_hours_locked", "room_time_now"],
        "cycling_hours_builder": ["checkup_cycling_hours_locked", "checkup_cycling_hours_build"],
        "cycling_hours_anchor": ["checkup_cycling_hours_locked", "checkup_cycling_anchor"],
        "cycling_trace": ["cycling_trace_snapshot", "cycling_trace_emit", "cycling_trace_push",
                          "room_time_now"],
        "cycling_trace_clock": ["cycling_trace_snapshot", "cycling_run_wall_time", "room_time_now"],
        "defrost_start_fence": ["defrost_start_copy", "stop_stop_observation_suppressed"],
        "defrost_start_generation": ["defrost_start_copy", "defrost_poll_generation"],
        "checkup_fault_flags": ["fault_saved_flags", "fault_saved_window_flags"],
        "checkup_fault_flags_clock": ["fault_saved_flags", "room_time_now"],
        # Optional DHW output is caller-owned heap storage. The clock and monotonic reads
        # retain the projected-wall helper and its bracket. Clock-step invalidation retains
        # only the projected-wall helper because the bracket has already returned.
        "dhw_trace_expire": ["dhw_trace_copy", "dhw_trace_expire"],
        "dhw_trace_clock": ["dhw_trace_copy", "dhw_trace_wall_locked", "dhw_trace_wall",
                            "room_time_now"],
        "dhw_trace_monotonic": ["dhw_trace_copy", "dhw_trace_wall_locked", "dhw_trace_wall",
                                "dhw_trace_monotonic"],
        "dhw_trace_wall_step": ["dhw_trace_copy", "dhw_trace_wall_locked", "dhw_trace_barrier"],
        "dhw_trace_guard": ["dhw_trace_copy", "stop_atomic_bool_load"],
    }
    report_paths = {
        f"httpd_{transport}_{name}": [*prefix, *report, *tail]
        for name, tail in report_tails.items()
        for transport, prefix in (("direct", []), ("mcp", ["mcp_post"]))
    }
    # ENV III and circulation format one number at a time. Charge the nested decimal
    # conversion once, through the multiply/shift helper and its 128-bit multiply.
    status_decimal = ["http_send_status_json", "status_serializer", "status_fixed_double",
                      "sdk_snprintf", "sdk_vfprintf", "sdk_dtoa", "sdk_dtoa_mul_shift",
                      "sdk_dtoa_mul"]
    status_decimal_tail = status_decimal[2:]
    expected = {
        "httpd_mcp_status": ["mcp_post", *status_decimal],
        "httpd_direct_status": status_decimal,
        "httpd_mcp_status_gas_comparison": [
            "mcp_post", "http_send_status_json", "status_serializer",
            "status_gas_comparison_json", "status_g6", *status_decimal_tail,
        ],
        "httpd_direct_status_gas_comparison": [
            "http_send_status_json", "status_serializer",
            "status_gas_comparison_json", "status_g6", *status_decimal_tail,
        ],
        "httpd_mcp_status_working_figure": [
            "mcp_post", "http_send_status_json", "status_serializer",
            "status_working_figure_json", "working_figure_object_fields",
            "wf_emit_route", "wf_emit_g6", "status_json_output_write",
            "status_json_chunk_callback", "status_chunk_append",
            "sdk_http_chunk", *status_decimal[3:],
        ],
        "httpd_direct_status_working_figure": [
            "http_send_status_json", "status_serializer",
            "status_working_figure_json", "working_figure_object_fields",
            "wf_emit_route", "wf_emit_g6", "status_json_output_write",
            "status_json_chunk_callback", "status_chunk_append",
            "sdk_http_chunk", *status_decimal[3:],
        ],
        "httpd_mcp_status_working_figure_eval": [
            "mcp_post", "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", "working_figure_evaluate",
            "working_figure_evaluate_fold", "working_figure_lift_source",
            "working_figure_tariff_valid",
        ],
        "httpd_direct_status_working_figure_eval": [
            "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", "working_figure_evaluate",
            "working_figure_evaluate_fold", "working_figure_lift_source",
            "working_figure_tariff_valid",
        ],
        "httpd_mcp_status_working_figure_lock": [
            "mcp_post", "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", "mqtt_input_lock",
            "sdk_queue_sem_take", "sdk_queue_critical",
        ],
        "httpd_direct_status_working_figure_lock": [
            "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", "mqtt_input_lock",
            "sdk_queue_sem_take", "sdk_queue_critical",
        ],
        "httpd_mcp_status_working_figure_expire": [
            "mcp_post", "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", *expire_crc,
        ],
        "httpd_direct_status_working_figure_expire": [
            "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", *expire_crc,
        ],
        "httpd_mcp_status_working_figure_expire_fingerprint": [
            "mcp_post", "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", *expire_fingerprint,
        ],
        "httpd_direct_status_working_figure_expire_fingerprint": [
            "http_send_status_json", "status_serializer",
            "checkup_working_figure_status", *expire_fingerprint,
        ],
        **report_paths,
        "httpd_mcp_health_number": ["mcp_post", "http_send_status_json", "status_serializer",
                                    "status_health_number", "status_unsigned_number"],
        "httpd_direct_health_number": ["http_send_status_json", "status_serializer",
                                       "status_health_number", "status_unsigned_number"],
        "httpd_mcp_bool_field": ["mcp_post", "http_send_status_json", "status_serializer",
                                 "status_bool_field"],
        "httpd_direct_bool_field": ["http_send_status_json", "status_serializer",
                                    "status_bool_field"],
        "httpd_mcp_uint_field": ["mcp_post", "http_send_status_json", "status_serializer",
                                 "status_uint_field", "status_unsigned_number"],
        "httpd_direct_uint_field": ["http_send_status_json", "status_serializer",
                                    "status_uint_field", "status_unsigned_number"],
        "httpd_mcp_int_field": ["mcp_post", "http_send_status_json", "status_serializer",
                                "status_int_field", "status_unsigned_number"],
        "httpd_direct_int_field": ["http_send_status_json", "status_serializer",
                                   "status_int_field", "status_unsigned_number"],
        "httpd_mcp_quoted_field": ["mcp_post", "http_send_status_json", "status_serializer",
                                   "status_quoted_field", "status_quoted_string",
                                   "status_escaped_string", "status_utf8_sequence_length"],
        "httpd_direct_quoted_field": ["http_send_status_json", "status_serializer",
                                      "status_quoted_field", "status_quoted_string",
                                      "status_escaped_string", "status_utf8_sequence_length"],
        "httpd_mcp_status_rfc3339": ["mcp_post", "http_send_status_json", "status_serializer",
                                     "status_rfc3339", "rfc3339_utc", "sdk_snprintf", "sdk_vfprintf"],
        "httpd_direct_status_rfc3339": ["http_send_status_json", "status_serializer",
                                        "status_rfc3339", "rfc3339_utc", "sdk_snprintf", "sdk_vfprintf"],
        "httpd_mcp_status_redacted": ["mcp_post", "http_send_status_json", "status_serializer",
                                      "status_redacted_append", "status_quoted_string",
                                      "status_escaped_string", "status_utf8_sequence_length"],
        "httpd_direct_status_redacted": ["http_send_status_json", "status_serializer",
                                         "status_redacted_append", "status_quoted_string",
                                         "status_escaped_string", "status_utf8_sequence_length"],
        "httpd_mcp_status_opt_quoted": ["mcp_post", "http_send_status_json", "status_serializer",
                                        "status_opt_quoted", "status_quoted_string",
                                        "status_escaped_string", "status_utf8_sequence_length"],
        "httpd_direct_status_opt_quoted": ["http_send_status_json", "status_serializer",
                                           "status_opt_quoted", "status_quoted_string",
                                           "status_escaped_string", "status_utf8_sequence_length"],
        "httpd_mcp_status_outdoor_context": ["mcp_post", "http_send_status_json", "status_serializer",
                                             "status_outdoor_context", "status_signed_tenths",
                                             "status_tenths_field", "status_tenths_value",
                                             "status_unsigned_number"],
        "httpd_direct_status_outdoor_context": ["http_send_status_json", "status_serializer",
                                                "status_outdoor_context", "status_signed_tenths",
                                                "status_tenths_field", "status_tenths_value",
                                                "status_unsigned_number"],
        "httpd_mcp_status_refrigerant_service": ["mcp_post", "http_send_status_json", "status_serializer",
                                                 "status_refrigerant_service", "status_opt_quoted",
                                                 "status_quoted_string", "status_escaped_string",
                                                 "status_utf8_sequence_length"],
        "httpd_direct_status_refrigerant_service": ["http_send_status_json", "status_serializer",
                                                    "status_refrigerant_service", "status_opt_quoted",
                                                    "status_quoted_string", "status_escaped_string",
                                                    "status_utf8_sequence_length"],
        "httpd_mcp_status_refrigerant_service_sources": ["mcp_post", "http_send_status_json",
                                                         "status_serializer", "status_refrigerant_service",
                                                         "refrigerant_service_status",
                                                         "refrigerant_service_sources",
                                                         "refrigerant_service_make_pair"],
        "httpd_direct_status_refrigerant_service_sources": ["http_send_status_json", "status_serializer",
                                                            "status_refrigerant_service",
                                                            "refrigerant_service_status",
                                                            "refrigerant_service_sources",
                                                            "refrigerant_service_make_pair"],
        "httpd_mcp_status_refrigerant_service_lock": ["mcp_post", "http_send_status_json",
                                                      "status_serializer", "status_refrigerant_service",
                                                      "refrigerant_service_status", "mqtt_input_lock",
                                                      "sdk_queue_sem_take", "sdk_queue_critical"],
        "httpd_direct_status_refrigerant_service_lock": ["http_send_status_json", "status_serializer",
                                                         "status_refrigerant_service",
                                                         "refrigerant_service_status", "mqtt_input_lock",
                                                         "sdk_queue_sem_take", "sdk_queue_critical"],
        "httpd_mcp_status_refrigerant_service_metric_snapshot": [
            "mcp_post", "http_send_status_json", "status_serializer",
            "status_refrigerant_service", "refrigerant_service_status",
            "refrigerant_service_metric_snapshot",
        ],
        "httpd_direct_status_refrigerant_service_metric_snapshot": [
            "http_send_status_json", "status_serializer",
            "status_refrigerant_service", "refrigerant_service_status",
            "refrigerant_service_metric_snapshot",
        ],
        "httpd_mcp_status_service_metric": ["mcp_post", "http_send_status_json", "status_serializer",
                                            "status_refrigerant_service", "status_service_metric",
                                            "status_tenths_value", "status_unsigned_number"],
        "httpd_direct_status_service_metric": ["http_send_status_json", "status_serializer",
                                               "status_refrigerant_service", "status_service_metric",
                                               "status_tenths_value", "status_unsigned_number"],
        "httpd_mcp_status_service_meta": ["mcp_post", "http_send_status_json", "status_serializer",
                                          "status_refrigerant_service", "status_service_meta",
                                          "status_unsigned_number"],
        "httpd_direct_status_service_meta": ["http_send_status_json", "status_serializer",
                                             "status_refrigerant_service", "status_service_meta",
                                             "status_unsigned_number"],
        "httpd_mcp_status_service_pair_meta": ["mcp_post", "http_send_status_json", "status_serializer",
                                               "status_refrigerant_service", "status_service_pair_meta",
                                               "status_unsigned_number"],
        "httpd_direct_status_service_pair_meta": ["http_send_status_json", "status_serializer",
                                                  "status_refrigerant_service", "status_service_pair_meta",
                                                  "status_unsigned_number"],
        "httpd_mcp_fault_timeline": ["mcp_post", "http_send_status_json", "status_serializer",
                                     "fault_status_json", "fault_timeline_snapshot",
                                     "fault_snapshot_locked", "fault_walk_pair", "fault_walk_feed",
                                     "fault_walk_emit", "fault_snapshot_emit", "fault_trace_push"],
        "httpd_direct_fault_timeline": ["http_send_status_json", "status_serializer",
                                        "fault_status_json", "fault_timeline_snapshot",
                                        "fault_snapshot_locked", "fault_walk_pair", "fault_walk_feed",
                                        "fault_walk_emit", "fault_snapshot_emit", "fault_trace_push"],
        "httpd_mcp_fault_snapshot_clock": ["mcp_post", "http_send_status_json", "status_serializer",
                                           "fault_status_json", "fault_timeline_snapshot",
                                           "fault_snapshot_locked", "room_time_now"],
        "httpd_direct_fault_snapshot_clock": ["http_send_status_json", "status_serializer",
                                              "fault_status_json", "fault_timeline_snapshot",
                                              "fault_snapshot_locked", "room_time_now"],
        "httpd_mcp_fault_fallback": ["mcp_post", "http_send_status_json", "status_serializer",
                                     "fault_status_json", "fault_latest_status",
                                     "fault_snapshot_locked", "fault_walk_pair", "fault_walk_feed",
                                     "fault_walk_emit", "fault_snapshot_emit", "fault_trace_push"],
        "httpd_direct_fault_fallback": ["http_send_status_json", "status_serializer",
                                        "fault_status_json", "fault_latest_status",
                                        "fault_snapshot_locked", "fault_walk_pair", "fault_walk_feed",
                                        "fault_walk_emit", "fault_snapshot_emit", "fault_trace_push"],
        "httpd_mcp_fault_fallback_clock": ["mcp_post", "http_send_status_json", "status_serializer",
                                           "fault_status_json", "fault_latest_status",
                                           "fault_snapshot_locked", "room_time_now"],
        "httpd_direct_fault_fallback_clock": ["http_send_status_json", "status_serializer",
                                              "fault_status_json", "fault_latest_status",
                                              "fault_snapshot_locked", "room_time_now"],
        "httpd_mcp_fault_format_snprintf": ["mcp_post", "http_send_status_json", "status_serializer",
                                            "fault_status_json", "fault_emit_latest", "fault_emit_meta",
                                            "sdk_snprintf", "sdk_vfprintf"],
        "httpd_direct_fault_format_snprintf": ["http_send_status_json", "status_serializer",
                                               "fault_status_json", "fault_emit_latest", "fault_emit_meta",
                                               "sdk_snprintf", "sdk_vfprintf"],
        "httpd_mcp_fault_format_quoted": ["mcp_post", "http_send_status_json", "status_serializer",
                                          "fault_status_json", "fault_emit_latest", "fault_emit_meta",
                                          "fault_json_bool", "fault_json_uint", "fault_json_quoted",
                                          "fault_code_unpack", "fault_aux_subcode",
                                          "status_quoted_string", "status_escaped_string",
                                          "status_utf8_sequence_length", "status_unsigned_number"],
        "httpd_direct_fault_format_quoted": ["http_send_status_json", "status_serializer",
                                             "fault_status_json", "fault_emit_latest", "fault_emit_meta",
                                             "fault_json_bool", "fault_json_uint", "fault_json_quoted",
                                             "fault_code_unpack", "fault_aux_subcode",
                                             "status_quoted_string", "status_escaped_string",
                                             "status_utf8_sequence_length", "status_unsigned_number"],
    }
    http_paths = set(budgets["tasks"]["httpd"]["paths"])
    for name, members in expected.items():
        rule = budgets["paths"].get(name, {})
        if (name not in http_paths or rule.get("symbols") != members or rule.get("multipliers") != {}
                or rule.get("base_bytes") != 1536 or rule.get("max_bytes") != 8192):
            raise BudgetError(f"diagnosis status path {name}: HTTP caller/report accounting changed")
    heartbeat = ["mqtt_task", "mqtt_heartbeat", "mqtt_heartbeat_builder", "cycling_evidence"]
    mqtt_paths = set(budgets["tasks"]["mqtt"]["paths"])
    for name, tail in (
        ("mqtt_cycling_evidence", ["cycling_aggregate", "cycling_fold"]),
        ("mqtt_cycling_expire", expire_crc),
        ("mqtt_cycling_expire_fingerprint", expire_fingerprint),
    ):
        rule = {"symbols": heartbeat + tail, "multipliers": {}, "base_bytes": 1536, "max_bytes": 5120}
        if name not in mqtt_paths or budgets["paths"].get(name) != rule:
            raise BudgetError(f"diagnosis status path {name}: MQTT heartbeat accounting changed")
    actual_report_paths = {name for name, rule in budgets["paths"].items()
                           if "checkup_report" in rule["symbols"]}
    if actual_report_paths != report_paths.keys():
        raise BudgetError("diagnosis status paths: checkup_report belongs to HTTP, not polling")
    hour_names = {name for name, members in report_paths.items()
                  if "checkup_cycling_hours_locked" in members}
    hour_paths = {name for name, rule in budgets["paths"].items()
                  if "checkup_cycling_hours_locked" in rule["symbols"]}
    if hour_paths != hour_names:
        raise BudgetError("diagnosis status paths: cycling hour snapshot belongs to HTTP, not polling")
    code = {name: re.sub(r"/\*.*?\*/|//[^\n]*", "", sources[name], flags=re.S)
            for name in ("main/http_status.cpp", "main/mcp_server.cpp", "main/hp_poll.cpp")}
    status = code["main/http_status.cpp"]
    formatter = stack_function_body(stack_source_code(sources["main/http_status.cpp"]),
                                    "append_status_fmt_double")
    if not re.search(r"char\s+buf\[48\];\s*const int n\s*=\s*"
                     r"std::snprintf\(buf,\s*sizeof\(buf\),\s*fmt,\s*value\);", formatter):
        raise BudgetError("diagnosis status source: fixed 48-byte floating-point buffer changed")
    # Other printf conversions may take a different libc branch.
    g6 = stack_function_body(status, "append_status_g6")
    if not re.fullmatch(
            r'append_status_fmt_double\(\s*j\s*,\s*prefix\s*,\s*"%.6g"\s*,\s*valid\s*,\s*v\s*\)\s*;',
            g6.strip()):
        raise BudgetError("diagnosis status source: reviewed decimal formatter call sites changed")
    formats = re.findall(r'\bappend_status_fmt_double\s*\(\s*j\s*,\s*"(?:[^"\\]|\\.)*"\s*,\s*"([^"]+)"',
                         status)
    if (formats != ["%.2f", "%.2f", "%.2f", "%.6g"]
            or len(re.findall(r"\bappend_status_fmt_double\s*\(", status)) != len(formats) + 2):
        raise BudgetError("diagnosis status source: reviewed decimal formatter call sites changed")
    if (len(re.findall(r"\bcheckup_report\s*\(", status)) != 1
            or not re.search(r"logic::CheckupCyclingHours\s+hrs\{\};\s*"
                             r"const bool trace_admitted\s*=\s*!redact && c\.diagnostics_enabled;\s*"
                             r"using Trace\s*=\s*logic::CheckupCyclingTrace;\s*"
                             r"void\* trace_storage\s*=\s*trace_admitted\s*\?\s*"
                             r"heap_caps_malloc\(sizeof\(Trace\), MALLOC_CAP_8BIT\)\s*: nullptr;\s*"
                             r"std::unique_ptr<Trace, decltype\(&std::free\)> trace\(\s*"
                             r"trace_storage \? new \(trace_storage\) Trace : nullptr, std::free\);\s*"
                             r"using DhwTrace\s*=\s*logic::DhwLossTimeline;\s*"
                             r"void\* dhw_storage\s*=\s*trace_admitted\s*\?\s*"
                             r"heap_caps_malloc\(sizeof\(DhwTrace\), MALLOC_CAP_8BIT\)\s*: nullptr;\s*"
                             r"std::unique_ptr<DhwTrace, decltype\(&std::free\)> dhw_trace\(\s*"
                             r"dhw_storage \? new \(dhw_storage\) DhwTrace : nullptr, std::free\);\s*"
                             r"logic::CheckupRestore\s+persist;\s*"
                             r"logic::DefrostStartReport\s+defrost_start;\s*"
                             r"const logic::CheckupReport hr\s*=\s*"
                             r"checkup_report\(&hrs, trace\.get\(\), &persist, diag_effective,\s*"
                             r"&defrost_start, dhw_trace\.get\(\)\);",
                             status)
            or re.search(r"\bcheckup_cycling_hours(?:_locked)?\s*\(", status)
            or len(re.findall(r"\bappend_status_json\(out, redact\)", status)) != 1
            or not re.search(r"return http_send_status_json\(req, \{\}, \{\}, redact\);", status)
            or len(re.findall(r"\bhttp_send_status_json\s*\(", code["main/mcp_server.cpp"])) != 1
            or not re.search(r"return http_send_status_json\(req, response, suffix, false\);",
                             code["main/mcp_server.cpp"])
            or re.search(r"\bhttp_send_status_json\s*\(", code["main/hp_poll.cpp"])
            or any(re.search(r"\b(?:checkup_report|checkup_cycling_hours(?:_locked)?)\s*\(",
                             stack_source_code(text))
                   for path, text in sources.items()
                   if path.endswith(".cpp") and path not in {"main/checkup.cpp", "main/http_status.cpp"})):
        raise BudgetError("diagnosis status source: direct/MCP-only serializer caller contract changed")
    checkup = stack_source_code(sources["main/checkup.cpp"])
    mqtt = stack_source_code(sources["main/mqtt_ha.cpp"])
    persist = stack_source_code(sources["main/logic/checkup_persist.hpp"])
    for caller, callee, want in (
        (stack_function_body(mqtt, "mqtt_task"), "publish_heartbeat", 1),
        (stack_function_body(mqtt, "publish_heartbeat"), "build_heartbeat_payload", 1),
        (stack_function_body(mqtt, "build_heartbeat_payload"), "checkup_cycling_evidence", 2),
        (stack_function_body(checkup, "checkup_cycling_evidence"), "expire_restored_locked", 1),
        (stack_function_body(checkup, "checkup_cycling_evidence"), "logic::checkup_aggregate", 1),
        (stack_function_body(checkup, "expire_restored_locked"), "checkup_persist_seal", 1),
        (stack_function_body(checkup, "checkup_persist_seal"), "logic::checkup_layout_fingerprint", 1),
        (stack_function_body(checkup, "checkup_persist_seal"), "checkup_persist_crc", 1),
        (stack_function_body(persist, "checkup_fp_u32"), "config_crc32_update", 1),
    ):
        if len(re.findall(r"\b" + re.escape(callee) + r"\s*\(", caller)) != want:
            raise BudgetError(f"diagnosis status source: {callee} cycling stack path changed")
    for source, caller, callee in (
        (checkup, "checkup_persist_crc", "config_crc32_update"),
        (persist, "checkup_layout_fingerprint", "checkup_fp_u32"),
    ):
        if not re.search(r"\b" + callee + r"\s*\(", stack_function_body(source, caller)):
            raise BudgetError(f"diagnosis status source: {caller} cycling stack path changed")
    report_body = stack_function_body(checkup, "checkup_report")
    hours_body = stack_function_body(checkup, "checkup_cycling_hours_locked")
    if (len(re.findall(r"\bcheckup_report\s*\(", checkup)) != 1
            or len(re.findall(r"\bcheckup_cycling_hours_locked\s*\(", checkup)) != 2
            or not re.search(r"\[\[gnu::noinline\]\]\s+static logic::CheckupCyclingHours\s+"
                             r"checkup_cycling_hours_locked\(const CheckupSlot& slot, int64_t now_us\)",
                             checkup)
            or not re.search(r"\bLock\s+lk\(s_mtx\);[\s\S]*?\bexpire_restored_locked\(slot\);\s*"
                             r"const int64_t\s+now_us\s*=\s*esp_timer_get_time\(\);\s*"
                             r"if \(hours\)\s+\*hours\s*=\s*checkup_cycling_hours_locked\(slot, now_us\);",
                             report_body)
            or len(re.findall(r"\bexpire_restored_locked\s*\(", report_body)) != 1
            or not re.search(r"hours\.epoch\s*=\s*slot\.cycling_hours_epoch;\s*"
                             r"if \(!hours\.count\) return hours;", hours_body)
            or len(re.findall(r"\btime_now\s*\(", hours_body)) != 1
            or re.search(r"\bexpire_restored_locked\s*\(", hours_body)):
        raise BudgetError("diagnosis status source: nested snapshot and separate expiry path changed")
    checkup_logic = stack_source_code(sources["main/logic/checkup.hpp"])
    # The body scanner expects a brace-free signature. Ignore only this default argument.
    evaluate_source = re.sub(r"(const DhwLossWindow& dhw)\s*=\s*\{\s*\}", r"\1", checkup_logic)
    aggregate_body = stack_function_body(checkup_logic, "checkup_aggregate")
    dhw_aggregate_body = stack_function_body(checkup_logic, "dhw_loss_aggregate")
    evaluate_body = stack_function_body(evaluate_source, "checkup_evaluate")
    freshness_body = stack_function_body(checkup_logic, "checkup_apply_freshness")
    summarize_body = stack_function_body(checkup_logic, "checkup_summarize")
    progress_body = stack_function_body(checkup_logic, "dhw_loss_progress")
    for caller, callee in (
        (report_body, "cycling_snapshot_locked"),
        (report_body, "logic::checkup_aggregate"),
        (report_body, "logic::dhw_loss_aggregate"),
        (report_body, "logic::checkup_evaluate"),
        (report_body, "logic::dhw_loss_progress"),
        (report_body, "logic::checkup_apply_freshness"),
        (hours_body, "logic::checkup_cycling_hours"),
        (evaluate_body, "checkup_summarize"),
        (freshness_body, "checkup_summarize"),
        (summarize_body, "checkup_result_evidence_name"),
        (progress_body, "dhw_loss_age_s"),
    ):
        if len(re.findall(r"\b" + re.escape(callee) + r"\s*\(", caller)) != 1:
            raise BudgetError(f"diagnosis status source: {callee} stack path changed")
    for caller, bucket in ((aggregate_body, "CheckupBucket"), (dhw_aggregate_body, "DhwLossBucket")):
        if (not re.search(r"auto fold = \[&w\]\(const " + bucket + r"& b\)", caller)
                or len(re.findall(r"\bfold\s*\(", caller)) != 2):
            raise BudgetError(f"diagnosis status source: {bucket} aggregate fold stack path changed")
    if (len(re.findall(r"\bnum\s*\(", status)) != 37
            or not re.search(r"auto num = \[&j\]\(const char\* name, int v\) "
                             r"__attribute__\(\(noinline\)\)\s*\{", status)
            or not re.search(r"if \(v < 0\)\s*\{[^{}]*return;\s*\}\s*"
                             r"append_json_uint\(j, static_cast<unsigned>\(v\)\);", status)
            or not re.search(r"static void append_json_uint\(JsonOut& out, uint64_t value\)\s*\{\s*"
                             r"char\s+digits\[20\];", status)
            or not re.search(r"value % 10\)\);\s*value /= 10;", status)):
        raise BudgetError("diagnosis numeric source: nullable int/fixed uint64 decimal contract changed")


def shutdown_path_members() -> dict[str, list[str]]:
    # esp_restart invokes handlers sequentially. Keep their paths separate and retain the
    # existing 1536 B SDK/ROM continuation, including smaller reset/seal descendants.
    paths = {}
    for name, prefix in SHUTDOWN_CALLERS.items():
        paths[name + "_journal"] = prefix + ["history_shutdown", "history_journal", "history_append"]
        paths[name + "_checkup"] = prefix + ["checkup_shutdown", "checkup_shutdown_reset"]
        paths[name + "_checkup_fault_handoff"] = prefix + [
            "checkup_shutdown", "fault_save_handoff", "fault_walk_pair", "fault_walk_feed",
            "fault_walk_emit", "fault_handoff_pack_emit"]
        paths[name + "_checkup_fault_handoff_clock"] = prefix + [
            "checkup_shutdown", "fault_save_handoff", "room_time_now"]
        paths[name + "_checkup_fault_handoff_crc"] = prefix + [
            "checkup_shutdown", "fault_save_handoff", "fault_handoff_crc",
            "fault_handoff_u32", "history_config_crc"]
        journal = prefix + ["history_shutdown", "history_journal"]
        for phase, tail in CYCLING_WRITE_STACK.items():
            paths[name + "_cycling_" + ("snapshot" if phase == "checkpoint" else phase)] = (
                journal + tail)
        for phase, tail in CYCLING_RESTORE_STACK.items():
            paths[name + "_cycling_" + phase] = journal + tail
        for phase, tail in FAULT_WRITE_STACK.items():
            paths[name + "_fault_" + phase] = journal + tail
        for phase, tail in FAULT_RESTORE_STACK.items():
            paths[name + "_fault_" + phase] = journal + tail
    # A successful factory reset has already forgotten the journal; the liveness touch and
    # independently registered checkup handler still run. Keep that exclusion source-bound.
    paths["button_shutdown_history_touch"] = ["button_task", "sdk_restart", "history_shutdown"]
    paths["button_shutdown_checkup"] = ["button_task", "sdk_restart", "checkup_shutdown",
                                        "checkup_shutdown_reset"]
    paths["poll_board_journal"] = ["poll_task", "history_board", "history_journal", "history_append"]
    paths.update({name: spec[1] for name, spec in stop_stack.shutdown_specs().items()})
    paths.update({name: spec[1] for name, spec in heater_stack.shutdown_specs().items()})
    return paths


# The checkup trace is composed without allocating under its mutex. Flash decodes the page group
# only after the ordinary journal lock is held. Verify the separate nested flash read, header/CRC,
# and checkup adoption branches on normal polling and on the restart drain's actual task callers.
CYCLING_WRITE_STACK = {
    "checkpoint": ["cycling_flash_build", "cycling_checkpoint", "cycling_trace_snapshot",
                   "cycling_trace_emit", "cycling_trace_push", "room_time_now"],
    "snapshot_clock": ["cycling_flash_build", "cycling_checkpoint", "cycling_trace_snapshot",
                       "cycling_run_wall_time", "room_time_now"],
    "reset_check": ["cycling_flash_build", "cycling_reset_pending"],
    "build_crc": ["cycling_flash_build", "cycling_flash_crc", "history_config_crc"],
    "build_shape": ["cycling_flash_build", "cycling_page_valid", "cycling_part_count"],
    "append_shape": ["history_append", "cycling_part_count"],
    "append_ack": ["history_append", "cycling_checkpoint_acked"],
    "append_owner": ["history_append", "cycling_record_owner"],
    "run_checkpoint": ["cycling_run_flash_build", "cycling_run_checkpoint", "cycling_run_finalize",
                       "cycling_run_typical_flow", "cycling_run_restored_window"],
    "run_checkpoint_clock": ["cycling_run_flash_build", "cycling_run_checkpoint",
                             "cycling_run_wall_time", "room_time_now"],
    "run_checkpoint_edges": ["cycling_run_flash_build", "cycling_run_checkpoint",
                             "cycling_run_trace_match"],
    "run_build_page": ["cycling_run_flash_build", "cycling_run_page_valid"],
    "run_build_crc": ["cycling_run_flash_build", "cycling_flash_crc", "history_config_crc"],
}
CYCLING_RESTORE_STACK = {
    "read": ["cycling_flash_restore", "cycling_flash_record_read", "sdk_partition_read"],
    "validate": ["cycling_flash_restore", "cycling_flash_page", "cycling_flash_crc",
                 "history_config_crc"],
    "shape": ["cycling_flash_restore", "cycling_flash_page", "cycling_page_valid",
              "cycling_part_count"],
    "decode": ["cycling_flash_restore", "cycling_trace_push"],
    "adopt": ["cycling_flash_restore", "cycling_trace_restore"],
    "adopt_clock": ["cycling_flash_restore", "cycling_trace_restore", "cycling_run_wall_time",
                    "room_time_now"],
}
CYCLING_RUN_RESTORE_STACK = {
    "run_read": ["cycling_run_flash_restore", "cycling_flash_record_read", "sdk_partition_read"],
    "run_validate": ["cycling_run_flash_restore", "cycling_run_page_valid"],
    "run_crc": ["cycling_run_flash_restore", "cycling_run_physical_valid",
                "cycling_flash_crc", "history_config_crc"],
    "run_adopt": ["cycling_run_flash_restore", "cycling_run_restore", "cycling_run_trace_match"],
    "run_adopt_clock": ["cycling_run_flash_restore", "cycling_run_restore", "cycling_run_wall_time",
                        "room_time_now"],
}
CYCLING_TRACKED_HELPERS = {"flash_build_next_cycling": "cycling_flash_build",
                           "flash_insert_ranked_slot": "cycling_scan_rank",
                           "checkup_cycling_reset_pending": "cycling_reset_pending",
                           "checkup_cycling_checkpoint_appended": "cycling_checkpoint_acked",
                           "flash_cycling_owned": "cycling_record_owner",
                           "flash_record_valid": "history_record_scope",
                           "cycling_trace_page_valid": "cycling_page_valid",
                           "cycling_trace_page_valid_schema": "cycling_page_valid",
                           "cycling_trace_part_count": "cycling_part_count"}


def validate_cycling_flash_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    tasks = {
        "poll": {
            **{f"poll_cycling_{phase}": ["poll_task", "history_board", "history_journal", *tail]
               for phase, tail in CYCLING_WRITE_STACK.items()},
            **{f"poll_cycling_{phase}": ["poll_task", "history_board", "history_flash_restore", *tail]
               for phase, tail in (*CYCLING_RESTORE_STACK.items(), *CYCLING_RUN_RESTORE_STACK.items())},
            "poll_cycling_run_finalize": ["poll_task", "cycling_run_checkup_record",
                                          "cycling_run_record_locked", "cycling_run_finalize",
                                          "cycling_run_typical_flow", "cycling_run_restored_window"],
            "poll_cycling_gap_finalize": ["poll_task", "stop_checkup_record_poll_gap",
                                          "cycling_run_checkup_record", "cycling_run_record_locked",
                                          "cycling_run_finalize", "cycling_run_typical_flow",
                                          "cycling_run_restored_window"],
            "poll_cycling_trend_filter": ["poll_task", "history_board", "history_flash_restore",
                                          "history_record_scope", "cycling_record_owner"],
        },
        "main": {
            "main_cycling_scan": ["main_task", "boot_sequence", "history_start", "cycling_flash_page",
                                  "cycling_flash_crc", "history_config_crc"],
            "main_cycling_scan_shape": ["main_task", "boot_sequence", "history_start",
                                        "cycling_flash_page", "cycling_page_valid",
                                        "cycling_part_count"],
            "main_cycling_scan_owner": ["main_task", "boot_sequence", "history_start",
                                        "history_record_scope", "cycling_record_owner"],
            "main_cycling_run_scan_rank": ["main_task", "boot_sequence", "history_start",
                                           "cycling_scan_rank"],
        },
    }
    for owner, paths in tasks.items():
        task = budgets["tasks"][owner]
        maximum = task["stack_bytes"] - task["reserve_bytes"]
        for name, members in paths.items():
            rule = {"symbols": members, "multipliers": {}, "base_bytes": 1536, "max_bytes": maximum}
            if name not in task["paths"] or budgets["paths"].get(name) != rule:
                raise BudgetError(f"cycling journal path {name}: reviewed stack accounting changed")
    history = stack_source_code(sources["main/history.cpp"])
    checkup = stack_source_code(sources["main/checkup.cpp"])
    for source, caller, callee in [
        (history, "flash_journal_scan", "flash_index_cycling_page"),
        (history, "flash_journal_scan", "flash_insert_ranked_slot"),
        (history, "history_service_flash_restore", "history_restore_cycling_flash"),
        (history, "history_flash_service_journal", "history_restore_cycling_flash"),
        (history, "history_restore_cycling_flash", "flash_decode_cycling_group"),
        (history, "history_restore_cycling_flash", "checkup_cycling_restore"),
        (history, "flash_build_for_service", "flash_build_next_cycling"),
        (history, "flash_build_next_cycling", "checkup_cycling_checkpoint"),
        (history, "flash_build_next_cycling", "checkup_cycling_reset_pending"),
        (history, "flash_build_next_cycling", "history_journal_crc_bytes"),
        (checkup, "checkup_cycling_checkpoint", "cycling_snapshot_locked"),
        (history, "history_service_flash_restore", "history_restore_cycling_runs_flash"),
        (history, "history_restore_cycling_runs_flash", "checkup_cycling_runs_restore"),
        (history, "flash_build_for_service", "flash_build_next_cycling_runs"),
        (history, "flash_build_next_cycling_runs", "checkup_cycling_runs_checkpoint"),
        (checkup, "cycling_snapshot_locked", "cycling_wall_time"),
        (checkup, "checkup_cycling_restore", "cycling_wall_time"),
        (checkup, "checkup_cycling_runs_checkpoint", "cycling_run_context_finalize"),
        (checkup, "record_cycling_run_context_locked", "cycling_run_context_finalize"),
    ]:
        if len(re.findall(r"\b" + callee + r"\s*\(", stack_function_body(source, caller))) != 1:
            raise BudgetError(f"cycling journal source: {caller}/{callee} changed")


FAULT_WRITE_STACK = {
    "snapshot": ["fault_flash_build", "fault_checkpoint", "fault_snapshot_locked",
                 "fault_walk_pair", "fault_walk_feed", "fault_walk_emit",
                 "fault_snapshot_emit", "fault_trace_push"],
    "snapshot_clock": ["fault_flash_build", "fault_checkpoint", "fault_snapshot_locked",
                       "room_time_now"],
    "reset_check": ["fault_flash_build", "fault_reset_pending"],
    "build_crc": ["fault_flash_build", "cycling_flash_crc", "history_config_crc"],
    "build_shape": ["fault_flash_build", "fault_page_valid"],
    "append_ack": ["history_append", "fault_checkpoint_acked"],
    "append_owner": ["history_append", "fault_record_owner"],
}
FAULT_RESTORE_STACK = {
    "read": ["fault_flash_restore", "cycling_flash_record_read", "sdk_partition_read"],
    "validate": ["fault_flash_restore", "fault_flash_page", "cycling_flash_crc",
                 "history_config_crc"],
    "shape": ["fault_flash_restore", "fault_flash_page", "fault_page_valid"],
    "decode": ["fault_flash_restore", "fault_page_decode", "fault_trace_push"],
    "adopt": ["fault_flash_restore", "fault_trace_restore"],
}
FAULT_TRACKED_HELPERS = {
    "flash_build_next_fault": "fault_flash_build",
    "checkup_fault_reset_pending": "fault_reset_pending",
    "checkup_fault_checkpoint_appended": "fault_checkpoint_acked",
    "flash_fault_owned": "fault_record_owner",
    "fault_trace_page_valid": "fault_page_valid",
}


def validate_fault_flash_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    tasks = {
        "poll": {
            **{f"poll_fault_{phase}": ["poll_task", "history_board", "history_journal", *tail]
               for phase, tail in FAULT_WRITE_STACK.items()},
            **{f"poll_fault_{phase}": ["poll_task", "history_board", "history_flash_restore", *tail]
               for phase, tail in FAULT_RESTORE_STACK.items()},
            "poll_fault_trend_filter": ["poll_task", "history_board", "history_flash_restore",
                                        "history_record_scope", "fault_record_owner"],
        },
        "main": {
            "main_fault_scan": ["main_task", "boot_sequence", "history_start", "fault_flash_page",
                                "cycling_flash_crc", "history_config_crc"],
            "main_fault_scan_shape": ["main_task", "boot_sequence", "history_start",
                                      "fault_flash_page", "fault_page_valid"],
            "main_fault_scan_owner": ["main_task", "boot_sequence", "history_start",
                                      "history_record_scope", "fault_record_owner"],
        },
    }
    for owner, paths in tasks.items():
        task = budgets["tasks"][owner]
        maximum = task["stack_bytes"] - task["reserve_bytes"]
        for name, members in paths.items():
            rule = {"symbols": members, "multipliers": {}, "base_bytes": 1536, "max_bytes": maximum}
            if name not in task["paths"] or budgets["paths"].get(name) != rule:
                raise BudgetError(f"fault journal path {name}: reviewed stack accounting changed")
    history = stack_source_code(sources["main/history.cpp"])
    checkup = stack_source_code(sources["main/checkup.cpp"])
    for source, caller, callee in [
        (history, "flash_journal_scan", "flash_index_fault_page"),
        (history, "history_service_flash_restore", "history_restore_fault_flash"),
        (history, "history_flash_service_journal", "history_restore_fault_flash"),
        (history, "history_restore_fault_flash", "flash_decode_fault_page"),
        (history, "history_restore_fault_flash", "checkup_fault_restore"),
        (history, "flash_build_for_service", "flash_build_next_fault"),
        (history, "flash_build_next_fault", "checkup_fault_checkpoint"),
        (history, "flash_build_next_fault", "checkup_fault_reset_pending"),
        (history, "flash_build_next_fault", "history_journal_crc_bytes"),
        (checkup, "checkup_fault_checkpoint", "fault_snapshot_locked"),
        (checkup, "checkup_cycling_forget", "checkup_fault_forget"),
    ]:
        if len(re.findall(r"\b" + callee + r"\s*\(", stack_function_body(source, caller))) != 1:
            raise BudgetError(f"fault journal source: {caller}/{callee} changed")
    reboot = stack_function_body(checkup, "checkup_reboot_save")
    if not re.search(r"if\s*\(slot->fault_forgotten\.load\(std::memory_order_acquire\)\)[\s\S]*?"
                     r"else\s*\{\s*fault_save_handoff_locked\(\*slot,\s*stop_now\);\s*\}", reboot):
        raise BudgetError("fault journal source: checkup_reboot_save factory-reset handoff suppression changed")


def stack_source_code(source: str) -> str:
    # Blanking strings as well as comments makes brace matching independent of diagnostic copy.
    tokens = r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|/\*.*?\*/|//[^\n]*'
    return re.sub(tokens, lambda match: " " * len(match[0]), source, flags=re.S)


def stack_function_body(source: str, name: str) -> str:
    definitions = list(re.finditer(r"\b" + re.escape(name) +
                                   r"\([^;{}()]*\)\s*(?:noexcept\s*)?\{", source))
    if len(definitions) != 1:
        raise BudgetError(f"shutdown source: expected one definition of {name}")
    start = definitions[0].end()
    depth = 1
    for end in range(start, len(source)):
        depth += (source[end] == "{") - (source[end] == "}")
        if depth == 0:
            return source[start:end]
    raise BudgetError(f"shutdown source: unclosed body of {name}")


def reviewed_ota_upload_paths() -> dict[str, tuple[str, list[str], dict[str, int], int, int]]:
    """Both inlined transports retain the task frame while calling measured activation.

    RSA-PSS uses the same source-pinned PSA/MP division and one-level multiplication paths as
    the TLS profiles. Import and socket/library descendants retain the established 1536-byte
    SDK/ROM allowance; verification additionally names the complete RSA allocation descent.
    """
    result = {}
    # The sequential boot lookups retain only one call's frames. These allocation and lookup
    # continuations are the source-pinned sys_thread_sem_get tails already used by TLS profiles.
    prime = ["ota_task", "tls_sys_thread_sem_get", "tls_sys_thread_sem_init", "tls_pthread_setspecific"]
    result["ota_lwip_boot_allocate"] = (
        "ota", prime + ["tls_calloc", "sdk_malloc_default", "sdk_malloc_caps", "sdk_malloc_base",
                        "sdk_malloc_aligned", "sdk_multi_aligned_offset", "sdk_multi_aligned_impl",
                        "sdk_multi_lock", "sdk_queue_critical", "sdk_queue_compare_swap",
                        "runtime_task_entry"], {}, 1536, 10752)
    result["ota_lwip_boot_specific"] = (
        "ota", prime + ["sdk_queue_critical", "sdk_queue_compare_swap",
                        "runtime_task_entry"], {}, 1536, 10752)
    root = ["ota_task", "ota_activate"]
    for phase, sdk in (("end", ["ota_sdk_end", "ota_sdk_verify_partition"]),
                       ("select", ["ota_sdk_select", "ota_sdk_image_validate"])):
        prefix = root + sdk + ["ota_sdk_image_verify", "ota_sdk_image_load", "ota_sdk_sbv2",
                               "ota_sdk_rsa_verify"]
        rsa = ["tls_psa_verify_hash", "tls_psa_verify_hash_builtin", "tls_mbedtls_psa_rsa_verify_hash",
               "tls_mbedtls_rsa_pkcs1_verify", "tls_mbedtls_rsa_rsassa_pss_verify_ext",
               "tls_mbedtls_rsa_public", "tls_mbedtls_mpi_exp_mod_unsafe", "tls_mbedtls_mpi_exp_mod",
               "tls_calculate_rinv", "tls_mbedtls_mpi_mod_mpi", "tls_mbedtls_mpi_div_mpi",
               "tls_mbedtls_mpi_mul_int", "tls_mbedtls_mpi_mul_mpi", "tls_mpi_mult_mpi_overlong_isra_0"]
        allocation = ["tls_mbedtls_mpi_grow", "tls_mbedtls_calloc", "tls_esp_mbedtls_mem_calloc",
                      "tls_heap_caps_calloc", "tls_heap_caps_calloc_base", "sdk_malloc_base",
                      "sdk_malloc_aligned", "sdk_multi_aligned_offset", "sdk_multi_aligned_impl",
                      "sdk_multi_lock", "sdk_queue_critical", "sdk_queue_compare_swap",
                      "runtime_task_entry"]
        adding = ["tls_mbedtls_mpi_add_mpi", "tls_add_sub_mpi", "tls_mbedtls_mpi_add_abs",
                  "tls_mbedtls_mpi_copy"]
        result[f"ota_image_{phase}_pss_adding"] = (
            "ota", prefix + rsa + adding + allocation, {}, 1536, 10752)
        result[f"ota_image_{phase}_pss_recursive"] = (
            "ota", prefix + rsa + allocation, {"tls_mbedtls_mpi_mul_mpi": 2}, 1536, 10752)
        result[f"ota_image_{phase}_key_import"] = (
            "ota", prefix + ["tls_psa_import_key", "tls_psa_driver_wrapper_import_key",
                              "tls_psa_import_key_into_slot", "ota_sdk_rsa_import"], {}, 1536, 10752)
    complete = root + ["ota_upload_finish", "ota_upload_complete"]
    result.update({
        "ota_upload_response": ("ota", complete + ["http_upload_json", "ota_sdk_http_response"], {}, 1536, 10752),
        "ota_upload_socket_close": ("ota", complete + ["http_upload_complete", "ota_sdk_shutdown",
                                                        "ota_sdk_netconn_shutdown"], {}, 1536, 10752),
        "ota_upload_request_release": ("ota", complete + ["http_upload_complete", "ota_sdk_async_complete"], {}, 1536, 10752),
        "ota_upload_receive": ("ota", ["ota_task", "ota_upload_read_lambda", "ota_upload_read",
                                       "ota_sdk_http_receive", "ota_sdk_http_recv", "ota_sdk_http_recv_opt",
                                       "http_upload_receive_budget", "tls_lwip_recvfrom", "tls_lwip_recv_tcp"], {}, 1536, 10752),
        "httpd_ota_upload_admission": ("httpd", ["ota_upload_http", "ota_upload_start", "ota_start_locked"], {}, 1536, 4096),
        "httpd_ota_upload_async_begin": ("httpd", ["ota_upload_http", "http_upload_begin", "ota_sdk_async_begin"], {}, 1536, 4096),
        "httpd_ota_upload_socket_close": ("httpd", ["ota_upload_http", "http_upload_complete", "ota_sdk_shutdown",
                                                   "ota_sdk_netconn_shutdown"], {}, 1536, 4096),
        "httpd_ota_upload_request_release": ("httpd", ["ota_upload_http", "http_upload_complete", "ota_sdk_async_complete"], {}, 1536, 4096),
    })
    return result


def validate_ota_upload_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    for name, (owner, members, multipliers, base, maximum) in reviewed_ota_upload_paths().items():
        rule = budgets["paths"].get(name, {})
        if (name not in budgets["tasks"][owner]["paths"] or rule.get("symbols") != members
                or rule.get("multipliers") != multipliers or rule.get("base_bytes") != base
                or rule.get("max_bytes") != maximum):
            raise BudgetError(f"OTA upload path {name}: caller/SDK/reserve accounting changed")
    code = {name: stack_source_code(source) for name, source in sources.items()}
    ota = code["main/ota_update.cpp"]
    http = code["main/http_ota.cpp"]
    common = code["main/http_common.cpp"]
    worker = stack_function_body(ota, "ota_task")
    loop = re.search(r"\bfor\s*\(\s*;\s*;\s*\)", worker)
    prologue = worker[:loop.start()] if loop else ""
    prime = re.search(r"sys_sem_t\s*\*\s*const\s+thread_sem\s*=\s*sys_thread_sem_get\(\)\s*;", prologue)
    retained = re.search(r"if\s*\(thread_sem\s*==\s*nullptr\s*\|\|\s*"
                         r"sys_thread_sem_get\(\)\s*!=\s*thread_sem\)\s*\{", prologue)
    ready = prologue.find("s_ota_lwip_ready.store(true, std::memory_order_release)")
    if (not prime or not retained or retained.start() <= prime.end() or ready <= retained.end()
            or "vTaskSuspend(nullptr)" not in prologue[retained.end():ready]
            or "std::abort()" not in prologue[retained.end():ready]
            or len(re.findall(r"\bsys_thread_sem_get\s*\(", prologue)) != 2
            or len(re.findall(r"\bsys_thread_sem_get\s*\(", worker)) != 2):
        raise BudgetError("OTA upload source: unreviewed worker boot-primer/readiness placement")
    for parent, child, source in (("run_upload", "activate_update", ota),
                                  ("run_update", "activate_update", ota),
                                  ("ota_task", "run_upload", ota),
                                  ("ota_task", "run_update", ota),
                                  ("upload_complete", "http_complete_ota_upload", http),
                                  ("upload_complete", "http_send_json", http),
                                  ("upload_read", "httpd_req_recv", http),
                                  ("http_begin_ota_upload", "httpd_req_async_handler_begin", common),
                                  ("http_complete_ota_upload", "shutdown", common),
                                  ("http_complete_ota_upload", "httpd_req_async_handler_complete", common)):
        if len(re.findall(r"\b" + child + r"\s*\(", stack_function_body(source, parent))) != 1:
            raise BudgetError(f"OTA upload source: {parent}/{child} caller changed")
    if not re.search(r"OtaUploadSource\s+source\s*\{\s*copy,\s*req->content_len,\s*"
                     r"upload_read,\s*upload_complete\s*\}", http):
        raise BudgetError("OTA upload source: unreviewed indirect ingress/completion callbacks")


def validate_shutdown_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    expected = shutdown_path_members()
    reviewed_specs = {**heater_stack.shutdown_specs(), **stop_stack.shutdown_specs()}
    modeled = {name for name in budgets["paths"]
               if "_shutdown" in name or name == "poll_board_journal"}
    if modeled != set(expected):
        raise BudgetError("shutdown paths: complete caller inventory changed")
    for name, members in expected.items():
        rule = budgets["paths"][name]
        owner = "ota_health" if name.startswith("ota_health_") else name.split("_")[0]
        task = budgets["tasks"][owner]
        reviewed = reviewed_specs.get(name)
        base = 1536 if reviewed is None else reviewed[2]
        maximum = task["stack_bytes"] - task["reserve_bytes"] if reviewed is None else reviewed[3]
        if (reviewed is not None and reviewed[0] != owner
                or rule["symbols"] != members or rule["multipliers"] != {}
                or rule["base_bytes"] != base or rule["max_bytes"] != maximum):
            raise BudgetError(f"shutdown path {name}: caller/handler/SDK continuation changed")
    code = {name: stack_source_code(source) for name, source in sources.items()}
    counts = {"main/http_config.cpp": 1, "main/heap_guard.cpp": 1,
              "main/net.cpp": 1, "main/recovery_button.cpp": 1, "main/wifi.cpp": 1,
              "main/ota_update.cpp": 2}
    actual = {name: len(re.findall(r"\besp_restart\s*\(", source))
              for name, source in code.items() if re.search(r"\besp_restart\s*\(", source)}
    if actual != counts:
        raise BudgetError("shutdown source: restart caller inventory changed")
    registrations = {name: len(re.findall(r"\besp_register_shutdown_handler\s*\(", source))
                     for name, source in code.items()
                     if re.search(r"\besp_register_shutdown_handler\s*\(", source)}
    if registrations != {"main/history.cpp": 1, "main/checkup.cpp": 1}:
        raise BudgetError("shutdown source: handler registration inventory changed")
    bodies = {}
    for path, name in (("main/http_config.cpp", "reboot_soon"),
                       ("main/heap_guard.cpp", "heap_guard_sample"),
                       ("main/net.cpp", "eth_fallback_task"),
                       ("main/recovery_button.cpp", "factory_reset"),
                       ("main/wifi.cpp", "wifi_finish_sta_rollback"),
                       ("main/ota_update.cpp", "activate_update"),
                       ("main/ota_update.cpp", "health_gate_task")):
        bodies[name] = stack_function_body(code[path], name)
        if len(re.findall(r"\besp_restart\s*\(\s*\)", bodies[name])) != 1:
            raise BudgetError(f"shutdown source: restart moved outside {name}")
    for name in SHUTDOWN_HTTP_CALLERS:
        body = stack_function_body(code["main/http_config.cpp"], "set_" + name)
        if len(re.findall(r"\breboot_soon\s*\(\s*\)", body)) != 1:
            raise BudgetError(f"shutdown source: HTTP restart caller set_{name} changed")
    if len(re.findall(r"\breboot_soon\s*\(\s*\)", code["main/http_config.cpp"])) != 7:
        raise BudgetError("shutdown source: unreviewed HTTP restart caller")
    for path, parent, child in (("main/hp_poll.cpp", "poll_task", "heap_guard_sample"),
                                ("main/hp_poll.cpp", "poll_task", "history_record_board"),
                                ("main/recovery_button.cpp", "button_task", "factory_reset"),
                                ("main/ota_update.cpp", "ota_task", "run_update"),
                                ("main/ota_update.cpp", "ota_task", "run_upload"),
                                ("main/ota_update.cpp", "run_update", "activate_update"),
                                ("main/ota_update.cpp", "run_upload", "activate_update")):
        if len(re.findall(r"\b" + child + r"\s*\(", stack_function_body(code[path], parent))) != 1:
            raise BudgetError(f"shutdown source: {parent}/{child} caller changed")
    for name, count in (("heap_guard_sample", 2), ("history_record_board", 2),
                        ("factory_reset", 2), ("run_update", 2), ("run_upload", 2),
                        ("activate_update", 3), ("wifi_start_sta", 2),
                        ("wifi_finish_sta_rollback", 2), ("checkup_reboot_save", 1),
                        ("history_flash_save", 1), ("history_flash_service_journal", 4)):
        actual = sum(len(re.findall(r"\b" + name + r"\s*\(", source))
                     for path, source in code.items() if path.endswith(".cpp"))
        if actual != count:
            raise BudgetError(f"shutdown source: unreviewed caller of {name}")
    history = code["main/history.cpp"]
    checkup = code["main/checkup.cpp"]
    if (not re.search(r"esp_register_shutdown_handler\(history_flash_save\)",
                      stack_function_body(history, "history_start"))
            or not re.search(r"esp_register_shutdown_handler\(checkup_reboot_save\)",
                             stack_function_body(checkup, "checkup_start"))
            or not re.search(r"history_flash_service_journal\(\s*12,\s*pdMS_TO_TICKS\(200\),\s*true\)",
                             stack_function_body(history, "history_flash_save"))
            or not re.search(r"history_flash_service_journal\(\s*3,\s*0\)",
                             stack_function_body(history, "history_record_board"))):
        raise BudgetError("shutdown source: registered handler/journal caller changed")
    boot = stack_function_body(code["main/main.cpp"], "boot_sequence")
    positions = [boot.find(name + "(") for name in ("wifi_start_sta", "history_start", "checkup_start")]
    if (any(position < 0 for position in positions) or positions != sorted(positions)
            or len(re.findall(r"\bwifi_start_sta\s*\(", code["main/main.cpp"])) != 1
            or len(re.findall(r"\bwifi_finish_sta_rollback\s*\(",
                              stack_function_body(code["main/wifi.cpp"], "wifi_start_sta"))) != 1):
        raise BudgetError("shutdown source: pre-handler WiFi rollback ordering changed")
    reset = bodies["factory_reset"]
    incomplete = re.search(r"if\s*\(wifi_e != ESP_OK \|\| !history_erased \|\| !crash_erased\)\s*\{",
                           reset)
    if (not re.search(r"history_erased\s*=\s*e == ESP_OK && wifi_e == ESP_OK\s*\?\s*"
                      r"history_flash_forget\(\)\s*:\s*false", reset)
            or incomplete is None or "return;" not in reset[incomplete.end():reset.find("}", incomplete.end())]
            or incomplete.start() > reset.find("esp_restart(")
            or not re.search(r"^\s*s_flash_forgotten\.store\(true\);",
                             stack_function_body(history, "history_flash_forget"))
            or not re.search(r"if\s*\(!s_flash_part \|\| s_flash_forgotten\.load\(\) \|\| "
                             r"s_flash_shutdown_started\.exchange\(true\)\)\s*return;",
                             stack_function_body(history, "history_flash_save"))):
        raise BudgetError("shutdown source: factory-reset journal exclusion changed")


def validate_task_stacks(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    """Check ceilings against the allocation actually passed to each application task."""
    tasks = budgets["tasks"]
    if set(tasks) != set(TASK_ALLOCATIONS):
        raise BudgetError("task allocation inventory changed or is incomplete")
    owners: dict[str, str] = {}
    for task, (source_path, pattern) in TASK_ALLOCATIONS.items():
        source = sources[source_path]
        source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
        matches = re.findall(pattern, source)
        if len(matches) != 1:
            raise BudgetError(f"task {task}: expected one machine-readable allocation")
        token = matches[0]
        if not token.isdigit():
            constants = re.findall(r"\b" + re.escape(token) + r"\s*=\s*([0-9]+)\s*;", source)
            if len(constants) != 1:
                raise BudgetError(f"task {task}: allocation constant requires review")
            token = constants[0]
        actual = int(token)
        rule = tasks[task]
        if actual != rule["stack_bytes"]:
            raise BudgetError(f"task {task}: source allocation {actual} B differs from reviewed {rule['stack_bytes']} B")
        for path in rule["paths"]:
            if path in owners:
                raise BudgetError(f"path {path}: duplicate task owner")
            expected = {"http_deadline_watchdog": "deadline", "ota_health_gate": "ota_health",
                        "ota_health_shutdown_journal": "ota_health",
                        "ota_health_shutdown_checkup": "ota_health"}.get(path)
            if path in {
                "ota_health_shutdown_checkup_fault_handoff",
                "ota_health_shutdown_checkup_fault_handoff_clock",
                "ota_health_shutdown_checkup_fault_handoff_crc",
                "ota_health_limit_deficit_restart_build",
                "ota_health_limit_deficit_restart_erase",
                *(f"ota_health_shutdown_cycling_{'snapshot' if phase == 'checkpoint' else phase}"
                  for phase in (*CYCLING_WRITE_STACK, *CYCLING_RESTORE_STACK)),
                *(f"ota_health_shutdown_fault_{phase}"
                  for phase in (*FAULT_WRITE_STACK, *FAULT_RESTORE_STACK)),
            }:
                expected = "ota_health"
            if path in stop_stack.PATHS:
                expected = stop_stack.PATHS[path][0]
            if path in heater_stack.rules.PATHS:
                expected = heater_stack.rules.PATHS[path][0]
            if expected is None:
                candidates = [owner for owner in tasks if path.startswith(owner + "_")]
                if len(candidates) != 1:
                    raise BudgetError(f"path {path}: task owner prefix requires review")
                expected = candidates[0]
            if expected != task:
                raise BudgetError(f"path {path}: source-bound owner must remain {expected}")
            owners[path] = task
            if budgets["paths"][path]["max_bytes"] > actual - rule["reserve_bytes"]:
                raise BudgetError(f"path {path}: ceiling must retain {rule['reserve_bytes']} B on {task} stack {actual}")
    if set(owners) != set(budgets["paths"]):
        raise BudgetError("every stack path must have exactly one source-bound task owner")


def validate_task_inventory(sources: dict[str, str]) -> None:
    expected: dict[str, int] = {}
    for task, (path, _) in TASK_ALLOCATIONS.items():
        if task not in ("httpd", "main", "sdk_mqtt"):
            expected[path] = expected.get(path, 0) + 1
    for path, source in sources.items():
        source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
        count = len(re.findall(r"\bxTaskCreate[A-Za-z0-9_]*\s*\(", source))
        if count != expected.get(path, 0):
            raise BudgetError(f"task creation inventory requires review: {path}")
    if not set(expected) <= set(sources):
        raise BudgetError("task creation source inventory is incomplete")


def validate_syslog_queue(source: str) -> None:
    """Bind the reviewed short SDK continuation to one valid nonblocking message queue."""
    source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
    if (len(re.findall(r"\bs_queue\s*=", source)) != 2
            or len(re.findall(r"s_queue\s*=\s*xQueueCreate\(32,\s*sizeof\(SyslogMsg\)\)", source)) != 1
            or len(re.findall(r"xQueueSend\(s_queue,\s*&m,\s*0\)", source)) != 1
            or len(re.findall(r"\bxQueueSend\s*\(", source)) != 1
            or re.search(r"\bxQueueAddToSet\s*\(", source)
            or not re.search(r"void syslog_send\([^\n]+\)\s*\{\s*if \(!s_queue\) return;", source)):
        raise BudgetError("Syslog queue: valid nonblocking fixed-message contract changed")


def validate_small_task_diagnostics(sources: dict[str, str]) -> None:
    defaults = sources["sdkconfig.defaults"]
    if (not re.search(r"(?m)^CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y$", defaults)
            or not re.search(r"(?m)^CONFIG_LOG_DEFAULT_LEVEL_INFO=y$", defaults)
            or re.search(r"(?m)^CONFIG_LOG_VERSION(?:_?2=y|=2)$", defaults)
            or any(re.search(r"\besp_log_set_vprintf\s*\(", source) for source in sources.values())):
        raise BudgetError("diagnostic console: reviewed USB/INFO/default-vprintf contract changed")
    for task in ("led", "button", "wifi", "eth"):
        path = TASK_ALLOCATIONS[task][0]
        source = re.sub(r"/\*.*?\*/|//[^\n]*", "", sources[path], flags=re.S)
        calls = re.findall(r'\bdiag_printf\s*\(\s*((?:"(?:[^"\\]|\\.)*"\s*)+)', source)
        if len(calls) != len(re.findall(r"\bdiag_printf\s*\(", source)):
            raise BudgetError(f"task {task}: dynamic diagnostic format requires review")
        for call in calls:
            literals = re.findall(r'"((?:[^"\\]|\\.)*)"', call)
            fmt = "".join(literals).replace("%%", "")
            if re.search(r"%[-+ \x230-9.*$hlLjzt]*[aAeEfFgG]", fmt):
                raise BudgetError(f"task {task}: floating diagnostic format requires a new stack bound")


def validate_mqtt_tls_client(source: str) -> None:
    """Exclude unreviewed client-certificate/PSK/private-key continuations explicitly."""
    source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
    expected = {"task.stack_size", "broker.address.uri", "broker.verification.crt_bundle_attach",
                "credentials.client_id", "credentials.username", "credentials.authentication.password",
                "session.keepalive", "outbox.limit", "session.last_will.topic", "session.last_will.msg",
                "session.last_will.msg_len", "session.last_will.qos", "session.last_will.retain"}
    fields = re.findall(r"\bcfg\.([a-z_0-9]+(?:\.[a-z_0-9]+)*)\s*=", source)
    if (len(re.findall(r"\besp_mqtt_client_config_t\s+cfg\s*=\s*\{\s*\}\s*;", source)) != 1
            or len(fields) != len(expected) or set(fields) != expected
            or not re.search(r"cfg\.broker\.verification\.crt_bundle_attach\s*=\s*esp_crt_bundle_attach\s*;", source)):
        raise BudgetError("MQTT TLS client: reviewed zero-init/bundle/password field contract changed")


def validate_env_i2c(source: str) -> None:
    """Bind ENV and HTTP-probe transfers to short synchronous operations and 7-bit devices."""
    source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
    expected_fields = {"dev_addr_length", "device_address", "scl_speed_hz", "i2c_port", "sda_io_num",
                       "scl_io_num", "clk_source", "glitch_ignore_cnt", "flags.enable_internal_pullup"}
    fields = re.findall(r"\bcfg\.([a-z_0-9]+(?:\.[a-z_0-9]+)*)\s*=", source)
    if (set(fields) != expected_fields or len(fields) != len(expected_fields)
            or len(re.findall(r"i2c_master_bus_config_t\s+cfg\s*=\s*\{\s*\}\s*;", source)) != 1
            or not re.search(r"cfg\.dev_addr_length\s*=\s*I2C_ADDR_BIT_LEN_7\s*;", source)):
        raise BudgetError("ENV I2C: zero-init synchronous bus and 7-bit device contract changed")
    allowed = {"i2c_new_master_bus", "i2c_del_master_bus", "i2c_master_bus_add_device",
               "i2c_master_bus_rm_device", "i2c_master_transmit", "i2c_master_receive",
               "i2c_master_transmit_receive"}
    if not set(re.findall(r"\b(i2c_[a-z_]+)\s*\(", source)) <= allowed:
        raise BudgetError("ENV I2C: new operation or callback registration needs stack review")
    arrays = re.findall(r"\buint8_t\s+(bytes|command|raw|sht_raw|qmp_raw|calibration_raw)\[([0-9]+)\]", source)
    expected_arrays = {"bytes": 2, "command": 2, "raw": 6, "sht_raw": 6, "qmp_raw": 6, "calibration_raw": 25}
    if (len(arrays) != 7 or any(int(size) != expected_arrays[name] for name, size in arrays)):
        raise BudgetError("ENV I2C: fixed 2/6/25-byte data buffers require review")
    read = (r"\bread_reg\(\s*[a-z_][a-z_0-9.]*,\s*(?:0x[0-9a-f]+|reg),\s*&?[a-z_][a-z_0-9.]*,\s*"
            r"(?:1|sizeof\((?:sensor\.calibration_raw|qmp_raw)\))\s*\)")
    transmit = r"i2c_master_transmit\([^,]+,\s*(bytes|command),\s*sizeof\(\1\),\s*I2C_TIMEOUT_MS\)"
    receive = r"i2c_master_receive\([^,]+,\s*(sht_raw|raw),\s*sizeof\(\1\),\s*I2C_TIMEOUT_MS\)"
    if (len(re.findall(r"\bread_reg\s*\(", source)) != 8 or len(re.findall(read, source)) != 7
            or len(re.findall(r"\bi2c_master_transmit\s*\(", source)) != 3 or len(re.findall(transmit, source)) != 3
            or len(re.findall(r"\bi2c_master_receive\s*\(", source)) != 2 or len(re.findall(receive, source)) != 2
            or len(re.findall(r"\bi2c_master_transmit_receive\s*\(", source)) != 1
            or not re.search(r"i2c_master_transmit_receive\(dev,\s*&reg,\s*1,\s*data,\s*size,\s*I2C_TIMEOUT_MS\)", source)):
        raise BudgetError("ENV I2C: short fixed-operation/data-length caller contract changed")


def validate_json_recursion(budgets: dict[str, Any], json_source: str,
                            mcp_source: str, adapter_source: str) -> None:
    json_matches = re.findall(r"\bJSON_MAX_DEPTH\s*=\s*([0-9]+)\s*;", json_source)
    mcp_matches = re.findall(r"if\s*\(depth\s*>\s*([0-9]+)\)\s*return false;", mcp_source)
    if json_matches != ["16"] or mcp_matches != ["16"]:
        raise BudgetError("JSON recursion source limits require review")
    if (not re.search(r"\bMQTT_JSON_MAX_DEPTH\s*=\s*JSON_MAX_DEPTH\s*;", json_source)
            or not re.search(r"\bjson_payload_depth_ok\(std::string_view json,\s*size_t max_depth\s*=\s*MQTT_JSON_MAX_DEPTH\)", json_source)):
        raise BudgetError("MQTT JSON depth default must remain bound to JSON_MAX_DEPTH")
    adapter = (
        r"inline\s+cJSON\*\s+json_parse_document\(std::string_view\s+payload\)\s*\{\s*"
        r"if\s*\(!json_payload_is_object\(payload\)\)\s*return nullptr;\s*"
        r"return\s+json_parse_bounded\(\s*payload,\s*"
        r"\[\]\(const char\* bytes,\s*size_t length,\s*const char\*\* end\)\s*noexcept\s*\{\s*"
        r"return cJSON_ParseWithLengthOpts\(bytes,\s*length,\s*end,\s*false\);\s*\},\s*"
        r"\[\]\(cJSON\* root\)\s*noexcept\s*\{\s*cJSON_Delete\(root\);\s*\},\s*"
        r"JSON_MAX_DEPTH\s*\);\s*\}")
    if not re.search(adapter, adapter_source):
        raise BudgetError("bounded cJSON adapter must bind JSON_MAX_DEPTH as its fourth argument")
    for owner in ("hp", "mqtt", "board", "env3", "diagnostics", "circulation", "gas_comparison"):
        name = f"httpd_config_{owner}"
        rule = budgets["paths"].get(name)
        if rule is None or rule["multipliers"] != {"cjson_parse_value": 17, "cjson_delete": 17}:
            raise BudgetError(f"path {name}: cJSON parse and simultaneous cleanup need depth + root")
    for name in ("mqtt_circulation_parse", "mqtt_circulation_probe_parse"):
        rule = budgets["paths"].get(name)
        if rule is None or rule["multipliers"] != {"cjson_parse_value": 17, "cjson_delete": 17}:
            raise BudgetError(f"path {name}: bounded shared cJSON recursion and cleanup need depth + root")
    rule = budgets["paths"].get("httpd_mcp_parse")
    if rule is None or rule["multipliers"] != {"mcp_json_value": 18}:
        raise BudgetError("path httpd_mcp_parse: MCP needs depth + root + early-reject frame")


def validate_integer_source(source: str, callers: dict[str, str]) -> None:
    # Match only the two small source functions, independently of surrounding JSON helpers.
    reviewed = """
__attribute__((noinline)) inline void
json_append_integer_field_impl(std::string& out, std::string_view prefix, uint64_t magnitude,
                               bool negative, bool valid) {
    out.append(prefix.data(), prefix.size());
    if (!valid) { out += "null"; return; }
    char digits[20];
    const auto result = std::to_chars(digits, digits + sizeof(digits), magnitude);
    if (negative) out += '-';
    out.append(digits, static_cast<size_t>(result.ptr - digits));
}
template <typename Integer>
__attribute__((always_inline)) inline void
json_append_integer_field(std::string& out, std::string_view prefix, Integer value,
                          bool valid = true) {
    static_assert(std::is_integral_v<Integer> && !std::is_same_v<Integer, bool>);
    using Unsigned = std::make_unsigned_t<Integer>;
    const bool negative = std::is_signed_v<Integer> && value < 0;
    const Unsigned bits = static_cast<Unsigned>(value);
    const Unsigned magnitude = negative ? Unsigned(0) - bits : bits;
    json_append_integer_field_impl(out, prefix, static_cast<uint64_t>(magnitude), negative, valid);
}
"""
    compact = lambda text: re.sub(r"\s+", "", text)
    if (compact(reviewed) not in compact(source)
            or len(re.findall(r"\bjson_append_integer_field_impl\s*\(", source)) != 2
            or len(re.findall(r"\bjson_append_integer_field\s*\(", source)) != 1):
        raise BudgetError("integer formatter source: fixed uint64/20-byte/inline magnitude contract changed")
    expected = {"main/logic/heartbeat.hpp": 33}
    if (set(callers) != set(expected)
            or any(len(re.findall(r"\bjson_append_integer_field\s*\(", callers[path])) != count
                   for path, count in expected.items())):
        raise BudgetError("integer formatter source: reviewed builder caller inventory changed")


def validate_discovery_builder_paths(budgets: dict[str, Any]) -> None:
    # These out-of-line builders return before synchronous SDK/TLS publication. Keep their
    # ordinary construction frames required without inventing overlap with the TLS paths.
    required = {
        "mqtt_discovery": {"json_literal_member"},
        "mqtt_crash": {"json_literal_member", "ha_discovery_identity"},
        "mqtt_heartbeat_discovery_build": {
            "mqtt_board_discovery", "json_literal_member", "ha_discovery_identity"},
        "mqtt_env3_discovery_build": {"json_literal_member", "ha_discovery_identity"},
    }
    owned = budgets["tasks"]["mqtt"]["paths"]
    for path, symbols in required.items():
        rule = budgets["paths"].get(path)
        if rule is None or path not in owned or not symbols.issubset(rule["symbols"]):
            raise BudgetError(f"discovery builder path {path}: required helper coverage missing")


def reviewed_mqtt_retirement_paths() -> dict[str, list[str]]:
    """Reviewed simultaneous callers, with conservative SDK callback sibling sums.

    The 1536-byte ordinary library/ROM envelope stays unchanged. NVS codec buffers are
    already in the measured store/codec frames. Encode, decode and flash operations run
    successively and have separate paths. The task owns the persistent identity buffer.
    Page/blob loops do not recurse; requestNewPage may copy live entries and erase a page.
    Enqueue constructs and copies into the outbox without synchronously entering TLS.
    """
    allocation = ["tls_calloc", "sdk_malloc_caps", "sdk_malloc_base", "sdk_malloc_aligned",
                  "sdk_multi_aligned_offset", "sdk_multi_aligned_impl", "sdk_multi_lock",
                  "sdk_queue_critical", "sdk_queue_compare_swap", "runtime_task_entry"]
    enqueue = ["mqtt_retire_exact", "mqtt_enqueue_id", "sdk_mqtt_enqueue_api",
               "sdk_mqtt_enqueue", "sdk_mqtt_outbox_enqueue"] + allocation
    prefixes = {
        "legacy": ["mqtt_cleanup", "mqtt_pending_retirement", "mqtt_legacy_retract"],
        "legacy_heartbeat": ["mqtt_board_discovery", "mqtt_legacy_retract"],
        "legacy_crash": ["mqtt_crash", "mqtt_legacy_retract"],
        "stale": ["mqtt_cleanup", "mqtt_pending_retirement", "mqtt_retract_stale"],
        "stale_discovery": ["mqtt_discovery", "mqtt_retract_stale"],
        "profile": ["mqtt_cleanup", "mqtt_pending_retirement", "mqtt_retire_profile"],
        "profile_discovery": ["mqtt_discovery", "mqtt_retire_profile"],
        "periodic": ["mqtt_cleanup", "mqtt_pending_retirement"],
        "probe": ["mqtt_cleanup", "mqtt_pending_retirement", "mqtt_cleanup_probe"],
    }
    paths = {f"mqtt_retirement_{name}_enqueue": ["mqtt_task"] + callers + enqueue
             for name, callers in prefixes.items()}
    paths["mqtt_source_cleanup_enqueue"] = ["mqtt_task", "mqtt_cleanup"] + enqueue[1:]
    for name, helpers in (
        ("make", ["mqtt_retirement_identity_make", "mqtt_retirement_identity_capture"]),
        ("scan", ["mqtt_retirement_scan", "mqtt_retirement_identity_matches",
                  "mqtt_retirement_identity_compare"]),
    ):
        paths[f"mqtt_retirement_identity_{name}"] = [
            "mqtt_task", "mqtt_discovery", "mqtt_retire_profile"] + helpers
        paths[f"mqtt_retirement_pending_identity_{name}"] = [
            "mqtt_task", "mqtt_cleanup", "mqtt_pending_retirement", "mqtt_retire_profile"] + helpers
    paths["mqtt_periodic_retirement_request"] = ["mqtt_task", "mqtt_periodic_request"]
    read = ["sdk_nvs_partition_read", "sdk_partition_read", "sdk_flash_read",
            "sdk_flash_driver_read", "sdk_flash_hal_read", "sdk_flash_hal_poll"]
    # Program and wait/status callbacks are siblings. Summing both bounds every supported
    # DIO driver branch while rejecting source/config/frame drift before reusing this model.
    write = ["sdk_nvs_partition_write", "sdk_partition_write", "sdk_flash_write",
             "sdk_flash_driver_write", "sdk_flash_driver_page_program", "sdk_flash_wait_idle",
             "sdk_flash_read_reg", "sdk_flash_host_status", "sdk_flash_host_program",
             "sdk_flash_hal_program", "sdk_flash_hal_common", "sdk_flash_hal_poll",
             "sdk_flash_os_start", "sdk_flash_os_end"]
    erase = ["sdk_nvs_partition_erase", "sdk_partition_erase", "sdk_flash_erase",
             "sdk_flash_driver_erase", "sdk_flash_wait_idle", "sdk_flash_read_reg",
             "sdk_flash_host_status", "sdk_flash_host_erase", "sdk_flash_hal_common",
             "sdk_flash_hal_poll", "sdk_flash_os_start", "sdk_flash_os_end"]
    opened = ["sdk_nvs_open", "sdk_nvs_open_partition", "sdk_nvs_manager_open", "sdk_nvs_namespace"]
    get = ["sdk_nvs_get_blob", "sdk_nvs_get_blob_impl"]
    put = ["sdk_nvs_set_blob", "sdk_nvs_handle_set", "sdk_nvs_write"]
    loaded = {
        "decode": ["mqtt_retirement_decode"],
        "open": opened + allocation,
        "size": get + ["sdk_nvs_handle_size", "sdk_nvs_size", "sdk_nvs_find",
                       "sdk_nvs_page_find", "sdk_nvs_page_read_entry"] + read,
        "read": get + ["sdk_nvs_handle_get", "sdk_nvs_read", "sdk_nvs_read_multi",
                       "sdk_nvs_page_read", "sdk_nvs_page_variable_read",
                       "sdk_nvs_page_read_entry"] + read,
        "close": ["sdk_nvs_close"] + allocation,
    }
    # Load runs from both the unconditional cleanup service and gated discovery.
    for name, continuation in loaded.items():
        for caller, prefix in (("load", ["mqtt_cleanup"]),
                               ("discovery_load", ["mqtt_discovery"])):
            paths[f"mqtt_retirement_{caller}_{name}"] = [
                "mqtt_task"] + prefix + ["mqtt_provenance_load", "mqtt_retirement_store_load"] + continuation
    saved = {
        "encode": ["mqtt_retirement_encode"],
        "open": opened + allocation,
        "namespace_compaction": opened + ["sdk_nvs_write", "sdk_nvs_request_page",
            "sdk_nvs_page_copy", "sdk_nvs_page_init", "sdk_nvs_page_write_entry"] + write,
        "namespace_erase": opened + ["sdk_nvs_write", "sdk_nvs_request_page",
            "sdk_nvs_activate_page", "sdk_nvs_page_erase"] + erase,
        "write": put + ["sdk_nvs_write_multi", "sdk_nvs_page_write",
                        "sdk_nvs_page_write_entry", "sdk_nvs_page_write_data"] + write,
        "compaction": put + ["sdk_nvs_write_multi", "sdk_nvs_request_page", "sdk_nvs_page_copy",
                             "sdk_nvs_page_init", "sdk_nvs_page_write_entry"] + write,
        "compaction_erase": put + ["sdk_nvs_write_multi", "sdk_nvs_request_page",
                                   "sdk_nvs_activate_page", "sdk_nvs_page_erase"] + erase,
        "compare": put + ["sdk_nvs_cmp_multi", "sdk_nvs_page_cmp", "sdk_nvs_page_read_entry"] + read,
        "find": put + ["sdk_nvs_find", "sdk_nvs_page_find", "sdk_nvs_page_read_entry"] + read,
        "erase_old": put + ["sdk_nvs_erase_multi", "sdk_nvs_page_erase_item",
                            "sdk_nvs_page_erase_entry", "sdk_nvs_page_alter_range"] + write,
        "commit": ["sdk_nvs_commit", "sdk_nvs_handle_commit"],
        "close": ["sdk_nvs_close"] + allocation,
    }
    for name, continuation in saved.items():
        paths[f"mqtt_retirement_save_{name}"] = ["mqtt_task", "mqtt_discovery",
            "mqtt_provenance_save", "mqtt_retirement_store_save"] + continuation
    paths["mqtt_retirement_diagnostic"] = ["mqtt_task", "mqtt_discovery", "mqtt_provenance_save",
        "mqtt_retirement_note", "diag_log", "diag_syslog", "sdk_queue_send", "sdk_queue_remove_event",
        "sdk_queue_yield_required", "sdk_queue_yield_other", "sdk_queue_crosscore_yield",
        "sdk_queue_crosscore_send", "sdk_queue_critical", "sdk_queue_compare_swap", "runtime_task_entry"]
    return paths


def validate_mqtt_retirement_paths(budgets: dict[str, Any]) -> None:
    expected = reviewed_mqtt_retirement_paths()
    owned = budgets["tasks"]["mqtt"]
    if owned["stack_bytes"] != 7168 or owned["reserve_bytes"] != 1024:
        raise BudgetError("MQTT retirement paths: reviewed 7168/1024 task allocation must remain fixed")
    for name, members in expected.items():
        rule = budgets["paths"].get(name)
        if (rule is None or name not in owned["paths"] or rule["symbols"] != members
                or rule["multipliers"] != {} or rule["base_bytes"] != 1536
                or rule["max_bytes"] != 5120):
            raise BudgetError(f"MQTT retirement path {name}: reviewed caller/SDK/codec continuation missing or changed")
    tls = {
        "mqtt_cleanup_tls": ["mqtt_task", "mqtt_cleanup", "mqtt_pending_retirement", "mqtt_cleanup_probe"],
        "mqtt_cleanup_probe_tls": ["mqtt_task", "mqtt_crash", "mqtt_cleanup_probe_start"],
    }
    for name, members in tls.items():
        rule = budgets["paths"].get(name)
        if (rule is None or name not in owned["paths"] or rule["symbols"] != members
                or rule["multipliers"] != {} or rule["base_bytes"] != 4608
                or rule["max_bytes"] != 6144):
            raise BudgetError(f"MQTT retirement path {name}: synchronous probe TLS continuation changed")
    if "mqtt_retract_ungrouped" in budgets["symbols"] or any(
            name in budgets["paths"] for name in ("mqtt_legacy_retract_tls", "mqtt_retract_ungrouped_tls")):
        raise BudgetError("MQTT retirement paths: obsolete synchronous retirement accounting remains")


def reviewed_mqtt_discovery_paths() -> dict[str, tuple[str, list[str], dict[str, int], int, int]]:
    """Independent callback descents, including the JSON depth-nine rejection frame.

    DATA is dispatched after the transport read returns. SUBSCRIBE may instead report
    ERROR synchronously; its ordinary callback and TLS continuations are separate.
    The existing 1536-byte library/ROM and 4608-byte TLS envelopes are unchanged.
    scan_string/skip_ws and constructor/destructor sibling sums are conservative.
    """
    event = ["sdk_mqtt_task", "mqtt_event_loop", "mqtt_callback"]
    captured = event + ["mqtt_owner_capture"]
    parser = captured + ["mqtt_owner_parse"]
    paths: dict[str, tuple[str, list[str], dict[str, int], int, int]] = {}

    def callback(name: str, members: list[str], recursion: int = 0) -> None:
        paths["sdk_mqtt_discovery_" + name] = (
            "sdk_mqtt", members,
            {"ota_manifest_skip_value": recursion} if recursion else {}, 1536, 5120)

    callback("namespace", captured + ["mqtt_owner_namespace", "mqtt_owner_view_substr",
                                       "mqtt_owner_view_equal"])
    callback("blocked", captured + ["mqtt_owner_block"])
    scan = ["ota_manifest_skip_value", "mqtt_owner_scan_string", "mqtt_owner_skip_ws"]
    # Source-bound entry depths are one (root/device) and two (availability entry).
    # Depths 1..8 plus the rejected depth 9 need nine simultaneous frames, not eight.
    callback("root_json", parser + scan, 9)
    callback("device_json", parser + ["mqtt_owner_device"] + scan, 9)
    callback("availability_json", parser + ["mqtt_owner_availability_entry"] + scan, 8)
    identifiers = parser + ["mqtt_owner_device", "mqtt_owner_identifiers"]
    callback("identifier_string", identifiers + ["mqtt_owner_string", "mqtt_owner_scan_string",
                                                   "mqtt_owner_skip_ws"])
    callback("identifier_compare", identifiers + ["mqtt_owner_equals", "mqtt_owner_string_byte",
                                                    "mqtt_owner_view_substr", "mqtt_owner_view_equal"])
    callback("device_key", parser + ["mqtt_owner_device", "mqtt_owner_key", "mqtt_owner_string",
                                       "mqtt_owner_scan_string", "mqtt_owner_skip_ws"])
    callback("identifier_token", identifiers + ["mqtt_owner_token", "mqtt_owner_skip_ws"])
    callback("identifier_end", identifiers + ["mqtt_owner_end", "mqtt_owner_skip_ws"])
    callback("availability_topic", parser + ["mqtt_owner_availability_entry", "mqtt_owner_owned_topic",
                                               "mqtt_owner_topic_equals", "mqtt_owner_string_byte"])
    callback("input_filter", event + ["mqtt_input_capture", "mqtt_input_filter", "mqtt_input_match",
                                        "mqtt_owner_view_equal", "mqtt_input_lock", "mqtt_input_unlock"])
    paths["mqtt_discovery_owner_subscribe_tls"] = (
        "mqtt", ["mqtt_task", "mqtt_owner_service"], {}, SDK_TLS_LIMIT, 6144)
    paths["mqtt_discovery_owner_subscribe_callback"] = (
        "mqtt", ["mqtt_task", "mqtt_owner_service", "sdk_subscribe_single", "sdk_subscribe_multiple",
                 "tls_esp_mqtt_write", "mqtt_event_loop", "mqtt_callback", "diag_log", "diag_syslog",
                 "sdk_queue_send", "sdk_queue_remove_event", "sdk_queue_critical", "runtime_task_entry"],
        {}, 1536, 5120)
    return paths


def validate_mqtt_discovery_paths(budgets: dict[str, Any], mqtt_source: str,
                                  owner_source: str, json_source: str) -> None:
    for owner, allocation in (("mqtt", 7168), ("sdk_mqtt", 6144)):
        task = budgets["tasks"][owner]
        if task["stack_bytes"] != allocation or task["reserve_bytes"] != 1024:
            raise BudgetError("MQTT discovery paths: task allocation/reserve changed")
    for name, (owner, members, multipliers, base, maximum) in reviewed_mqtt_discovery_paths().items():
        rule = budgets["paths"].get(name)
        if (rule is None or name not in budgets["tasks"][owner]["paths"]
                or rule["symbols"] != members or rule["multipliers"] != multipliers
                or rule["base_bytes"] != base or rule["max_bytes"] != maximum):
            raise BudgetError(f"MQTT discovery path {name}: caller/owner/recursion/envelope changed")
    mqtt = stack_source_code(mqtt_source)
    for parent, child in (("on_mqtt", "capture_discovery_owner_frame"),
                          ("on_mqtt", "capture_circulation_frame"),
                          ("capture_discovery_owner_frame", "mqtt_discovery_payload_owned"),
                          ("capture_circulation_frame", "discovery_topic_is_current_input"),
                          ("capture_circulation_frame", "mqtt_discovery_namespace_topic"),
                          ("mqtt_task", "service_discovery_owner_guard"),
                          ("service_discovery_owner_guard", "esp_mqtt_client_subscribe")):
        if len(re.findall(r"\b" + child + r"\s*\(", stack_function_body(mqtt, parent))) != 1:
            raise BudgetError(f"MQTT discovery source: {parent}/{child} caller changed")
    callback = stack_function_body(mqtt, "on_mqtt")
    data = re.split(r"\bcase\s+MQTT_EVENT_DATA\s*:", callback)
    if (len(data) != 2 or "capture_discovery_owner_frame" in data[0]
            or not re.search(r"capture_discovery_owner_frame\(e\);\s*capture_circulation_frame\(e\);", data[1])):
        raise BudgetError("MQTT discovery source: parser/input callbacks must remain DATA-only siblings")
    if len(re.findall(r"esp_mqtt_client_register_event\([^;]+\bon_mqtt\s*,\s*nullptr\)", mqtt)) != 1:
        raise BudgetError("MQTT discovery source: SDK event registration changed")
    source = stack_source_code(owner_source)
    expected_depths = {"parse": ["1"], "device": ["1"], "availability_entry": ["2"]}
    for method, depths in expected_depths.items():
        body = stack_function_body(source, method)
        if re.findall(r"detail::skip_json_value\(json,\s*len,\s*pos,\s*([0-9]+)\)", body) != depths:
            raise BudgetError(f"MQTT discovery source: {method} JSON entry depth changed")
    primitive = stack_function_body(stack_source_code(json_source), "skip_json_value")
    if (re.findall(r"\bMAX_JSON_DEPTH\s*=\s*([0-9]+)\s*;", primitive) != ["8"]
            or not re.search(r"if\s*\(pos\s*>=\s*len\s*\|\|\s*depth\s*>\s*MAX_JSON_DEPTH\)\s*return\s+false;", primitive)
            or len(re.findall(r"skip_json_value\(json,\s*len,\s*pos,\s*depth\s*\+\s*1\)", primitive)) != 2):
        raise BudgetError("MQTT discovery source: bounded JSON recursion/rejection frame changed")


CONFIG_DOCUMENT_OWNERS = frozenset({
    "config_hp", "config_mqtt", "config_board", "config_env3",
    "config_diagnostics", "config_circulation", "config_gas_comparison",
    "circulation_parser", "hp_query_probe",
    "config_wifi", "config_syslog", "config_ntp",
})
CONFIG_DOCUMENT_PATHS = frozenset({
    "httpd_config_hp", "httpd_config_mqtt", "httpd_config_board", "httpd_config_env3",
    "httpd_config_diagnostics", "httpd_config_circulation", "httpd_config_gas_comparison",
    "httpd_hp_query_probe", "httpd_config_save", "httpd_config_save_link", "httpd_config_board_save",
    "httpd_mqtt_tls",
    "httpd_i2c_read", "httpd_i2c_write", "httpd_i2c_receive",
    "httpd_board_i2c_read", "httpd_board_i2c_write", "httpd_board_i2c_receive",
    "httpd_checkup_schema",
    "httpd_limit_deficit_layout", "httpd_limit_deficit_detect", "httpd_limit_deficit_consent_bind",
    "httpd_limit_deficit_restart_build", "httpd_limit_deficit_restart_erase",
    *(f"httpd_shutdown_{name}_{phase}" for name in SHUTDOWN_HTTP_CALLERS
      for phase in ("journal", "checkup",
                    "checkup_fault_handoff", "checkup_fault_handoff_clock",
                    "checkup_fault_handoff_crc",
                    *(f"cycling_{'snapshot' if part == 'checkpoint' else part}"
                      for part in CYCLING_WRITE_STACK),
                    *(f"cycling_{part}" for part in CYCLING_RESTORE_STACK),
                    *(f"fault_{part}" for part in FAULT_WRITE_STACK),
                    *(f"fault_{part}" for part in FAULT_RESTORE_STACK))),
})
CONFIG_DOCUMENT_PATHS |= frozenset(
    name for name, (owner, rule) in stop_stack.PATHS.items()
    if owner == "httpd" and set(rule["symbols"]) & CONFIG_DOCUMENT_OWNERS)
CONFIG_DOCUMENT_PATHS |= frozenset(
    name for name, (owner, rule) in heater_stack.rules.PATHS.items()
    if owner == "httpd" and set(rule["symbols"]) & CONFIG_DOCUMENT_OWNERS)
STAGED_MUTATION_PATHS = frozenset(
    sorted(path for path in CONFIG_DOCUMENT_PATHS if "_heater_" not in path)
    + sorted(heater_stack.mutation_path_names() & CONFIG_DOCUMENT_PATHS))
STAGED_STACK_LIMITS = {"config_document": 48, "http_values_snapshot": 208,
                       "mqtt_modbus_count": 80, "mqtt_modbus_emit": 48}
CONFIG_DOCUMENT_CALLS = {
    "set_wifi": 512, "set_mqtt": 512,
    "parse_circulation_request": 1280, "set_diagnostics": 128, "set_gas_comparison": 512,
    "set_hp": 2048, "set_syslog": 512, "set_ntp": 256, "set_board": 512,
    "set_env3": 256, "set_ota": 128, "set_lang": 128, "hp_query_probe": 192,
}


def validate_staged_stack_paths(budgets: dict[str, Any], sources: dict[str, str],
                                mqtt_group: str) -> None:
    # These sequential phases are deliberately summed, retaining every earlier caller bound,
    # SDK continuation and path ceiling. No outlined work disappears into an unmeasured helper.
    for symbol, maximum in STAGED_STACK_LIMITS.items():
        rule = budgets["symbols"].get(symbol)
        if rule is None or rule["max_bytes"] != maximum:
            raise BudgetError(f"staged stack: reviewed required frame {symbol}/{maximum} changed")
    values = budgets["paths"].get("httpd_values", {})
    modbus = budgets["paths"].get("mqtt_modbus_build", {})
    if (values.get("symbols") != ["http_values", "http_values_snapshot"]
            or values.get("multipliers") != {} or values.get("base_bytes") != 1536
            or values.get("max_bytes") != 8192):
        raise BudgetError("staged stack: complete values caller/snapshot path changed")
    if (modbus.get("symbols") != ["mqtt_task", "mqtt_modbus_values", "mqtt_modbus_payload",
                                  "mqtt_modbus_count", "mqtt_modbus_emit"]
            or modbus.get("multipliers") != {} or modbus.get("base_bytes") != 1536
            or modbus.get("max_bytes") != 5120):
        raise BudgetError("staged stack: complete Modbus caller/count/emission path changed")
    if (not (CONFIG_DOCUMENT_PATHS | {"httpd_values"}) <= set(budgets["tasks"]["httpd"]["paths"])
            or "mqtt_modbus_build" not in budgets["tasks"]["mqtt"]["paths"]):
        raise BudgetError("staged stack: measured phase task ownership changed")
    config_paths = {name for name, rule in budgets["paths"].items()
                    if name.startswith("httpd_") and set(rule["symbols"]) & CONFIG_DOCUMENT_OWNERS}
    if config_paths != CONFIG_DOCUMENT_PATHS:
        raise BudgetError("staged stack: config document path inventory changed")
    for name in config_paths:
        if budgets["paths"][name]["symbols"].count("config_document") != 1:
            raise BudgetError(f"staged stack: config document frame missing from {name}")

    config = stack_source_code(sources["main/http_config.cpp"])
    status = stack_source_code(sources["main/http_status.cpp"])
    if (not re.search(r"__attribute__\(\(noinline\)\)\s+static\s+cJSON\*\s+read_config_document\(", config)
            or not re.search(r"__attribute__\(\(noinline\)\)\s+static\s+ValuesSnapshot\s+take_values_snapshot\(", status)):
        raise BudgetError("staged stack: measured parser/snapshot outlining changed")
    document = stack_function_body(config, "read_config_document")
    if (not re.search(r"std::unique_ptr<char\[\]>\s+body\(new\s+char\[capacity\]\);", document)
            or len(re.findall(r"\bhttp_read_body\(req,\s*body\.get\(\),\s*capacity\)", document)) != 1
            or len(re.findall(r"\bjson_parse_document\(std::string_view\(body\.get\(\),\s*"
                              r"static_cast<size_t>\(length\)\)\)", document)) != 1
            or not re.search(r"return\s+root;\s*$", document)):
        raise BudgetError("staged stack: parser heap scratch and bounded adapter changed")
    if len(re.findall(r"\bread_config_document\s*\(", config)) != len(CONFIG_DOCUMENT_CALLS) + 1:
        raise BudgetError("staged stack: config document caller inventory changed")
    for name, capacity in CONFIG_DOCUMENT_CALLS.items():
        body = stack_function_body(config, name)
        if len(re.findall(r"\bread_config_document\(req,\s*" + str(capacity)
                          + r",\s*parse_error\)", body)) != 1:
            raise BudgetError(f"staged stack: config document caller/capacity changed in {name}")
    values_body = stack_function_body(status, "http_send_values_json")
    if (len(re.findall(r"\btake_values_snapshot\(\)", values_body)) != 1
            or len(re.findall(r"\bHttpJsonChunks\b", values_body)) != 1
            or not re.search(r"ValuesSnapshot\s+snapshot\s*=\s*take_values_snapshot\(\);\s*"
                             r"HttpJsonChunks\s+j\(", values_body)):
        raise BudgetError("staged stack: values preparation must finish before transfer")
    group = stack_source_code(mqtt_group)
    if (not re.search(r"inline\s+__attribute__\(\(noinline\)\)\s+size_t\s+flat_json_size\(", group)
            or not re.search(r"inline\s+__attribute__\(\(noinline\)\)\s+std::string\s+build_flat_json\(", group)):
        raise BudgetError("staged stack: counted Modbus phases must remain separately measured")
    count_body = stack_function_body(group, "flat_json_size")
    payload_body = stack_function_body(group, "build_flat_json")
    if (len(re.findall(r"\bappend_flat_json\(out,\s*vals\)", count_body)) != 1
            or len(re.findall(r"\bflat_json_size\(vals\)", payload_body)) != 1
            or len(re.findall(r"\bappend_flat_json\(j,\s*vals\)", payload_body)) != 1):
        raise BudgetError("staged stack: shared Modbus count/emission encoder changed")


CHECKUP_SCHEMA_CHAIN = [
    "checkup_detect_schema", "checkup_schema", "checkup_schema_row", "checkup_schema_consumer",
    "checkup_schema_adjudicated_view", "checkup_schema_adjudicated_row",
    "checkup_schema_availability", "checkup_schema_rps", "checkup_schema_contains",
    "checkup_schema_crc", "checkup_schema_profile_lookup", "checkup_schema_profile_view",
    "cycling_seal", "cycling_crc",
    "fault_handoff_decode", "fault_page_decode",
    *list(heater_stack.rules.SCHEMA_CHAIN),
]


def validate_checkup_schema_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    # Conservatively add every schema descendant, including mutually exclusive branches. Keep
    # the existing SDK/ROM continuation and task reserves; a generic pass must not omit this chain.
    for name, task, prefix, maximum in (
        ("poll_checkup_schema", "poll", ["poll_task"], 7168),
        ("httpd_checkup_schema", "httpd", ["config_hp", "config_document"], 8192),
    ):
        rule = budgets["paths"].get(name, {})
        if (rule.get("symbols") != prefix + CHECKUP_SCHEMA_CHAIN
                or rule.get("multipliers") != {} or rule.get("base_bytes") != 1536
                or rule.get("max_bytes") != maximum
                or name not in budgets["tasks"][task]["paths"]):
            raise BudgetError(f"checkup schema path {name}: reviewed caller/continuation changed")
    for path, caller in (("main/hp_poll.cpp", "poll_detect"),
                         ("main/http_config.cpp", "set_hp")):
        body = stack_function_body(sources[path], caller)
        layout = re.search(r"\bcheckup_profile_layout\s*\(", body)
        reset_call = re.search(r"\bcheckup_reset_on_detect\s*\(", body)
        if not layout or not reset_call or layout.start() > reset_call.start():
            raise BudgetError(f"checkup schema caller {caller}: reset/layout path moved")
    layout_body = stack_function_body(sources["main/checkup.cpp"], "checkup_profile_layout")
    if not re.search(r"\bcheckup_model_fingerprint\s*\(", layout_body):
        raise BudgetError("checkup schema caller: fingerprint path moved")
    for callee in ("checkup_profile_layout", "checkup_reset_on_detect"):
        calls = sum(len(re.findall(r"\b" + callee + r"\s*\(", stack_source_code(text)))
                    for path, text in sources.items() if path.endswith(".cpp"))
        if calls != 3:  # definition plus the two measured callers
            raise BudgetError(f"checkup schema caller inventory changed ({callee})")


def validate_working_figure_and_service_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    """Keep working-figure MQTT/poll/Modbus paths and refrigerant-service poll paths bound."""
    expected = {
        "mqtt": {
            "mqtt_working_figure_tls": (
                ["mqtt_task", "mqtt_working_figure", "mqtt_emit"],
                SDK_TLS_LIMIT, 6144,
            ),
            "mqtt_working_figure_eval": (
                ["mqtt_task", "mqtt_working_figure", "checkup_working_figure_status",
                 "working_figure_evaluate", "working_figure_evaluate_fold",
                 "working_figure_lift_source", "working_figure_tariff_valid"],
                1536, 5120,
            ),
            "mqtt_working_figure_lock": (
                ["mqtt_task", "mqtt_working_figure", "checkup_working_figure_status",
                 "mqtt_input_lock", "sdk_queue_sem_take", "sdk_queue_critical"],
                1536, 5120,
            ),
            "mqtt_working_figure_expire": (
                ["mqtt_task", "mqtt_working_figure", "checkup_working_figure_status",
                 "cycling_expire", "cycling_seal", "cycling_crc", "history_config_crc"],
                1536, 5120,
            ),
            "mqtt_working_figure_expire_fingerprint": (
                ["mqtt_task", "mqtt_working_figure", "checkup_working_figure_status",
                 "cycling_expire", "cycling_seal", "cycling_layout_fingerprint",
                 "checkup_schema_crc", "history_config_crc"],
                1536, 5120,
            ),
            "mqtt_working_figure_json_g6": (
                ["mqtt_task", "mqtt_working_figure", "working_figure_mqtt_json",
                 "working_figure_object_fields", "wf_emit_route", "wf_emit_g6",
                 "status_json_output_write",
                 "sdk_snprintf", "sdk_vfprintf", "sdk_dtoa", "sdk_dtoa_mul_shift", "sdk_dtoa_mul"],
                1536, 5120,
            ),
            "mqtt_working_figure_json_u64": (
                ["mqtt_task", "mqtt_working_figure", "working_figure_mqtt_json",
                 "working_figure_object_fields", "wf_emit_route", "wf_emit_u64",
                 "status_json_output_write"],
                1536, 5120,
            ),
            "mqtt_working_figure_json_quoted": (
                ["mqtt_task", "mqtt_working_figure", "working_figure_mqtt_json",
                 "working_figure_object_fields", "wf_emit_quoted", "status_json_output_write"],
                1536, 5120,
            ),
            "mqtt_working_figure_json_bool": (
                ["mqtt_task", "mqtt_working_figure", "working_figure_mqtt_json",
                 "working_figure_object_fields", "wf_emit_route", "wf_emit_bool",
                 "status_json_output_write"],
                1536, 5120,
            ),
        },
        "poll": {
            "poll_working_figure_step": (
                ["poll_task", "cycling_run_checkup_record", "checkup_fold_energy_locked",
                 "working_figure_step", "working_figure_step_fold",
                 "working_figure_energy_commit", "working_figure_energy_reset_pending",
                 "working_figure_lift_source"],
                1536, 7168,
            ),
            "poll_working_figure_seal": (
                ["poll_task", "cycling_run_checkup_record", "checkup_fold_energy_locked",
                 "cycling_seal", "cycling_crc", "history_config_crc"],
                1536, 7168,
            ),
            "poll_working_figure_seal_fingerprint": (
                ["poll_task", "cycling_run_checkup_record", "checkup_fold_energy_locked",
                 "cycling_seal", "cycling_layout_fingerprint",
                 "checkup_schema_crc", "history_config_crc"],
                1536, 7168,
            ),
            "poll_refrigerant_service_coverage": (
                ["poll_task", "refrigerant_service_cover_row", "refrigerant_service_inc",
                 "refrigerant_service_special_phases_known"],
                1536, 7168,
            ),
            "poll_refrigerant_service_sample": (
                ["poll_task", "refrigerant_service_mode_from_text",
                 "refrigerant_service_text_equal", "refrigerant_service_flag",
                 "refrigerant_service_reading", "refrigerant_service_high_pressure_row",
                 "refrigerant_service_high_sat_row", "refrigerant_service_low_sat_row",
                 "refrigerant_service_unique_reading"],
                1536, 7168,
            ),
            "poll_refrigerant_service_record": (
                ["poll_task", "refrigerant_service_record", "refrigerant_service_decide",
                 "refrigerant_service_special_phases_known",
                 "mqtt_input_lock", "sdk_queue_sem_take", "sdk_queue_critical"],
                1536, 7168,
            ),
            "poll_refrigerant_service_gap": (
                ["poll_task", "refrigerant_service_poll_gap",
                 "refrigerant_service_record_poll_gap",
                 "mqtt_input_lock", "sdk_queue_sem_take", "sdk_queue_critical"],
                1536, 7168,
            ),
        },
        "modbus": {
            "modbus_working_figure_step": (
                ["modbus_task", "modbus_poll", "modbus_checkup_record",
                 "modbus_fold_energy_locked", "checkup_fold_energy_locked",
                 "working_figure_step", "working_figure_step_fold",
                 "working_figure_energy_commit", "working_figure_energy_reset_pending",
                 "working_figure_lift_source"],
                1536, 5120,
            ),
            "modbus_working_figure_seal": (
                ["modbus_task", "modbus_poll", "modbus_checkup_record",
                 "modbus_fold_energy_locked", "checkup_fold_energy_locked",
                 "cycling_seal", "cycling_crc", "history_config_crc"],
                1536, 5120,
            ),
        },
    }
    for owner, paths in expected.items():
        owned = set(budgets["tasks"][owner]["paths"])
        for name, (members, base, maximum) in paths.items():
            rule = {"symbols": members, "multipliers": {}, "base_bytes": base, "max_bytes": maximum}
            if name not in owned or budgets["paths"].get(name) != rule:
                raise BudgetError(f"working-figure/service path {name}: reviewed stack accounting changed")
    mqtt = stack_source_code(sources["main/mqtt_ha.cpp"])
    status = stack_source_code(sources["main/http_status.cpp"])
    checkup = stack_source_code(sources["main/checkup.cpp"])
    poll = stack_source_code(sources["main/hp_poll.cpp"])
    for caller, callee, want in (
        (stack_function_body(mqtt, "mqtt_task"), "publish_working_figure", 1),
        (stack_function_body(mqtt, "publish_working_figure"), "checkup_working_figure_status", 2),
        (stack_function_body(mqtt, "publish_working_figure"), "append_working_figure_mqtt_json", 2),
        (stack_function_body(mqtt, "publish_working_figure"), "mqtt_publish", 2),
        (stack_function_body(status, "append_status_json"), "checkup_working_figure_status", 1),
        (stack_function_body(status, "append_status_json"), "append_status_working_figure_json", 1),
        (stack_function_body(checkup, "checkup_working_figure_status"), "expire_restored_locked", 1),
        (stack_function_body(checkup, "checkup_working_figure_status"), "working_figure_evaluate", 1),
        (stack_function_body(checkup, "fold_energy_locked"), "working_figure_step", 1),
        (stack_function_body(checkup, "fold_energy_locked"), "checkup_persist_seal", 1),
        (stack_function_body(checkup, "checkup_record_modbus"), "modbus_fold_energy_locked", 1),
        (stack_function_body(checkup, "modbus_fold_energy_locked"), "fold_energy_locked", 1),
        (stack_function_body(poll, "refrigerant_service_sample"), "refrigerant_service_high_pressure_row", 1),
        (stack_function_body(poll, "refrigerant_service_sample"), "refrigerant_service_high_sat_row", 1),
        (stack_function_body(poll, "refrigerant_service_sample"), "refrigerant_service_low_sat_row", 1),
        (stack_function_body(poll, "refrigerant_service_sample"), "refrigerant_service_unique_reading", 4),
    ):
        if len(re.findall(r"\b" + re.escape(callee) + r"\s*\(", caller)) != want:
            raise BudgetError(f"working-figure/service source: {callee} stack path changed")


def validate_source_contract(budgets: dict[str, Any]) -> None:
    sources = {path: (REPO / path).read_text(encoding="utf-8")
               for path, _ in TASK_ALLOCATIONS.values()}
    sources.update({str(path.relative_to(REPO)): path.read_text(encoding="utf-8")
                    for suffix in ("*.cpp", "*.hpp") for path in (REPO / "main").rglob(suffix)})
    sources.update({path: (REPO / path).read_text(encoding="utf-8")
                    for path in (*stop_stack.EXTRA_SOURCES, *heater_stack.EXTRA_SOURCES)})
    validate_stop_observation_paths(budgets, sources)
    heater_stack.validate_sources(budgets, sources, BudgetError)
    validate_task_inventory(sources)
    validate_syslog_queue(sources["main/syslog.cpp"])
    validate_small_task_diagnostics(sources)
    validate_mqtt_tls_client(sources["main/mqtt_ha.cpp"])
    validate_env_i2c(sources["main/env3.cpp"])
    validate_task_stacks(budgets, sources)
    validate_discovery_builder_paths(budgets)
    validate_mqtt_retirement_paths(budgets)
    validate_mqtt_discovery_paths(
        budgets, sources["main/mqtt_ha.cpp"],
        (REPO / "main/logic/mqtt_discovery_owner.hpp").read_text(encoding="utf-8"),
        (REPO / "main/logic/ota_manifest.hpp").read_text(encoding="utf-8"))
    validate_http_stack(budgets, (REPO / "main/http_server.cpp").read_text(encoding="utf-8"))
    validate_status_diagnosis_paths(budgets, sources)
    validate_working_figure_and_service_paths(budgets, sources)
    validate_checkup_schema_paths(budgets, sources)
    validate_staged_stack_paths(budgets, sources,
                                (REPO / "main/logic/mqtt_group.hpp").read_text(encoding="utf-8"))
    validate_shutdown_paths(budgets, sources)
    validate_cycling_flash_paths(budgets, sources)
    validate_fault_flash_paths(budgets, sources)
    validate_ota_upload_paths(budgets, sources)
    validate_json_recursion(
        budgets, (REPO / "main/logic/payload_complete.hpp").read_text(encoding="utf-8"),
        (REPO / "main/logic/mcp.hpp").read_text(encoding="utf-8"),
        (REPO / "main/json_guard.hpp").read_text(encoding="utf-8"))
    validate_integer_source(
        (REPO / "main/logic/json_integer.hpp").read_text(encoding="utf-8"),
        {path: (REPO / path).read_text(encoding="utf-8")
         for path in ("main/logic/heartbeat.hpp",)})
    for owner in ("heartbeat",):
        path = budgets["paths"].get(f"mqtt_{owner}_build", {})
        if (path.get("symbols") != ["mqtt_task", f"mqtt_{owner}_builder", f"mqtt_{owner}_payload",
                                    "json_integer_append", "json_integer_to_chars", "json_integer_length", "json_integer_digits"]
                or path.get("multipliers") != {} or path.get("base_bytes") != 1536
                or path.get("max_bytes") != 5120):
            raise BudgetError(f"integer formatter path {owner}: reviewed builder/decimal/library bound changed")
    if budgets["symbols"].get("json_integer_to_chars") != {
            "pattern": "^" + re.escape(INTEGER_TO_CHARS_SYMBOL) + "$", "max_bytes": 48}:
        raise BudgetError("integer formatter path: exact ENTRY48 charconv wrapper rule changed")
    mqtt_depth = r"json_payload_depth_ok\(std::string_view\(frame\.payload,\s*frame\.payload_len\)\)"
    mqtt_source = sources["main/mqtt_ha.cpp"]
    if (len(re.findall(mqtt_depth, mqtt_source)) != 1
            or len(re.findall(r"\bjson_payload_depth_ok\s*\(", mqtt_source)) != 1
            or len(re.findall(r"\bcJSON_ParseWithLengthOpts\s*\(", mqtt_source)) != 1):
        raise BudgetError("MQTT cJSON source depth checks require review")


def validate_stop_observation_paths(budgets: dict[str, Any], sources: dict[str, str]) -> None:
    stop_stack.validate_sources(budgets, sources, BudgetError)


def validate_packed_config_inventory(disassembly: str) -> None:
    names = [match.group(2) for line in disassembly.splitlines()
             if (match := FUNCTION_RE.match(line))]
    if any(names.count(name) != 1 for name in CONFIG_PACKED_SYMBOLS):
        raise BudgetError("packed config inventory: all exact reviewed bodies are required")
    bodies = function_instructions(disassembly)
    if any(not instruction or instruction.startswith('.') or
           instruction.split()[0] in {'ill', 'ill.n', 'unknown'}
           for name in CONFIG_PACKED_SYMBOLS for instruction in bodies.get(name, [])):
        raise BudgetError("packed config inventory: complete body decoding required; no hidden opcodes")
    for name in names:
        if name in CONFIG_PACKED_SYMBOLS:
            continue
        if any(name.startswith(exact + " [clone") or
               name.startswith(exact + "$") for exact in CONFIG_PACKED_SYMBOLS):
            raise BudgetError("packed config inventory: unreviewed additional clone " + name)


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise BudgetError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def require_exact_keys(value: dict[str, Any], expected: set[str], context: str) -> None:
    actual = set(value)
    if actual == expected:
        return
    details: list[str] = []
    missing = sorted(expected - actual)
    unexpected = sorted(actual - expected)
    if missing:
        details.append(f"missing {', '.join(missing)}")
    if unexpected:
        details.append(f"unexpected {', '.join(unexpected)}")
    raise BudgetError(f"{context}: keys must be exactly {sorted(expected)} ({'; '.join(details)})")


def is_json_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def valid_rule_name(value: Any) -> bool:
    return isinstance(value, str) and RULE_NAME_RE.fullmatch(value) is not None


def load_budgets(path: Path) -> dict[str, Any]:
    try:
        document = json.loads(
            path.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicate_keys
        )
    except BudgetError:
        raise
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise BudgetError(f"cannot read {path}: {exc}") from exc
    if not isinstance(document, dict):
        raise BudgetError("budget document must be an object")
    require_exact_keys(document, {"version", "symbols", "paths", "tasks", "sdk"}, "budget document")
    if not is_json_int(document["version"]) or document["version"] != 1:
        raise BudgetError("budget document version must be the JSON integer 1")

    symbols = document["symbols"]
    if not isinstance(symbols, dict) or not symbols:
        raise BudgetError("budget document symbols must be a non-empty object")
    for key, rule in symbols.items():
        if not valid_rule_name(key):
            raise BudgetError("symbol names must match [a-z][a-z0-9_]*")
        if not isinstance(rule, dict):
            raise BudgetError(f"symbol {key}: rule must be an object")
        require_exact_keys(rule, {"pattern", "max_bytes"}, f"symbol {key}")
        pattern = rule["pattern"]
        if not isinstance(pattern, str) or not pattern:
            raise BudgetError(f"symbol {key}: pattern must be a non-empty string")
        try:
            re.compile(pattern)
        except re.error as exc:
            raise BudgetError(f"symbol {key}: invalid pattern ({exc})") from exc
        maximum = rule["max_bytes"]
        if not is_json_int(maximum) or maximum <= 0:
            raise BudgetError(f"symbol {key}: max_bytes must be a positive JSON integer")

    sdk = document["sdk"]
    if not isinstance(sdk, dict):
        raise BudgetError("SDK contract must be an object")
    require_exact_keys(sdk, {"source_sha256", "mqtt_source_sha256", "config_macros", "tls_paths"}, "SDK contract")
    tls_paths = sdk["tls_paths"]
    if not isinstance(tls_paths, dict) or not tls_paths:
        raise BudgetError("SDK TLS paths must be a non-empty object")
    if set(tls_paths) != SDK_TLS_PROFILES:
        raise BudgetError("SDK TLS paths must cover exactly the reviewed active profiles")
    paths = document["paths"]
    if not isinstance(paths, dict) or not paths:
        raise BudgetError("budget document paths must be a non-empty object")
    for key, rule in list(paths.items()) + list(tls_paths.items()):
        if not valid_rule_name(key):
            raise BudgetError("path names must match [a-z][a-z0-9_]*")
        if not isinstance(rule, dict):
            raise BudgetError(f"path {key}: rule must be an object")
        require_exact_keys(
            rule, {"symbols", "multipliers", "base_bytes", "max_bytes"}, f"path {key}"
        )
        members = rule["symbols"]
        if (
            not isinstance(members, list)
            or not members
            or not all(valid_rule_name(item) for item in members)
        ):
            raise BudgetError(f"path {key}: symbols must be a non-empty rule-name list")
        if len(set(members)) != len(members):
            raise BudgetError(f"path {key}: symbols must not contain duplicates")
        unknown = sorted(set(members) - set(symbols))
        if unknown:
            raise BudgetError(f"path {key}: unknown symbols {', '.join(unknown)}")
        multipliers = rule["multipliers"]
        if not isinstance(multipliers, dict):
            raise BudgetError(f"path {key}: multipliers must be an object")
        unknown_multipliers = sorted(set(multipliers) - set(members))
        if unknown_multipliers:
            raise BudgetError(
                f"path {key}: multiplier symbols are not path members "
                f"{', '.join(unknown_multipliers)}"
            )
        for member, multiplier in multipliers.items():
            if not valid_rule_name(member):
                raise BudgetError(f"path {key}: multiplier names must be rule names")
            if not is_json_int(multiplier) or multiplier <= 1:
                raise BudgetError(
                    f"path {key}: multiplier for {member} must be a JSON integer greater than 1"
                )
        base = rule["base_bytes"]
        if not is_json_int(base) or base < 0:
            raise BudgetError(f"path {key}: base_bytes must be a non-negative JSON integer")
        maximum = rule["max_bytes"]
        if not is_json_int(maximum) or maximum <= 0:
            raise BudgetError(f"path {key}: max_bytes must be a positive JSON integer")
        if key in tls_paths:
            prefix = key.startswith("prefix_")
            expected_base = 0 if prefix else SDK_TLS_ROM
            expected_max = SDK_TRANSPORT_PREFIX_LIMIT if prefix else SDK_TLS_LIMIT
            if base != expected_base or maximum != expected_max:
                raise BudgetError(f"SDK TLS path {key}: reviewed prefix880 / ROM192 / full TLS4608 bounds must remain fixed")
            expected = {"tls_mbedtls_mpi_mul_mpi": 2} if key.endswith("_recursive") else {}
            if key in ("record_gcm_hardware", "record_cbc_dma", "record_gcm_descriptor"):
                expected = {"tls_esp_aes_process_dma": 2}
            if key == "prefix_initial_wss":
                expected = {"tls_esp_transport_connect": 2}
            if key == "prefix_wss_write":
                expected = {"sdk_transport_write": 2}
            if multipliers != expected:
                raise BudgetError(f"SDK TLS path {key}: reviewed one-level/sibling recursion contract changed")
            if not prefix and "runtime_task_entry" not in members:
                raise BudgetError(f"SDK TLS path {key}: task-wrapper continuation must remain included")
            if not prefix and "tls_ws_connect" not in members:
                raise BudgetError(f"SDK TLS path {key}: active WSS upgrade prefix must remain included")
        if key in paths and key.startswith(("mqtt_", "sdk_mqtt_")) and "_tls" in key and base != SDK_TLS_LIMIT:
            raise BudgetError(f"path {key}: must use the reviewed full TLS4608 envelope")
    tasks = document["tasks"]
    if not isinstance(tasks, dict) or not tasks:
        raise BudgetError("budget document tasks must be a non-empty object")
    for key, rule in tasks.items():
        if not valid_rule_name(key) or not isinstance(rule, dict):
            raise BudgetError("task rules must be named objects")
        require_exact_keys(rule, {"stack_bytes", "reserve_bytes", "paths"}, f"task {key}")
        for field in ("stack_bytes", "reserve_bytes"):
            if not is_json_int(rule[field]) or rule[field] <= 0:
                raise BudgetError(f"task {key}: {field} must be a positive JSON integer")
        minimum = 2048 if key == "httpd" else 1024
        if rule["reserve_bytes"] < minimum or rule["stack_bytes"] <= rule["reserve_bytes"]:
            raise BudgetError(f"task {key}: reserve must retain at least {minimum} B")
        if (not isinstance(rule["paths"], list) or not rule["paths"]
                or not all(valid_rule_name(item) for item in rule["paths"])):
            raise BudgetError(f"task {key}: paths must be a non-empty rule-name list")
        if len(set(rule["paths"])) != len(rule["paths"]):
            raise BudgetError(f"task {key}: duplicate path")
        if not set(rule["paths"]) <= set(paths):
            raise BudgetError(f"task {key}: unknown path")
    if not isinstance(sdk["source_sha256"], dict) or set(sdk["source_sha256"]) != set(SDK_PUBLIC_FILES):
        raise BudgetError("SDK fingerprints must name exactly the reviewed public source files")
    for name, digest in sdk["source_sha256"].items():
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise BudgetError(f"SDK source {name}: fingerprint must be a SHA-256 hex string")
    if not isinstance(sdk["mqtt_source_sha256"], dict) or set(sdk["mqtt_source_sha256"]) != set(SDK_MQTT_FILES):
        raise BudgetError("MQTT SDK fingerprints must name exactly the reviewed MQTT source files")
    for name, digest in sdk["mqtt_source_sha256"].items():
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise BudgetError(f"MQTT SDK source {name}: fingerprint must be a SHA-256 hex string")
    if not isinstance(sdk["config_macros"], dict) or set(sdk["config_macros"]) != set(SDK_PUBLIC_MACROS):
        raise BudgetError("SDK configuration must name exactly the reviewed public macros")
    for name, value in sdk["config_macros"].items():
        if value is not None and (not is_json_int(value) or value < 0):
            raise BudgetError(f"SDK public macro {name}: expected non-negative integer or absence")
    return heater_stack.expand_budgets(document, BudgetError)


def evaluate(frames: dict[str, int], budgets: dict[str, Any], *, integer_digits_inlined: bool = False) -> dict[str, int]:
    return _evaluate_matched(frames, budgets, _matching_frame_names(frames, budgets),
                             integer_digits_inlined=integer_digits_inlined)


def _matching_frame_names(
    frames: dict[str, int], budgets: dict[str, Any],
) -> dict[str, tuple[str, ...]]:
    rules = tuple(budgets["symbols"].items())
    match = _frame_rule_matcher(tuple(rule["pattern"] for _, rule in rules))
    names: list[list[str]] = [[] for _ in rules]
    for name in frames:
        for index in match(name):
            names[index].append(name)
    return {key: tuple(found) for (key, _), found in zip(rules, names)}


def _evaluate_matched(
    frames: dict[str, int], budgets: dict[str, Any], matching: dict[str, tuple[str, ...]],
    *, integer_digits_inlined: bool = False,
) -> dict[str, int]:
    selected: dict[str, int] = {}
    errors: list[str] = []
    for key, rule in budgets["symbols"].items():
        maximum = rule["max_bytes"]
        if integer_digits_inlined and key == "json_integer_digits":
            # The reviewed combined frame occupies the digits budget even on paths whose
            # original model did not include a separate wrapper frame.
            matches = [name for name in matching["json_integer_to_chars"] if name in frames]
        else:
            matches = [name for name in matching[key] if name in frames]
        if not matches:
            errors.append(f"symbol {key}: required pattern {rule['pattern']!r} is absent")
            continue
        selected[key] = (0 if integer_digits_inlined and key == "json_integer_to_chars"
                         else max(frames[name] for name in matches))
        if selected[key] > maximum:
            names = ", ".join(matches)
            errors.append(
                f"symbol {key}: {selected[key]} B exceeds {maximum} B ({names})"
            )

    path_groups = (("path", budgets["paths"]), ("sdk_path", budgets["sdk"]["tls_paths"]))
    for kind, key, rule in ((kind, key, rule) for kind, group in path_groups for key, rule in group.items()):
        members = rule["symbols"]
        missing = [item for item in members if item not in selected]
        if missing:
            errors.append(f"path {key}: unavailable members {', '.join(missing)}")
            continue
        base = rule["base_bytes"]
        maximum = rule["max_bytes"]
        multipliers = rule["multipliers"]
        measured = base + sum(
            selected[item] * multipliers.get(item, 1) for item in members
        )
        selected[f"{kind}:{key}"] = measured
        if measured > maximum:
            errors.append(f"path {key}: {measured} B exceeds {maximum} B")

    if errors:
        raise BudgetError("; ".join(errors))
    return selected


RAW_DETECT_SYMBOL = "_ZN4daik13hp_detect_runEv"
RAW_DETECT_NAME = "daik::hp_detect_run()"


def stack_tool_output(arguments: list[str]) -> str:
    try:
        result = subprocess.run(
            arguments,
            check=False,
            capture_output=True,
            text=True,
        )
    except OSError as exc:
        raise BudgetError(f"cannot execute {arguments[0]}: {exc}") from exc
    if result.returncode != 0:
        detail = result.stderr.strip() or f"exit {result.returncode}"
        raise BudgetError(f"{arguments[0]} failed: {detail}")
    return result.stdout


def raw_detect_code(data: bytes, nm_text: str, expected_address: int) -> tuple[int, bytes]:
    """Bind the sole unannotated app body to nm and its actual ELF32 function symbol."""
    matches = [line.split() for line in nm_text.splitlines()
               if line.split() and line.split()[-1] == RAW_DETECT_SYMBOL]
    if (len(matches) != 1 or len(matches[0]) != 4 or matches[0][2] != "T"
            or not all(re.fullmatch(r"[0-9a-fA-F]+", value) for value in matches[0][:2])):
        raise BudgetError("raw hp_detect_run: exactly one defined global nm function is required")
    address, size = (int(value, 16) for value in matches[0][:2])
    if address != expected_address or size < 4:
        raise BudgetError("raw hp_detect_run: nm entry address/size disagrees with disassembly")

    def bounded(offset: int, length: int) -> bytes:
        if offset < 0 or length < 0 or offset + length > len(data):
            raise BudgetError("raw hp_detect_run: truncated ELF range")
        return data[offset:offset + length]

    if len(data) < 52 or data[:7] != b"\x7fELF\x01\x01\x01":
        raise BudgetError("raw hp_detect_run: ELF32 little-endian image is required")
    header = struct.unpack("<16sHHIIIIIHHHHHH", bounded(0, 52))
    if (header[1:4] != (2, 94, 1) or header[8] != 52 or header[11] != 40
            or header[12] == 0 or header[13] >= header[12]):
        raise BudgetError("raw hp_detect_run: unsupported Xtensa executable ELF header")
    table = bounded(header[6], header[11] * header[12])
    sections = list(struct.iter_unpack("<IIIIIIIIII", table))

    def section_data(index: int, kind: int) -> bytes:
        if index >= len(sections) or sections[index][1] != kind:
            raise BudgetError("raw hp_detect_run: missing ELF symbol/string section")
        section = sections[index]
        return bounded(section[4], section[5])

    def string(table: bytes, offset: int) -> bytes:
        if offset >= len(table) or (end := table.find(b"\0", offset)) < 0:
            raise BudgetError("raw hp_detect_run: unterminated ELF name")
        return table[offset:end]

    names = section_data(header[13], 3)
    symbols = []
    for section in sections:
        if section[1] != 2:
            continue
        if section[9] != 16 or section[5] % 16:
            raise BudgetError("raw hp_detect_run: malformed ELF symbol table")
        strings = section_data(section[6], 3)
        for symbol in struct.iter_unpack("<IIIBBH", bounded(section[4], section[5])):
            if string(strings, symbol[0]) == RAW_DETECT_SYMBOL.encode("ascii"):
                symbols.append(symbol)
    if (len(symbols) != 1 or symbols[0][1:3] != (address, size)
            or symbols[0][3] != 0x12 or symbols[0][5] >= len(sections)):
        raise BudgetError("raw hp_detect_run: nm disagrees with the unique ELF function symbol")
    section = sections[symbols[0][5]]
    if (section[1] != 1 or section[2] & 6 != 6
            or string(names, section[0]) not in (b".text", b".flash.text", b".iram0.text")
            or address < section[3] or address + size > section[3] + section[5]):
        raise BudgetError("raw hp_detect_run: function escapes executable text section")
    code = bounded(section[4] + address - section[3], size)
    if int.from_bytes(code[:3], "little") & 0xFFF != 0x136:
        raise BudgetError("raw hp_detect_run: first bytes are not the Xtensa ENTRY opcode")
    return address, code


def raw_detect_body(decoded: str, address: int, code: bytes, *, allow_alignment: bool = False,
                    allow_retw_alignment: bool = False) -> str:
    """Require byte-for-byte, gap-free decoding of the entire body, including movsp."""
    cursor = address
    headers = 0
    sections = 0
    instructions = []
    padding: int | None = None
    decoded_instructions: dict[int, str] = {}
    for line in decoded.splitlines():
        if SECTION_RE.match(line):
            sections += 1
            if sections != 1 or line != "Disassembly of section .data:":
                raise BudgetError("raw hp_detect_run: unexpected raw disassembly section")
        elif header := FUNCTION_RE.match(line):
            headers += 1
            if (sections != 1 or headers != 1 or int(header.group(1), 16) != address
                    or header.group(2) != ".data"):
                raise BudgetError("raw hp_detect_run: wrong or duplicate raw function entry")
        elif instruction := INSTRUCTION_RE.match(line):
            raw, mnemonic = instruction.group(2), (instruction.group(3) or "").strip()
            alignment = (allow_alignment or allow_retw_alignment) and raw == "000000" and mnemonic == "ill"
            if (headers != 1 or int(instruction.group(1), 16) != cursor
                    or len(raw) not in (4, 6, 8, 16) or not mnemonic
                    or not re.fullmatch(r"[a-z][a-z0-9_.]*(?:\s+.*)?", mnemonic)
                    or (not alignment and mnemonic.split()[0] in ("ill", "ill.n", "unknown"))):
                raise BudgetError("raw hp_detect_run: incomplete or invalid raw instruction decoding")
            raw_bytes = bytes.fromhex(raw)
            offset = cursor - address
            if raw_bytes != code[offset:offset + len(raw_bytes)]:
                raise BudgetError("raw hp_detect_run: decoded instruction bytes disagree with ELF")
            if alignment:
                # The fault-unit serializer has one in-body zero word after an unconditional
                # jump, and stop_observation_reset can have one after retw.n.
                # It counts towards byte coverage and must have no incoming control flow.
                if allow_retw_alignment and not allow_alignment:
                    allowed_prev = r"retw(?:\.n)?$"
                elif allow_alignment and not allow_retw_alignment:
                    allowed_prev = r"j\s"
                else:
                    allowed_prev = r"(?:j\s|retw(?:\.n)?$)"
                if padding is not None or not decoded_instructions or not re.match(
                        allowed_prev, next(reversed(decoded_instructions.values()))):
                    raise BudgetError("raw body: zero alignment must follow an unconditional jump")
                padding = cursor
            else:
                decoded_instructions[cursor] = mnemonic
            cursor += len(raw_bytes)
            if not alignment:
                instructions.append(line)
        elif re.match(r"^\s*[0-9a-fA-F]+:", line):
            raise BudgetError("raw hp_detect_run: truncated raw instruction line")
    if sections != 1 or headers != 1 or not instructions or cursor != address + len(code):
        raise BudgetError("raw hp_detect_run: decoder did not cover the complete function")
    if padding is not None:
        if padding + 3 not in decoded_instructions:
            raise BudgetError("raw body: zero alignment must be inside the function")
        for mnemonic in decoded_instructions.values():
            opcode = mnemonic.split()[0]
            if opcode == "jx" or opcode.startswith("loop"):
                raise BudgetError("raw body: unreviewed control flow around zero alignment")
            branch = opcode == "j" or opcode.startswith("b")
            if branch or opcode in ("call0", "call4", "call8", "call12"):
                target = re.search(r"(?:^|[\s,])0x([0-9a-f]+)$", mnemonic)
                if target is None:
                    raise BudgetError("raw body: missing control target around zero alignment")
                destination = int(target.group(1), 16)
                if (branch or address <= destination < cursor) and destination not in decoded_instructions:
                    raise BudgetError("raw body: control target lacks a decoded instruction")
    first = INSTRUCTION_RE.match(instructions[0])
    entry = ENTRY_RE.fullmatch((first.group(3) or "").strip())
    frame = (int.from_bytes(code[:3], "little") >> 12) * 8
    if entry is None or int(entry.group(1), 0) != frame or len(first.group(2)) != 6:
        raise BudgetError("raw hp_detect_run: decoded first ENTRY disagrees with ELF opcode")
    return f"{address:08x} <{RAW_DETECT_NAME}>:\n" + "\n".join(instructions) + "\n\n"


def restore_raw_detect(disassembly: str, data: bytes, elf: Path, objdump: str) -> str:
    lines = disassembly.splitlines(keepends=True)
    matches = [index for index, line in enumerate(lines)
               if (header := FUNCTION_RE.match(line)) and header.group(2) == RAW_DETECT_NAME]
    if not matches:
        return disassembly  # The unchanged required-symbol gate rejects absence.
    if len(matches) != 1:
        raise BudgetError("raw hp_detect_run: duplicate application function")
    start = matches[0]
    header = FUNCTION_RE.match(lines[start])
    address = int(header.group(1), 16)
    end = next((index for index in range(start + 1, len(lines))
                if FUNCTION_RE.match(lines[index]) or SECTION_RE.match(lines[index])), len(lines))
    first = next((INSTRUCTION_RE.match(line) for line in lines[start + 1:end]
                  if re.match(r"^\s*[0-9a-fA-F]+:", line)), None)
    if (first is None or len(first.group(2)) != 8
            or (first.group(3) or "").strip()
            and not re.fullmatch(r"\.word\s+0x[0-9a-fA-F]{8}", first.group(3).strip())):
        return disassembly  # Ordinary/malformed prologues retain the original strict parser.
    if int(first.group(1), 16) != address:
        raise BudgetError("raw hp_detect_run: packed first instruction is not at symbol entry")
    if not objdump.endswith("objdump"):
        raise BudgetError("raw hp_detect_run: cannot bind nm to the supplied objdump tool")
    nm = objdump[:-len("objdump")] + "nm"
    actual_address, code = raw_detect_code(
        data, stack_tool_output([nm, "-n", "-S", "--defined-only", str(elf)]), address)
    word = int(first.group(2), 16)
    mnemonic = (first.group(3) or "").strip()
    if (word != int.from_bytes(code[:4], "little")
            or mnemonic and word != int(mnemonic.split()[1], 16)):
        raise BudgetError("raw hp_detect_run: packed first word disagrees with ELF bytes")
    if end < len(lines) and (next_header := FUNCTION_RE.match(lines[end])):
        if int(next_header.group(1), 16) < address + len(code):
            raise BudgetError("raw hp_detect_run: nested symbol overlaps the complete function")
    # Missing .xt.prop ranges make pinned objdump print this app body as data. Decode only its
    # nm/ELF-bound bytes, preserving the complete body for the unchanged dynamic-stack checks.
    with tempfile.TemporaryDirectory(prefix="daikin-stack-hp-detect-") as temporary:
        raw_file = Path(temporary) / "hp-detect.raw"
        raw_file.write_bytes(code)
        decoded = stack_tool_output([objdump, "-D", "-b", "binary", "-m", "xtensa",
                                     f"--adjust-vma=0x{actual_address:x}", str(raw_file)])
    replacement = raw_detect_body(decoded, actual_address, code)
    return "".join(lines[:start]) + replacement + "".join(lines[end:])


def elf_function_ends(data: bytes) -> dict[int, int]:
    """Map each defined STT_FUNC ELF32 symbol start address to its exclusive extent end."""
    def bounded(offset: int, length: int) -> bytes:
        if offset < 0 or length < 0 or offset + length > len(data):
            raise BudgetError("stack extent check: truncated ELF range")
        return data[offset:offset + length]

    if len(data) < 52 or data[:7] != b"\x7fELF\x01\x01\x01":
        raise BudgetError("stack extent check: ELF32 little-endian image is required")
    header = struct.unpack("<16sHHIIIIIHHHHHH", bounded(0, 52))
    if (header[1:4] != (2, 94, 1) or header[8] != 52 or header[11] != 40
            or not header[12] or header[13] >= header[12]):
        raise BudgetError("stack extent check: unsupported Xtensa executable ELF header")
    sections = list(struct.iter_unpack("<IIIIIIIIII", bounded(header[6], 40 * header[12])))
    ends: dict[int, int] = {}
    for section in sections:
        if section[1] != 2:
            continue
        if section[9] != 16 or section[5] % 16:
            raise BudgetError("stack extent check: malformed ELF symbol table")
        for _, addr, size, info, _, shndx in struct.iter_unpack("<IIIBBH", bounded(section[4], section[5])):
            if shndx != 0 and (info & 0x0F) == 2 and addr > 0 and size > 0:
                ends[addr] = max(ends.get(addr, 0), addr + size)
    return ends


def trim_elf_function_extents(disassembly: str, data: bytes) -> str:
    """Drop objdump-decoded trailing literal-pool bytes outside each STT_FUNC extent."""
    ends = elf_function_ends(data)
    out: list[str] = []
    limit: int | None = None
    for line in disassembly.splitlines(keepends=True):
        if SECTION_RE.match(line):
            limit = None
            out.append(line)
        elif header := FUNCTION_RE.match(line):
            limit = ends.get(int(header.group(1), 16))
            out.append(line)
        elif limit is not None and (inst := INSTRUCTION_RE.match(line)) and int(inst.group(1), 16) >= limit:
            continue
        else:
            out.append(line)
    return "".join(out)


ZERO_PAD_PREDECESSORS = frozenset({"retw", "retw.n", "ret", "ret.n", "j", "jx"})
INVALID_RESYNC_OPCODES = frozenset({"ill", "ill.n", "unknown", "(bad)"})


def resync_zero_alignment_padding(disassembly: str, elf: Path, objdump: str) -> str:
    """Re-synchronize linear objdump output across 2-byte zero alignment padding after a terminator."""
    lines = disassembly.splitlines(keepends=True)
    out: list[str] = []
    pos = 0
    total = len(lines)
    while pos < total:
        line = lines[pos]
        header = FUNCTION_RE.match(line)
        if not header:
            out.append(line)
            pos += 1
            continue
        func_name = header.group(2)
        end = pos + 1
        while end < total and not FUNCTION_RE.match(lines[end]) and not SECTION_RE.match(lines[end]):
            end += 1
        insts: list[tuple[int, int, str, str]] = []
        branch_targets: set[int] = set()
        target_re = re.compile(r"\b([0-9a-fA-F]{4,8})\s+<" + re.escape(func_name) + r"\+0x[0-9a-fA-F]+>")
        for line_idx in range(pos + 1, end):
            inst = INSTRUCTION_RE.match(lines[line_idx])
            if not inst:
                continue
            addr = int(inst.group(1), 16)
            raw_hex = inst.group(2)
            mnemonic = (inst.group(3) or "").strip()
            insts.append((line_idx, addr, raw_hex, mnemonic))
            for hit in target_re.findall(mnemonic):
                branch_targets.add(int(hit, 16))
        if len(insts) < 2:
            out.extend(lines[pos:end])
            pos = end
            continue
        func_end = insts[-1][1] + len(insts[-1][2]) // 2
        addr_to_idx = {addr: i for i, (_, addr, _, _) in enumerate(insts)}
        out.append(line)
        next_line = pos + 1
        idx = 1
        while idx < len(insts):
            _, prev_addr, prev_raw, prev_mnem = insts[idx - 1]
            pad_line, pad_addr, pad_raw, _ = insts[idx]
            prev_op = prev_mnem.split()[0] if prev_mnem else ""
            target = pad_addr + 2
            if not (prev_op in ZERO_PAD_PREDECESSORS
                    and len(prev_raw) % 2 == 0
                    and prev_addr + len(prev_raw) // 2 == pad_addr
                    and pad_addr % 4 == 2
                    and len(pad_raw) == 6
                    and pad_raw.lower().endswith("0000")
                    and target in branch_targets
                    and pad_addr not in branch_targets):
                idx += 1
                continue
            stop_limit = min(target + 64, func_end)
            if stop_limit <= target:
                idx += 1
                continue
            resync_text = stack_tool_output([
                objdump, "-d", "-C", f"--start-address=0x{target:x}",
                f"--stop-address=0x{stop_limit:x}", str(elf),
            ])
            cursor = target
            replacement: list[str] = []
            matched_k: int | None = None
            in_insts = False
            failed = False
            for r_line in resync_text.splitlines(keepends=True):
                if r_inst := INSTRUCTION_RE.match(r_line):
                    in_insts = True
                    r_addr = int(r_inst.group(1), 16)
                    r_raw = r_inst.group(2)
                    r_mnem = (r_inst.group(3) or "").strip()
                    r_op = r_mnem.split()[0] if r_mnem else ""
                    if (r_addr != cursor or not r_raw or len(r_raw) % 2 != 0
                            or not r_mnem or r_mnem.startswith(".")
                            or r_op in INVALID_RESYNC_OPCODES):
                        failed = True
                        break
                    replacement.append(r_line if r_line.endswith("\n") else r_line + "\n")
                    cursor += len(r_raw) // 2
                    if (cand_k := addr_to_idx.get(cursor)) is not None and cand_k > idx:
                        matched_k = cand_k
                        break
                elif in_insts:
                    failed = True
                    break
            if (not failed and matched_k is not None and replacement
                    and not any(target < bt < cursor for bt in branch_targets)):
                out.extend(lines[next_line:pad_line])
                out.extend(replacement)
                next_line = insts[matched_k][0]
                idx = matched_k + 1
            else:
                idx += 1
        out.extend(lines[next_line:end])
        pos = end
    return "".join(out)


def self_test_zero_alignment_resync() -> int:
    """Verify fail-closed zero-padding resync removes phantom calls and rejects unsafe patterns."""
    from unittest.mock import patch

    elf = Path("/nonexistent/test.elf")
    objdump = "xtensa-esp32s3-elf-objdump"
    controls = 0

    base_listing = (
        "Disassembly of section .flash.text:\n\n"
        "42001000 <foo()>:\n"
        "42001000:\t004136        \tentry\ta1, 32\n"
        "42001003:\t000016        \tbeqz\ta2, 4200100c <foo()+0xc>\n"
        "42001006:\t020c          \tmovi.n\ta2, 0\n"
        "42001008:\tf01d          \tretw.n\n"
        "4200100a:\t910000        \tsrl\ta0, a0\n"
        "4200100d:\t55730c        \tcall4\t42002000 <phantom()>\n"
        "42001010:\t01020304      \tnop\n"
        "42001014:\t021c          \tmovi.n\ta2, 1\n"
        "42001016:\tf01d          \tretw.n\n"
    )
    resync_listing = (
        "4200100c <foo()+0xc>:\n"
        "4200100c:\t735591        \tl32r\ta9, 42000100 <lit>\n"
        "4200100f:\t123485        \tcall8\t42003000 <real_target()>\n"
        "42001012:\t020c          \tmovi.n\ta2, 0\n"
    )
    called_cmds: list[list[str]] = []

    def fake_tool(cmd: list[str]) -> str:
        called_cmds.append(cmd)
        return resync_listing

    with patch.dict(globals(), stack_tool_output=fake_tool):
        fixed = resync_zero_alignment_padding(base_listing, elf, objdump)
    assert len(called_cmds) == 1
    assert "--start-address=0x4200100c" in called_cmds[0]
    assert "<phantom()>" not in fixed
    assert "4200100a:" not in fixed
    assert "<real_target()>" in fixed
    assert "42001014:" in fixed
    controls += 1

    # Negative controls: each unsafe or mismatched case must leave the listing untouched.
    negative_cases = (
        ("non-terminator predecessor", base_listing.replace("f01d          \tretw.n\n4200100a:", "0020f0        \tnop\n4200100a:", 1)),
        ("branch targeting pad_addr", base_listing.replace("4200100c <foo()+0xc>", "4200100a <foo()+0xa>", 1)),
        ("non-zero padding bytes", base_listing.replace("910000", "910001", 1)),
        ("branch inside desynced window", base_listing.replace("42001003:\t000016        \tbeqz\ta2, 4200100c <foo()+0xc>",
                                                               "42001003:\t000016        \tbeqz\ta2, 4200100c <foo()+0xc>\n42001014:\t000016        \tbeqz\ta2, 4200100d <foo()+0xd>", 1)),
    )
    for label, mutated in negative_cases:
        called_cmds.clear()
        with patch.dict(globals(), stack_tool_output=fake_tool):
            unchanged = resync_zero_alignment_padding(mutated, elf, objdump)
        assert unchanged == mutated, f"unexpected resync on {label}"
        controls += 1
    return controls


def disassemble(elf: Path, objdump: str) -> str:
    try:
        data = elf.read_bytes()
    except OSError as exc:
        raise BudgetError(f"cannot read ELF {elf}: {exc}") from exc
    before = hashlib.sha256(data).digest()
    try:
        text = stack_tool_output([objdump, "-d", "-C", str(elf)])
        text = trim_elf_function_extents(text, data)
        text = resync_zero_alignment_padding(text, elf, objdump)
        text = restore_raw_detect(text, data, elf, objdump)
        text = restore_packed_config(text, data, elf, objdump, stack_tool_output, raw_detect_body, BudgetError)
        text = stop_stack.restore_packed_stop_observation(
            text, data, elf, objdump, stack_tool_output, raw_detect_body, BudgetError)
        heater_stack.validate_storage(data, BudgetError)
        return heater_stack.restore_packed_output(text, data, elf, objdump, stack_tool_output, raw_detect_body, BudgetError)
    finally:
        try:
            after = hashlib.sha256(elf.read_bytes()).digest()
        except OSError as exc:
            raise BudgetError(f"cannot reread ELF {elf}: {exc}") from exc
        if before != after:
            raise BudgetError("ELF changed during stack disassembly; discard the mixed evidence")


def raw_detect_self_test(fixture: str, budgets: dict[str, Any]) -> int:
    from unittest.mock import patch

    anchor = re.search(r"(?m)^([0-9a-f]+) <" + re.escape(RAW_DETECT_NAME) + r">:\n[^\n]+\n", fixture)
    assert anchor is not None
    address = int(anchor.group(1), 16)
    code = bytes.fromhex("36610b1df0")  # Independently fixed ENTRY1456 + RETW.N bytes.
    raw = (f"Disassembly of section .data:\n{address:08x} <.data>:\n"
           f"{address:x}: 36610b entry a1, 0x5b0\n{address + 3:x}: 1df0 retw.n\n")
    nm = f"{address:08x} 00000005 T {RAW_DETECT_SYMBOL}\n"
    objdump = "xtensa-esp32s3-elf-objdump"
    controls = 0

    def image(body: bytes = code, flags: int = 6, symbol: str = RAW_DETECT_SYMBOL,
              declared_size: int | None = None) -> bytes:
        names = b"\0.flash.text\0.symtab\0.strtab\0.shstrtab\0"
        strings = b"\0" + symbol.encode("ascii") + b"\0"
        data = bytearray(52)

        def append(value: bytes) -> int:
            offset = len(data)
            data.extend(value)
            return offset

        code_offset = append(body)
        strings_offset = append(strings)
        names_offset = append(names)
        symbols = bytes(16) + struct.pack("<IIIBBH", 1, address,
                                         len(body) if declared_size is None else declared_size,
                                         0x12, 0, 1)
        symbols_offset = append(symbols)
        sections = [(0,) * 10,
                    (names.index(b".flash.text"), 1, flags, address, code_offset, len(body), 0, 0, 1, 0),
                    (names.index(b".symtab"), 2, 0, 0, symbols_offset, len(symbols), 3, 1, 4, 16),
                    (names.index(b".strtab"), 3, 0, 0, strings_offset, len(strings), 0, 0, 1, 0),
                    (names.index(b".shstrtab"), 3, 0, 0, names_offset, len(names), 0, 0, 1, 0)]
        section_offset = append(b"".join(struct.pack("<IIIIIIIIII", *section) for section in sections))
        identity = b"\x7fELF\x01\x01\x01" + bytes(9)
        data[:52] = struct.pack("<16sHHIIIIIHHHHHH", identity, 2, 94, 1, address,
                               0, section_offset, 0, 52, 0, 0, 40, len(sections), 4)
        return bytes(data)

    def packed(body: bytes = code, word: int | None = None, mnemonic: str = "") -> str:
        value = int.from_bytes(body[:4], "little") if word is None else word
        block = f"{address:08x} <{RAW_DETECT_NAME}>:\n{address:x}: {value:08x} {mnemonic}\n"
        # The existing frame fixture uses one address per anchor, rather than real code extents.
        # Keep its remaining anchors in a separate mock section from this complete function.
        return (fixture[:anchor.start()] + block + "Disassembly of section .fixture-rest:\n"
                + fixture[anchor.end():])

    def exercise(elf_bytes: bytes | None = None, standard: str | None = None,
                 nm_text: str = nm, decoded: str = raw, mutation: bool = False,
                 failure: str = "") -> tuple[str, list[str]]:
        calls = []
        with tempfile.TemporaryDirectory(prefix="daikin-stack-raw-selftest-") as temporary:
            elf = Path(temporary) / "fixture.elf"
            elf.write_bytes(image() if elf_bytes is None else elf_bytes)

            def tool(arguments: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
                if arguments == [objdump, "-d", "-C", str(elf)]:
                    calls.append("standard")
                    output = packed() if standard is None else standard
                elif arguments == ["xtensa-esp32s3-elf-nm", "-n", "-S", "--defined-only", str(elf)]:
                    calls.append("nm")
                    output = nm_text
                else:
                    assert arguments[:-1] == [objdump, "-D", "-b", "binary", "-m", "xtensa",
                                              f"--adjust-vma=0x{address:x}"]
                    # This assertion checks the full production adapter's actual raw input,
                    # independently of the shaped decoder output supplied by each control.
                    assert Path(arguments[-1]).read_bytes() == raw_detect_code(
                        elf.read_bytes(), nm_text, address)[1]
                    calls.append("raw")
                    output = decoded
                    if mutation:
                        elf.write_bytes(elf.read_bytes() + b"changed during decode")
                return subprocess.CompletedProcess(arguments, 1 if failure == calls[-1] else 0,
                                                   output, "injected SDK reader failure")

            # This isolated ELF fixture owns only hp_detect; the six config bodies have their
            # own complete per-symbol ELF/body tests and are not fabricated inside this image.
            with (
                patch.object(subprocess, "run", tool),
                patch.dict(globals(), restore_packed_config=lambda text, *_args: text),
                patch.object(stop_stack, "restore_packed_stop_observation", lambda text, *_args: text),
                patch.object(heater_stack, "validate_storage", lambda *_args: None),
                patch.object(heater_stack, "restore_packed_output", lambda text, *_args: text),
            ):
                return disassemble(elf, objdump), calls

    restored, calls = exercise()
    assert calls == ["standard", "nm", "raw"]
    assert parse_frames(restored, budgets)[RAW_DETECT_NAME] == 1456
    evaluate(parse_frames(restored, budgets), budgets)
    assert parse_frames(exercise(standard=packed(mnemonic=".word 0x1d0b6136"))[0], budgets)[RAW_DETECT_NAME] == 1456
    unchanged, calls = exercise(standard=fixture)
    assert unchanged == fixture and calls == ["standard"]

    def reject(name: str, expected: str, **options: Any) -> None:
        nonlocal controls
        try:
            result, _ = exercise(**options)
            evaluate(parse_frames(result, budgets), budgets)
        except BudgetError as exc:
            assert expected in str(exc), (name, str(exc))
        else:
            raise AssertionError(f"self-test accepted raw application control {name}")
        controls += 1

    reject("missing nm symbol", "global nm function", nm_text="")
    reject("duplicate nm symbol", "global nm function", nm_text=nm + nm)
    reject("cloned nm symbol", "global nm function", nm_text=nm.replace(RAW_DETECT_SYMBOL, RAW_DETECT_SYMBOL + "$isra$0"))
    reject("data nm symbol", "global nm function", nm_text=nm.replace(" T ", " D "))
    reject("wrong nm entry", "entry address/size", nm_text=nm.replace(f"{address:08x}", f"{address + 1:08x}"))
    reject("wrong nm size", "unique ELF function", nm_text=nm.replace("00000005", "00000004"))
    reject("wrong ELF symbol", "unique ELF function", elf_bytes=image(symbol=RAW_DETECT_SYMBOL + "$isra$0"))
    reject("non-executable text", "executable text section", elf_bytes=image(flags=2))
    reject("non-allocated text", "executable text section", elf_bytes=image(flags=4))
    reject("symbol beyond text", "executable text section", elf_bytes=image(declared_size=6), nm_text=nm.replace("00000005", "00000006"))
    reject("truncated ELF", "truncated ELF", elf_bytes=image()[:-1])
    reject("wrong ELF format", "ELF32 little-endian", elf_bytes=b"bad" + image()[3:])
    reject("wrong machine", "Xtensa executable", elf_bytes=image()[:18] + b"\x03\0" + image()[20:])
    reject("wrong first opcode", "ENTRY opcode", elf_bytes=image(bytes.fromhex("35610b1df0")), standard=packed(bytes.fromhex("35610b1df0")))
    reject("word differs from bytes", "packed first word", standard=packed(word=0x1d0b6137))
    reject("word differs from mnemonic", "packed first word", standard=packed(mnemonic=".word 0x1d0b6137"))
    reject("packed later entry", "symbol entry", standard=packed().replace(f"\n{address:x}:", f"\n{address + 1:x}:"))
    reject("nested symbol in raw body", "nested symbol", standard=packed().replace(
        "Disassembly of section .fixture-rest:\n", ""))
    reject("wrong raw start", "raw function entry", decoded=raw.replace(f"{address:08x} <.data>", f"{address + 1:08x} <.data>"))
    reject("raw instruction gap", "invalid raw instruction", decoded=raw.replace(f"{address + 3:x}:", f"{address + 4:x}:"))
    reject("raw instruction overlap", "invalid raw instruction", decoded=raw.replace(f"{address + 3:x}:", f"{address + 2:x}:"))
    reject("decoder byte drift", "instruction bytes disagree", decoded=raw.replace("1df0", "1cf0"))
    reject("truncated raw tail", "complete function", decoded=raw.split(f"{address + 3:x}:")[0])
    reject("truncated raw line", "truncated raw instruction", decoded=raw.replace("1df0 retw.n", ""))
    reject("raw data directive", "invalid raw instruction", decoded=raw.replace("retw.n", ".word 0xf01d"))
    reject("raw invalid opcode", "invalid raw instruction", decoded=raw.replace("retw.n", "ill.n"))
    reject("raw bad opcode", "invalid raw instruction", decoded=raw.replace("retw.n", "(bad)"))
    reject("raw wrong ENTRY immediate", "ENTRY disagrees", decoded=raw.replace("0x5b0", "0x5a0"))
    reject("raw missing ENTRY", "ENTRY disagrees", decoded=raw.replace("entry a1, 0x5b0", "nop"))
    reject("duplicate raw header", "duplicate raw function", decoded=raw + f"{address:08x} <.data>:\n")
    reject("wrong raw section", "raw disassembly section", decoded=raw.replace("section .data:", "section .text:"))
    reject("changed original ELF", "ELF changed during", mutation=True)
    for failing_tool in ("standard", "nm", "raw"):
        reject("failed " + failing_tool, "failed:", failure=failing_tool)
    zero = bytes.fromhex("3601001df0")
    reject("zero frame", "empty first stack frame", elf_bytes=image(zero), standard=packed(zero),
           decoded=raw.replace("36610b", "360100").replace("0x5b0", "0"))
    over = bytes.fromhex("36a10b1df0")
    reject("frame above unchanged ceiling", "poll_detect", elf_bytes=image(over), standard=packed(over),
           decoded=raw.replace("36610b", "36a10b").replace("0x5b0", "0x5d0"))
    dynamic = bytes.fromhex("36610b1018001df0")
    dynamic_raw = raw.split(f"{address + 3:x}:")[0] + (
        f"{address + 3:x}: 101800 movsp a1, a8\n{address + 6:x}: 1df0 retw.n\n")
    reject("dynamic stack after valid ENTRY", "unreviewed dynamic stack", elf_bytes=image(dynamic),
           standard=packed(dynamic), nm_text=nm.replace("00000005", "00000008"), decoded=dynamic_raw)
    trailing_standard = (
        fixture[:anchor.start()]
        + f"{address:08x} <{RAW_DETECT_NAME}>:\n"
          f"{address:x}: 00b536 entry a1, 1456\n"
          f"{address + len(code):x}: 001110 movsp a1, a1\n"
          "Disassembly of section .fixture-rest:\n"
        + fixture[anchor.end():]
    )
    trimmed_result, trimmed_calls = exercise(standard=trailing_standard)
    assert trimmed_calls == ["standard"]
    assert "movsp a1, a1" not in trimmed_result
    evaluate(parse_frames(trimmed_result, budgets), budgets)
    controls += 1
    interior_standard = (
        fixture[:anchor.start()]
        + f"{address:08x} <{RAW_DETECT_NAME}>:\n"
          f"{address:x}: 00b536 entry a1, 1456\n"
          f"{address + 3:x}: 101800 movsp a1, a8\n"
          "Disassembly of section .fixture-rest:\n"
        + fixture[anchor.end():]
    )
    assert "movsp a1, a8" in trim_elf_function_extents(interior_standard, image(dynamic))
    reject("interior movsp preserved across ELF extent trimming", "unreviewed dynamic stack",
           elf_bytes=image(dynamic), standard=interior_standard,
           nm_text=nm.replace("00000005", "00000008"), decoded=dynamic_raw)
    reject("unknown packed application", "first prologue", standard=fixture.replace(
        "   2: 004136          entry a1, 128", "   2: 00006136"))
    return controls


def staged_stack_self_test(budgets: dict[str, Any]) -> int:
    sources = {path: (REPO / path).read_text(encoding="utf-8")
               for path in ("main/http_config.cpp", "main/http_status.cpp")}
    group = (REPO / "main/logic/mqtt_group.hpp").read_text(encoding="utf-8")
    validate_staged_stack_paths(budgets, sources, group)
    validate_staged_stack_paths(
        budgets, {path: re.sub(r"\s+", " \n ", stack_source_code(source))
                  for path, source in sources.items()},
        re.sub(r"\s+", " \n ", stack_source_code(group)))
    controls = 0

    def reject(name: str, changed: dict[str, Any], changed_sources: dict[str, str] | None = None,
               changed_group: str | None = None) -> None:
        nonlocal controls
        try:
            validate_staged_stack_paths(changed, changed_sources or sources,
                                        group if changed_group is None else changed_group)
        except BudgetError as exc:
            assert "staged stack:" in str(exc), (name, str(exc))
        else:
            raise AssertionError(f"staged stack model accepted {name}")
        controls += 1

    for symbol, maximum in STAGED_STACK_LIMITS.items():
        for missing in (False, True):
            changed = json.loads(json.dumps(budgets))
            if missing:
                del changed["symbols"][symbol]
            else:
                changed["symbols"][symbol]["max_bytes"] = maximum + 16
            reject(f"{'missing' if missing else 'raised'} reviewed {symbol} bound", changed)
    for path, member in (("httpd_values", "http_values_snapshot"),
                         ("mqtt_modbus_build", "mqtt_modbus_payload"),
                         ("mqtt_modbus_build", "mqtt_modbus_count"),
                         ("mqtt_modbus_build", "mqtt_modbus_emit"),
                         *((path, "config_document") for path in sorted(STAGED_MUTATION_PATHS))):
        rule = budgets["paths"][path]
        changed = {**budgets, "paths": {**budgets["paths"], path: {
            **rule, "symbols": [s for s in rule["symbols"] if s != member]}}}
        reject(f"missing {member} in {path}", changed)
    for path in sorted(STAGED_MUTATION_PATHS | {"httpd_values", "mqtt_modbus_build"}):
        changed = {**budgets, "paths": {k: v for k, v in budgets["paths"].items() if k != path}}
        reject(f"missing phase path {path}", changed)
    for owner, path in (("httpd", "httpd_values"), ("httpd", "httpd_config_hp"),
                        ("mqtt", "mqtt_modbus_build")):
        task_rule = budgets["tasks"][owner]
        changed = {**budgets, "tasks": {**budgets["tasks"], owner: {
            **task_rule, "paths": [p for p in task_rule["paths"] if p != path]}}}
        reject(f"missing {owner} ownership of {path}", changed)

    for path, original, replacement in (
        ("main/http_config.cpp", "__attribute__((noinline)) static cJSON*",
         "static cJSON*"),
        ("main/http_status.cpp", "__attribute__((noinline)) static ValuesSnapshot",
         "static ValuesSnapshot"),
        ("main/http_config.cpp", "body(new char[capacity]);", "body(new char[capacity + 1]);"),
        ("main/http_config.cpp", "std::unique_ptr<char[]> body(new char[capacity]);",
         "std::unique_ptr<char[]> body;"),
        ("main/http_config.cpp", "http_read_body(req, body.get(), capacity)",
         "http_read_body(req, body.get(), capacity + 1)"),
        ("main/http_config.cpp", "static_cast<size_t>(length)", "capacity"),
        ("main/http_status.cpp", "ValuesSnapshot snapshot = take_values_snapshot();",
         "ValuesSnapshot snapshot;"),
        ("main/http_status.cpp", "ValuesSnapshot snapshot = take_values_snapshot();",
         "HttpJsonChunks early(HttpChunkEmitter{req});\n"
         "    ValuesSnapshot snapshot = take_values_snapshot();"),
    ):
        changed_sources = dict(sources)
        changed_sources[path] = changed_sources[path].replace(original, replacement, 1)
        assert changed_sources[path] != sources[path], original
        reject(f"changed phase source {original}", budgets, changed_sources)
    for name, capacity in CONFIG_DOCUMENT_CALLS.items():
        original = f"read_config_document(req, {capacity}, parse_error)"
        body = stack_function_body(stack_source_code(sources["main/http_config.cpp"]), name)
        assert original in body, name
        # Blanking preserves offsets; mutate only this caller when capacities repeat.
        definition = re.search(r"\b" + name + r"\([^;{}()]*\)\s*\{",
                               stack_source_code(sources["main/http_config.cpp"])).end()
        index = sources["main/http_config.cpp"].index(original, definition)
        changed_sources = dict(sources)
        config = sources["main/http_config.cpp"]
        changed_sources["main/http_config.cpp"] = (
            config[:index] + original.replace(str(capacity), str(capacity + 1))
            + config[index + len(original):])
        reject(f"changed {name} request capacity", budgets, changed_sources)
    for original, replacement in (
        ("inline __attribute__((noinline)) size_t flat_json_size(",
         "inline size_t flat_json_size("),
        ("inline __attribute__((noinline)) std::string", "inline std::string"),
        ("append_flat_json(out, vals);", "other_json(out, vals);"),
        ("const size_t bytes = flat_json_size(vals);", "const size_t bytes = 0;"),
        ("append_flat_json(j, vals);", "other_json(j, vals);"),
    ):
        changed_group = group.replace(original, replacement, 1)
        assert changed_group != group, original
        reject(f"changed shared encoder phase {original}", budgets, changed_group=changed_group)
    return controls




def self_test() -> None:
    fixture = """
00000001 <daik::mcp_post(httpd_req*)>:
   1: 004136          entry a1, 1232
00000002 <daik::http_send_status_json(httpd_req*, int)>:
   2: 004136          entry a1, 128
00000003 <void daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)>:
   3: 004136          entry a1, 2976
00000004 <daik::mqtt_task(void*)>:
   4: 004136          entry a1, 1120
00000005 <daik::(anonymous namespace)::ota_task(void*)>:
   5: 004136          entry a1, 2608
   8: fff7a5          call8 1000 <daik::(anonymous namespace)::activate_update(daik::(anonymous namespace)::OtaUpdateResources&, esp_partition_t const*, char const*, daik::(anonymous namespace)::OtaUploadRequest*)>
   b: fff7a5          call8 1000 <daik::(anonymous namespace)::activate_update(daik::(anonymous namespace)::OtaUpdateResources&, esp_partition_t const*, char const*, daik::(anonymous namespace)::OtaUploadRequest*)>
00000006 <daik::ota_stat(httpd_req*)>:
   6: 004136          entry a1, 5088
00000007 <daik::(anonymous namespace)::fetch_manifest_identity_once(std::string const&, daik::OtaManifestIdentity&, char const*&, bool&)>:
   7: 004136          entry a1, 1280
00000008 <_ZN4daik12_GLOBAL__N_1L23fetch_manifest_identityERKNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEERNS_19OtaManifestIdentityERPKc$constprop$0>:
   8: 004136          entry a1, 48
00000009 <daik::ota_check(httpd_req*)>:
   9: 004136          entry a1, 1152
0000000a <daik::(anonymous namespace)::start_check(daik::OtaFeedUrls const*)>:
   a: 004136          entry a1, 688
0000000b <daik::manifest_identity(char const*, unsigned int, daik::OtaManifestIdentity&)>:
   b: 004136          entry a1, 160
0000000c <daik::detail::skip_json_value(char const*, unsigned int, unsigned int&, unsigned int)>:
   c: 004136          entry a1, 64
0000000d <daik::(anonymous namespace)::socket_deadline_watchdog_task(void*)>:
   d: 004136          entry a1, 512
0000000e <daik::(anonymous namespace)::health_gate_task(void*)>:
   e: 004136          entry a1, 80
"""
    fixture += """
00000013 <daik::set_hp(httpd_req*)>:
  13: 004136          entry a1, 3200
00000014 <daik::set_mqtt(httpd_req*)>:
  14: 004136          entry a1, 2336
00000015 <daik::set_board(httpd_req*)>:
  15: 004136          entry a1, 2176
00000384 <daik::env3_save_preflight(httpd_req*, daik::Config const&, daik::Config&, bool&)>:
 384: 004136          entry a1, 112
00000016 <daik::set_env3(httpd_req*)>:
  16: 004136          entry a1, 1792
00000018 <daik::set_diagnostics(httpd_req*)>:
  18: 004136          entry a1, 1536
00000385 <daik::set_gas_comparison(httpd_req*)>:
 385: 004136          entry a1, 1280
00000019 <daik::set_circulation(httpd_req*)>:
  19: 004136          entry a1, 976
0000001a <daik::parse_circulation_request(httpd_req*, daik::CirculationRequest&)>:
  1a: 004136          entry a1, 1408
0000001b <daik::hp_query_probe(httpd_req*)>:
  1b: 004136          entry a1, 2720
0000001c <daik::mcp_parse(char const*, int)>:
  1c: 004136          entry a1, 144
0000001d <daik::mcp_detail::JsonReader::value(int)>:
  1d: 004136          entry a1, 32
0000001e <daik::mcp_detail::JsonReader::string(std::string*)>:
  1e: 004136          entry a1, 48
0000001f <parse_value>:
  1f: 16008136 \t
00000020 <parse_string>:
  20: d8006136 \t
00000021 <cJSON_Delete>:
  21: 61004136 \t
00000022 <cJSON_ParseWithLengthOpts>:
  22: c2008136 \t
00000023 <daik::config_save(daik::Config const&)>:
  23: 004136          entry a1, 32
00000024 <daik::save_whole(daik::Config const&, bool, bool)>:
  24: 004136          entry a1, 48
00000383 <daik::config_save_if_current(daik::Config const&)>:
 383: 004136          entry a1, 32
00000025 <_ZN4daik23config_save_transactionINS_12_GLOBAL__N_112NvsBlobStoreEEENS_17ConfigSaveOutcomeERNS_6ConfigERKS4_bRT_RKNS_15LocalPinsRepairEb$constprop$0>:
  25: 004136          entry a1, 1600
00000026 <daik::nvs_set_blob(char const*, void const*, unsigned int)>:
  26: 004136          entry a1, 48
00000027 <daik::h_scan(httpd_req*)>:
  27: 004136          entry a1, 768
00000028 <daik::wifi_scan(daik::WifiScanEntry*, int)>:
  28: 004136          entry a1, 1920
00000029 <daik::config_save_link(daik::Config const&)>:
  29: 004136          entry a1, 32
"""
    extra_frames = {
        '__dtoa_engine': 176,
        'mulShiftAll64': 64,
        '__umul128': 32,
        'daik::rfc3339_utc[abi:cxx11](long long, long)': 128,
        'void daik::append_status_rfc3339<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, long long)': 144,
        'void daik::append_status_fmt_double<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, char const*, bool, double)': 112,
        'void daik::append_status_g6<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, double)': 32,
        'void daik::append_status_gas_comparison_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::Config const&)': 64,
        'void daik::append_status_working_figure_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::logic::WorkingFigureReport const&)': 64,
        'daik::logic::HeatingCurveBins::summary(daik::logic::OutdoorSource, unsigned int, long long) const': 80,
        'daik::logic::HeatingCurveBins::observe_clock(long long)': 32,
        'daik::logic::HeatingCurveBins::forget()': 32,
        'daik::logic::HeatingCurveBins::add(std::array<daik::logic::HeatingCurveBins::Bin, 4u>&, daik::logic::OutdoorSource, daik::logic::OutdoorEvidence const&, short, unsigned long)': 32,
        'daik::logic::outdoor_evidence_valid(daik::logic::OutdoorEvidence const&)': 32,
        '_ZN4daik5logic25HeatingCurveDiagnosisImplIRNS0_16HeatingCurveBinsEE18observe_bin_targetEd$isra$0': 32,
        'daik::logic::HeatingCurveDiagnosisImpl<daik::logic::HeatingCurveBins&>::evaluate(daik::logic::HeatingCurveInputs const&)': 112,
        'daik::logic::HeatingCurveDiagnosisImpl<daik::logic::HeatingCurveBins&>::forget_samples()': 32,
        'daik::logic::HeatingCurveDiagnosisImpl<daik::logic::HeatingCurveBins&>::reset_samples()': 32,
        'daik::mb_active_profile()': 48,
        '_ZN4daikpLINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_12RedactedJsonE$isra$0': 64,
        'void daik::append_status_opt_uint<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, unsigned long long)': 48,
        'void daik::append_status_opt_int<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, long long)': 32,
        'void daik::append_status_opt_quoted<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, std::basic_string_view<char, std::char_traits<char> >)': 48,
        'void daik::append_status_tenths_value<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, int)': 32,
        'void daik::append_status_tenths_field<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, int)': 32,
        'void daik::append_status_signed_tenths<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, int)': 32,
        'void daik::append_status_outdoor_context<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::logic::CheckupOutdoorReport const&)': 64,
        'void daik::append_status_refrigerant_service<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::Config const&)': 336,
        'void daik::append_status_service_metric<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, daik::logic::RefrigerantServiceMetricSnapshot const&)': 32,
        'void daik::append_status_service_meta<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, daik::logic::RefrigerantServiceMetricSnapshot const&, daik::logic::RefrigerantServiceSource const&)': 32,
        'void daik::append_status_service_pair_meta<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, daik::logic::RefrigerantServiceMetricSnapshot const&, daik::logic::RefrigerantServicePairSource const&)': 32,
        'daik::refrigerant_service_status()': 48,
        'daik::logic::refrigerant_service_sources(daik::logic::RefrigerantServiceCoverage const&)': 80,
        'daik::logic::refrigerant_service_make_pair(bool, daik::logic::RefrigerantServiceSource, daik::logic::RefrigerantServiceSource)': 64,
        'daik::logic::refrigerant_service_metric_snapshot(daik::logic::RefrigerantServiceMetric const&)': 32,
        '_ZN4daik5logic37refrigerant_service_high_pressure_rowERKNS0_26RefrigerantServiceCoverageE$isra$0': 48,
        'daik::logic::refrigerant_service_high_sat_row(daik::logic::RefrigerantServiceCoverage const&)': 48,
        'daik::logic::refrigerant_service_low_sat_row(daik::logic::RefrigerantServiceCoverage const&)': 48,
        'daik::logic::refrigerant_service_cover_row(daik::logic::RefrigerantServiceCoverage&, unsigned int, unsigned int, int, char const*, bool)': 64,
        'daik::logic::refrigerant_service_inc(unsigned char&)': 32,
        '_ZN4daik5logic40refrigerant_service_special_phases_knownERKNS0_26RefrigerantServiceCoverageE$isra$0': 32,
        'daik::logic::refrigerant_service_mode_from_text(char const*)': 32,
        'daik::logic::refrigerant_service_text_equal(char const*, char const*)': 32,
        'daik::refrigerant_service_flag(daik::CachedValue const*, unsigned int, unsigned char, unsigned char, int, bool&, bool&)': 48,
        'daik::refrigerant_service_reading(daik::CachedValue const*, unsigned int, unsigned char, unsigned char, int, int&)': 32,
        'daik::refrigerant_service_unique_reading(daik::CachedValue const*, unsigned int, unsigned char, unsigned char, int, int&)': 32,
        'daik::logic::refrigerant_service_record(daik::logic::RefrigerantServiceTracker&, daik::logic::RefrigerantServiceCoverage const&, daik::logic::RefrigerantServiceSample const&, long long, unsigned long, long long)': 64,
        'daik::logic::refrigerant_service_decide(daik::logic::RefrigerantServiceCoverage const&, daik::logic::RefrigerantServiceSample const&)': 48,
        'daik::refrigerant_service_record_poll_gap(unsigned long)': 48,
        'daik::logic::refrigerant_service_record_poll_gap(daik::logic::RefrigerantServiceTracker&, long long, unsigned long)': 32,
        'daik::publish_working_figure(daik::Config const&)': 64,
        'daik::checkup_working_figure_status(daik::Config const&, daik::DiagnosticsSource)': 96,
        'daik::logic::working_figure_evaluate(daik::logic::EnergyRing const*, daik::logic::EnergyAccumulator const&, daik::logic::EnergyCoverage const&, daik::logic::WorkingFigureTariffs const&, bool, unsigned long, long long const*, long long)': 272,
        'daik::logic::working_figure_evaluate(daik::logic::EnergyRing const*, daik::logic::EnergyAccumulator const&, daik::logic::EnergyCoverage const&, daik::logic::WorkingFigureTariffs const&, bool, unsigned long, long long const*, long long)::{lambda(daik::logic::EnergyBucket const&, bool)\x231}::operator()(daik::logic::EnergyBucket const&, bool) const': 48,
        'daik::logic::energy_lift_source(daik::logic::EnergyCoverage const&)': 32,
        'daik::tariff_currency_valid(std::basic_string_view<char, std::char_traits<char> >, char const**)': 48,
        'daik::logic::append_working_figure_mqtt_json(daik::detail::JsonOutput, daik::logic::WorkingFigureReport const&)': 64,
        'daik::logic::append_working_figure_object_fields(daik::detail::JsonOutput&, daik::logic::WorkingFigureReport const&)': 96,
        'daik::logic::detail::wf_emit_route(daik::detail::JsonOutput&, char const*, unsigned long, bool, double, double, bool, double, bool)': 64,
        'daik::logic::detail::wf_emit_g6(daik::detail::JsonOutput&, char const*, bool, double)': 112,
        'daik::logic::detail::wf_emit_u64(daik::detail::JsonOutput&, char const*, unsigned long long)': 80,
        'daik::logic::detail::wf_emit_quoted(daik::detail::JsonOutput&, char const*, std::basic_string_view<char, std::char_traits<char> >)': 64,
        'daik::logic::detail::wf_emit_bool(daik::detail::JsonOutput&, char const*, bool)': 48,
        'daik::logic::detail::wf_i64_to_kwh(long long)': 32,
        'daik::logic::detail::wf_u64_to_kwh(unsigned long long)': 32,
        'daik::logic::wf_clamp_i32_add(long, long long)': 32,
        'daik::(anonymous namespace)::fold_energy_locked(daik::(anonymous namespace)::CheckupSlot&, daik::logic::EnergyStepInput const&, unsigned long, bool)': 48,
        'daik::logic::working_figure_step(daik::logic::EnergyAccumulator&, daik::logic::EnergyCoverage const&, daik::logic::EnergyStepInput const&, daik::logic::EnergyRing*)': 96,
        'daik::logic::detail::wf_add_carnot_mws(unsigned long long&, unsigned long long, long long, long long)': 48,
        'daik::logic::EnergyRing::commit(daik::logic::EnergyBucket const&, unsigned long)': 32,
        'daik::logic::EnergyAccumulator::reset_pending(unsigned long, long long)': 32,
        'daik::modbus_fold_energy_locked(daik::CachedValue const*, unsigned int, daik::ModbusProfile, daik::logic::CheckupSample const&, long long, unsigned long, bool)': 128,
        'daik::(anonymous namespace)::flash_cycling_owned(daik::logic::HistoryJournalHeader const&)': 32,
        'daik::(anonymous namespace)::flash_record_valid(daik::(anonymous namespace)::FlashJournalRecord const&)': 32,
        'daik::checkup_cycling_checkpoint_appended(unsigned long, daik::DiagnosticsSource)': 32,
        'daik::logic::cycling_trace_page_valid_schema(daik::logic::HistoryJournalHeader const&, daik::logic::CyclingTracePageInfo const&, unsigned long)': 48,
        'daik::logic::cycling_trace_part_count(unsigned int)': 32,
        'daik::(anonymous namespace)::flash_build_next_cycling(daik::(anonymous namespace)::FlashJournalRecord&, unsigned long, bool, bool)': 128,
        'daik::checkup_cycling_reset_pending(daik::DiagnosticsSource)': 32,
        'daik::(anonymous namespace)::cycling_snapshot_locked(daik::(anonymous namespace)::CheckupSlot&, daik::logic::CheckupCyclingTrace&, long long, bool)': 64,
        'daik::logic::checkup_cycling_snapshot(daik::logic::CheckupCyclingTrace&, daik::logic::CheckupCyclingTrace const&, daik::logic::CheckupCyclingTrace const&, unsigned long, unsigned long, long long, bool)::{lambda(daik::logic::CheckupCyclingTrace const&, long long, long long)\x231}::operator()(daik::logic::CheckupCyclingTrace const&, long long, long long) const': 48,
        'daik::logic::CheckupCyclingTrace::push(unsigned long, daik::logic::CheckupCyclingTrace::Kind)': 32,
        'daik::checkup_cycling_checkpoint(daik::logic::CheckupCyclingTrace&, daik::logic::CyclingTraceIdentity&, unsigned long&, unsigned long, bool, daik::DiagnosticsSource)': 64,
        'daik::history_restore_cycling_flash(unsigned long)': 176,
        'daik::(anonymous namespace)::flash_read_record(unsigned int, daik::(anonymous namespace)::FlashJournalRecord&)': 32,
        'daik::(anonymous namespace)::flash_cycling_page_for(daik::(anonymous namespace)::FlashJournalRecord const&, daik::logic::CyclingTracePageInfo&, bool)': 112,
        'daik::logic::history_journal_crc_bytes(daik::logic::HistoryJournalHeader, void const*, unsigned int)': 32,
        'daik::checkup_cycling_restore(daik::logic::CheckupCyclingTrace const&, daik::logic::CyclingTraceIdentity const&, long long, unsigned long, daik::DiagnosticsSource)': 64,
        'void daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)': 160,
        'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)::{lambda(char const*, bool)\x231}::operator()(char const*, bool) const': 32,
        'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)::{lambda(char const*, unsigned long long)\x231}::operator()(char const*, unsigned long long) const': 32,
        'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)::{lambda(char const*, char const*)\x231}::operator()(char const*, char const*) const': 48,
        '_ZZN4daikL30append_status_fault_check_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_17DiagnosticsSourceEbbbENKUlRKNS_5logic18CheckupFaultLatestEE_clESA_$part$0': 32,
        'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)::{lambda(unsigned short, unsigned short, daik::logic::FaultUnitOrigin, daik::logic::FaultTraceKind, bool)\x231}::operator()(unsigned short, unsigned short, daik::logic::FaultUnitOrigin, daik::logic::FaultTraceKind, bool) const': 48,
        'daik::logic::fault_code_unpack(unsigned short, char*)': 32,
        'daik::logic::fault_aux_get_subcode(unsigned short)': 32,
        'daik::checkup_fault_timeline_snapshot(daik::logic::CheckupFaultTrace&, daik::DiagnosticsSource)': 48,
        'daik::checkup_fault_latest_status(daik::DiagnosticsSource, bool)': 112,
        'daik::(anonymous namespace)::fault_snapshot_locked(daik::(anonymous namespace)::CheckupSlot&, daik::logic::CheckupFaultTrace&, long long, bool)': 112,
        'daik::(anonymous namespace)::fault_saved_flags_locked(daik::(anonymous namespace)::CheckupSlot&, long long)': 80,
        'daik::logic::checkup_fault_saved_window_flags(daik::logic::CheckupFaultTrace const&, unsigned long, unsigned long, long long, long long)': 64,
        'daik::logic::checkup_fault_walk_pair(daik::logic::CheckupFaultTrace const&, daik::logic::CheckupFaultTrace const&, unsigned long, unsigned long, long long, long long, void (*)(void*, unsigned long, daik::logic::FaultSampleDetail const&), void*, unsigned long&, bool&)': 64,
        'daik::logic::checkup_fault_walk_pair(daik::logic::CheckupFaultTrace const&, daik::logic::CheckupFaultTrace const&, unsigned long, unsigned long, long long, long long, void (*)(void*, unsigned long, daik::logic::FaultSampleDetail const&), void*, unsigned long&, bool&)::{lambda(daik::logic::CheckupFaultTrace const&, long long, long long)\x232}::operator()(daik::logic::CheckupFaultTrace const&, long long, long long) const': 64,
        'daik::logic::checkup_fault_walk_pair(daik::logic::CheckupFaultTrace const&, daik::logic::CheckupFaultTrace const&, unsigned long, unsigned long, long long, long long, void (*)(void*, unsigned long, daik::logic::FaultSampleDetail const&), void*, unsigned long&, bool&)::{lambda(unsigned long, daik::logic::FaultSampleDetail const&)\x231}::operator()(unsigned long, daik::logic::FaultSampleDetail const&) const': 32,
        'daik::logic::checkup_fault_snapshot_emit(void*, unsigned long, daik::logic::FaultSampleDetail const&)': 32,
        'daik::logic::CheckupFaultTrace::push(unsigned long, daik::logic::FaultSampleDetail const&)': 32,
        'daik::(anonymous namespace)::fault_save_handoff_locked(daik::(anonymous namespace)::CheckupSlot&, long long)': 176,
        'daik::logic::checkup_fault_handoff_pack_emit(void*, unsigned long, daik::logic::FaultSampleDetail const&)': 48,
        'daik::logic::checkup_fault_handoff_crc(unsigned long, daik::logic::FaultHandoffPayload const&)': 32,
        'daik::logic::fault_handoff_u32(unsigned long, unsigned long)': 48,
        'daik::(anonymous namespace)::flash_build_next_fault(daik::(anonymous namespace)::FlashJournalRecord&, unsigned long, bool, bool)': 160,
        'daik::checkup_fault_checkpoint(daik::logic::CheckupFaultTrace&, daik::logic::CyclingTraceIdentity&, unsigned long&, unsigned long, bool, bool, daik::DiagnosticsSource)': 64,
        'daik::checkup_fault_reset_pending(daik::DiagnosticsSource)': 32,
        'daik::logic::fault_trace_page_valid(daik::logic::HistoryJournalHeader const&, daik::logic::FaultTracePageInfo const&, bool)': 32,
        'daik::checkup_fault_checkpoint_appended(unsigned long, daik::DiagnosticsSource)': 32,
        'daik::(anonymous namespace)::flash_fault_owned(daik::logic::HistoryJournalHeader const&)': 32,
        'daik::history_restore_fault_flash(unsigned long)': 96,
        'daik::(anonymous namespace)::flash_fault_page_for(daik::(anonymous namespace)::FlashJournalRecord const&, daik::logic::FaultTracePageInfo&, bool)': 112,
        'daik::logic::fault_trace_decode_page(daik::logic::CheckupFaultTrace&, daik::logic::FaultTracePageInfo const&, unsigned char const*)': 112,
        'daik::checkup_fault_restore(daik::logic::CheckupFaultTrace const&, daik::logic::CyclingTraceIdentity const&, long long, unsigned long, daik::DiagnosticsSource)': 64,
        'daik::logic::checkup_fault_handoff_decode(daik::logic::CheckupFaultTrace&, daik::logic::FaultHandoffPayload const&)': 64,
        '_ZN4daikL32append_cycling_run_contexts_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_mm$constprop$0': 64,
        'daik::append_cycling_run_contexts_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, unsigned long, unsigned long)::{lambda(char const*, short)\x231}::operator()(char const*, short) const': 32,
        'daik::checkup_has_cycling_run_contexts(daik::DiagnosticsSource, unsigned long, unsigned long)': 48,
        'daik::checkup_cycling_run_contexts(daik::logic::CheckupRunContextSnapshot&, unsigned long, daik::DiagnosticsSource, unsigned long)': 48,
        'daik::logic::cycling_run_context_expire(daik::logic::CyclingRunContextTracker&, long long)': 32,
        'daik::logic::cycling_run_context_snapshot(daik::logic::CheckupRunContextSnapshot&, daik::logic::CheckupRunContextTrace const&, unsigned long, unsigned long, unsigned long)': 80,
        'daik::(anonymous namespace)::flash_build_next_cycling_runs(daik::(anonymous namespace)::FlashJournalRecord&, unsigned long, bool)': 64,
        'daik::(anonymous namespace)::flash_insert_ranked_slot(daik::(anonymous namespace)::CyclingFinalPage*, unsigned int, unsigned long long, unsigned short)': 32,
        'daik::checkup_cycling_runs_checkpoint(daik::logic::CyclingRunJournalPage&, unsigned long, unsigned long&, unsigned long, unsigned long, unsigned long)': 96,
        'daik::logic::cycling_run_context_finalize(daik::logic::CheckupRunContextTrace&, long long, unsigned long, unsigned long)': 64,
        'daik::logic::cycling_run_context_typical_flow(daik::logic::CheckupRunContextTrace const&, unsigned long, unsigned long, unsigned long)': 144,
        'daik::(anonymous namespace)::cycling_wall_time(long long)': 80,
        'daik::(anonymous namespace)::cycling_trace_has_run(daik::logic::CheckupCyclingTrace const&, long long, unsigned long, unsigned long)': 48,
        'daik::logic::cycling_run_journal_page_valid(daik::logic::HistoryJournalHeader const&, daik::logic::CyclingRunJournalPage const&)': 64,
        'daik::logic::cycling_run_context_restored_in_window(daik::logic::CyclingRunContext const&, unsigned long, unsigned long, unsigned long)': 32,
        'daik::history_restore_cycling_runs_flash()': 64,
        'daik::(anonymous namespace)::flash_record_physically_valid(daik::(anonymous namespace)::FlashJournalRecord const&)': 128,
        'daik::checkup_cycling_runs_restore(daik::logic::CyclingRunJournalPage const&, unsigned long, unsigned long)': 96,
        'daik::(anonymous namespace)::record_cycling_run_context_locked(daik::logic::StopContextSample const&, daik::CachedValue const*, unsigned int, daik::logic::CheckupSample const&, int, bool, long long, unsigned long)': 96,
        'daik::logic::cycling_run_context_step(daik::logic::CyclingRunContextTracker&, daik::logic::CheckupRunContextTrace&, daik::logic::CyclingRunSample const&, long long, unsigned long)': 112,
        'daik::resolve_rwt_locator(daik::logic::ProfileView const&)': 64,
        'daik::checkup_modbus_confirm_source(daik::ModbusProfile, unsigned long)': 48,
        'unsigned long daik::logic::checkup_modbus_model_fingerprint<daik::def::HomeHubReg>(daik::ModbusProfile, daik::def::HomeHubReg const*, int)': 96,
        'daik::logic::dhw_loss_adopt(daik::logic::DhwLossState&, daik::logic::DhwLossCarry const&, long long)': 128,
        'daik::checkup_record_modbus(daik::CachedValue const*, unsigned int, daik::ModbusProfile, unsigned long, unsigned long, bool, daik::ModbusProfileBasis, long long, unsigned long)': 192,
        'daik::record_modbus_heating_locked(daik::ModbusCheckupReadings const&, unsigned long, bool, unsigned long, long long)': 48,
        'daik::modbus_heating_wall_us()': 48,
        'daik::checkup_modbus_heating_break(unsigned long, unsigned long)': 48,
        'void daik::hydronic_json_decimal<daik::detail::JsonOutput>(daik::detail::JsonOutput&, long long, unsigned long long, bool)': 64,
        'void daik::hydronic_json_unsigned<daik::detail::JsonOutput>(daik::detail::JsonOutput&, unsigned long long, bool)': 80,
        'daik::detail::JsonOutput::operator+=(std::basic_string_view<char, std::char_traits<char> >)': 48,
        'daik::detail::json_output<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&)::{lambda(void*, std::basic_string_view<char, std::char_traits<char> >)\x231}::_FUN(void*, std::basic_string_view<char, std::char_traits<char> >)': 64,
        'daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>::append(std::basic_string_view<char, std::char_traits<char> >)': 48,
        'httpd_resp_send_chunk': 64,
        'httpd_send_all$isra$0': 32,
        'httpd_default_send': 32,
        'daik::checkup_modbus_heating_report()': 192,
        'daik::mb_poll_once()::{lambda(daik::logic::MbBatch const&, bool)\x231}::operator()(daik::logic::MbBatch const&, bool) const': 80,
        'void daik::append_hydronic_status<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool)': 752,
        'void daik::append_heating_minimum<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::CheckupHydronicReport const&, bool, bool)': 144,
        'void daik::append_heating_windows<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::logic::HydronicMinimumWindows const&, bool)': 32,
        'daik::checkup_hydronic_report()': 400,
        'daik::hydronic_observation_report()': 64,
        'daik::(anonymous namespace)::hydronic_store::wall_now()': 48,
        'daik::logic::checkup_modbus_coverage(daik::ModbusProfile, daik::ModbusProfileBasis)': 64,
        'daik::(anonymous namespace)::commit_and_fold_locked(daik::(anonymous namespace)::CheckupSlot&, daik::logic::CheckupSample const&, long long, unsigned long, bool)': 48,
        'daik::(anonymous namespace)::fold_checkup_locked(daik::(anonymous namespace)::CheckupSlot&, daik::logic::CheckupSample const&, long long)': 48,
        'daik::logic::checkup_step(daik::logic::CheckupState&, daik::logic::CheckupBucket&, daik::logic::CheckupSample const&, long long, daik::logic::CheckupRing*, daik::logic::CheckupCyclingTrace*, daik::logic::OutdoorSource)': 112,
        'daik::logic::dhw_loss_step(daik::logic::DhwLossState&, daik::logic::DhwLossBucket&, daik::logic::CheckupSample const&, long long)': 48,
     'daik::json_append_literal_string_member(std::string&, char const*, std::string const&, char const*)': 48,
     'daik::ha_discovery_identity(std::string&, std::string const&, char const*, char const*)': 32,
     '_ZN4daikL25service_circulation_frameERKNS_18ReferenceMqttFrameERKNS_6ConfigE$constprop$0': 64,
     '_ZN4daikL31service_circulation_probe_frameERKNS_18ReferenceMqttFrameE$constprop$0': 64,
     '_ZN4daikL24decode_circulation_frameERKNS_18ReferenceMqttFrameERKNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEESA_$constprop$0': 64,
     'daik::service_circulation_subscription(daik::Config const&, unsigned long)': 64,
     'daik::build_client()': 64,
     'daik::mqtt_ha_start()': 64,
     'daik::service_requested_topic_cleanup(daik::Config const&)': 64,
     'daik::service_retained_cleanup_probe(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&, std::atomic<bool>&, bool&, long long)': 32,
     'daik::publish_x10a_discovery()': 64,
     'daik::discovery_config(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&, std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&, std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&, std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&, daik::ValueDef const&)': 64,
     'daik::publish_heartbeat()': 64,
     'daik::build_heartbeat_json[abi:cxx11](daik::HeartbeatFields const&, unsigned int)': 64,
     'daik::publish_crash()': 64,
     'daik::poll_task(void*)': 64,
     'daik::hp_detect_run()': 64,
     'daik::hp_query_detailed(unsigned char, daik::Protocol, unsigned char*, unsigned int, daik::HpQueryLogPolicy)': 64,
     'daik::hp_format(daik::ValueDef const&, unsigned char const*, int, int, std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >&, daik::ValueDef const*, unsigned int, daik::SaturationWitness)': 64,
     'daik::history_record(daik::CachedValue const*, unsigned int, unsigned long)': 64,
     'daik::checkup_report(daik::logic::CheckupCyclingHours*, daik::logic::CheckupCyclingTrace*, daik::logic::CheckupRestore*, daik::DiagnosticsSource, daik::logic::DefrostStartReport*, daik::logic::DhwLossTimeline*)': 64,
     'daik::copy_defrost_start_locked(daik::logic::DefrostStartReport&, long long)': 80,
     'daik::hp_poll_generation()': 32,
     'daik::defrost_air_supported(daik::logic::ProfileView const&)': 64,
     'daik::checkup_cycling_hours_locked(daik::(anonymous namespace)::CheckupSlot const&, long long)': 256,
     'daik::logic::checkup_cycling_hours(daik::logic::CheckupRing const&, bool)': 32,
     'daik::logic::checkup_evaluate(daik::logic::CheckupWindow const&, daik::logic::CheckupCoverage const&, daik::FaultClass, daik::logic::DhwLossWindow const&, daik::logic::OutdoorSource)': 80,
     'daik::logic::checkup_summarize(daik::logic::CheckupReport&)': 32,
     'daik::logic::checkup_result_evidence_name(daik::logic::CheckupCheck, daik::logic::CheckupCheckResult const&)': 32,
     'daik::logic::dhw_loss_progress(daik::logic::DhwLossState const&, long long)': 48,
     'daik::logic::dhw_loss_age_s(long long, long long, unsigned long)': 32,
     '_ZZN4daik5logic18dhw_loss_aggregateERKNS0_11DhwLossRingEENKUlRKNS0_13DhwLossBucketEE_clES6_$isra$0': 32,
     'daik::checkup_reset_on_detect(daik::CheckupProfileLayout const&, unsigned long)': 64,
     'daik::logic::checkup_model_fingerprint(char const*, daik::logic::ProfileView const&)': 64,
     'daik::logic::checkup_schema_row_fingerprint(daik::logic::ProfileView const&, daik::ValueDef const&)': 32,
     'daik::logic::checkup_consumes_row(daik::ValueDef const&)': 32,
     'daik::logic::adjudicated(daik::logic::ProfileView const&, unsigned int)': 64,
     'daik::logic::adjudicated(daik::ValueDef const&, char const*)': 64,
     'daik::availability_rule(daik::ValueDef const&)': 32,
     'daik::logic::ou_is_rps_witness(char const*, unsigned int)': 32,
     'daik::logic::lwt_ci_contains(char const*, char const*)': 32,
     'daik::logic::checkup_fp_u32(unsigned long, unsigned long)': 32,
     'daik::def::lookup(char const*)': 32,
     'daik::def::resolved(daik::def::Profile const&)': 64,
     'daik::checkup_cycling_evidence(daik::DiagnosticsSource)': 64,
     'daik::expire_restored_locked(daik::(anonymous namespace)::CheckupSlot&)': 48,
     'daik::history_service_flash_restore()': 416,
     'daik::checkup_flash_restore(daik::logic::CheckupJournalRecord const*, unsigned int, long long)': 224,
     'daik::logic::checkup_journal_rebuild(daik::logic::CheckupRing&)': 176,
     'daik::logic::checkup_journal_choose(long long)': 128,
     'daik::logic::checkup_journal_select_slot(long long)::{lambda(daik::logic::CheckupJournalRecord const&)}::operator()(daik::logic::CheckupJournalRecord const&) const': 64,
     'daik::logic::checkup_journal_restore_admits(daik::logic::CheckupJournalPayload const&)': 32,
     'daik::logic::checkup_journal_in_window(long long, long long)': 32,
     'daik::(anonymous namespace)::checkup_persist_seal(daik::(anonymous namespace)::CheckupSlot&)': 32,
     'daik::(anonymous namespace)::checkup_persist_crc(daik::(anonymous namespace)::CheckupSlot const&)': 32,
     'daik::logic::checkup_layout_fingerprint()': 32,
     'daik::logic::checkup_aggregate(daik::logic::CheckupRing const&)': 32,
     '_ZZN4daik5logic17checkup_aggregateERKNS0_11CheckupRingEENKUlRKNS0_13CheckupBucketEE_clES6_$isra$0': 64,
     STATUS_HEALTH_NUMBER_SYMBOL: 32,
     STATUS_UNSIGNED_NUMBER_SYMBOL: 64,
     'esp_restart': 32,
     'daik::reboot_soon()': 32,
     'daik::heap_guard_sample()': 64,
     'daik::history_flash_save()': 48,
     'daik::(anonymous namespace)::checkup_reboot_save()': 80,
     'daik::(anonymous namespace)::apply_reset_locked()': 112,
     'daik::(anonymous namespace)::apply_dhw_reset_locked(daik::(anonymous namespace)::CheckupSlot&)': 32,
     'daik::set_wifi(httpd_req*)': 64,
     'daik::set_syslog(httpd_req*)': 64,
     'daik::set_ntp(httpd_req*)': 64,
     'daik::history_flash_service_journal(unsigned int, unsigned long, bool)': 64,
     'daik::(anonymous namespace)::flash_append_record(daik::(anonymous namespace)::FlashJournalRecord&)': 64,
     'daik::mb_task(void*)': 64,
     'daik::mb_poll_once()': 64,
     'daik::history_record_modbus(daik::CachedValue const*, unsigned int, unsigned long)': 64,
     'daik::mb_read(daik::MbFunc, unsigned short, unsigned short, daik::MbRead&, daik::logic::MbFailure&, bool)': 64,
     'daik::(anonymous namespace)::task(void*)': 64,
     'daik::(anonymous namespace)::read_reg(i2c_master_dev_t*, unsigned char, unsigned char*, unsigned int)': 48,
     'daik::history_record_env3(bool, float, float, float)': 64,
     'daik::syslog_sendto(int&, sockaddr_in const&, char const*, unsigned int, int*)': 64,
     'daik::diag_printf(char const*, ...)': 64,
     'daik::syslog_send(char const*, unsigned int)': 64,
     'daik::(anonymous namespace)::status_led_task(void*)': 64,
     'daik::(anonymous namespace)::button_task(void*)': 64,
     'daik::wifi_watchdog_task(void*)': 64,
     'daik::wifi_start_sta()': 64,
     'daik::eth_fallback_task(void*)': 64,
     'daik::dns_task(void*)': 64,
     'daik::config_load()': 64,
     '_ZN4daikL19log_blob_load_issueENS_17ConfigLoadVerdictERKSt6vectorIhSaIhEEPKcS7_ttS7_$constprop$0': 48,
     'daik::history_start()': 64,
     'daik::mb_autodiscover_initial()': 64,
     'daik::http_send_values_json(httpd_req*, std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >)': 64,
     'daik::take_values_snapshot()': 208,
     '_ZN4daikL20read_config_documentEP9httpd_reqjRPKc$constprop$0': 48,
     'daik::flat_json_size(std::vector<daik::GroupedValue, std::allocator<daik::GroupedValue> > const&)': 80,
     'void daik::append_flat_json<std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > >(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >&, std::vector<daik::GroupedValue, std::allocator<daik::GroupedValue> > const&)': 48,
     'daik::h_history(httpd_req*)': 64,
     'daik::h_diag(httpd_req*)': 64,
     'daik::redact_diag_line[abi:cxx11](std::basic_string_view<char, std::char_traits<char> >)': 48,
     'daik::h_coredump(httpd_req*)': 32,
     'daik::h_active_model_values(httpd_req*)': 64,
     '_ZN4daik10board_pinsEPKcb$isra$0': 48,
     '_ZZN4daik11syslog_initEvENKUlPvE_clES0_$constprop$0': 64,
     'daik::syslog_init()::{lambda(void*)\x231}::_FUN(void*)': 32,
     'app_main': 32,
     'boot_sequence()': 64,
     '_ZN4daikL10h_coredumpEP9httpd_req$part$0': 64,
     'esp_mqtt_client_publish': 48,
     'mqtt_client_enqueue_publish': 64,
     'mqtt_msg_publish': 32,
     'esp_transport_write': 32,
     'esp_tls_conn_write': 32,
     'mbedtls_ssl_write': 32,
     'xQueueGenericSend': 64,
     'xTaskRemoveFromEventList': 32,
     'prvIsYieldRequiredSMP': 32,
     'vPortYieldOtherCore': 32,
     'esp_crosscore_int_send_yield': 32,
     'esp_crosscore_int_send': 32,
     'xPortEnterCriticalTimeout': 32,
     'esp_cpu_compare_and_set': 32,
     'vPortTaskWrapper': 32,
     'daik::JsonGuard::reset(cJSON*)': 32,
     'daik::JsonGuard::~JsonGuard()': 32,
     'daik::wifi_init_sta_driver(bool&)': 64,
     'daik::wifi_wait_sta_connected(bool)': 64,
     'daik::wifi_finish_sta_rollback()': 64,
     'daik::wifi_finish_sta_success()': 64,
     'malloc': 32,
     'heap_caps_malloc_default': 32,
     'heap_caps_malloc': 48,
     'heap_caps_malloc_base': 32,
     'heap_caps_aligned_alloc_base': 48,
     'multi_heap_aligned_alloc_offs': 32,
     'multi_heap_aligned_alloc_impl_offs': 32,
     'multi_heap_internal_lock': 32,
     'snprintf': 112,
     'vsnprintf': 96,
     '__d_vfprintf': 128,
     '__ultoa_invert': 48,
     '__file_str_put': 32,
     'esp_log': 96,
     'vprintf': 48,
     '__bufio_put': 32,
     '__bufio_buffer_allocate_locked': 128,
     '__bufio_flush_locked': 48,
     'write': 32,
     '_write_r': 32,
     'console_write': 32,
     'usb_serial_jtag_write': 32,
     'usb_serial_jtag_tx_char_no_driver': 32,
     '_lock_acquire_recursive': 32,
     'lock_acquire_generic': 48,
     'xQueueSemaphoreTake': 64,
     'daik::build_heartbeat_payload()': 64,
     'daik::mqtt_cycle_gate(daik::MqttPublishGateState, bool&)': 64,
     'daik::crash_publication_changed()': 64,
     'esp_mqtt_task': 96,
     'daik::service_circulation_probe_subscription(daik::Config const&)': 64,
     'daik::start_retained_cleanup_probe(std::string const&, std::atomic<bool>&, bool&, long long&, char const*)': 32,
     'daik::mqtt_publish(std::string const&, char const*, int, int, int)': 32,
     'daik::publish_x10a_state(daik::Config const&, bool)': 64,
     'daik::hp_values_x10a_json_probe(char const*, unsigned long long)': 64,
     'daik::hp_values_x10a_json_copy(std::string&, unsigned int, unsigned long long, unsigned long, char const*, unsigned long long)': 64,
     'daik::current_modbus_values(bool&)': 64,
     'daik::publish_heartbeat_discovery()': 64,
     'daik::retract_legacy_fixed()': 64,
     'daik::history_record_circulation()': 48,
     'daik::history_record_board()': 48,
     'daik::(anonymous namespace)::fold_circulation_locked(daik::CirculationPumpSample const&)': 32,
     'daik::(anonymous namespace)::advance_raster_locked(long long, unsigned long)': 48,
     'daik::build_flat_json[abi:cxx11](std::vector<daik::GroupedValue> const&)': 64,
     'daik::build_env3_mqtt_json[abi:cxx11](bool, float, float, float, unsigned long, unsigned long)': 64,
     'esp_mqtt_client_subscribe_single': 48,
     'esp_mqtt_client_subscribe_multiple': 48,
     'esp_mqtt_client_unsubscribe': 32,
     'esp_mqtt_write': 48,
     'ssl_write': 80,
     'esp_mbedtls_write': 32,
     '__wrap_mbedtls_ssl_write': 32,
     'ssl_check_ctr_renegotiate': 48,
     'mbedtls_ssl_renegotiate': 32,
     'mbedtls_ssl_start_renegotiation': 32,
     'mbedtls_ssl_handshake': 32,
     'mbedtls_ssl_handshake_step': 32,
     '__wrap_mbedtls_ssl_handshake_client_step': 32,
     'mbedtls_ssl_handshake_client_step': 144,
     'mbedtls_ssl_parse_certificate': 96,
     'mbedtls_ssl_verify_certificate': 96,
     'mbedtls_x509_crt_verify_restartable': 48,
     'x509_crt_verify_restartable_ca_cb$constprop$0$isra$0': 272,
     'esp_crt_verify_callback': 48,
     'esp_crt_check_signature': 864,
     'psa_verify_hash': 80,
     'psa_verify_hash_builtin': 48,
     'mbedtls_psa_ecdsa_verify_hash': 64,
     'mbedtls_ecdsa_verify': 48,
     'mbedtls_ecdsa_verify_restartable': 128,
     'mbedtls_ecp_muladd_restartable': 112,
     'mbedtls_ecp_mul_shortcuts$isra$0': 48,
     'ecp_mul_restartable_internal$isra$0': 176,
     'ecp_mul_comb_after_precomp$isra$0': 400,
     'ecp_add_mixed': 48,
     'ecp_double_jac': 48,
     'mbedtls_mpi_mul_mod': 32,
     'mbedtls_mpi_mod_mpi': 48,
     'mbedtls_mpi_div_mpi': 144,
     'mbedtls_mpi_mul_int': 48,
     'mbedtls_mpi_mul_mpi': 48,
     'mbedtls_mpi_grow': 32,
     'mbedtls_calloc': 32,
     'esp_mbedtls_mem_calloc': 32,
     'heap_caps_calloc': 32,
     'heap_caps_calloc_base': 32,
     'mbedtls_pk_verify_ext': 80,
     'mbedtls_rsa_rsassa_pss_verify_ext': 1136,
     'mbedtls_psa_rsa_verify_hash': 80,
     'mbedtls_rsa_pkcs1_verify': 48,
     'mbedtls_rsa_public': 48,
     'mbedtls_mpi_exp_mod_unsafe': 32,
     'mbedtls_mpi_exp_mod': 80,
     'calculate_rinv': 48,
     'mpi_mult_mpi_overlong$isra$0': 64,
     'mbedtls_mpi_add_mpi': 32,
     'add_sub_mpi': 32,
     'mbedtls_mpi_add_abs': 32,
     'mbedtls_mpi_copy': 32,
     'mbedtls_rsa_rsassa_pkcs1_v15_verify': 48,
     's_i2c_send_commands': 48,
     's_i2c_transaction_start': 64,
     's_i2c_synchronous_transaction': 32,
     'i2c_master_transmit': 64,
     'i2c_master_multi_buffer_transmit': 176,
     'i2c_master_transmit_receive': 144,
     'i2c_master_receive': 112,
     'daik::env3_probe(int, int)': 192,
     'daik::(anonymous namespace)::write_reg_verified(i2c_master_dev_t*, unsigned char, unsigned char)': 48,
     'psa_generate_key': 32,
     'psa_generate_key_custom': 80,
     'psa_generate_key_internal': 32,
     'mbedtls_psa_ecp_generate_key': 176,
     'mbedtls_ecp_group_load': 48,
     'mbedtls_mpi_sub_int': 48,
     'mbedtls_mpi_sub_mpi': 32,
     'psa_export_public_key': 48,
     'psa_driver_wrapper_export_public_key': 32,
     'psa_export_public_key_internal': 48,
     'mbedtls_psa_ecp_export_public_key': 64,
     'mbedtls_psa_ecp_export_key': 32,
     'mbedtls_ecp_mul': 48,
     'mbedtls_ecp_mul_restartable': 32,
     'psa_raw_key_agreement': 80,
     'psa_key_agreement_raw_builtin': 48,
     'mbedtls_psa_key_agreement_ecdh': 96,
     'mbedtls_ssl_read_record': 64,
     'mbedtls_ssl_decrypt_buf': 624,
     'psa_aead_decrypt': 96,
     'mbedtls_psa_aead_decrypt': 480,
     'mbedtls_ccm_auth_decrypt': 80,
     'ccm_auth_crypt': 48,
     'mbedtls_ccm_update': 80,
     'mbedtls_cipher_update': 64,
     'aes_crypt_ecb_wrap': 32,
     'mbedtls_aes_crypt_ecb': 32,
     'esp_aes_crypt_ecb': 32,
     'esp_aes_acquire_hardware': 32,
     'esp_crypto_sha_aes_lock_acquire': 32,
     '_lock_acquire': 32,
     'lock_init_generic': 32,
     'xQueueCreateMutex': 32,
     'xQueueGenericCreate': 32,
     'pvPortMalloc': 32,
     'mbedtls_gcm_auth_decrypt': 80,
     'mbedtls_gcm_crypt_and_tag': 48,
     'mbedtls_gcm_update': 64,
     'gcm_mask': 64,
     'mbedtls_ssl_derive_keys': 400,
     'tls_prf_sha256': 48,
     'tls_prf_generic': 336,
     'psa_key_derivation_output_bytes': 304,
     'psa_driver_wrapper_mac_compute': 64,
     'esp_hmac_compute_transparent': 144,
     'esp_hmac_setup_transparent': 176,
     'esp_sha_hash_compute': 512,
     'esp_sha256_driver_compute': 48,
     'esp_sha256_finish': 48,
     'esp_sha256_update': 48,
     'esp_sha_acquire_hardware': 32,
     'ws_connect': 288,
     'mbedtls_mpi_random': 32,
     'mbedtls_mpi_fill_random': 32,
     'mbedtls_psa_get_random': 32,
     'psa_generate_random': 32,
     'psa_generate_random_internal': 64,
     'mbedtls_psa_external_get_random': 32,
     'esp_fill_random': 64,
     'esp_random': 32,
     'esp_clk_cpu_freq': 32,
     'esp_clk_apb_freq': 32,
     'mbedtls_x509_crt_parse_der_nocopy': 32,
     'mbedtls_x509_crt_parse_der_internal': 160,
     'mbedtls_pk_parse_subpubkey': 64,
     'mbedtls_pk_ecc_set_pubkey': 176,
     'psa_import_key': 64,
     'psa_driver_wrapper_import_key': 48,
     'psa_import_key_into_slot': 64,
     'mbedtls_psa_ecp_import_key': 48,
     'esp_crypto_aes_gcm_decrypt': 64,
     'esp_aes_gcm_auth_decrypt': 80,
     'esp_aes_gcm_crypt_and_tag': 48,
     'esp_aes_gcm_update': 112,
     'esp_aes_crypt_ctr': 48,
     'esp_aes_process_dma': 64,
     'esp_aes_dma_start': 32,
     'esp_crypto_shared_gdma_start_axi_ahb': 96,
     'gdma_new_ahb_channel': 96,
     'psa_cipher_update': 32,
     'esp_aes_cipher_update': 64,
     'esp_aes_crypt_cbc': 64,
     'heap_caps_aligned_calloc': 32,
     'heap_caps_aligned_alloc': 32,
     'esp_heap_adjust_alignment_to_hw': 48,
     'esp_cache_get_alignment': 48,
     'esp_log_timestamp': 32,
     'xTaskGetTickCountFromISR': 32,
     'tls_prf_sha384': 48,
     'esp_sha512_driver_compute': 48,
     'esp_sha512_finish': 48,
     'esp_sha512_update': 48,
     'esp_transport_connect': 32,
     'ssl_connect': 48,
     'esp_tls_conn_new_sync': 48,
     'esp_tls_low_level_conn': 80,
     'esp_mbedtls_handshake': 32,
     'mqtt_message_receive': 64,
     'esp_transport_read': 32,
     'ws_read': 80,
     'esp_transport_read_exact_size': 64,
     'esp_transport_read_internal': 32,
     'ssl_read': 64,
     'esp_tls_conn_read': 32,
     'esp_mbedtls_read': 32,
     '__wrap_mbedtls_ssl_read': 32,
     'mbedtls_ssl_read': 32,
     'ws_write': 32,
     '_ws_write$constprop$0': 48,
     'mbedtls_ssl_fetch_input': 32,
     'mbedtls_net_recv': 32,
     'read': 32,
     '_read_r': 32,
     'lwip_read': 32,
     'lwip_recvfrom': 80,
     'lwip_recv_tcp': 64,
     'netconn_recv_tcp_pbuf_flags': 32,
     'netconn_recv_data_tcp': 80,
     'netconn_apimsg': 128,
     'sys_thread_sem_get': 32,
     'sys_thread_sem_init': 64,
     'pthread_setspecific': 32,
     'esp_sha_dma': 64,
     'esp_sha_dma_start': 32,
     'psa_mac_verify_setup': 32,
     'psa_mac_setup': 64,
     'lwip_read_r_wrapper': 32,
     'calloc': 48,
     '__wrap_mbedtls_ssl_write_client_hello': 32,
     'mbedtls_ssl_write_client_hello': 80,
     'mbedtls_ssl_finish_handshake_msg': 32,
     'mbedtls_ssl_write_handshake_msg_ext': 32,
     'mbedtls_ssl_write_record': 64,
     'mbedtls_ssl_flush_output': 32,
     'mbedtls_net_send': 32,
     'lwip_write_r_wrapper': 32,
     'lwip_write': 32,
     'lwip_send': 48,
     'netconn_write_partly': 48,
     'netconn_write_vectors_partly': 80,
     'tcpip_send_msg_wait_sem': 128,
     'sys_mbox_post': 48,
     INTEGER_APPEND_SYMBOL: 80,
     INTEGER_LENGTH_SYMBOL: 48,
     INTEGER_DIGITS_SYMBOL: 240,
     INTEGER_TO_CHARS_SYMBOL: 48}
    # Keep generated anchors outside the hand-written decimal/I2C fixtures below. Otherwise
    # a packed-prologue mutation can also replace an unrelated first instruction at 0x220.
    # Exact current MQTT/journal continuation fixture; omission and growth are rejected below.
    extra_frames.update({
        'daik::time_now(long long&, long&)': 48,
        'daik::(anonymous namespace)::persist_crc_ring(unsigned long, daik::logic::TrendRing const&)': 32,
        'daik::config_crc32_update(unsigned long, unsigned char const*, unsigned int)': 32,
        'daik::logic::history_liveness_seal(daik::logic::HistoryLiveness&)': 32,
        'daik::logic::history_liveness_crc(daik::logic::HistoryLiveness const&)': 80,
        'daik::service_circulation_frames(daik::Config const&)': 48,
        'esp_http_client_open': 48,
        'esp_http_client_connect': 48,
        'esp_http_client_fetch_headers': 32,
        'esp_http_client_read': 64,
        'esp_event_loop_run': 80,
        'daik::on_mqtt(void*, char const*, long, void*)': 80,
        'daik::capture_discovery_owner_frame(esp_mqtt_event_t*)': 96,
        'daik::mqtt_discovery_namespace_topic(std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >)': 112,
        'daik::discovery_owner_block()': 32,
        'daik::discovery_owner_detail::Parser::parse()': 64,
        'daik::discovery_owner_detail::Parser::device()': 64,
        'daik::discovery_owner_detail::Parser::identifiers()': 64,
        'daik::discovery_owner_detail::Parser::availability_entry()': 48,
        'daik::discovery_owner_detail::Parser::owned_topic(bool)': 64,
        'daik::discovery_owner_detail::Parser::key(std::basic_string_view<char, std::char_traits<char> >&)': 48,
        'daik::discovery_owner_detail::Parser::string(std::basic_string_view<char, std::char_traits<char> >&)': 64,
        'daik::discovery_owner_detail::Parser::token(char)': 48,
        'daik::discovery_owner_detail::Parser::end(char)': 48,
        'daik::discovery_owner_detail::equals(std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >)': 64,
        'daik::discovery_owner_detail::topic_equals(std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >)': 80,
        'daik::discovery_owner_detail::string_byte(std::basic_string_view<char, std::char_traits<char> >, unsigned int&, char&)': 48,
        'daik::detail::scan_string(char const*, unsigned int, unsigned int, unsigned int&, unsigned int&, unsigned int&)': 48,
        'daik::detail::skip_ws(char const*, unsigned int, unsigned int&)': 32,
        'std::basic_string_view<char, std::char_traits<char> >::substr(unsigned int, unsigned int) const': 48,
        'bool std::operator==<char, std::char_traits<char> >(std::basic_string_view<char, std::char_traits<char> >, std::basic_string_view<char, std::char_traits<char> >)': 48,
        'daik::capture_circulation_frame(esp_mqtt_event_t*)': 80,
        'daik::discovery_topic_is_current_input(std::basic_string_view<char, std::char_traits<char> >)': 64,
        'daik::discovery_topic_is_current_input(std::basic_string_view<char, std::char_traits<char> >)::{lambda(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&)\x231}::operator()(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&) const': 48,
        'daik::SemGuard::SemGuard(QueueDefinition*)': 32,
        'daik::SemGuard::~SemGuard()': 32,
        'daik::service_discovery_owner_guard()': 64,
        'daik::retract_stale_values(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&)': 144,
        'daik::retract_profile_cutover(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&)': 176,
        'daik::service_pending_retirement()': 64,
        'daik::request_periodic_discovery_retirement()': 32,
        'daik::retire_exact_topic(daik::MqttRetirementOwner, std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&)': 32,
        '_ZN4daikL15mqtt_enqueue_idERKNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEEPKciii$constprop$0$isra$0': 48,
        'daik::load_retirement_provenance()': 64,
        'daik::save_retirement_provenance(std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&)': 272,
        'daik::mqtt_retirement_store_load(daik::MqttRetirementRecord&)': 256,
        'daik::mqtt_retirement_store_save(daik::MqttRetirementRecord const&)': 240,
        'daik::mqtt_retirement_decode(unsigned char const*, unsigned int, daik::MqttRetirementRecord&)': 256,
        'daik::mqtt_retirement_encode(daik::MqttRetirementRecord const&, unsigned char*, unsigned int)': 64,
        'daik::mqtt_retirement_identity_make(daik::MqttRetirementIdentity&, daik::ValueDef const&, char const*)': 48,
        'daik::mqtt_retirement_identity_matches(daik::MqttRetirementIdentity const&, daik::ValueDef const&, char const*, bool*)': 64,
        'daik::mqtt_retirement_scan_step(daik::MqttRetirementIdentity const&, daik::logic::ProfileView const&, daik::MqttRetirementScan&, unsigned int&)': 64,
        'daik::retirement_store_note(unsigned long, char const*)': 32,
        '_ZN4daik26retirement_identity_detail7CapturepLEc$isra$0': 32,
        '_ZN4daik26retirement_identity_detail7ComparepLEc$isra$0': 32,
        'outbox_enqueue': 96,
        'nvs_open': 32,
        'nvs_open_from_partition': 48,
        'nvs::NVSPartitionManager::open_handle(char const*, char const*, nvs_open_mode_t, nvs::NVSHandleSimple**)': 64,
        'nvs::Storage::createOrOpenNamespace(char const*, bool, unsigned char&)': 64,
        'nvs_get_blob': 32,
        'nvs_get_str_or_blob(unsigned long, nvs::ItemType, char const*, void*, unsigned int*)': 48,
        'nvs_set_blob': 48,
        'nvs_commit': 48,
        'nvs_close': 48,
        'nvs::NVSHandleSimple::get_typed_item(nvs::ItemType, char const*, void*, unsigned int)': 32,
        'nvs::NVSHandleSimple::set_blob(char const*, void const*, unsigned int)': 48,
        'nvs::NVSHandleSimple::get_item_size(nvs::ItemType, char const*, unsigned int&)': 32,
        'nvs::NVSHandleSimple::commit()': 32,
        'nvs::Storage::readItem(unsigned char, nvs::ItemType, char const*, void*, unsigned int)': 112,
        'nvs::Storage::readMultiPageBlob(unsigned char, char const*, void*, unsigned int)': 112,
        'nvs::Storage::getItemDataSize(unsigned char, nvs::ItemType, char const*, unsigned int&)': 96,
        'nvs::Storage::writeItem(unsigned char, nvs::ItemType, char const*, void const*, unsigned int, bool)': 112,
        'nvs::Storage::writeMultiPageBlob(unsigned char, char const*, void const*, unsigned int, nvs::VerOffset, bool)': 144,
        'nvs::Storage::cmpMultiPageBlob(unsigned char, char const*, void const*, unsigned int)': 128,
        'nvs::Storage::eraseMultiPageBlob(unsigned char, char const*, bool, nvs::VerOffset)': 112,
        'nvs::Storage::findItem(unsigned char, nvs::ItemType, char const*, nvs::Page*&, nvs::Item&, unsigned char, nvs::VerOffset, unsigned int*)': 80,
        'nvs::PageManager::requestNewPage()': 32,
        'nvs::PageManager::activatePage()': 32,
        'nvs::Page::copyItems(nvs::Page&)': 80,
        'nvs::Page::initialize()': 64,
        'nvs::Page::findItem(unsigned char, nvs::ItemType, char const*, unsigned int&, nvs::Item&, unsigned char, nvs::VerOffset)': 96,
        'nvs::Page::readItem(unsigned char, nvs::ItemType, char const*, void*, unsigned int, unsigned char, nvs::VerOffset)': 112,
        'nvs::Page::readVariableLengthItemData(nvs::Item const&, unsigned int, void*)': 80,
        'nvs::Page::cmpItem(unsigned char, nvs::ItemType, char const*, void const*, unsigned int, unsigned char, nvs::VerOffset)': 144,
        'nvs::Page::writeItem(unsigned char, nvs::ItemType, char const*, void const*, unsigned int, unsigned char)': 112,
        'nvs::Page::writeEntry(nvs::Item const&)': 32,
        'nvs::Page::writeEntryData(unsigned char const*, unsigned int)': 32,
        'nvs::Page::readEntry(unsigned int, nvs::Item&) const': 32,
        'nvs::Page::eraseItem(unsigned char, nvs::ItemType, char const*, bool, unsigned char, nvs::VerOffset)': 112,
        'nvs::Page::eraseEntryAndSpan(unsigned int, bool)': 96,
        'nvs::Page::alterEntryRangeState(unsigned int, unsigned int, nvs::Page::EntryState)': 64,
        'nvs::Page::erase()': 32,
        'nvs::NVSPartition::read(unsigned int, void*, unsigned int)': 32,
        'nvs::NVSPartition::write(unsigned int, void const*, unsigned int)': 32,
        'nvs::NVSPartition::erase_range(unsigned int, unsigned int)': 32,
        'esp_partition_read': 48,
        'esp_partition_write': 32,
        'esp_partition_erase_range': 32,
        'esp_flash_read': 64,
        'esp_flash_write': 96,
        'esp_flash_erase_region': 80,
        'spi_flash_chip_generic_read': 128,
        'spi_flash_chip_generic_write': 128,
        'spi_flash_chip_generic_page_program': 64,
        'spi_flash_chip_generic_erase_block': 64,
        'spi_flash_chip_generic_wait_idle': 64,
        'spi_flash_chip_generic_read_reg': 32,
        'memspi_host_read_status_hs': 64,
        'memspi_host_program_page': 64,
        'memspi_host_erase_sector': 64,
        'spi_flash_hal_read': 64,
        'spi_flash_hal_program_page': 64,
        'spi_flash_hal_common_command': 64,
        'spi_flash_hal_poll_cmd_done': 32,
        'spi1_start': 32,
        'spi1_end': 32,
        'esp_mqtt_client_enqueue': 128,
        'daik::config_factory_seed_blob(std::vector<unsigned char, std::allocator<unsigned char> >&)': 80,
        'daik::seed_without_blob(daik::Config&, bool)': 64,
        '_ZZN4daikL17seed_without_blobERNS_6ConfigEbENKUlPKcS3_E_clES3_S3_$isra$0': 64,
        'daik::config_blob_serialize(daik::ConfigBlob const&)': 48,
        'daik::detail::blob_put_str(std::vector<unsigned char, std::allocator<unsigned char> >&, std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > const&)': 64,
        'std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >::basic_string<std::allocator<char> >(char const*, std::allocator<char> const&)': 48,
        'std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >::_M_create(unsigned int&, unsigned int)': 32,
        'std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >::_S_allocate(std::allocator<char>&, unsigned int)': 32,
        '_ZNSt6vectorIhSaIhEE12emplace_backIJhEEERhDpOT_$isra$0': 32,
        'operator new(unsigned int)': 32,
        '__cxa_throw': 32,
        '_Unwind_RaiseException': 176,
        '_Unwind_RaiseException_Phase2': 80,
        'uw_frame_state_for': 48,
        '_Unwind_Find_FDE': 48,
        'pthread_mutex_lock': 32,
        'pthread_mutex_init_if_static': 32,
        'pthread_mutex_init': 32,
        'daik::nvs_erase_all()': 48,
        'daik::nvs_set_blob_after_factory_reset(char const*, void const*, unsigned int)': 48,
        'daik::mqtt_retirement_forget()': 48,
        'nvs_erase_all': 48,
        'nvs::NVSHandleSimple::erase_all()': 32,
        'nvs::Storage::eraseNamespace(unsigned char, bool)': 64,
        'daik::history_flash_forget()': 48,
        'daik::dwell_forget()': 48,
        'daik::diag_crash_forget()': 32,
        'esp_core_dump_image_erase': 48,
        'daik::wifi_forget_persisted_config()': 192,
    })
    # Minimal positive ENTRY fixtures exercise the new exact inventory without combining the
    # old artificial maximum-size HTTP fixture with a different ELF's stop-body frames. Actual
    # stop frames and the complete caller sums are checked against the real ELF, not these bytes.
    for key, rule in stop_stack.SYMBOLS.items():
        name = exact_symbol_name(rule["pattern"])
        # The five index helpers and distinct DHW functions use their measured ENTRY fixtures.
        # In particular, the real pure evaluator stays48; the new traced frame is separately64.
        extra_frames[name] = (rule["max_bytes"] if key.startswith(("stop_index_", "dhw_trace_"))
                              or key == "dhw_loss_step" else 32)

    # Exact final-ELF anchors for the shared verifier and asynchronous HTTP upload.
    extra_frames.update({
        'daik::(anonymous namespace)::activate_update(daik::(anonymous namespace)::OtaUpdateResources&, esp_partition_t const*, char const*, daik::(anonymous namespace)::OtaUploadRequest*)': 80,
        'daik::(anonymous namespace)::OtaUploadRequest::finish(bool)': 32,
        'daik::upload_complete(void*, bool, unsigned long)': 96,
        'daik::upload_read(void*, char*, unsigned int)': 32,
        'daik::(anonymous namespace)::run_upload(daik::(anonymous namespace)::OtaTaskArgs const&, daik::(anonymous namespace)::OtaUploadRequest&)::{lambda(unsigned int, unsigned int)#1}::operator()(unsigned int, unsigned int) const': 32,  # audit-allow-issue-ref: literal ELF lambda ordinal
        'daik::ota_upload(httpd_req*)': 208,
        'daik::ota_upload_async(daik::OtaUploadSource const&, char const*)': 704,
        'daik::(anonymous namespace)::start_locked(daik::(anonymous namespace)::OtaTaskArgs const&, unsigned long)': 32,
        'daik::http_send_json(httpd_req*, char const*)': 32,
        'daik::http_begin_ota_upload(httpd_req*, httpd_req**)': 32,
        'daik::http_complete_ota_upload(httpd_req*)': 48,
        'daik::(anonymous namespace)::receive_with_budget(void*, int, char*, unsigned int, int)': 32,
        'esp_ota_end': 48,
        'esp_ota_set_boot_partition': 32,
        'ota_verify_partition': 320,
        'image_validate': 304,
        'esp_image_verify': 32,
        'image_load': 160,
        'esp_secure_boot_verify_sbv2_signature_block': 192,
        'verify_rsa_signature_block': 112,
        'mbedtls_psa_rsa_import_key': 48,
        'httpd_req_async_handler_begin': 48,
        'httpd_req_async_handler_complete': 48,
        'httpd_resp_send': 64,
        'httpd_req_recv': 48,
        'httpd_recv': 32,
        'httpd_recv_with_opt': 48,
        'lwip_shutdown': 32,
        'netconn_shutdown': 32,
        'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, bool)\x231}::operator()(char const*, bool) const': 32,
        'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, unsigned long long)\x231}::operator()(char const*, unsigned long long) const': 32,
        'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, long long)\x231}::operator()(char const*, long long) const': 32,
        'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, std::basic_string_view<char, std::char_traits<char> >)\x231}::operator()(char const*, std::basic_string_view<char, std::char_traits<char> >) const': 48,
        'void daik::json_append_quoted<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, std::basic_string_view<char, std::char_traits<char> >)': 48,
        'void daik::json_append_escaped<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, std::basic_string_view<char, std::char_traits<char> >)': 64,
        'daik::utf8_sequence_length(std::basic_string_view<char, std::char_traits<char> >)': 48,
    })
    for rule in heater_stack.rules.SYMBOLS.values():
        extra_frames.setdefault(exact_symbol_name(rule["pattern"]), 32)
    for key, rule in load_budgets(DEFAULT_BUDGETS)["symbols"].items():
        if key.startswith("limit_deficit_"):
            extra_frames.setdefault(exact_symbol_name(rule["pattern"]), rule["max_bytes"])
    for target, callers in heater_stack.rules.CALLBACK_REFERENCES.items():
        extra_frames.setdefault(target, 32)
        for caller in callers:
            extra_frames.setdefault(caller, 32)
    for index, (name, frame) in enumerate(extra_frames.items(), 0x1000):
        fixture += f"\n{index:08x} <{name}>:\n{index:x}: 004136 entry a1, {frame}\n"
        if name == 'daik::(anonymous namespace)::activate_update(daik::(anonymous namespace)::OtaUpdateResources&, esp_partition_t const*, char const*, daik::(anonymous namespace)::OtaUploadRequest*)':
            fixture += f"{index + 3:x}: fff7a5 call8 1000 <esp_restart>\n"
        if name == 'daik::(anonymous namespace)::button_task(void*)':
            fixture += f"{index + 3:x}: fff7a5 call8 1000 <esp_restart>\n"
        if name in INTEGER_BUILDERS:
            for offset in range(INTEGER_BUILDERS[name]):
                fixture += f"{index + 3 + offset:x}: fff7a5 call8 800 <{INTEGER_APPEND_SYMBOL}>\n"
        if name == INTEGER_APPEND_SYMBOL:
            string = "std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >"
            fixture += f"""
801: 000081 l32r a8, 1 <literal> (1 <{string}::append(char const*, unsigned int)>)
804: 0008e0 callx8 a8
807: fff7a5 call8 1 <_ZNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEpLEPKc$isra$0>
80a: 000081 l32r a8, 1 <literal> (1 <{string}::push_back(char)>)
80d: 0008e0 callx8 a8
810: 000081 l32r a8, 1 <literal> (1 <{string}::append(char const*, unsigned int)>)
813: 0008e0 callx8 a8
816: 00000c addi a11, a1, 20
819: 00000c or a10, a1, a1
81c: fff7a5 call8 b00 <{INTEGER_TO_CHARS_SYMBOL}>
"""
        if name == INTEGER_TO_CHARS_SYMBOL:
            fixture += (f"b01: 00000c movi.n a12, 10\nb04: 00000c mov.n a10, a3\n"
                        f"b07: fff7a5 call8 900 <{INTEGER_LENGTH_SYMBOL}>\n"
                        f"b0a: fff7a5 call8 a00 <{INTEGER_DIGITS_SYMBOL}>\n")
        if name == exact_symbol_name(stop_stack.SYMBOLS["stop_json_mqtt_number"]["pattern"]):
            fixture += f"{index + 3:x}: fff7a5 call8 b00 <{INTEGER_TO_CHARS_SYMBOL}>\n"
        if name == INTEGER_LENGTH_SYMBOL:
            fixture += "901: 000081 l32r a8, 1 <literal> (40002544 <__udivdi3>)\n904: 0008e0 callx8 a8\n"
        if name == INTEGER_DIGITS_SYMBOL:
            for offset, target in enumerate(("memcpy", "__umoddi3", "__udivdi3")):
                fixture += (f"{0xa01 + offset * 6:x}: 000081 l32r a8, 1 <literal> (1 <{target}>)\n"
                            f"{0xa04 + offset * 6:x}: 0008e0 callx8 a8\n")
    fixture += """
00000700 <s_i2c_start_end_command>:
700: 008136 entry a1, 64
703: 150c movi.n a5, 1
705: 050c movi.n a5, 0
707: a5fb addi.n a10, a5, 15
709: 41a4a0 srli a10, a10, 4
70c: 11aac0 slli a10, a10, 4
70f: c081a0 sub a8, a1, a10
712: 001810 movsp a1, a8
715: 1799 s32i.n a9, a7, 4
717: c081a0 sub a8, a1, a10
71a: 014d mov.n a4, a1
71c: 001810 movsp a1, a8
71f: 250c movi.n a5, 2
"""
    double_body = 'std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> > __gnu_cxx::__to_xstring<std::__cxx11::basic_string<char, std::char_traits<char>, std::allocator<char> >, char>(int (*)(char*, unsigned int, char const*, __va_list_tag), unsigned int, char const*, ...)'
    retired_double_fixture = f"""
00000200 <{double_body}>:
200: 00a136 entry a1, 80
203: 84fb addi.n a8, a4, 15
205: 418480 srli a8, a8, 4
208: 1188c0 slli a8, a8, 4
20b: c08180 sub a8, a1, a8
20e: 001810 movsp a1, a8
00000220 <std::__cxx11::to_string(double)>:
220: 004136 entry a1, 32
223: 48a1c2 movi a12, 0x148
226: 20a220 or a10, a2, a2
229: fff7a5 call8 200 <{double_body}>
"""
    number_calls = "".join(f"{0x3003 + offset:x}: fff7a5 call8 3000 <{STATUS_HEALTH_NUMBER_SYMBOL}>\n"
                           for offset in range(37))
    fixture = fixture.replace("   3: 004136          entry a1, 2976\n",
                              "   3: 004136          entry a1, 2976\n" + number_calls)
    fixture = heater_stack.fixture_dispatch(fixture)
    budgets = load_budgets(DEFAULT_BUDGETS)
    validate_packed_config_inventory(fixture)
    packed_inventory_controls = 0
    for name in CONFIG_PACKED_SYMBOLS:
        for replacement in ("unreviewed_config_body", name + " [clone .constprop.99]"):
            try:
                validate_packed_config_inventory(fixture.replace("<" + name + ">:",
                                                                 "<" + replacement + ">:"))
            except BudgetError:
                packed_inventory_controls += 1
            else:
                raise AssertionError("accepted missing/replaced exact packed body " + name)
        block = re.search(r"<" + re.escape(name) + r">:\n([^\n]+)", fixture)
        assert block is not None
        address = block.group(1).split(":", 1)[0]
        try:
            parse_frames(fixture.replace(block.group(1), f"{address}: 00006136 .word 0x00006136"), budgets)
        except BudgetError as exc:
            assert "complete ELF/body" in str(exc)
            packed_inventory_controls += 1
        else:
            raise AssertionError("accepted config packed word without complete ELF/body " + name)
    raw_detect_controls = raw_detect_self_test(fixture, budgets)
    packed_config_controls = packed_config_self_test(BudgetError, raw_detect_body)
    heater_packed_controls = heater_stack.packed_self_test(BudgetError, raw_detect_body)
    stop_sources = {str(path.relative_to(REPO)): path.read_text(encoding="utf-8")
                    for suffix in ("*.cpp", "*.hpp") for path in (REPO / "main").rglob(suffix)}
    stop_sources.update({path: (REPO / path).read_text(encoding="utf-8")
                         for path in (*stop_stack.EXTRA_SOURCES, *heater_stack.EXTRA_SOURCES)})
    stop_controls = stop_stack.self_test(budgets, stop_sources, BudgetError)
    stop_controls += stop_stack.packed_self_test(BudgetError, raw_detect_body)
    heater_controls = heater_stack.self_test(budgets, stop_sources, BudgetError)
    heater_mechanical_controls = heater_stack.mechanical_self_test(budgets, fixture, BudgetError)
    staged_stack_controls = staged_stack_self_test(budgets)
    validate_source_contract(budgets)
    schema_sources = {path: (REPO / path).read_text(encoding="utf-8")
                      for path in ("main/hp_poll.cpp", "main/http_config.cpp", "main/checkup.cpp")}
    for mutation in ("omit_member", "omit_heater_schema", "omit_continuation", "omit_task",
                     "move_caller", "reorder_layout", "new_caller", "new_layout_caller"):
        changed_budget = json.loads(json.dumps(budgets))
        changed_source = dict(schema_sources)
        if mutation == "omit_member":
            changed_budget["paths"]["poll_checkup_schema"]["symbols"].remove("checkup_schema")
        elif mutation == "omit_heater_schema":
            changed_budget["paths"]["poll_checkup_schema"]["symbols"].remove(
                heater_stack.rules.SCHEMA_CHAIN[0])
        elif mutation == "omit_continuation":
            changed_budget["paths"]["httpd_checkup_schema"]["base_bytes"] = 0
        elif mutation == "omit_task":
            changed_budget["tasks"]["poll"]["paths"].remove("poll_checkup_schema")
        elif mutation == "move_caller":
            changed_source["main/hp_poll.cpp"] = changed_source["main/hp_poll.cpp"].replace(
                "checkup_reset_on_detect(", "untracked_schema_reset(")
        elif mutation == "reorder_layout":
            changed_source["main/hp_poll.cpp"] = changed_source["main/hp_poll.cpp"].replace(
                "checkup_profile_layout(", "untracked_schema_layout(")
        elif mutation == "new_layout_caller":
            changed_source["main/new_task.cpp"] = "void run() { checkup_profile_layout(); }"
        else:
            changed_source["main/new_task.cpp"] = "void run() { checkup_reset_on_detect(); }"
        try:
            validate_checkup_schema_paths(changed_budget, changed_source)
        except BudgetError as exc:
            assert "checkup schema" in str(exc)
        else:
            raise AssertionError(f"self-test accepted changed schema stack path: {mutation}")
    frames = parse_frames(fixture)

    selected = evaluate(frames, budgets)
    validate_shutdown_inlining(fixture, budgets)
    validate_status_numeric_calls(fixture, budgets)
    assert selected["status_serializer"] == 2976
    assert selected["path:httpd_mcp_status"] == 6496
    assert selected["path:httpd_direct_status"] == 5264
    assert selected["path:httpd_mcp_checkup"] == 6080
    assert selected["path:httpd_direct_checkup"] == 4848
    assert selected["path:httpd_mcp_checkup_expire_fingerprint"] == 6112
    assert selected["path:httpd_direct_checkup_expire_fingerprint"] == 4880
    assert selected["path:mqtt_cycling_evidence"] == 2944
    assert selected["path:mqtt_cycling_expire"] == 2992
    assert selected["path:mqtt_cycling_expire_fingerprint"] == 3024
    assert selected["path:httpd_mcp_cycling_hours"] == 6240
    assert selected["path:httpd_direct_cycling_hours"] == 5008
    assert selected["path:httpd_mcp_checkup_aggregate"] == 6032
    assert selected["path:httpd_direct_checkup_aggregate"] == 4800
    assert selected["path:httpd_mcp_checkup_evaluate"] == 6080
    assert selected["path:httpd_direct_checkup_evaluate"] == 4848
    assert selected["path:httpd_mcp_checkup_dhw_progress"] == 6016
    assert selected["path:httpd_direct_checkup_dhw_progress"] == 4784
    assert selected["path:httpd_mcp_checkup_dhw_fold"] == 5968
    assert selected["path:httpd_direct_checkup_dhw_fold"] == 4736
    assert selected["path:httpd_mcp_checkup_freshness"] == 6000
    assert selected["path:httpd_direct_checkup_freshness"] == 4768
    assert selected["path:httpd_mcp_cycling_hours_builder"] == 6224
    assert selected["path:httpd_direct_cycling_hours_builder"] == 4992
    assert selected["path:httpd_mcp_health_number"] == 5968
    assert selected["path:httpd_direct_health_number"] == 4736
    assert selected["path:httpd_mcp_bool_field"] == 5904
    assert selected["path:httpd_direct_bool_field"] == 4672
    assert selected["path:httpd_mcp_uint_field"] == 5968
    assert selected["path:httpd_direct_uint_field"] == 4736
    assert selected["path:httpd_mcp_int_field"] == 5968
    assert selected["path:httpd_direct_int_field"] == 4736
    assert selected["path:httpd_mcp_quoted_field"] == 6080
    assert selected["path:httpd_direct_quoted_field"] == 4848
    assert selected["ota_task"] == 2608
    assert selected["path:httpd_ota_status"] == 6624
    assert selected["path:ota_task_manifest_fetch"] == 4672
    assert selected["path:httpd_ota_check"] == 3376
    assert selected["path:http_deadline_watchdog"] == 1536
    assert selected["ota_health_task"] == 80
    assert selected["path:ota_health_gate"] == 2128
    assert selected["path:httpd_config_hp"] == 6528
    assert selected["path:httpd_config_circulation"] == 5712
    assert selected["path:httpd_hp_query_probe"] == 4304
    assert selected["path:httpd_mcp_parse"] == 3536
    assert selected["path:httpd_config_save"] == 8048
    assert selected["path:httpd_config_save_link"] == 8048
    assert selected["path:httpd_config_board_save"] == 7024
    assert selected["path:httpd_wifi_scan"] == 5248
    assert selected["path:httpd_mqtt_tls"] == 8016

    discovery_sources = [(REPO / name).read_text(encoding="utf-8") for name in (
        "main/mqtt_ha.cpp", "main/logic/mqtt_discovery_owner.hpp", "main/logic/ota_manifest.hpp")]
    validate_mqtt_discovery_paths(budgets, *discovery_sources)
    validate_mqtt_discovery_paths(budgets, *(re.sub(r"\s+", " \n ", stack_source_code(text))
                                            for text in discovery_sources))
    assert selected["path:sdk_mqtt_discovery_device_json"] == 2672
    discovery_controls = 0
    for name, (owner, members, multipliers, _, _) in reviewed_mqtt_discovery_paths().items():
        for mutation in ("path", "owner", "member", "recursion"):
            if mutation == "recursion" and not multipliers:
                continue
            changed = json.loads(json.dumps(budgets))
            if mutation == "path":
                del changed["paths"][name]
            elif mutation == "owner":
                changed["tasks"][owner]["paths"].remove(name)
            elif mutation == "member":
                changed["paths"][name]["symbols"].remove(members[-1])
            else:
                changed["paths"][name]["multipliers"]["ota_manifest_skip_value"] -= 1
            try:
                validate_mqtt_discovery_paths(changed, *discovery_sources)
            except BudgetError as exc:
                assert "MQTT discovery path" in str(exc)
            else:
                raise AssertionError(f"discovery model accepted omitted {mutation} from {name}")
            discovery_controls += 1
    for index, original, replacement in (
        (0, "capture_discovery_owner_frame(e);", "other_capture(e);"),
        (0, "service_discovery_owner_guard();", "other_service();"),
        (0, "!discovery_topic_is_current_input(", "!other_input_filter("),
        (1, "skip_json_value(json, len, pos, 1)", "skip_json_value(json, len, pos, 0)"),
        (1, "skip_json_value(json, len, pos, 2)", "skip_json_value(json, len, pos, 0)"),
        (2, "MAX_JSON_DEPTH = 8", "MAX_JSON_DEPTH = 9"),
        (2, "depth > MAX_JSON_DEPTH", "depth >= MAX_JSON_DEPTH"),
        (2, "depth + 1", "depth"),
    ):
        changed_sources = list(discovery_sources)
        changed_sources[index] = changed_sources[index].replace(original, replacement)
        assert changed_sources[index] != discovery_sources[index]
        try:
            validate_mqtt_discovery_paths(budgets, *changed_sources)
        except BudgetError as exc:
            assert "MQTT discovery source" in str(exc)
        else:
            raise AssertionError(f"discovery model accepted changed caller/depth: {original}")
        discovery_controls += 1
    for helper in ("daik::mqtt_discovery_payload_owned()",
                   "daik::discovery_owner_detail::Parser::availability()",
                   "daik::discovery_owner_detail::topic_owned()"):
        try:
            parse_frames(fixture + f"\n00005000 <{helper}>:\n5000: 004136 entry a1, 32\n", budgets)
        except BudgetError as exc:
            assert "newly outlined discovery" in str(exc)
        else:
            raise AssertionError(f"discovery model accepted unbudgeted outlined helper {helper}")
        discovery_controls += 1

    retirement_controls = 0
    required_retirement = reviewed_mqtt_retirement_paths()
    validate_mqtt_retirement_paths(budgets)
    for name, members in required_retirement.items():
        for member in members:
            changed = json.loads(json.dumps(budgets))
            changed["paths"][name]["symbols"].remove(member)
            try:
                validate_mqtt_retirement_paths(changed)
            except BudgetError as exc:
                assert "MQTT retirement path" in str(exc)
            else:
                raise AssertionError(f"retirement model accepted omitted {member} from {name}")
            retirement_controls += 1
        for removal in ("rule", "ownership"):
            changed = json.loads(json.dumps(budgets))
            if removal == "rule":
                del changed["paths"][name]
            else:
                changed["tasks"]["mqtt"]["paths"].remove(name)
            try:
                validate_mqtt_retirement_paths(changed)
            except BudgetError as exc:
                assert "MQTT retirement path" in str(exc)
            else:
                raise AssertionError(f"retirement model accepted missing {name} {removal}")
            retirement_controls += 1
    retirement_symbols = set().union(*(set(members) for members in required_retirement.values()))
    for key in sorted(retirement_symbols):
        pattern = re.compile(budgets["symbols"][key]["pattern"])
        missing_frames = {name: frame for name, frame in frames.items() if not pattern.search(name)}
        try:
            evaluate(missing_frames, budgets)
        except BudgetError as exc:
            assert f"symbol {key}: required pattern" in str(exc)
        else:
            raise AssertionError(f"retirement model accepted missing anchor {key}")
        retirement_controls += 1
    for key in ("mqtt_retirement_store_load", "mqtt_retirement_store_save", "mqtt_retirement_decode",
                "mqtt_retirement_identity_make", "mqtt_retirement_scan",
                "sdk_mqtt_enqueue_api", "sdk_mqtt_outbox_enqueue",
                "sdk_nvs_write_multi", "sdk_nvs_page_copy", "sdk_flash_driver_write"):
        changed_frames = frames.copy()
        pattern = re.compile(budgets["symbols"][key]["pattern"])
        for name in changed_frames:
            if pattern.search(name):
                changed_frames[name] = budgets["symbols"][key]["max_bytes"] + 16
        try:
            evaluate(changed_frames, budgets)
        except BudgetError as exc:
            assert f"symbol {key}:" in str(exc) and "exceeds" in str(exc)
        else:
            raise AssertionError(f"retirement model accepted grown anchor {key}")
        retirement_controls += 1

    status_sources = {path: (REPO / path).read_text(encoding="utf-8")
                      for path in ("main/http_status.cpp", "main/mcp_server.cpp", "main/hp_poll.cpp",
                                   "main/checkup.cpp", "main/logic/checkup.hpp", "main/mqtt_ha.cpp",
                                   "main/logic/checkup_persist.hpp")}
    validate_status_diagnosis_paths(budgets, status_sources)
    diagnosis_controls = 0
    for name, member in (("httpd_direct_checkup", "checkup_report"),
                         ("httpd_mcp_checkup", "checkup_report"),
                         ("httpd_mcp_checkup", "cycling_expire"),
                         ("httpd_direct_checkup", "cycling_crc"),
                         ("httpd_direct_checkup_expire_fingerprint", "cycling_layout_fingerprint"),
                         ("httpd_mcp_checkup_expire_fingerprint", "checkup_schema_crc"),
                         ("mqtt_cycling_evidence", "mqtt_heartbeat"),
                         ("mqtt_cycling_expire", "mqtt_heartbeat"),
                         ("mqtt_cycling_expire_fingerprint", "history_config_crc"),
                         ("httpd_direct_cycling_hours", "checkup_report"),
                         ("httpd_mcp_cycling_hours", "checkup_report"),
                         ("httpd_direct_cycling_hours", "checkup_cycling_hours_locked"),
                         ("httpd_mcp_cycling_hours", "room_time_now"),
                         ("httpd_direct_checkup_aggregate", "cycling_aggregate"),
                         ("httpd_mcp_checkup_aggregate", "cycling_fold"),
                         ("httpd_direct_checkup_evaluate", "checkup_evaluate"),
                         ("httpd_mcp_checkup_evaluate", "checkup_summarize"),
                         ("httpd_mcp_checkup_evaluate", "checkup_evidence_name"),
                         ("httpd_mcp_checkup_dhw_progress", "checkup_dhw_progress"),
                         ("httpd_direct_checkup_dhw_progress", "checkup_dhw_age"),
                         ("httpd_mcp_checkup_dhw_fold", "checkup_dhw_fold"),
                         ("httpd_direct_checkup_freshness", "checkup_summarize"),
                         ("httpd_direct_cycling_hours_builder", "checkup_cycling_hours_build"),
                         ("httpd_mcp_cycling_hours_builder", "checkup_cycling_hours_locked"),
                         ("httpd_mcp_checkup", "http_send_status_json"),
                         ("httpd_mcp_status", "http_send_status_json"),
                         ("httpd_direct_status", "status_fixed_double"),
                         ("httpd_mcp_status", "sdk_snprintf"),
                         ("httpd_mcp_status", "sdk_vfprintf"),
                         ("httpd_mcp_status", "sdk_dtoa"),
                         ("httpd_mcp_status", "sdk_dtoa_mul_shift"),
                         ("httpd_mcp_status", "sdk_dtoa_mul"),
                         ("httpd_direct_status", "sdk_dtoa"),
                         ("httpd_direct_status", "sdk_dtoa_mul_shift"),
                         ("httpd_direct_status", "sdk_dtoa_mul"),
                         ("httpd_mcp_status_gas_comparison", "status_gas_comparison_json"),
                         ("httpd_direct_status_gas_comparison", "status_g6"),
                         ("httpd_mcp_status_working_figure", "status_working_figure_json"),
                         ("httpd_direct_status_working_figure", "wf_emit_g6"),
                         ("httpd_mcp_status_working_figure_eval", "checkup_working_figure_status"),
                         ("httpd_direct_status_working_figure_eval", "working_figure_evaluate"),
                         ("httpd_mcp_status_working_figure_eval", "working_figure_evaluate_fold"),
                         ("httpd_direct_status_working_figure_lock", "mqtt_input_lock"),
                         ("httpd_mcp_status_working_figure_expire", "cycling_expire"),
                         ("httpd_direct_status_working_figure_expire_fingerprint", "cycling_layout_fingerprint"),
                         ("httpd_mcp_health_number", "status_health_number"),
                         ("httpd_mcp_health_number", "status_unsigned_number"),
                         ("httpd_direct_health_number", "status_health_number"),
                         ("httpd_direct_health_number", "status_unsigned_number"),
                         ("httpd_mcp_bool_field", "status_bool_field"),
                         ("httpd_direct_bool_field", "status_bool_field"),
                         ("httpd_mcp_uint_field", "status_uint_field"),
                         ("httpd_direct_uint_field", "status_uint_field"),
                         ("httpd_mcp_int_field", "status_int_field"),
                         ("httpd_direct_int_field", "status_int_field"),
                         ("httpd_mcp_quoted_field", "status_quoted_field"),
                         ("httpd_mcp_quoted_field", "status_quoted_string"),
                         ("httpd_mcp_quoted_field", "status_escaped_string"),
                         ("httpd_mcp_quoted_field", "status_utf8_sequence_length"),
                         ("httpd_direct_quoted_field", "status_quoted_field"),
                         ("httpd_direct_quoted_field", "status_quoted_string"),
                         ("httpd_direct_quoted_field", "status_escaped_string"),
                         ("httpd_direct_quoted_field", "status_utf8_sequence_length"),
                         ("httpd_direct_status_refrigerant_service", "status_refrigerant_service"),
                         ("httpd_mcp_status_refrigerant_service", "status_refrigerant_service"),
                         ("httpd_direct_status_refrigerant_service", "status_opt_quoted"),
                         ("httpd_mcp_status_refrigerant_service", "status_opt_quoted"),
                         ("httpd_direct_status_refrigerant_service_sources", "refrigerant_service_status"),
                         ("httpd_mcp_status_refrigerant_service_sources", "refrigerant_service_status"),
                         ("httpd_direct_status_refrigerant_service_sources", "refrigerant_service_sources"),
                         ("httpd_mcp_status_refrigerant_service_sources", "refrigerant_service_sources"),
                         ("httpd_direct_status_refrigerant_service_sources", "refrigerant_service_make_pair"),
                         ("httpd_mcp_status_refrigerant_service_sources", "refrigerant_service_make_pair"),
                         ("httpd_direct_status_service_metric", "status_refrigerant_service"),
                         ("httpd_mcp_status_service_metric", "status_refrigerant_service"),
                         ("httpd_direct_status_service_meta", "status_refrigerant_service"),
                         ("httpd_mcp_status_service_meta", "status_refrigerant_service"),
                         ("httpd_direct_status_service_meta", "status_service_meta"),
                         ("httpd_mcp_status_service_meta", "status_service_meta"),
                         ("httpd_direct_status_service_pair_meta", "status_refrigerant_service"),
                         ("httpd_mcp_status_service_pair_meta", "status_refrigerant_service"),
                         ("httpd_direct_status_service_pair_meta", "status_service_pair_meta"),
                         ("httpd_mcp_status_service_pair_meta", "status_service_pair_meta")):
        changed = json.loads(json.dumps(budgets))
        changed["paths"][name]["symbols"].remove(member)
        try:
            validate_status_diagnosis_paths(changed, status_sources)
        except BudgetError as exc:
            assert "diagnosis status path" in str(exc)
        else:
            raise AssertionError(f"self-test accepted omitted {member} from {name}")
        diagnosis_controls += 1
    changed = json.loads(json.dumps(budgets))
    changed["tasks"]["httpd"]["paths"].remove("httpd_mcp_checkup_evaluate")
    try:
        validate_status_diagnosis_paths(changed, status_sources)
    except BudgetError as exc:
        assert "diagnosis status path" in str(exc)
    else:
        raise AssertionError("self-test accepted an evaluator path detached from the HTTP task")
    diagnosis_controls += 1
    for member in ("cycling_aggregate", "cycling_fold", "checkup_evaluate", "checkup_summarize",
                   "checkup_evidence_name", "checkup_dhw_progress", "checkup_dhw_age",
                   "checkup_dhw_fold", "checkup_cycling_hours_build", "cycling_layout_fingerprint",
                   "status_bool_field", "status_uint_field", "status_int_field",
                   "status_quoted_field", "status_quoted_string", "status_escaped_string",
                   "status_utf8_sequence_length", "status_refrigerant_service",
                   "status_service_meta", "status_service_pair_meta",
                   "refrigerant_service_status", "refrigerant_service_sources",
                   "refrigerant_service_make_pair", "refrigerant_service_metric_snapshot",
                   "refrigerant_service_high_pressure_row", "refrigerant_service_high_sat_row",
                   "refrigerant_service_low_sat_row", "refrigerant_service_unique_reading",
                   "mqtt_working_figure", "checkup_working_figure_status",
                   "working_figure_evaluate", "working_figure_evaluate_fold",
                   "working_figure_mqtt_json", "working_figure_object_fields", "wf_emit_route",
                   "wf_emit_g6", "wf_emit_u64", "wf_emit_quoted", "wf_emit_bool",
                   "working_figure_step", "working_figure_step_fold"):
        rule = budgets["symbols"][member]
        pattern = re.compile(rule["pattern"])
        for grown in (False, True):
            changed_frames = {name: (rule["max_bytes"] + 16 if pattern.search(name) else value)
                              for name, value in frames.items() if grown or not pattern.search(name)}
            assert changed_frames != frames
            try:
                evaluate(changed_frames, budgets)
            except BudgetError as exc:
                assert f"symbol {member}:" in str(exc)
            else:
                raise AssertionError(f"self-test accepted a missing or grown diagnosis frame {member}")
            diagnosis_controls += 1
    changed = json.loads(json.dumps(budgets))
    changed["paths"]["poll_history"]["symbols"].append("checkup_report")
    try:
        validate_status_diagnosis_paths(changed, status_sources)
    except BudgetError as exc:
        assert "belongs to HTTP, not polling" in str(exc)
    else:
        raise AssertionError("self-test accepted charging the report frame to polling")
    diagnosis_controls += 1
    for name, before, after in (
        ("main/http_status.cpp", "return http_send_status_json(req, {}, {}, redact);", "return ESP_FAIL;"),
        ("main/http_status.cpp", '"%.2f", env_fresh, env.temperature_c', '"%a", env_fresh, env.temperature_c'),
        ("main/http_status.cpp", 'append_status_fmt_double(j, prefix, "%.6g", valid, v);',
         'append_status_fmt_double(j, prefix, "%a", valid, v);'),
        ("main/http_status.cpp", "checkup_report(&hrs, trace.get(), &persist, diag_effective,",
         "other_report(&hrs, trace.get(), &persist, diag_effective,"),
        ("main/http_status.cpp", "&defrost_start, dhw_trace.get())", "&defrost_start, nullptr)"),
        ("main/http_status.cpp", "trace_admitted ? heap_caps_malloc(sizeof(DhwTrace), MALLOC_CAP_8BIT) : nullptr",
         "heap_caps_malloc(sizeof(DhwTrace), MALLOC_CAP_8BIT)"),
        ("main/http_status.cpp", "using DhwTrace = logic::DhwLossTimeline;",
         "logic::DhwLossTimeline dhw_stack{}; using DhwTrace = logic::DhwLossTimeline;"),
        ("main/mcp_server.cpp", "return http_send_status_json(req, response, suffix, false);", "return ESP_FAIL;"),
        ("main/mqtt_ha.cpp", "publish_heartbeat();", "other_heartbeat();"),
        ("main/checkup.cpp", "p.layout_fp              = logic::checkup_layout_fingerprint();",
         "p.layout_fp              = 0;"),
        ("main/checkup.cpp", "p.crc                    = checkup_persist_crc(slot);",
         "p.crc                    = 0;"),
        ("main/logic/checkup_persist.hpp", "return config_crc32_update(crc, b, sizeof(b));",
         "return crc;"),
        ("main/hp_poll.cpp", "static void poll_task(void*) {",
         "static void poll_task(void*) { checkup_report();"),
        ("main/checkup.cpp", "[[gnu::noinline]] static logic::CheckupCyclingHours",
         "static logic::CheckupCyclingHours"),
        ("main/checkup.cpp", "if (hours) *hours = checkup_cycling_hours_locked(slot, now_us);",
         "if (hours) *hours = {};"),
        ("main/checkup.cpp", "logic::checkup_aggregate(slot.P().ring)", "other_aggregate(slot.P().ring)"),
        ("main/checkup.cpp", "logic::dhw_loss_aggregate(slot.P().dhw)", "other_aggregate(slot.P().dhw)"),
        ("main/checkup.cpp", "logic::checkup_evaluate(", "other_evaluate("),
        ("main/checkup.cpp", "logic::dhw_loss_progress(", "other_progress("),
        ("main/checkup.cpp", "logic::checkup_apply_freshness(", "other_freshness("),
        ("main/checkup.cpp", "logic::checkup_cycling_hours(slot.P().ring, slot.cov.rps)", "other_hours()"),
        ("main/logic/checkup.hpp", "fold(r.pending);", "other_fold(r.pending);"),
        ("main/logic/checkup.hpp", "checkup_summarize(r);", "other_summarize(r);"),
        ("main/logic/checkup.hpp", "checkup_result_evidence_name(id, c)", "other_evidence_name(id, c)"),
        ("main/logic/checkup.hpp", "dhw_loss_age_s(now_us, st.segment_start_us,",
         "other_age(now_us, st.segment_start_us,"),
    ):
        changed = dict(status_sources)
        changed[name] = changed[name].replace(before, after)
        assert changed[name] != status_sources[name]
        try:
            validate_status_diagnosis_paths(budgets, changed)
        except BudgetError as exc:
            assert "diagnosis status source" in str(exc)
        else:
            raise AssertionError(f"self-test accepted a changed report caller in {name}")
        diagnosis_controls += 1

    for before, after in (
        ('__attribute__((noinline))', '__attribute__((always_inline))'),
        ('num("windows", ck.b);', 'other_number("windows", ck.b);'),
        ('digits[20];', 'digits[19];'),
        ('JsonOut& out, uint64_t value', 'JsonOut& out, uint32_t value'),
        ('value /= 10;', 'value /= 16;'),
    ):
        changed = dict(status_sources)
        changed["main/http_status.cpp"] = changed["main/http_status.cpp"].replace(before, after)
        assert changed["main/http_status.cpp"] != status_sources["main/http_status.cpp"]
        try:
            validate_status_diagnosis_paths(budgets, changed)
        except BudgetError as exc:
            assert "diagnosis numeric source" in str(exc)
        else:
            raise AssertionError(f"self-test accepted changed numeric serializer source: {before}")
        diagnosis_controls += 1

    validate_working_figure_and_service_paths(budgets, status_sources)
    for owner, name, member in (
        ("mqtt", "mqtt_working_figure_tls", "mqtt_emit"),
        ("mqtt", "mqtt_working_figure_eval", "working_figure_evaluate_fold"),
        ("mqtt", "mqtt_working_figure_json_g6", "wf_emit_g6"),
        ("mqtt", "mqtt_working_figure_json_g6", "wf_emit_route"),
        ("mqtt", "mqtt_working_figure_json_u64", "wf_emit_u64"),
        ("mqtt", "mqtt_working_figure_json_quoted", "wf_emit_quoted"),
        ("mqtt", "mqtt_working_figure_json_bool", "wf_emit_bool"),
        ("poll", "poll_working_figure_step", "working_figure_step_fold"),
        ("poll", "poll_refrigerant_service_sample", "refrigerant_service_high_sat_row"),
        ("poll", "poll_refrigerant_service_sample", "refrigerant_service_low_sat_row"),
        ("poll", "poll_refrigerant_service_sample", "refrigerant_service_unique_reading"),
        ("modbus", "modbus_working_figure_step", "modbus_fold_energy_locked"),
    ):
        for remove_owner in (False, True):
            changed = json.loads(json.dumps(budgets))
            if remove_owner:
                changed["tasks"][owner]["paths"].remove(name)
            else:
                changed["paths"][name]["symbols"].remove(member)
            try:
                validate_working_figure_and_service_paths(changed, status_sources)
            except BudgetError as exc:
                assert "working-figure/service path" in str(exc)
            else:
                raise AssertionError(f"self-test accepted omitted {name}/{member}")
            diagnosis_controls += 1
    for path, before, after in (
        ("main/mqtt_ha.cpp", "publish_working_figure(cycle_config);", ""),
        ("main/http_status.cpp", "checkup_working_figure_status(c, diag_effective);", ""),
        ("main/checkup.cpp", "logic::working_figure_step(", "other_step("),
        ("main/hp_poll.cpp", "logic::refrigerant_service_high_sat_row(coverage)", "other_sat(coverage)"),
        ("main/hp_poll.cpp", "logic::refrigerant_service_low_sat_row(coverage)", "other_sat(coverage)"),
    ):
        changed = dict(status_sources)
        assert before in changed[path]
        changed[path] = changed[path].replace(before, after, 1)
        try:
            validate_working_figure_and_service_paths(budgets, changed)
        except BudgetError as exc:
            assert "working-figure/service source" in str(exc)
        else:
            raise AssertionError(f"self-test accepted changed working-figure/service source {path}: {before}")
        diagnosis_controls += 1

    upload_sources = {name: (REPO / name).read_text(encoding="utf-8")
                      for name in ("main/ota_update.cpp", "main/http_ota.cpp", "main/http_common.cpp")}
    validate_ota_upload_paths(budgets, upload_sources)
    upload_stack_controls = 0
    for name, (owner, members, _, _, _) in reviewed_ota_upload_paths().items():
        for mutation in ("owner", "path", "member", "base", "ceiling", "recursion"):
            changed = json.loads(json.dumps(budgets))
            if mutation == "owner":
                changed["tasks"][owner]["paths"].remove(name)
            elif mutation == "path":
                del changed["paths"][name]
            elif mutation == "member":
                changed["paths"][name]["symbols"].remove(members[-1])
            elif mutation == "base":
                changed["paths"][name]["base_bytes"] -= 16
            elif mutation == "ceiling":
                changed["paths"][name]["max_bytes"] += 16
            else:
                changed["paths"][name]["multipliers"] = {members[0]: 2}
            try:
                validate_ota_upload_paths(changed, upload_sources)
            except BudgetError as exc:
                assert "OTA upload path" in str(exc)
            else:
                raise AssertionError(f"self-test accepted upload {mutation}: {name}")
            upload_stack_controls += 1
    for path, members in (
        ("ota_lwip_boot_allocate", ("tls_sys_thread_sem_get", "tls_sys_thread_sem_init",
                                    "tls_pthread_setspecific", "tls_calloc", "sdk_malloc_caps")),
        ("ota_lwip_boot_specific", ("tls_sys_thread_sem_get", "tls_sys_thread_sem_init",
                                    "tls_pthread_setspecific", "sdk_queue_critical")),
    ):
        for member in members:
            changed = json.loads(json.dumps(budgets))
            changed["paths"][path]["symbols"].remove(member)
            try:
                validate_ota_upload_paths(changed, upload_sources)
            except BudgetError as exc:
                assert "OTA upload path" in str(exc)
            else:
                raise AssertionError(f"self-test accepted missing boot-primer member {path}/{member}")
            upload_stack_controls += 1
    for name, before, after in (
        ("main/ota_update.cpp", "sys_sem_t* const thread_sem = sys_thread_sem_get();", "sys_sem_t* const thread_sem = nullptr;"),
        ("main/ota_update.cpp", "sys_thread_sem_get() != thread_sem", "false"),
        ("main/ota_update.cpp", "thread_sem == nullptr || ", ""),
        ("main/ota_update.cpp", "s_ota_lwip_ready.store(true, std::memory_order_release);", ""),
        ("main/ota_update.cpp", "s_ota_lwip_ready.store(true, std::memory_order_release);\n\n    for (;;) {",
         "s_ota_lwip_ready.store(true, std::memory_order_release);\n\n    for (;;) { sys_thread_sem_get();"),
        ("main/ota_update.cpp", "activate_update(resources, update_partition, avail)", "other_activation(resources, update_partition, avail)"),
        ("main/ota_update.cpp", "activate_update(resources, partition, image.version, &upload)", "other_activation(resources, partition, image.version, &upload)"),
        ("main/http_ota.cpp", "upload_read, upload_complete", "other_read, upload_complete"),
        ("main/http_ota.cpp", "http_complete_ota_upload(req)", "other_complete(req)"),
        ("main/http_common.cpp", "shutdown(httpd_req_to_sockfd(req), SHUT_RDWR)", "other_shutdown(httpd_req_to_sockfd(req), SHUT_RDWR)"),
        ("main/http_common.cpp", "httpd_req_async_handler_complete(req)", "other_async_complete(req)"),
    ):
        changed = dict(upload_sources)
        assert before in changed[name], before
        changed[name] = changed[name].replace(before, after, 1)
        try:
            validate_ota_upload_paths(budgets, changed)
        except BudgetError as exc:
            assert "OTA upload source" in str(exc)
        else:
            raise AssertionError(f"self-test accepted changed upload source {before}")
        upload_stack_controls += 1

    shutdown_sources = {str(path.relative_to(REPO)): path.read_text(encoding="utf-8")
                        for path in (REPO / "main").glob("*.cpp")}
    validate_shutdown_paths(budgets, shutdown_sources)
    shutdown_controls = 0
    for name, members in shutdown_path_members().items():
        base_rule = budgets["paths"][name]
        for member in members:
            changed = {**budgets, "paths": {**budgets["paths"], name: {
                **base_rule, "symbols": [s for s in base_rule["symbols"] if s != member]}}}
            try:
                validate_shutdown_paths(changed, shutdown_sources)
            except BudgetError as exc:
                assert "shutdown path" in str(exc)
            else:
                raise AssertionError(f"self-test accepted omitted {member} from {name}")
            shutdown_controls += 1
        changed = {**budgets, "paths": {**budgets["paths"], name: {**base_rule, "base_bytes": 0}}}
        try:
            validate_shutdown_paths(changed, shutdown_sources)
        except BudgetError as exc:
            assert "shutdown path" in str(exc)
        else:
            raise AssertionError(f"self-test accepted omitted SDK continuation from {name}")
        shutdown_controls += 1
    for path, before, after in (
        ("main/history.cpp", "esp_register_shutdown_handler(history_flash_save)",
         "esp_register_shutdown_handler(other_handler)"),
        ("main/checkup.cpp", "esp_register_shutdown_handler(checkup_reboot_save)",
         "esp_register_shutdown_handler(other_handler)"),
        ("main/history.cpp", "history_flash_service_journal(/*max_records=*/12, pdMS_TO_TICKS(200),",
         "history_flash_service_journal(/*max_records=*/13, pdMS_TO_TICKS(200),"),
        ("main/history.cpp", "history_flash_service_journal(/*max_records=*/3, /*wait_ticks=*/0)",
         "history_flash_service_journal(/*max_records=*/4, /*wait_ticks=*/0)"),
        ("main/history.cpp", "s_flash_forgotten.store(true);", "s_flash_forgotten.store(false);"),
        ("main/history.cpp", "s_flash_forgotten.load() || s_flash_shutdown_started.exchange(true)",
         "s_flash_shutdown_started.exchange(true)"),
        ("main/recovery_button.cpp", "wifi_e != ESP_OK || !history_erased || !crash_erased",
         "wifi_e != ESP_OK || !crash_erased"),
        ("main/recovery_button.cpp", "? history_flash_forget() : false", "? true : false"),
        ("main/recovery_button.cpp", "factory_reset();", "other_reset();"),
        ("main/hp_poll.cpp", "heap_guard_sample();", "other_heap_guard();"),
        ("main/hp_poll.cpp", "history_record_board();", "other_history();"),
        ("main/http_config.cpp", "reboot_soon();", "other_reboot();"),
        ("main/net.cpp", "esp_restart();", "other_restart();"),
        ("main/wifi.cpp", "wifi_finish_sta_rollback();", "other_rollback();"),
        ("main/main.cpp", "wifi_up = daik::wifi_start_sta();",
         "wifi_up = (daik::history_start(), daik::wifi_start_sta());"),
        ("main/net.cpp", "void net_eth_fallback_start() {",
         "void net_eth_fallback_start() { esp_restart();"),
        ("main/net.cpp", "void net_eth_fallback_start() {",
         "void net_eth_fallback_start() { wifi_start_sta();"),
        ("main/checkup.cpp", "void checkup_reboot_save() {",
         "void checkup_reboot_save() { history_flash_save();"),
    ):
        changed = dict(shutdown_sources)
        changed[path] = changed[path].replace(before, after, 1)
        assert changed[path] != shutdown_sources[path], f"missing shutdown control {path}: {before}"
        try:
            validate_shutdown_paths(budgets, changed)
        except BudgetError as exc:
            assert "shutdown source" in str(exc)
        else:
            raise AssertionError(f"self-test accepted a changed shutdown caller in {path}: {before}")
        shutdown_controls += 1

    for symbol, address, word, frame in (
        ("parse_value", "1f", "16008136", 64),
        ("parse_string", "20", "d8006136", 48),
        ("cJSON_Delete", "21", "61004136", 32),
        ("cJSON_ParseWithLengthOpts", "22", "c2008136", 64),
    ):
        first = f"{address}: {word} \t"
        for rendered in (f"{address}: {word}        .word 0x{word}",
                         f"{address}: {word}        entry a1, {frame}"):
            decoded = fixture.replace(first, rendered)
            assert parse_frames(decoded)[symbol] == frame
            evaluate(parse_frames(decoded), budgets)

    def reject_disassembly(name: str, text: str, expected: str) -> None:
        try:
            evaluate(parse_frames(text), budgets)
            validate_shutdown_inlining(text, budgets)
            validate_status_numeric_calls(text, budgets)
        except BudgetError as exc:
            assert expected in str(exc), f"{name}: unexpected failure {exc}"
        else:
            raise AssertionError(f"self-test accepted {name}")

    for helper, expected in (
        ("daik::(anonymous namespace)::flash_decode_cycling_group()", "unmodeled outlined helper"),
        ("daik::(anonymous namespace)::flash_build_for_service()", "unmodeled outlined helper"),
        ("daik::(anonymous namespace)::flash_index_cycling_page()", "unmodeled outlined helper"),
        ("daik::(anonymous namespace)::flash_cycling_appended()", "unmodeled outlined helper"),
        ("daik::logic::cycling_trace_decode_part()", "unmodeled outlined helper"),
        ("daik::(anonymous namespace)::flash_build_next_cycling() [clone .isra.1]",
         "unmodeled helper clone"),
        ("daik::(anonymous namespace)::flash_insert_ranked_slot(daik::(anonymous namespace)::CyclingFinalPage*, "
         "unsigned int, unsigned long long, unsigned short) [clone .isra.1]",
         "unmodeled helper clone"),
        ("daik::logic::cycling_trace_page_valid_schema(daik::logic::HistoryJournalHeader const&, "
         "daik::logic::CyclingTracePageInfo const&, unsigned long) [clone .isra.1]",
         "unmodeled helper clone"),
    ):
        for first in ("004136 entry a1, 32", "000000 .word 0x000000"):
            reject_disassembly(helper, fixture + f"\n00004000 <{helper}>:\n"
                               f" 4000: {first}\n", expected)

    numeric_call = f"3003: fff7a5 call8 3000 <{STATUS_HEALTH_NUMBER_SYMBOL}>\n"
    numeric_disassembly_controls = 0
    for altered in (
        fixture.replace(numeric_call, ""),
        fixture.replace(numeric_call, numeric_call.replace("call8", "l32r a8,")),
        fixture.replace(numeric_call, "") + "\n00004000 <unreviewed_number_caller()>:\n"
        "4000: 004136 entry a1, 32\n" + numeric_call,
    ):
        assert altered != fixture
        reject_disassembly("changed nullable-number caller", altered, "diagnosis numeric calls")
        numeric_disassembly_controls += 1

    for name in (
        'daik::logic::dhw_loss_aggregate(daik::logic::DhwLossRing const&)',
        '_ZN4daik5logic18dhw_loss_aggregateERKNS0_11DhwLossRingE$isra$0',
        'daik::logic::checkup_apply_freshness(daik::logic::CheckupReport&, bool, unsigned long, unsigned long)',
        '_ZN4daik5logic23checkup_apply_freshnessERNS0_13CheckupReportEbmm$constprop$0',
    ):
        reject_disassembly("outlined diagnosis continuation " + name, fixture +
                           f"\n00003000 <{name}>:\n3000: 004136 entry a1, 32\n",
                           "newly outlined diagnosis continuation")
        diagnosis_controls += 1

    poll_inlining_controls = 0
    for name in (
        'daik::poll_once()',
        'daik::(anonymous namespace)::poll_once()',
        'daik::poll_once() [clone .constprop.0]',
        '_ZN4daikL9poll_onceEv$constprop$0',
        '_ZN4daikL9poll_onceEv$isra$0',
        'daik::poll_detect()',
        'daik::(anonymous namespace)::poll_detect() [clone .constprop.0]',
        '_ZN4daikL11poll_detectEv$isra$0',
    ):
        reject_disassembly("outlined poll sweep " + name, fixture +
                           f"\n00003000 <{name}>:\n3000: 004136 entry a1, 1568\n",
                           "poll inlining")
        poll_inlining_controls += 1

    for name in (
        'daik::logic::DefrostStartTracker::observe(daik::logic::StopContextSample const&, int, long long, unsigned long, unsigned long)',
        'daik::logic::DefrostStartTracker::snapshot(long long, unsigned long) const [clone .isra.0]',
        '_ZNK4daik5logic19DefrostStartTracker8snapshotExm$isra$0',
        'daik::logic::defrost_start_route(daik::logic::StopContextSample const&)',
        '_ZN4daik5logic19defrost_start_routeERKNS0_17StopContextSampleE$constprop$0',
    ):
        reject_disassembly("outlined defrost helper " + name, fixture +
                           f"\n00003000 <{name}>:\n3000: 004136 entry a1, 32\n",
                           "defrost inlining")
        diagnosis_controls += 1

    shutdown_optimizer_controls = 0
    for name in (
        'daik::(anonymous namespace)::factory_reset()',
        'daik::(anonymous namespace)::run_update(daik::(anonymous namespace)::OtaTaskArgs const&)',
        'daik::(anonymous namespace)::run_upload(daik::(anonymous namespace)::OtaTaskArgs const&, daik::(anonymous namespace)::OtaUploadRequest&)',
        '_ZN4daik12_GLOBAL__N_1L13factory_resetEv$constprop$0',
        '_ZN4daik12_GLOBAL__N_1L10run_updateERKNS0_11OtaTaskArgsE$isra$0',
        '_ZN4daik12_GLOBAL__N_1L10run_uploadERKNS0_11OtaTaskArgsERNS0_16OtaUploadRequestE$isra$0',
    ):
        reject_disassembly("outlined shutdown helper " + name, fixture +
                           f"\n00003000 <{name}>:\n3000: 004136 entry a1, 32\n",
                           "shutdown inlining")
        shutdown_optimizer_controls += 1
    button_match = re.search(r"<daik::\(anonymous namespace\)::button_task\(void\*\)>:\n"
                             r"[^\n]+\n([^\n]*call8[^\n]*<esp_restart>)", fixture)
    assert button_match is not None
    activation_match = re.search(r"<" + re.escape('daik::(anonymous namespace)::activate_update(daik::(anonymous namespace)::OtaUpdateResources&, esp_partition_t const*, char const*, daik::(anonymous namespace)::OtaUploadRequest*)') + r">:\n"
                                 r"[^\n]+\n([^\n]*call8[^\n]*<esp_restart>)", fixture)
    assert activation_match is not None
    for call in (button_match.group(1), activation_match.group(1)):
        for replacement in ("", call.replace("call8", "l32r a8,"), call + "\n" + call):
            reject_disassembly("changed task-level shutdown call", fixture.replace(call, replacement),
                               "shutdown inlining")
            shutdown_optimizer_controls += 1
    update_lambda = ('daik::(anonymous namespace)::run_update(daik::(anonymous namespace)::'
                     'OtaTaskArgs const&)::{lambda(unsigned char const*, unsigned int)\x231}::'
                     'operator()(unsigned char const*, unsigned int) const')
    lambda_fixture = fixture + f"\n00003000 <{update_lambda}>:\n3000: 004136 entry a1, 32\n"
    evaluate(parse_frames(lambda_fixture), budgets)
    validate_shutdown_inlining(lambda_fixture, budgets)
    reject_disassembly("restart moved into update lambda", lambda_fixture +
                       "3003: fff7a5 call8 1000 <esp_restart>\n", "shutdown inlining")
    shutdown_optimizer_controls += 1

    # Exercise every required anchor, not only the original HTTP examples. Small fixture frames
    # establish acceptance/control behavior; the real ELF supplies the production measurements.
    # These mutants only remove known names or change their sizes. Reuse the name matches while
    # evaluating each mutant's full set of symbol sizes and path budgets.
    matching = _matching_frame_names(frames, budgets)
    inventory_controls = 0
    for key, rule in budgets["symbols"].items():
        names = matching[key]
        removed = dict(frames)
        for name in names:
            removed.pop(name)
        try:
            _evaluate_matched(removed, budgets, matching)
        except BudgetError as exc:
            assert f"symbol {key}: required pattern" in str(exc)
        else:
            raise AssertionError(f"self-test accepted removed required symbol {key}")
        grown = dict(frames)
        grown[names[0]] = rule["max_bytes"] + 16
        try:
            _evaluate_matched(grown, budgets, matching)
        except BudgetError as exc:
            assert f"symbol {key}:" in str(exc)
        else:
            raise AssertionError(f"self-test accepted frame growth for {key}")
        inventory_controls += 2
    validate_discovery_builder_paths(budgets)
    for path, symbol in (
        ("mqtt_discovery", "json_literal_member"),
        ("mqtt_crash", "json_literal_member"),
        ("mqtt_crash", "ha_discovery_identity"),
        ("mqtt_heartbeat_discovery_build", "mqtt_board_discovery"),
        ("mqtt_heartbeat_discovery_build", "json_literal_member"),
        ("mqtt_heartbeat_discovery_build", "ha_discovery_identity"),
        ("mqtt_env3_discovery_build", "json_literal_member"),
        ("mqtt_env3_discovery_build", "ha_discovery_identity"),
    ):
        missing = json.loads(json.dumps(budgets))
        missing["paths"][path]["symbols"].remove(symbol)
        try:
            validate_discovery_builder_paths(missing)
        except BudgetError as exc:
            assert f"discovery builder path {path}:" in str(exc)
        else:
            raise AssertionError(f"self-test accepted missing {symbol} from {path}")
        inventory_controls += 1
    for path in ("mqtt_heartbeat_discovery_build", "mqtt_env3_discovery_build"):
        for remove_owner in (False, True):
            missing = json.loads(json.dumps(budgets))
            if remove_owner:
                missing["tasks"]["mqtt"]["paths"].remove(path)
            else:
                del missing["paths"][path]
            try:
                validate_discovery_builder_paths(missing)
            except BudgetError as exc:
                assert f"discovery builder path {path}:" in str(exc)
            else:
                raise AssertionError(f"self-test accepted missing builder path/owner {path}")
            inventory_controls += 1
    sources = {path: (REPO / path).read_text(encoding="utf-8")
               for path, _ in TASK_ALLOCATIONS.values()}
    moved = json.loads(json.dumps(budgets))
    moved["tasks"]["main"]["paths"].remove("main_config_load")
    moved["tasks"]["mqtt"]["paths"].append("main_config_load")
    try:
        validate_task_stacks(moved, sources)
    except BudgetError as exc:
        assert "source-bound owner must remain main" in str(exc)
    else:
        raise AssertionError("self-test accepted moving a path to an unrelated task budget")
    diagnostic_controls = 0
    altered_sources = []
    changed = dict(sources)
    changed["main/net.cpp"] = changed["main/net.cpp"].replace('diag_printf("net:', 'diag_printf("net:%f')
    altered_sources.append(changed)
    changed = dict(sources)
    changed["main/unreviewed_logger.cpp"] = "esp_log_set_vprintf(other_writer);"
    altered_sources.append(changed)
    for setting in ("CONFIG_LOG_VERSION_2=y\n", "CONFIG_LOG_VERSION=2\n"):
        changed = dict(sources)
        changed["sdkconfig.defaults"] += setting
        altered_sources.append(changed)
    changed = dict(sources)
    changed["sdkconfig.defaults"] = changed["sdkconfig.defaults"].replace(
        "CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y", "CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=n")
    altered_sources.append(changed)
    for changed in altered_sources:
        try:
            validate_small_task_diagnostics(changed)
        except BudgetError:
            pass
        else:
            raise AssertionError("self-test accepted a changed small-task diagnostic continuation")
        diagnostic_controls += 1
    integer_disassembly_controls = 0
    for name, altered, expected in (
        ("decimal base", fixture.replace("b01: 00000c movi.n a12, 10", "b01: 00000c movi.n a12, 16"),
         "decimal base"),
        ("destination bound", fixture.replace("816: 00000c addi a11, a1, 20", "816: 00000c addi a11, a1, 32"),
         "20-byte destination"),
        ("ROM division dispatch", fixture.replace("40002544 <__udivdi3>", "40002544 <unreviewed_division>"),
         "ROM continuation"),
        ("new conversion continuation", fixture.replace("1 <memcpy>)", "1 <unreviewed_copy>)"),
         "ROM continuation"),
        ("new helper caller", fixture + f"\n00000880 <unreviewed_payload()>:\n"
         f"880: 004136 entry a1, 32\n883: fff7a5 call8 800 <{INTEGER_APPEND_SYMBOL}>\n",
         "caller counts"),
        ("missing helper caller", fixture.replace(f"call8 800 <{INTEGER_APPEND_SYMBOL}>", "nop", 1),
         "caller counts"),
        ("indirect helper caller", fixture.replace(f"call8 800 <{INTEGER_APPEND_SYMBOL}>",
                                                  f"l32r a8, 800 <{INTEGER_APPEND_SYMBOL}>", 1),
         "indirect helper"),
        ("outlined frontend", fixture + "\n00000880 <void daik::json_append_integer_field<int>(int)>:\n"
         "880: 004136 entry a1, 32\n", "newly outlined"),
        ("dynamic integer helper", fixture.replace("801: 000081 l32r a8,", "800: 001810 movsp a1, a8\n801: 000081 l32r a8,"),
         "unreviewed dynamic stack"),
        ("new charconv caller", fixture + f"\n00000880 <unreviewed_payload()>:\n"
         f"880: 004136 entry a1, 32\n883: fff7a5 call8 b00 <{INTEGER_TO_CHARS_SYMBOL}>\n",
         "wrapper caller inventory"),
        ("indirect charconv reference", fixture + f"\n00000880 <unreviewed_payload()>:\n"
         f"880: 004136 entry a1, 32\n883: 000081 l32r a8, b00 <{INTEGER_TO_CHARS_SYMBOL}>\n",
         "indirect charconv wrapper reference"),
        ("missing charconv child", fixture.replace(f"b07: fff7a5 call8 900 <{INTEGER_LENGTH_SYMBOL}>", "b07: 000000 nop"),
         "ROM continuation"),
        ("dynamic charconv wrapper", fixture.replace("b01: 00000c movi.n a12, 10",
         "b00: 001810 movsp a1, a8\nb01: 00000c movi.n a12, 10"), "unreviewed dynamic stack"),
    ):
        assert altered != fixture
        reject_disassembly(f"integer formatter {name}", altered, expected)
        integer_disassembly_controls += 1
    fused = re.sub(r"\n[0-9a-f]+ <" + re.escape(INTEGER_DIGITS_SYMBOL)
                   + r">:\n(?:[0-9a-f]+: [^\n]+\n)*", "\n", fixture, count=1)
    fused = re.sub(r"(<" + re.escape(INTEGER_TO_CHARS_SYMBOL)
                   + r">:\n[0-9a-f]+:) 004136 entry a1, 48\n", r"\1 01e136 entry a1, 240\n", fused, count=1)
    fused = fused.replace("b04: 00000c mov.n a10, a3\n",
                          "b04: 20a440 or a10, a4, a4\nb06: 20b550 or a11, a5, a5\n")
    fused = fused.replace(f"b0a: fff7a5 call8 a00 <{INTEGER_DIGITS_SYMBOL}>\n",
                          "b0b: c9a0c2 movi a12, 201\nb0e: 01ad mov.n a10, a1\n"
                          "b10: 326a add.n a3, a2, a6\n"
                          "b12: b44f81 l32r a8, 1 <literal> (400011f4 <memcpy>)\n"
                          "b15: 0008e0 callx8 a8\n"
                          "b18: b44381 l32r a8, 2 <literal> (40002574 <__umoddi3>)\n"
                          "b1b: 0008e0 callx8 a8\n"
                          "b1e: b43e81 l32r a8, 3 <literal> (40002544 <__udivdi3>)\n"
                          "b21: 0008e0 callx8 a8\n")
    fused_frames = parse_frames(fused, budgets)
    assert INTEGER_DIGITS_SYMBOL not in fused_frames
    assert fused_frames[INTEGER_TO_CHARS_SYMBOL] == INTEGER_FUSED_FRAME
    fused_selected = evaluate(fused_frames, budgets, integer_digits_inlined=True)
    for path in ("httpd_stop_json_http", "httpd_stop_json_mcp", "mqtt_stop_json_mqtt", "mqtt_heartbeat_build"):
        assert fused_selected["path:" + path] <= selected["path:" + path]
    for name, altered in (
        ("fused frame growth", fused.replace("01e136 entry a1, 240", "020136 entry a1, 256")),
        ("fused copy growth", fused.replace("movi a12, 201", "movi a12, 257")),
        ("fused copy destination", fused.replace("b0e: 01ad mov.n a10, a1", "b0e: 02ad mov.n a10, a2")),
    ):
        assert altered != fused
        reject_disassembly(f"integer formatter {name}", altered, "inlined digits need the reviewed")
        integer_disassembly_controls += 1
    integer_source = (REPO / "main/logic/json_integer.hpp").read_text(encoding="utf-8")
    integer_callers = {path: (REPO / path).read_text(encoding="utf-8")
                       for path in ("main/logic/heartbeat.hpp",)}
    validate_integer_source(integer_source, integer_callers)
    validate_integer_source(re.sub(r"\s+", " \n ", integer_source), integer_callers)
    integer_source_controls = 0
    for original, changed in (
        ("char digits[20]", "char digits[external_size]"),
        ("char digits[20]", "char digits[19]"),
        ("uint64_t magnitude", "uint32_t magnitude"),
        ("sizeof(digits), magnitude", "sizeof(digits), magnitude, 16"),
        ("__attribute__((always_inline))", "__attribute__((noinline))"),
        ("char digits[20];", "char digits[20]; alloca(external_size);"),
    ):
        altered = re.sub(re.escape(original).replace(r"\ ", r"\s+"), lambda _: changed, integer_source)
        assert altered != integer_source
        try:
            validate_integer_source(altered, integer_callers)
        except BudgetError as exc:
            assert "integer formatter source" in str(exc)
        else:
            raise AssertionError("self-test accepted changed integer formatter source")
        integer_source_controls += 1
    altered_callers = dict(integer_callers)
    altered_callers["main/logic/heartbeat.hpp"] += "\njson_append_integer_field(other, value);\n"
    try:
        validate_integer_source(integer_source, altered_callers)
    except BudgetError as exc:
        assert "caller inventory" in str(exc)
    else:
        raise AssertionError("self-test accepted an additional integer builder source caller")
    integer_source_controls += 1
    for owner in ("heartbeat",):
        for member in ("json_integer_append", "json_integer_to_chars", "json_integer_length", "json_integer_digits"):
            altered_budget = json.loads(json.dumps(budgets))
            altered_budget["paths"][f"mqtt_{owner}_build"]["symbols"].remove(member)
            try:
                validate_source_contract(altered_budget)
            except BudgetError as exc:
                assert "integer formatter path" in str(exc)
            else:
                raise AssertionError(f"self-test accepted omitted {member} from {owner}")
            integer_source_controls += 1
    reject_disassembly("reintroduced libstdc++ double formatter", fixture + retired_double_fixture,
                       "retired dynamic conversion is linked")
    for name in RETIRED_DOUBLE_FORMATTERS:
        reject_disassembly("reintroduced formatter symbol", fixture + f"\n240 <{name}>:\n",
                           "retired dynamic conversion is linked")
    reject_disassembly("unknown dynamic application stack", fixture.replace(
                       "1: 004136          entry a1, 1232",
                       "1: 004136          entry a1, 1232\n2: 001810 movsp a1, a8"),
                       "unreviewed dynamic stack")
    reject_disassembly("required app later ENTRY rescue", fixture.replace(
                       "1: 004136          entry a1, 1232",
                       "1: 000000          nop\n2: 004136 entry a1, 1232"), "first prologue")
    reject_disassembly("unreviewed packed app prologue", fixture.replace(
                       "   2: 004136          entry a1, 128", "   2: 00006136"), "first prologue")
    i2c_dynamic_controls = 0
    for original, altered in (("707: a5fb addi.n a10, a5, 15", "707: a5fb addi.n a10, a5, 31"),
                               ("71f: 250c movi.n a5, 2", "71f: 250c movi.n a5, 17"),
                               ("71c: 001810 movsp a1, a8", "71c: 001810 movsp a1, a9"),
                               ("71f: 250c movi.n a5, 2", "71f: 250c movi.n a5, 2\n721: 001810 movsp a1, a8")):
        reject_disassembly("changed I2C dynamic address bound", fixture.replace(original, altered),
                           "two align16 allocations changed")
        i2c_dynamic_controls += 1
    sdk_recursion_controls = 0
    for name in SDK_RECURSION_SYMBOLS:
        reject_disassembly(f"new SDK recursive continuation {name}", fixture +
                           f"\n00000700 <{name}$isra$9>:\n700: 004136 entry a1, 32\n",
                           "newly outlined SDK recursion")
        sdk_recursion_controls += 1
    # Every undecodable required prologue of one link is named at once, and the parse still fails.
    both = fixture.replace("   2: 004136          entry a1, 128\n", "   2: 00413600\n").replace(
        "   4: 004136          entry a1, 1120\n", "   4: 00413600\n")
    try:
        parse_frames(both)
    except BudgetError as exc:
        assert ("symbol daik::http_send_status_json(httpd_req*, int): undecodable first prologue"
                in str(exc)
                and "symbol daik::mqtt_task(void*): undecodable first prologue" in str(exc)), exc
    else:
        raise AssertionError("self-test accepted two undecodable first prologues")
    packed_controls = 0
    for name in sorted(PACKED_ENTRY_SYMBOLS - CONFIG_PACKED_SYMBOLS - {
            "parse_value", "parse_string", "cJSON_Delete", "cJSON_ParseWithLengthOpts"}):
        match = re.search(r"<" + re.escape(name) + r">:\n([^\n]+)", fixture)
        assert match is not None
        original = match.group(1)
        address = original.split(":", 1)[0]
        word = ((frames[name] // 8) << 12) | 0x136
        rendered = f"{address}: {word:08x} .word 0x{word:08x}"
        assert parse_frames(fixture.replace(original, rendered))[name] == frames[name]
        reject_disassembly(f"wrong packed SDK first opcode {name}", fixture.replace(
                           original, f"{address}: {word ^ 1:08x}\n{address}: 004136 entry a1, 32"),
                           "first prologue")
        packed_controls += 1
    sources = {path: (REPO / path).read_text(encoding="utf-8")
               for path, _ in TASK_ALLOCATIONS.values()}
    validate_task_inventory(sources)
    changed = dict(sources)
    changed["main/unreviewed_task.cpp"] = 'xTaskCreate(other_task, "other", 4096, 0, 1, 0);'
    try:
        validate_task_inventory(changed)
    except BudgetError as exc:
        assert "inventory requires review" in str(exc)
    else:
        raise AssertionError("self-test accepted a new task outside the reviewed allocation inventory")
    queue_controls = 0
    for original, changed in (("xQueueCreate(32, sizeof(SyslogMsg))", "xQueueCreate(32, 0)"),
                              ("xQueueSend(s_queue, &m, 0)", "xQueueSend(s_queue, &m, 1)"),
                              ("if (!s_queue) return;", "if (false) return;")):
        source = sources["main/syslog.cpp"].replace(original, changed)
        assert source != sources["main/syslog.cpp"]
        try:
            validate_syslog_queue(source)
        except BudgetError as exc:
            assert "nonblocking fixed-message contract" in str(exc)
        else:
            raise AssertionError("self-test accepted altered nonblocking Syslog queue ownership")
        queue_controls += 1
    tls_source_controls = 0
    for field in ("credentials.authentication.certificate", "credentials.authentication.key",
                  "broker.verification.psk_hint_key", "broker.verification.certificate"):
        changed = sources["main/mqtt_ha.cpp"].replace(
            "esp_mqtt_client_config_t cfg = {};", "esp_mqtt_client_config_t cfg = {};\n"
            f"cfg.{field} = unreviewed;")
        try:
            validate_mqtt_tls_client(changed)
        except BudgetError as exc:
            assert "bundle/password field contract" in str(exc)
        else:
            raise AssertionError("self-test accepted expanded MQTT TLS client credentials")
        tls_source_controls += 1
    i2c_source_controls = 0
    for original, altered in (("cfg.dev_addr_length = I2C_ADDR_BIT_LEN_7;", "cfg.dev_addr_length = I2C_ADDR_BIT_LEN_10;"),
                               ("cfg.i2c_port = I2C_NUM_0;", "cfg.i2c_port = I2C_NUM_0; cfg.trans_queue_depth = 4;"),
                               ("calibration_raw[25]", "calibration_raw[128]"),
                               ("&stored, 1)", "&stored, external_size)"),
                               ("const uint8_t command[2]", "const uint8_t command[16]"),
                               ("i2c_master_receive(sensor.sht, raw, sizeof(raw), I2C_TIMEOUT_MS)",
                                "i2c_master_receive(sensor.sht, raw, external_size, I2C_TIMEOUT_MS)")):
        altered_source = sources["main/env3.cpp"].replace(original, altered)
        assert altered_source != sources["main/env3.cpp"]
        try:
            validate_env_i2c(altered_source)
        except BudgetError as exc:
            assert "ENV I2C:" in str(exc)
        else:
            raise AssertionError("self-test accepted changed ENV/HTTP I2C transfer bound")
        i2c_source_controls += 1
    for task, (source_path, pattern) in TASK_ALLOCATIONS.items():
        changed = dict(sources)
        match = re.search(pattern, changed[source_path])
        assert match is not None
        start, end = match.span(1)
        changed[source_path] = changed[source_path][:start] + "1024" + changed[source_path][end:]
        try:
            validate_task_stacks(budgets, changed)
        except BudgetError as exc:
            assert f"task {task}:" in str(exc), str(exc)
        else:
            raise AssertionError(f"self-test accepted changed task allocation {task}")
        changed_budget = json.loads(json.dumps(budgets))
        path = changed_budget["tasks"][task]["paths"][0]
        changed_budget["paths"][path]["max_bytes"] = changed_budget["tasks"][task]["stack_bytes"]
        try:
            validate_task_stacks(changed_budget, sources)
        except BudgetError as exc:
            assert "ceiling must retain" in str(exc)
        else:
            raise AssertionError(f"self-test accepted consumed reserve in {task}")
        inventory_controls += 2

    reject_disassembly("wrong first blank opcode", fixture.replace(
        "1f: 16008136 \t", "1f: 16008135 \t"), "first prologue")
    reject_disassembly("later ENTRY rescue", fixture.replace(
        "1f: 16008136 \t", "1f: 16008135 \t\n  2a: 008136 entry a1, 64"), "first prologue")
    reject_disassembly("truncated blank word", fixture.replace(
        "1f: 16008136 \t", "1f: 008136 \t"), "first prologue")
    reject_disassembly("empty first word", fixture.replace(
        "1f: 16008136 \t", "1f: \t"), "first prologue")
    reject_disassembly("zero packed frame", fixture.replace(
        "1f: 16008136 \t", "1f: 16000136 \t"), "empty first stack frame")
    reject_disassembly("mismatched .word", fixture.replace(
        "1f: 16008136 \t", "1f: 16008136 .word 0x16008135"), "first prologue")
    reject_disassembly("wrong instruction address", fixture.replace(
        "1f: 16008136", "2a: 16008136"), "symbol address")
    reject_disassembly("missing cJSON symbol", fixture.replace("<parse_value>", "<renamed_value>"),
        "cjson_parse_value")
    reject_disassembly("recursive frame growth", fixture.replace(
        "1f: 16008136 \t", "1f: 16009136 \t"), "cjson_parse_value")
    reject_disassembly("Config frame growth", fixture.replace("entry a1, 3200", "entry a1, 3216"),
        "config_hp")
    reject_disassembly("MQTT save caller frame growth", fixture.replace(
        "14: 004136          entry a1, 2336", "14: 004136          entry a1, 2352"), "config_mqtt")
    reject_disassembly("MCP recursion frame growth", fixture.replace(
        "1d: 004136          entry a1, 32", "1d: 004136          entry a1, 48"), "mcp_json_value")
    reject_disassembly("Config transaction frame growth", fixture.replace(
        "25: 004136          entry a1, 1600", "25: 004136          entry a1, 1616"),
        "config_transaction")
    reject_disassembly("missing Config transaction", fixture.replace(
        "_ZN4daik23config_save_transaction", "_ZN4daik23renamed_transaction"), "config_transaction")
    reject_disassembly("WiFi scan frame growth", fixture.replace(
        "28: 004136          entry a1, 1920", "28: 004136          entry a1, 1936"), "wifi_scan")
    reject_disassembly("missing WiFi scan", fixture.replace("<daik::wifi_scan(", "<daik::renamed_scan("),
        "wifi_scan")
    reject_disassembly("new out-of-line container", fixture +
        "\n00000023 <parse_array>:\n  23: 004136 entry a1, 64\n", "budget review")
    reject_disassembly("new cloned recursive parser", fixture +
        "\n00000300 <parse_value$constprop$0>:\n  300: 004136 entry a1, 64\n", "budget review")
    reject_disassembly("new out-of-line publication continuation", fixture +
        "\n00000300 <daik::publish_modbus_state(bool&)>:\n300: 004136 entry a1, 64\n",
        "newly outlined MQTT continuation")
    for name in ("service_periodic_discovery_retirement", "mqtt_retirement_record_make"):
        for outlined in (f"daik::{name}()", f"daik::(anonymous namespace)::{name}()",
                         f"_ZN4daikL{len(name)}{name}Ev$constprop$0"):
            reject_disassembly("new out-of-line retirement continuation", fixture +
                f"\n00003000 <{outlined}>:\n3000: 004136 entry a1, 32\n",
                "newly outlined MQTT continuation")
            retirement_controls += 1
    assert "unreviewed_packed" not in parse_frames(
        fixture + "\n00000023 <unreviewed_packed>:\n  23: e2008136 .word 0xe2008136\n")
    try:
        validate_http_stack(budgets, "cfg.stack_size = 8192;")
    except BudgetError as exc:
        assert "retain 2048 B" in str(exc)
    else:
        raise AssertionError("self-test accepted insufficient HTTP stack reserve")
    json_source = (REPO / "main/logic/payload_complete.hpp").read_text(encoding="utf-8")
    mcp_source = (REPO / "main/logic/mcp.hpp").read_text(encoding="utf-8")
    adapter_source = (REPO / "main/json_guard.hpp").read_text(encoding="utf-8")
    for name, changed_json, changed_mcp, member, multiplier in (
        ("cJSON source depth", json_source.replace("JSON_MAX_DEPTH      = 16;",
                                                  "JSON_MAX_DEPTH      = 17;"), mcp_source, None, None),
        ("MCP source depth", json_source, mcp_source.replace("depth > 16", "depth > 17"), None, None),
        ("cJSON parse root", json_source, mcp_source, "cjson_parse_value", 16),
        ("simultaneous cJSON cleanup", json_source, mcp_source, "cjson_delete", 16),
        ("MCP early-reject frame", json_source, mcp_source, "mcp_json_value", 17),
    ):
        changed_budgets = json.loads(json.dumps(budgets))
        if member is not None:
            path = "httpd_mcp_parse" if member == "mcp_json_value" else "httpd_config_hp"
            changed_budgets["paths"][path]["multipliers"][member] = multiplier
        try:
            validate_json_recursion(changed_budgets, changed_json, changed_mcp, adapter_source)
        except BudgetError:
            pass
        else:
            raise AssertionError(f"self-test accepted {name}")
    for path in ("mqtt_circulation_parse", "mqtt_circulation_probe_parse"):
        changed_budgets = json.loads(json.dumps(budgets))
        changed_budgets["paths"][path]["multipliers"]["cjson_delete"] = 16
        try:
            validate_json_recursion(changed_budgets, json_source, mcp_source, adapter_source)
        except BudgetError as exc:
            assert path in str(exc)
        else:
            raise AssertionError(f"self-test accepted reduced shared-parser cleanup depth in {path}")
    larger_default = json_source.replace("MQTT_JSON_MAX_DEPTH = JSON_MAX_DEPTH;",
                                        "MQTT_JSON_MAX_DEPTH = 32;")
    assert larger_default != json_source
    try:
        validate_json_recursion(budgets, larger_default, mcp_source, adapter_source)
    except BudgetError as exc:
        assert "MQTT JSON depth default" in str(exc)
    else:
        raise AssertionError("self-test accepted larger MQTT implicit parser depth")
    overridden_adapter = adapter_source.replace("}, JSON_MAX_DEPTH);", "}, 32);")
    assert overridden_adapter != adapter_source
    try:
        validate_json_recursion(budgets, json_source, mcp_source, overridden_adapter)
    except BudgetError as exc:
        assert "fourth argument" in str(exc)
    else:
        raise AssertionError("self-test accepted a larger cJSON adapter depth override")
    assert budgets["paths"]["ota_task_manifest_fetch"]["max_bytes"] == 6144
    assert budgets["paths"]["ota_health_gate"]["max_bytes"] == 3072

    too_large = fixture.replace("entry a1, 1120", "entry a1, 2304")
    try:
        evaluate(parse_frames(too_large), budgets)
    except BudgetError as exc:
        assert "mqtt_task" in str(exc)
    else:
        raise AssertionError("self-test failed to reject an oversized frame")

    health_too_large = fixture.replace("e: 004136          entry a1, 80",
                                     "e: 004136          entry a1, 1056")
    try:
        evaluate(parse_frames(health_too_large), budgets)
    except BudgetError as exc:
        assert "ota_health_task" in str(exc)
    else:
        raise AssertionError("self-test failed to protect the ota_health reserve")

    manifest_path_too_large = (
        fixture.replace("5: 004136          entry a1, 2608", "5: 004136          entry a1, 2816")
        .replace("7: 004136          entry a1, 1280", "7: 004136          entry a1, 1408")
        .replace("8: 004136          entry a1, 48", "8: 004136          entry a1, 128")
        .replace("b: 004136          entry a1, 160", "b: 004136          entry a1, 512")
        .replace("c: 004136          entry a1, 64", "c: 004136          entry a1, 256")
    )
    try:
        evaluate(parse_frames(manifest_path_too_large), budgets)
    except BudgetError as exc:
        assert "ota_task_manifest_fetch" in str(exc)
    else:
        raise AssertionError("self-test failed to protect the OTA task path reserve")

    missing = fixture.replace("daik::mcp_post", "daik::renamed_post")
    try:
        evaluate(parse_frames(missing), budgets)
    except BudgetError as exc:
        assert "required pattern" in str(exc)
    else:
        raise AssertionError("self-test failed to reject a missing required symbol")

    with tempfile.TemporaryDirectory() as raw:
        bad = Path(raw) / "budgets.json"
        valid_document = json.loads(DEFAULT_BUDGETS.read_text(encoding="utf-8"))
        negative_checks = 0
        sdk_root = Path(raw) / "components"
        sdk_fixture = json.loads(json.dumps(budgets))
        for name in SDK_PUBLIC_FILES:
            path = sdk_root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            contents = f"/* reviewed public source fixture: {name} */\n".encode()
            path.write_bytes(contents)
            sdk_fixture["sdk"]["source_sha256"][name] = hashlib.sha256(contents).hexdigest()
        mqtt_root = Path(raw) / "mqtt"
        for name in SDK_MQTT_FILES:
            path = mqtt_root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            contents = f"/* reviewed MQTT source fixture: {name} */\n".encode()
            path.write_bytes(contents)
            sdk_fixture["sdk"]["mqtt_source_sha256"][name] = hashlib.sha256(contents).hexdigest()
        header = Path(raw) / "sdkconfig.h"
        header_text = "".join(f"#define {name} {value}\n"
                              for name, value in sdk_fixture["sdk"]["config_macros"].items()
                              if value is not None)
        header_text += "#define CONFIG_UNRELATED_TUNING 123\n"
        header.write_text(header_text, encoding="utf-8")
        assert set(public_sdkconfig(header)) == set(SDK_PUBLIC_MACROS)
        validate_sdk_contract(sdk_fixture, sdk_root, header, mqtt_root)
        sdk_controls = 0
        for name in SDK_PUBLIC_FILES:
            if not name.startswith(("nvs_flash/", "spi_flash/", "esp_partition/")):
                continue
            path = sdk_root / name
            original = path.read_bytes()
            path.write_bytes(original + b"/* changed NVS/flash continuation */\n")
            try:
                validate_sdk_contract(sdk_fixture, sdk_root, header, mqtt_root)
            except BudgetError as exc:
                assert "fingerprint changed" in str(exc)
            else:
                raise AssertionError(f"self-test accepted NVS/flash source drift: {name}")
            path.write_bytes(original)
            sdk_controls += 1
        for name in SDK_MQTT_FILES:
            path = mqtt_root / name
            original = path.read_bytes()
            for missing in (False, True):
                if missing:
                    path.unlink()
                else:
                    path.write_bytes(original + b"/* changed enqueue continuation */\n")
                try:
                    validate_sdk_contract(sdk_fixture, sdk_root, header, mqtt_root)
                except BudgetError as exc:
                    assert "unavailable" in str(exc) if missing else "fingerprint changed" in str(exc)
                else:
                    raise AssertionError(f"self-test accepted MQTT source drift/absence: {name}")
                path.write_bytes(original)
                sdk_controls += 1
        changed_source = sdk_root / SDK_PUBLIC_FILES[0]
        original_source = changed_source.read_bytes()
        changed_source.write_bytes(original_source + b"#define PSA_VENDOR_RSA_MAX_KEY_BITS 8192u\n")
        try:
            validate_sdk_contract(sdk_fixture, sdk_root, header, mqtt_root)
        except BudgetError as exc:
            assert "fingerprint changed" in str(exc)
        else:
            raise AssertionError("self-test accepted SDK recursion-limit drift with unchanged ENTRY frames")
        changed_source.write_bytes(original_source)
        sdk_controls += 1
        for macro, expected_value in sdk_fixture["sdk"]["config_macros"].items():
            changed_value = 1 if expected_value is None else expected_value + 1
            changed = re.sub(r"(?m)^#define " + macro + r" .+\n", "", header_text)
            header.write_text(changed + f"#define {macro} {changed_value}\n", encoding="utf-8")
            try:
                validate_sdk_contract(sdk_fixture, sdk_root, header, mqtt_root)
            except BudgetError as exc:
                assert "active build differs" in str(exc)
            else:
                raise AssertionError(f"self-test accepted active SDK override {macro}")
            sdk_controls += 1
        header.write_text(header_text + "#define CONFIG_ESP_MAIN_TASK_STACK_SIZE 8192\n", encoding="utf-8")
        try:
            public_sdkconfig(header)
        except BudgetError as exc:
            assert "duplicate" in str(exc)
        else:
            raise AssertionError("self-test accepted ambiguous duplicate public SDK macro")
        sdk_controls += 1
        header.write_text(header_text, encoding="utf-8")
        changed_source.unlink()
        try:
            validate_sdk_contract(sdk_fixture, sdk_root, header, mqtt_root)
        except BudgetError as exc:
            assert "unavailable" in str(exc)
        else:
            raise AssertionError("self-test accepted a missing reviewed SDK source")
        sdk_controls += 1

        def clone() -> dict[str, Any]:
            return json.loads(json.dumps(valid_document))

        def reject_payload(name: str, payload: str, expected: str) -> None:
            nonlocal negative_checks
            bad.write_text(payload, encoding="utf-8")
            try:
                load_budgets(bad)
            except BudgetError as exc:
                if expected not in str(exc):
                    raise AssertionError(
                        f"{name}: expected {expected!r} in {str(exc)!r}"
                    ) from exc
            else:
                raise AssertionError(f"self-test accepted {name}")
            negative_checks += 1

        def reject_document(name: str, document: Any, expected: str) -> None:
            reject_payload(name, json.dumps(document), expected)

        reject_document("a non-object document", [], "must be an object")
        mutated = clone()
        mutated["extra"] = 1
        reject_document("an extra document key", mutated, "keys must be exactly")
        mutated = clone()
        del mutated["paths"]
        reject_document("a missing document key", mutated, "missing paths")
        for name, value in (("boolean", True), ("string", "1"), ("float", 1.0), ("other", 2)):
            mutated = clone()
            mutated["version"] = value
            reject_document(f"a {name} version", mutated, "JSON integer 1")

        mutated = clone()
        mutated["symbols"] = {}
        reject_document("empty symbols", mutated, "symbols must be a non-empty object")
        mutated = clone()
        mutated["symbols"] = ["mqtt_task"]
        reject_document("non-object symbols", mutated, "symbols must be a non-empty object")
        mutated = clone()
        mutated["paths"] = {}
        reject_document("empty paths", mutated, "paths must be a non-empty object")
        mutated = clone()
        mutated["paths"] = ["httpd_mcp_status"]
        reject_document("non-object paths", mutated, "paths must be a non-empty object")

        mutated = clone()
        mutated["symbols"][""] = mutated["symbols"].pop("mqtt_task")
        reject_document("an empty symbol name", mutated, "symbol names")
        mutated = clone()
        mutated["symbols"][" mqtt_task"] = mutated["symbols"].pop("mqtt_task")
        reject_document("a padded symbol name", mutated, "symbol names")
        mutated = clone()
        mutated["symbols"]["MQTT-task"] = mutated["symbols"].pop("mqtt_task")
        reject_document("a malformed symbol name", mutated, "symbol names")
        mutated = clone()
        mutated["symbols"]["mqtt_task"] = []
        reject_document("a non-object symbol rule", mutated, "rule must be an object")
        mutated = clone()
        del mutated["symbols"]["mqtt_task"]["pattern"]
        reject_document("a missing symbol key", mutated, "missing pattern")
        mutated = clone()
        mutated["symbols"]["mqtt_task"]["extra"] = 1
        reject_document("an extra symbol key", mutated, "unexpected extra")
        for name, value, expected in (
            ("empty", "", "non-empty string"),
            ("non-string", 7, "non-empty string"),
            ("invalid regex", "(", "invalid pattern"),
        ):
            mutated = clone()
            mutated["symbols"]["mqtt_task"]["pattern"] = value
            reject_document(f"a {name} symbol pattern", mutated, expected)
        for name, value in (
            ("boolean", True),
            ("string", "2048"),
            ("float", 2048.0),
            ("zero", 0),
            ("negative", -1),
        ):
            mutated = clone()
            mutated["symbols"]["mqtt_task"]["max_bytes"] = value
            reject_document(
                f"a {name} symbol maximum", mutated, "positive JSON integer"
            )

        mutated = clone()
        mutated["paths"][""] = mutated["paths"].pop("httpd_direct_status")
        reject_document("an empty path name", mutated, "path names")
        mutated = clone()
        mutated["paths"][" httpd_direct_status"] = mutated["paths"].pop(
            "httpd_direct_status"
        )
        reject_document("a padded path name", mutated, "path names")
        mutated = clone()
        mutated["paths"]["HTTP-path"] = mutated["paths"].pop("httpd_direct_status")
        reject_document("a malformed path name", mutated, "path names")
        mutated = clone()
        mutated["paths"]["httpd_direct_status"] = []
        reject_document("a non-object path rule", mutated, "rule must be an object")
        mutated = clone()
        del mutated["paths"]["httpd_direct_status"]["base_bytes"]
        reject_document("a missing path key", mutated, "missing base_bytes")
        mutated = clone()
        mutated["paths"]["httpd_direct_status"]["extra"] = 1
        reject_document("an extra path key", mutated, "unexpected extra")
        mutated = clone()
        mutated["paths"]["httpd_direct_status"]["multipliers"] = []
        reject_document("non-object path multipliers", mutated, "multipliers must be an object")
        mutated = clone()
        mutated["paths"]["httpd_direct_status"]["multipliers"] = {"missing": 2}
        reject_document("unknown path multiplier", mutated, "not path members missing")
        for name, value in (("boolean", True), ("string", "2"), ("one", 1), ("zero", 0)):
            mutated = clone()
            mutated["paths"]["httpd_direct_status"]["multipliers"] = {
                "status_serializer": value
            }
            reject_document(
                f"a {name} path multiplier", mutated, "JSON integer greater than 1"
            )
        for name, value in (
            ("empty", []),
            ("non-list", "status_serializer"),
            ("empty-name", [""]),
        ):
            mutated = clone()
            mutated["paths"]["httpd_direct_status"]["symbols"] = value
            reject_document(
                f"a {name} path member list", mutated, "non-empty rule-name list"
            )
        mutated = clone()
        mutated["paths"]["httpd_direct_status"]["symbols"] = [
            "status_serializer",
            "status_serializer",
        ]
        reject_document("duplicate path members", mutated, "must not contain duplicates")
        mutated = clone()
        mutated["paths"]["httpd_direct_status"]["symbols"] = ["missing"]
        reject_document("an unknown path member", mutated, "unknown symbols missing")
        for name, value in (
            ("boolean", True),
            ("string", "1536"),
            ("float", 1536.0),
            ("negative", -1),
        ):
            mutated = clone()
            mutated["paths"]["httpd_direct_status"]["base_bytes"] = value
            reject_document(
                f"a {name} path base", mutated, "non-negative JSON integer"
            )
        for name, value in (
            ("boolean", True),
            ("string", "8192"),
            ("float", 8192.0),
            ("zero", 0),
            ("negative", -1),
        ):
            mutated = clone()
            mutated["paths"]["httpd_direct_status"]["max_bytes"] = value
            reject_document(
                f"a {name} path maximum", mutated, "positive JSON integer"
            )
        reject_payload(
            "a duplicate JSON key",
            '{"version":1,"version":1,"symbols":{},"paths":{}}',
            "duplicate JSON key 'version'",
        )
        for field, value in (("sdk", []), ("tasks", [])):
            mutated = clone()
            mutated[field] = value
            reject_document(f"non-object {field}", mutated, "object")
        mutated = clone()
        mutated["sdk"]["source_sha256"]["unreviewed-source.c"] = "0" * 64
        reject_document("unreviewed SDK source path", mutated, "exactly the reviewed public source files")
        mutated = clone()
        mutated["sdk"]["source_sha256"][SDK_PUBLIC_FILES[0]] = "0" * 63
        reject_document("truncated SDK fingerprint", mutated, "SHA-256 hex")
        mutated = clone()
        mutated["sdk"]["mqtt_source_sha256"]["unreviewed-outbox.c"] = "0" * 64
        reject_document("unreviewed MQTT source", mutated, "exactly the reviewed MQTT source files")
        mutated = clone()
        mutated["sdk"]["mqtt_source_sha256"][SDK_MQTT_FILES[0]] = "0" * 63
        reject_document("truncated MQTT fingerprint", mutated, "SHA-256 hex")
        mutated = clone()
        mutated["sdk"]["config_macros"]["CONFIG_UNRELATED_TUNING"] = 123
        reject_document("unreviewed public SDK macro", mutated, "exactly the reviewed public macros")
        mutated = clone()
        mutated["sdk"]["config_macros"]["CONFIG_ESP_MAIN_TASK_STACK_SIZE"] = True
        reject_document("boolean SDK size", mutated, "non-negative integer or absence")
        for field, value in (("base_bytes", 0), ("max_bytes", SDK_TLS_LIMIT + 16)):
            mutated = clone()
            mutated["sdk"]["tls_paths"]["certificate_ecdsa"][field] = value
            reject_document(f"altered TLS {field}", mutated, "full TLS4608 bounds must remain fixed")
        mutated = clone()
        mutated["sdk"]["tls_paths"] = {}
        reject_document("missing SDK TLS profiles", mutated, "non-empty object")
        mutated = clone()
        mutated["paths"]["mqtt_sync_tls_publish"]["base_bytes"] = 4096
        reject_document("stale partial TLS envelope", mutated, "reviewed full TLS4608 envelope")
        mutated = clone()
        del mutated["sdk"]["tls_paths"]["certificate_rsa_pss_adding"]
        reject_document("omitted TLS PSS profile", mutated, "exactly the reviewed active profiles")
        mutated = clone()
        mutated["sdk"]["tls_paths"]["certificate_rsa_pss_recursive"]["multipliers"] = {}
        reject_document("omitted overlong recursive frame", mutated, "one-level/sibling recursion contract")
        mutated = clone()
        mutated["sdk"]["tls_paths"]["certificate_rsa_pss_recursive"]["multipliers"]["tls_mbedtls_mpi_mul_mpi"] = 3
        reject_document("new overlong recursion level", mutated, "one-level/sibling recursion contract")
        mutated = clone()
        mutated["sdk"]["tls_paths"]["certificate_ecdsa"]["symbols"].remove("runtime_task_entry")
        reject_document("omitted TLS task entry", mutated, "task-wrapper continuation")
        mutated = clone()
        mutated["sdk"]["tls_paths"]["certificate_ecdsa"]["symbols"].remove("tls_ws_connect")
        reject_document("omitted WSS upgrade caller", mutated, "WSS upgrade prefix")
        for multiplier in (None, 3):
            mutated = clone()
            mutated["sdk"]["tls_paths"]["record_cbc_dma"]["multipliers"] = (
                {} if multiplier is None else {"tls_esp_aes_process_dma": multiplier})
            reject_document("changed bounded DMA recursion", mutated, "one-level/sibling recursion contract")
    resync_controls = self_test_zero_alignment_resync()
    print(f"stack budget self-test: PASS ({negative_checks} malformed schemas rejected, "
          f"{stop_controls} stop-source/path/callback/shortcut, "
          f"{heater_controls} heater-source/scratch/callback/receipts, "
          f"{heater_packed_controls} heater-storage/output controls, "
          f"{heater_mechanical_controls} heater-path/dispatch controls, "
          f"{packed_config_controls} complete packed-config controls, "
          f"{packed_inventory_controls} exact-config/ELF-only controls, "
          f"{inventory_controls} inventory/growth/allocation/reserve controls, "
          f"6 dynamic/first-prologue, {packed_controls} packed SDK, {raw_detect_controls} raw-app controls, "
          f"{resync_controls} alignment-resync controls, "
          f"{queue_controls} queue-source, {diagnostic_controls} diagnostic-source, "
          f"{tls_source_controls} TLS-client-source, {sdk_recursion_controls} SDK-recursion, "
          f"{integer_disassembly_controls} integer-disassembly, {integer_source_controls} integer-source/path, "
          f"{retirement_controls} MQTT-retirement/SDK/codec path, "
          f"{discovery_controls} MQTT-discovery/source/depth path, "
          f"{staged_stack_controls} staged-source/path, "
          f"{diagnosis_controls} diagnosis-source/path, "
          f"{numeric_disassembly_controls} diagnosis-numeric-calls, "
          f"{upload_stack_controls} OTA-upload-source/path, "
          f"{shutdown_controls} shutdown-source/path, "
          f"{shutdown_optimizer_controls} shutdown-inlining, "
          f"{poll_inlining_controls} poll-inlining, "
          f"{i2c_dynamic_controls} I2C-dynamic, {i2c_source_controls} I2C-source, "
          f"{sdk_controls} SDK-source/config controls)")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--elf", type=Path)
    source.add_argument("--disassembly", type=Path)
    parser.add_argument("--objdump", default="xtensa-esp32s3-elf-objdump")
    parser.add_argument("--budgets", type=Path, default=DEFAULT_BUDGETS)
    parser.add_argument("--sdk-components", type=Path,
                        help="reviewed public SDK components tree; defaults to IDF_PATH/components")
    parser.add_argument("--sdkconfig-header", type=Path,
                        help="active build/config/sdkconfig.h; inferred from --elf's build directory")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        self_test()
        return 0
    if args.elf is None and args.disassembly is None:
        parser.error("one of --elf or --disassembly is required")
    budgets = load_budgets(args.budgets)
    validate_source_contract(budgets)
    components = args.sdk_components
    if components is None and (idf_path := os.environ.get("IDF_PATH")):
        components = Path(idf_path) / "components"
    header = args.sdkconfig_header
    if header is None and args.elf is not None:
        header = args.elf.parent / "config/sdkconfig.h"
    if components is None or header is None:
        raise BudgetError("source-bound SDK budgets need IDF_PATH/--sdk-components and an active --sdkconfig-header")
    validate_sdk_contract(budgets, components, header)
    if args.elf is not None:
        text = disassemble(args.elf, args.objdump)
    else:
        try:
            text = args.disassembly.read_text(encoding="utf-8")
        except (OSError, UnicodeError) as exc:
            raise BudgetError(f"cannot read {args.disassembly}: {exc}") from exc
    validate_packed_config_inventory(text)
    validate_shutdown_inlining(text, budgets)
    validate_status_numeric_calls(text, budgets)
    frames = parse_frames(text, budgets)
    result = evaluate(frames, budgets, integer_digits_inlined=(
        INTEGER_DIGITS_SYMBOL not in frames and frames.get(INTEGER_TO_CHARS_SYMBOL) == INTEGER_FUSED_FRAME))
    reserves = {task: rule["stack_bytes"] - max(result[f"path:{path}"] for path in rule["paths"])
                for task, rule in budgets["tasks"].items()}
    tightest = min(reserves, key=reserves.get)
    tls_peak = max(result[f"sdk_path:{name}"] for name in budgets["sdk"]["tls_paths"])
    print(f"stack budget: OK ({len(budgets['symbols'])} required frames, "
          f"{len(budgets['paths'])} task paths, {len(budgets['sdk']['tls_paths'])} TLS profiles; "
          f"tightest modeled task reserve {tightest}={reserves[tightest]} B; "
          f"TLS={tls_peak}/{SDK_TLS_LIMIT} B)")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except BudgetError as exc:
        raise SystemExit(f"stack budget: {exc}") from exc
