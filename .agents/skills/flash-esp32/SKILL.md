---
name: flash-esp32
description: Build via the CI-pinned ESP-IDF Docker image, sign on the host, and USB-flash esp32s3 firmware preserving NVS — supports both ad-hoc local board flashes and pre-merge bench testing with soak and fix-and-repeat loops.
---

# flash-esp32

## Authorization boundary

Read-only by default (see [AGENTS.md](../../../AGENTS.md#authorization-boundary)).
- **Ad-hoc flash request:** authorizes one unchained host signing command (key by path) and the unchanged `build/flash_args` plan (bootloader, unchanged partition table, `otadata`, `ota_0`; `nvs` and `coredump` untouched) on the one named board (`production` is bootstrap/recovery only; official dev artifacts reach `bench` via `$deploy-prod`, never USB).
- **Pre-merge bench test request** (or `$deploy-prod` Step 0/8): authorizes for the inventory **`bench` role only** — clean local commits for the tested head and retry-loop fixes (preserving unrelated dirty changes), local Docker build, host signing, NVS-preserving USB flash, non-persistent HTTP checks (`GET /ota/check`, etc.), `$device-triage`, and repeating on findings without reconfirmation.
- Separate explicit authorization is always required for `erase_flash`, NVS erasure, partition-table changes, coredump clearing, persistent config writes, contacting `production`, direct `/ota/update`, or pushing/PR/merging.

## Target identity

- Chip is always `esp32s3` (XIAO ESP32-S3 RX=44/TX=43, M5Stack AtomS3 Lite RX=1/TX=2; Docker has no macOS USB passthrough, so Docker builds and host `esptool` flashes).
- For `bench`, read host and MAC from the private inventory (`~/.config/daikin-altherma-esp32/production-ota.json`). Verify `/status` reports that MAC before touching USB (unless recovering an image from this same run on the already-verified port).
- List candidates (`ls /dev/cu.usbmodem* /dev/cu.usbserial*`), probe only candidate ports (every `esptool` probe resets the chip), and require exactly one port whose `esptool --port <port> chip-id` MAC matches case-insensitively. Stop and ask if ambiguous or running another project's firmware.

## Build, sign, flash & verify

1. **Build:**
   ```bash
   scripts/idf-docker.sh idf.py build
   shasum -a 256 build/daikin-altherma-esp32.elf
   ```
2. **Sign on the host (required; unsigned images crash-loop under Secure Boot v2).** Run as one standalone line (no pipe, chain, substitution, or backslash continuation; `--keyfile` must be `"$OTA_SIGNING_KEY_FILE"` or end in `ota_signing_key.pem` / `daikin_ota_signing_key.pem`; `espsecure.py sign_data` on esptool 4.x):
   ```bash
   espsecure sign-data --version 2 --keyfile "$OTA_SIGNING_KEY_FILE" --output build/daikin-signed.bin build/daikin-altherma-esp32.bin
   ```
   Then point `@flash_args` at the signed image and guard it as separate commands (if no key is on hand, stop and report local flashing unavailable; for bootstrap/recovery without a key use `docs/index.html` — see [docs/SECURITY.md](../../../docs/SECURITY.md)):
   ```bash
   cp build/daikin-signed.bin build/daikin-altherma-esp32.bin
   scripts/require-signed.sh build/daikin-altherma-esp32.bin
   ```
3. **Check flash plan & flash.** Confirm no part of `build/flash_args` (rounded up to 4 KiB sectors) overlaps `nvs@0x9000` or `coredump`, and `partitions.csv` matches the table running on the target. Repeat the MAC check immediately before writing:
   ```bash
   (cd build && esptool --chip esp32s3 -p <port> write-flash "@flash_args")
   ```
4. **Verify by identity.** Compare `/status.app_elf_sha256` on the board's resolved IP (never shared `daikin-altherma-esp32.local`) with the first 9 hex chars of the full ELF hash (`CONFIG_APP_RETRIEVE_LEN_ELF_SHA=9`; keep full hash/signature evidence separately; fall back to serial `ELF file SHA256` if HTTP is unavailable):
   ```bash
   scripts/verify-device-health.sh --ip <board-host> --expected-version <version> --expected-elf-sha <elf-sha-prefix> --timeout 90
   ```
   Add `--require-hp` only when wired to a heat pump and X10A is in scope (`hp.connected == false` is expected on an unwired bench). USB-flashed images have no rollback record (`image_state` unknown).

## Pre-merge bench test mode (when testing a PR/local head on `bench`)

1. **Pin head & version floor:** Commit scoped changes locally so worktree is clean; record `git rev-parse HEAD` and changed files against `origin/main`. After `git fetch --tags origin`, compare `scripts/next-version.sh --dev` with `version.txt`; stop and ask if their numeric cores are equal (e.g. right after a floor bump, since `main/logic/version_cmp.hpp` would block the next dev OTA).
2. **Run affected host gates** (`AGENTS.md`), then run steps 1–4 above (record flashed version for `$deploy-prod` `--expected-current-version`).
3. **Exercise & soak:** Drive the changed paths with non-persistent requests (if exercising `GET /ota/check`, wait for `/ota/status` `busy: false` with `ota_stack_min_free_bytes >= 1024` and positive heap mins). Soak `>= 2 min` (longer for networking/OTA/reconnect/memory changes, exceeding `HEAP_CRITICAL_HOLD_MS` in `main/logic/heap_watchdog.hpp`). Confirm rising `uptime_s`, `.sys.mqtt_skipped == 0`, `.sys.poll_skipped == 0`, and `.sys.heap_restarts == 0` (`main/logic/boot_guard.hpp`).
4. **Report & fix loop:** Report pinned SHA, ELF hash, signature check, version, health/soak results, and unverified boundaries separately (keep USB MAC/port out of GitHub). On findings, snapshot `/status` + `/diag?verbose=1` (use `$device-triage` on `last_crash.fault`), add a regression test + scoped local commit, and repeat from step 1. Ask the user only for hardware faults, ambiguous requirements, or non-reproducible behavior.

## Self-analysis and cleanup

- Confirm `/status`: `.last_crash.fault` false/null, `.sys.safe_mode == false`, non-fault `.sys.reset_reason` (`usb`/`ext`/`poweron`/`sw`), `.sys.heap_restarts == 0`, `.sys.max_alloc >= 10000`, every exercised non-null `.sys.stack_min_free_bytes >= 1024`, and clean `/diag?verbose=1`.
- Delete temporary `build/daikin-signed.bin` only if created by this run; preserve requested evidence and pre-existing user files.
- See [docs/SECURITY.md#boot-recovery-anti-brick](../../../docs/SECURITY.md#boot-recovery-anti-brick), [docs/MAINTENANCE.md](../../../docs/MAINTENANCE.md#github-wrapper-commands), and [`tools/agent-hooks/require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh) for recovery and release/merge boundaries.
