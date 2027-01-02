# Security model

The device is intended for a trusted home LAN. It reads X10A and an optional HomeHub and exposes
observations without user authentication. [API.md](API.md) owns request/field contracts;
[MAINTENANCE.md](MAINTENANCE.md) owns build, publication and authorized delivery procedures.

## Trust boundary

| Surface | Protection and limit |
|---|---|
| Device HTTP/UI | No authentication or TLS. Anyone reaching the operational LAN API can read data and change configuration; never expose port 80 to the internet. |
| Browser requests | LAN `Host` must match the fixed mDNS hostname or current WiFi/Ethernet IPv4 address. Present `Origin` is checked independently, and cross-site/unknown Fetch Metadata is refused. Body-bearing POSTs require `application/json` (except `application/octet-stream` on `/ota/upload`); bodyless POSTs take no body. Native clients may omit browser headers, but a supplied `Host` must match. |
| Open setup AP | Unauthenticated `daikin-altherma-esp32-setup` exposes provisioning only. Nearby clients can submit WiFi credentials, not live state, logs, dumps or the full config/OTA/MCP API. Captive GET serves setup; withheld POSTs return 404. |
| USB Improv Serial | Runs strictly during first-time setup while the open setup AP is active and no Wi-Fi credentials are stored in NVS (physical USB console only; zero runtime overhead once configured). The web installer enforces a strict CSP without `unsafe-inline` or CDNs and restricts redirect URLs to credential-free `http:`/`https:` targets. |
| Ethernet | A wired boot with a lease starts no setup AP. HTTP surface follows whether an open AP is running, not STA mode or cable presence; registration is server-wide. |
| LAN discovery | DHCP/mDNS announce product, root HTTP path and version—never board identity, MAC/serial, SSID, broker or configured services. |
| X10A/HomeHub | Both are read-only. No Modbus write builder, command subscription, writable HA entity or raw Modbus proxy exists; `/hp/query` issues X10A reads only. |
| HomeHub itself | Its Modbus TCP port (502) has no credentials or encryption; other LAN clients can write it. Restrict port 502 to intended clients. |
| MCP | LAN-only stateless status/value reads and OTA discovery (no session, SSE or write tool). Its setup page sets `connect-src 'none'`. |
| MQTT | Stored credentials require `mqtts://` or `wss://` (bare `host:8883` defaults to and saves as `mqtts://`) with common-root certificate verification; explicit plaintext with credentials is refused. Anonymous brokers may use plaintext on the trusted LAN. Certificates not chained to the embedded common root bundle (including private/self-signed CAs) are rejected. |
| Syslog | Optional cleartext unauthenticated UDP. Logs and boot/crash summaries expose operational metadata, version and code addresses, never raw memory or credentials. Use a trusted collector. |

Use network isolation where access control is needed. An authenticated reverse proxy must handle
CSRF and send an allowed upstream `Host` without forwarding external `Origin` or cross-site Fetch
Metadata; a plain port forward does not. Browser-origin checks do not authenticate LAN clients.

Configuration and MQTT JSON ingress allows one complete document, at most 16 container levels, no
raw/decoded NUL and no trailing non-whitespace. Ordinary HTTP requests share a 30-second receive
budget; unread-body cleanup reads for up to 2 seconds and checks an 8 KiB cap after each 128-byte
read (an in-progress read can add one socket timeout and reach 8 KiB + 128 bytes) before closing.
During active OTA or below a 6,144-byte internal block, the common guard refuses every non-OTA
route, including assets and both `/diag` forms.
Admitted dev-only binary uploads use a 300-second receive budget from first header (not extended by
progress) and close instead of purging unread bytes. Failed task-local lwIP init disables OTA for
that boot; an un-closable upload socket aborts before releasing its async lease so unread binary
bytes cannot leak into subsequent requests. [API.md](API.md#ota-operation-contract) owns framing and errors.

The two transient HIL HTTPS headers on `/ota/check` (`X-Daikin-HIL-Manifest-URL` and
`X-Daikin-HIL-Firmware-Base-URL`) enable outbound HTTPS for trusted-LAN clients, carry no device
credentials, cap URLs at 255 bytes, still require signed trusted images and stay unavailable on the
setup AP.

## Credential storage

WiFi/MQTT credentials live unencrypted in `daik_cfg` NVS by default and are readable via physical
flash access. Hardware Flash Encryption, NVS Encryption and Secure Boot eFuses are separate,
potentially irreversible deployment choices; official software signing burns no eFuses. Signed OTA
neither encrypts storage nor authenticates HTTP.

## OTA image signing

The firmware enforces Secure Boot v2 RSA-3072 signatures in software without burning hardware Secure
Boot eFuses. Initial signed USB/browser installation establishes the signing identity for subsequent
OTAs. The bootloader does not verify hardware eFuses, while ESP-IDF software signature verification
checks the RSA-3072 signature before `app_main`, so unsigned apps abort prior to `app_main` where
application recovery cannot intercept them.

An accepted feed install pins one check generation, channel, version and app SHA, then re-fetches
the feed, verifies the manifest identity and embedded version before writing, hashes the download
and validates its signature before selecting the inactive slot. Numeric SemVer comparison (including
dev identifiers) rejects older/equal or unparseable versions; `downgrade=1` allows an older
channel-switch target for that request only, never an equal version or unsigned/mismatched bytes.

While the saved channel is `dev`, an explicit local test can upload a signed binary directly. The
worker rechecks `dev` before flash acquisition, blocks config POSTs via the OTA busy guard, and
permits equal/older versions without a feed check (so signature validity does not prove release
freshness or PR acceptance). Chip/project checks, complete upload digest, inactive-slot signature/boot
validation and health probation remain enforced; this trusted-LAN capability requires no password
and is not official artifact promotion ([MAINTENANCE.md](MAINTENANCE.md#local-dev-ota-tests)).

### Heap and transport bounds

- The delivery worker's 11,776-byte stack and `StaticTask_t` control block are boot-static. OTA
  quiesces allocation-rich MQTT publishing and X10A/HomeHub/Syslog work before network allocation,
  waiting 1.1 seconds for any running publish cycle to finish; installs, MQTTS/WSS checks, and
  low-heap checks also stop the complete MQTT transport and withdraw retained `online`, while
  healthy plaintext-MQTT checks keep the plaintext TCP connection open.
- Each manifest/image TLS handshake requires four samples of **56 KiB free internal heap and a
  24 KiB largest internal block** (15-second limit). Client and 1 KiB transfer buffer are freed
  before RSA/PSA validation, which requires two **24/12 KiB** samples (5-second limit); end-image
  and boot-selection checks remain enabled.
- Monotonic deadlines are 30 seconds (manifest/changelog) and 5 minutes (firmware); open timeouts
  are 6 seconds (changelog) and 15 seconds (manifest/image). Socket watchdog protection begins after
  open across headers and body; the boot-static worker shuts down and joins before socket reuse.
  Timer/task/lwIP-prime failure disables downloads for that boot.
- Only allocator-shaped setup failure gets one cleaned retry. A validated known-length prefix may
  resume up to three times within its generation and deadline, requiring fresh heap admission,
  HTTP 206, an exact `Content-Range`, matching remaining `Content-Length` and new committed bytes;
  chunked/200/416 or ambiguous ranges abort.
- The sequential OTA handle and hash bind every byte across resumes. Failed host update POSTs are
  not retried; the 10-minute stale-quiesce cap exceeds valid transfer and observer budgets.

The default dynamic TLS-record strategy remains selected; `HTTP_TLS_DYN_BUF_RX_STATIC` is not enabled
because the pinned SDK's reported TLS-1.2 invalid-free/assert risk is unresolved. This is a retained
implementation constraint, not a claim about a future SDK.

`ESP_ERR_OTA_VALIDATE_FAILED` covers image structure, digest/signature and verifier allocation
failure. The UI states “image validation failed”; diagnostic heap/error samples permit investigation
without guessing which cause occurred.

### Optional changelog

`changelog.json` is presentation text only: served without redirects from the manifest's HTTPS
directory, capped at 1,025 bytes and matching the offered version. CI includes only normalized
user-facing commit subjects (no authors/bodies/private metadata) and bounds cumulative dev history;
a changed dev core requires an ancestry-verified stable baseline (the sole migration seed binds one
reviewed source/version). Invalid provenance or overflow fails publication; missing/malformed notes
affect display copy only.

Firmware decodes notes in one transient slot after TLS cleanup and frees it after the first
response, 60 seconds or the next operation; headroom failure leaves the signed offer usable, and
generation checks block stale notes. Ensure commit subjects intended for the public feed contain no
private details.

## Boot recovery (anti-brick)

| Delivery/failure | Recovery boundary |
|---|---|
| OTA receives unsigned/tampered data | Validation fails before boot selection; running slot remains selected. |
| OTA boots a signed but broken candidate | Pending-image probation can roll back to the previous valid slot. |
| Signed older image from a feed | Manifest and embedded-version checks refuse it unless `downgrade=1` is requested. [Local dev uploads](#ota-image-signing) are a separate test path. |
| Direct USB/Web Serial writes a bad image | No automatic rollback promise; prevent it with trusted signed artifacts and the flash guard. ROM USB recovery remains available. |

A full `@flash_args` flash rewrites bootloader/table/otadata and writes `ota_0` directly without a
previous-slot lease. The authoritative IDF
[`esp_ota_get_state_partition()`](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32s3/api-reference/system/ota.html#_CPPv427esp_ota_get_state_partitionPK15esp_partition_tP20esp_ota_img_states_t)
returns `ESP_ERR_NOT_FOUND` (not `PENDING_VERIFY`) for blank/no-record otadata. Status preserves
`image_state:"unknown"` and `rollback_pending:null`; unknown cannot prove rollback absent.

`scripts/require-signed.sh <app.bin>` checks signature-block CRC, full image digest, RSA-PSS/SHA-256,
RSA-3072/exponent and the pinned public-key digest; run it immediately before every authorized flash
(CI runs it on staged browser parts; unsigned PR builds are diagnostic only).

The browser installer binds raw manifest to `artifacts.json` by SHA-256, verifies each part's
indexed size/hash via WebCrypto before erase/write, and fetches only from the selected HTTPS directory
without redirects or substituted plans. It flashes with a standalone Web Serial client
(`docs/esp-serial-flasher.mjs`) and the pinned official `esp-flasher-stub` binary verified
in host and CI release checks by `scripts/verify-vendored-stub.sh` (offline SHA-256 and optional `--source` npm
tarball SHA-512 SRI) and in the browser by WebCrypto SHA-256 before parsing.
Browser hashes prove byte identity while the producer verifies
the signature. The sparse plan binds bootloader `0x0`, table `0x8000`, OTA data `0xf000` and app
`0x20000`, skipping NVS (`nvs@0x9000`), coredump and history unless Erase is selected (the separate
merged image writes through NVS). OTA never installs a partition table; see
[MAINTENANCE.md](MAINTENANCE.md#signed-usb-bootstrap-or-recovery) for bootstrap/recovery.

### Rollback health gate

Only a recorded `PENDING_VERIFY` image arms the health task (4,096-byte aligned static stack and
task storage, armed once). After ~90 seconds, normal service must simultaneously show:

- active WiFi/Ethernet IP link;
- started HTTP server with all trusted-LAN recovery routes (`/`, `/status`, `/ota/status`, `/ota/check`, `/ota/update`, `/ota/upload`) registered;
- primed boot-resident OTA worker task and ready absolute HTTP deadline guard (the same readiness required to accept another network update);
- at least 24 KiB free internal heap and 16 KiB largest internal block;
- no inherited heap-restart evidence or skipped MQTT/poll allocation cycle;
- if X10A is live and MQTT configured, one retained X10A state accepted by the MQTT client.

The recovery exception is a provisioning portal that is actually running with its HTTP server and
setup recovery routes (`/`, `/set_wifi`, `/*`) registered (stored credentials, a lost Ethernet lease,
or a failed `httpd_start()` do not qualify). Missing proof at ~10 minutes restarts while pending to trigger
rollback. Blank USB otadata leaves unknown state without arming this task; host tests do not prove
physical rollback.

### Publication and hardware acceptance

The trusted builder holds signing material without repository write access; the publisher holds write
access without the signing key and revalidates the handoff. Manual `release:true` publication skips
the PR suite, builds once and creates the feed and exact-source tag/Release without hardware contact
(Pages bytes remain public even if source is private). Equal-version resume requires the original
source and complete offered bytes (rebuilding is insufficient).

Official bench and production gates follow [MAINTENANCE.md](MAINTENANCE.md#role-pinned-ota);
authorized local dev uploads follow [MAINTENANCE.md](MAINTENANCE.md#local-dev-ota-tests), binding
signed app bytes/SHA-256, saved `dev` channel, target MAC across reboot, an exclusive
`.upload-attempt` marker and a private upload journal without waiving PR gates or official promotion.
Running version and ELF build id are not full-flash cryptographic readback; report host/CI,
artifact identity, injection, reboot, API and rendered UI evidence separately.

### Configuration recovery

Crash-loop and heap-watchdog safe mode retain network/HTTP recovery while omitting optional plant
workers. The guard runs after NVS init and its static lock, before Netif, OTA and config: four
crash boots latch crash-loop safe mode, and heap-watchdog restarts use their own bounded counter
([ARCHITECTURE.md](ARCHITECTURE.md#boot-loop-safe-mode-config-recovery)).
NVS init errors never auto-erase the partition and instead disable WiFi-driver NVS so STA/AP
credentials use RAM storage for that boot. Mandatory-startup or persistence failures and pre-`app_main`
unsigned-image aborts stay outside recovery. `safe_mode_cause` emits `"heap"`, `"crash_loop"` or
`null` (`"heap"` takes precedence if both latch). Recovery adds no endpoint or privilege; factory reset
must complete every erasure in [BOARDS.md](BOARDS.md#recovery-button) before success, blocking other
restarts while active.

## Signing key lifecycle

### Generate a new signing key

For a new independent installation or deliberate key rotation, generate the key on a trusted offline
machine. Run **one** of the following alternatives in a private directory outside the repository.
Choose a new output filename: OpenSSL can overwrite an existing key.

With `espsecure` from esptool 5.x:

```bash
umask 077
espsecure generate-signing-key --version 2 --scheme rsa3072 ota_signing_key.pem
```

Use `espsecure` without the `.py` suffix and `generate-signing-key` with hyphens.
The old `espsecure.py` and `generate_signing_key` spellings are deprecated and emit warnings;
see the [esptool v5 migration guide](https://docs.espressif.com/projects/esptool/en/latest/esp32s3/migration-guide.html).

Alternatively, use [OpenSSL `genpkey`](https://docs.openssl.org/3.4/man1/openssl-genpkey/):

```bash
umask 077
openssl genpkey -algorithm RSA \
  -pkeyopt rsa_keygen_bits:3072 -pkeyopt rsa_keygen_pubexp:65537 \
  -out ota_signing_key.pem
```

Both commands create an unencrypted RSA-3072 PEM private key with public exponent 65537, as required
by this project's signing tools. Keep access restricted and retain a protected offline backup.
Each run creates a different signing identity; devices that trust the official key or another
existing key reject OTA images signed with the new key. Follow the rotation requirements below
before use.

### Storage and rotation

The private RSA-3072 PEM stays offline and is never committed or inspected by agents. CI materializes
`OTA_SIGNING_KEY` only in the trusted builder; an `always()` step runs `rm -f ota_signing_key.pem`.
That is ephemeral workspace cleanup, not secure storage-media erasure. Missing signing material
fails trusted publication. PR builds have no signing secret and publish no flashable images.

`tools/release/ota_signing_key_digest.txt` contains only the reviewed public-key identity. Build,
handoff, manifest and flash checks require it. Rotation requires a deliberately authorized new
key, updated reviewed digest/CI secret and signed USB adoption on every old-key device. Updating
only the secret or only the digest fails continuity. Do not read, print, copy or stage private keys;
an authorized signing invocation passes the offline key by path without wrapping unrelated commands.

## Report redaction contract

`GET /status?redact=1` masks the 12 identifying fields below with `<redacted>` at emission (unset
strings stay empty; keys, types and configured-source evidence remain). The redaction audit compares
`main/logic/redact.hpp`, this table and the serializer. The dashboard and MCP `get_status` use
unredacted status.

<!-- redacted-status-fields:start -->
| Field | Why it goes |
|---|---|
| `wifi.ssid` | names your home network |
| `wifi.ip` | your internal address |
| `wifi.bssid` | your router's radio address — locatable in public databases |
| `wifi.mac` | identifies this specific board |
| `mqtt.broker` | may contain credentials if they were typed into the URL |
| `mqtt.base` | is user-typed and becomes the installation's Home Assistant device id |
| `net.ip` | the active transport's internal address |
| `net.eth.ip` | the wired interface's internal address |
| `net.eth.mac` | identifies this specific wired controller |
| `syslog.host` | an internal hostname |
| `ntp.server` | often an internal hostname too |
| `modbus.host` | your saved HomeHub address, whether found automatically, typed manually or filled by manual Search |
<!-- redacted-status-fields:end -->

Redacted `/diag` scrubs identifying interpolations line by line while preserving build identity,
model, signal strength, liveness, counters, heap and uptime. `/ota/status?redact=1` hides effective
feed URLs while preserving unset empty strings. Oversized redaction query/flag values return 414
before private snapshots. `redact_diag_line()` fails closed by replacing matched spans up to their
end token (or line end if truncated) with `<redacted>`, while stream cursors drop incomplete
leading/trailing lines. No automatic redaction scrubs user-written issue prose; inspect the report
before sending.

## Reporting

Use [private vulnerability reporting](https://github.com/0Bu/daikin-altherma-esp32/security/advisories/new)
for exploitable issues and requested raw coredumps (which hold task/RAM memory and may contain
credentials; never attach them to public issues). Keep matching version/ELF identity and preserve
evidence before authorized deletion.
Current reset/fault describes this boot; stored task/PC/backtrace/ELF have unknown age and
relationship to that reset even when the ELF matches. Proven foreign dumps remain on flash with
download and summary suppressed; missing or malformed identity stays unresolved. The decoder checks
raw integrity and one valid 72-byte SDK identity note before build association and GDB. Syslog replay
repeats stored provenance without dating that incident.

Non-sensitive bugs and hardening suggestions use [issues](https://github.com/0Bu/daikin-altherma-esp32/issues)
and [REPORTING.md](REPORTING.md) with version and build id. Trusted-LAN unauthenticated access is
intentional, with no bounty or response-time guarantee.
