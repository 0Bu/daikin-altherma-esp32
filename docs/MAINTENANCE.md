# Maintainer procedures

Use this guide for builds, publication, signed bootstrap/recovery and separately authorized device
updates. A request to edit or review the repository does not authorize commit, publication or hardware
writes. [CONTRIBUTING.md](../CONTRIBUTING.md) owns the contribution/review loop;
[SECURITY.md](SECURITY.md) owns trust, signing and rollback conditions.

## Build and inspect

The supported target is ESP32-S3 with at least 8 MiB flash. Build with the CI-pinned SDK resolved by
repository scripts, not an arbitrary local installation:

```bash
scripts/idf-docker.sh idf.py build
```

Local builds and untrusted PR builds are unsigned compilation evidence. They are not flashable.
CI PR artifacts contain compressed ELF/checksum and size diagnostics, never app/merged/browser
images or installer manifests. Changes to dependency ranges require a deliberate
`idf.py update-dependencies` through the same Docker wrapper and review of `dependencies.lock`.
Keep source/build SHA explicit when interpreting artifacts; a local version string alone is not
provenance. Stack and image-size gates run against the exact ELF/image. For ordinary local builds
and local release checks, `scripts/idf-docker.sh` mounts private per-user `ccache` and ESP-IDF
component-manager caches under `$XDG_CACHE_HOME/daikin-altherma-esp32/` when the XDG path is absolute,
or `~/.cache/daikin-altherma-esp32/` otherwise. Existing cache directories must give their owner read, write and search permissions and deny group and other access.
The wrapper sets `CCACHE_COMPILERCHECK=content`. Configure paths and size with `DAIKIN_CCACHE_DIR`,
`DAIKIN_IDF_COMPONENT_CACHE_DIR`, and `CCACHE_MAXSIZE`, or disable caching with `CCACHE_DISABLE=1`.
Reproducibility verification (`--verify-reproducible`) unmounts those caches and enforces
`CCACHE_DISABLE=1` and `IDF_CCACHE_ENABLE=0`.

## Publication feeds

| Feed | Installer and manifest | Published by |
|---|---|---|
| Release | Root Pages path and `manifest.json` | Manual build dispatch with `release:true`; exact-source version tag and GitHub Release |
| Development | `dev/` and `dev/manifest.json` | Firmware-relevant `main` pushes; no version tag/Release |

Dev versions use `<next-release>-dev.<n>`. A saved channel follows one feed; switching from dev to the
preceding stable release is an explicit downgrade confirmation, not an automatic cross-feed update.
Each feed also has public `artifacts.json` and bounded `changelog.json`. Artifact provenance binds
source, target, version, application SHA and signing identity. Notes select only squash subjects
whose Conventional Commits type the generator publishes (PR titles, see CONTRIBUTING.md); a version
without one gets a generic line. Notes do not authorize installation. No private detail belongs in
selected commit subjects.
Equal-version resume requires the original source and every original offered byte, including
signature, artifact index and changelog; a rebuild of the same source cannot substitute for them.
Recover the original handoff or use the next version. The authorized `$deploy-prod` chain handles
confirmed cumulative changelog capacity exhaustion through its release-baseline handoff.

The signing job has read-only repository permission. The publisher has write permission, no signing
key and revalidates the handoff. Manual release dispatch skips the mechanical PR suite and does one
signed build/publication. It has no board inventory, self-hosted hardware job or acceptance gate and
contacts no device. Review/CI, published binary/signature, device injection, probation, API and rendered
UI evidence remain distinct.

### CI checkout and publication cost

For ordinary merges, the signed dev build starts after the local check receipt matches the squash
tree and first parent; see the
[Renovate runner-pin exception](../CONTRIBUTING.md#pull-requests). The signing job builds the
exact `main` commit. CI/release contracts own provenance, signing, stack-budget, reproducibility,
readback and OTA selftests; the build-contract step adds only its distinct configuration-default and
size-report tests. Actual ELF and signed-artifact checks still run against each build. The publisher
verifies signatures, then its candidate gate validates the source-bound manifest, complete binary
inventory, installer plan and changelog once before mutation.

All four source checkouts retain complete commit history and tags; only `trusted_build` and
`publish` filter historical blobs (`blob:none`) while keeping the current source tree complete. The
local release suite hydrates the candidate and its first-parent tree, then uses
`prepare-ci-history.py` to load the historical HTTP deadline regression source before taking the
offline snapshot; missing source or a changed fixture read blocks local checks. PR and mechanical
checkouts remain unfiltered and remove persisted credentials. The publisher's `gh-pages` fetch
filters blobs too: version admission and changelog generation check path presence from the tree,
block if any listed feed blob is unreadable, and materialize every needed current file for exact
tree and public-byte verification.

Both feed publishers maintain one empty regular `.nojekyll` at branch root; an unsafe root marker
or local `dev/.nojekyll` blocks publication before the API call. GitHub Pages starts branch
deployments after the signed GraphQL commits. Dev readback waits for the exact manifest before
downloading all feed files and verifying their bytes and signature. Pages deployment and CDN
propagation overlap this wait; do not add Pages job durations to the main critical path. Measure
checkout, queue/startup, downloads, compilation, tests, signing, deployment and public readback
separately, and claim CI acceleration only after a comparable run of the published change.

### Local release checks

The native `pre-push` hook runs the repository's full mechanical suite and unsigned ESP32-S3
compile for maintainer pushes. It refreshes `origin/main` and checks the prospective merge tree in
private snapshots with `main` as first parent. Native runtime tests, host audits and release
contracts, and the ESP32-S3 build with Docker host checks run in three parallel groups on separate
checkouts (compiler and Docker host checks run sequentially within their group to limit contention).
Coverage includes the native test and the Ubuntu GCC 15 x86-64 branch profile. For UI-relevant
changes, headless Linux Chromium and WebKit start after all three groups finish so their work does
not skew UI timing measurements. Set `DAIKIN_RELEASE_BROWSER_DOCKER_CONTEXT` to a context on a
separate trusted Linux Docker engine when other workloads share the default engine; only the
browser phase uses it. See [host tooling and checks](../test/README.md).

To run the gate manually, use `make release-checks` (or
`scripts/agent-python.sh tools/release/push_checks.py "$(git rev-parse HEAD)"`) in a clean checkout.
Review fork code first and run it in a disposable environment without maintainer credentials: the
scripts run with the current user's permissions, so keep `origin` on the canonical repository and
fetch fork heads separately. Post the emitted `daikin-local-release-checks` line as a new PR comment
from the maintainer account as an assertion of a completed local run (24-hour window through merge).
Keep the original comment because signed publication verifies it against merge time.

Editing the PR description refreshes `gates` in `pr-policy.yml`, which validates the comment author,
head, current `main`, merge tree, 24-hour window and completed review records, while `build` in
`build.yml` reports the admission verdict. Use the canonical synchronous merge command, which
rechecks the receipt immediately before merging (a green GitHub check can outlive the receipt
window, and signed publication—including manual stable publication—requires a receipt valid at
merge time). The protected policy's
[Renovate runner-pin exception](../CONTRIBUTING.md#pull-requests) needs no local receipt because
the pin sits outside firmware inputs; when publishing from such a `main` tip, the signer re-attests
each intervening pin-only change and verifies the preceding source receipt.

### First Pages publication

1. Bootstrap `gh-pages` as a reviewed signed orphan commit. The publisher refuses to invent a missing
   branch or create an unsigned initial commit.
2. Select **Settings → Pages → Deploy from a branch → gh-pages → /(root)**. The publisher updates
   that branch; selecting GitHub Actions as the source does not serve this branch-based workflow.
3. Trigger an authorized build dispatch. Leave release off for dev; setting `release:true` explicitly
   publishes the root feed, tag and Release.

Subsequent Pages commits use expected-head concurrency and must have a verified GitHub signature.
Release root and dev can be published independently. The Pages site is public even with private
repository source; tags/Releases retain repository visibility. Before making source public, inspect
existing private issues/comments, enable private vulnerability reporting and verify the report workflow.
Never include private inventory, logs, coredumps or signing material in published artifacts.

## Signed USB bootstrap or recovery

Ordinary private-inventory bench delivery uses OTA. Signed USB is also permitted for the explicitly
requested pre-merge test of an exact clean local head on the bench through `$flash-esp32`'s
pre-merge bench test rules. That test is separate from artifact delivery and does not publish a feed.
Production USB remains bootstrap/recovery only; older OTA handshakes and partition-table migration
need that separate authorization. macOS Docker does not pass USB through; detect the host port with host
`esptool`. Never infer board identity or pins from a successful build.

Before every flash:

1. Obtain the reviewed signed app/bundle for the intended source, version and ESP32-S3 target.
2. Verify the application with the repository guard:

   ```bash
   scripts/require-signed.sh build/daikin-altherma-esp32.bin
   ```

3. Use the exact bundle's reviewed flash plan. Ordinary `@flash_args` writes separate parts around
   NVS; from that bundle's `build/` directory, the host command is:

   ```bash
   esptool --chip esp32s3 -p <detected-port> write-flash "@flash_args"
   ```

   (Use `write_flash` on esptool 4.x.)

A local compile requires separately authorized offline signing first. Agents may pass the key by
path only to the direct signing invocation; never inspect, copy or wrap it with unrelated work.
A full flash rewrites bootloader/table/otadata, so it has no previous-slot rollback promise even
when NVS is preserved. Confirm signature/build identity and recovery state after injection.

| Installation choice | Data effect |
|---|---|
| Published sparse Web Serial parts, **Flash** | Leaves NVS and flash history untouched |
| Ordinary separate `flash_args` | Leaves `nvs@0x9000` untouched; verify the exact plan before use |
| Browser **Clean flash** | Deliberate whole-chip factory reset |
| Published `-merged.bin` at `0x0` | Manual factory-reset image; gap padding overwrites NVS |
| Recovery button held 5 seconds | Starts a reset when History is ready; keeping the stated board hardware is best effort. See the [recovery button contract](BOARDS.md#recovery-button) for data and failure details. |

For an explicitly requested manual factory-reset flash of a verified official merged image:

```bash
esptool --chip esp32s3 -p <detected-port> write-flash 0x0 \
  daikin-altherma-esp32-<version>-merged.bin
```

NVS erasure, partition writes and factory reset require their own authorization and appropriate
backup. Do not move/resize NVS. The official 8 MiB table retains existing NVS/coredump/OTA addresses
and places history at `0x400000`; an older table needs one signed USB/Web Serial reflash because OTA
cannot deliver a table. An older firmware may refuse a newer config blob; that is not evidence that
stored configuration was erased.

## Local dev OTA tests

An explicitly requested local test sends a locally built, signed application directly via
`POST /ota/upload` to any requested board (`bench`, `production`, or an explicit board IP/hostname).
The target must already have its saved release channel set to `dev`; the upload never changes that
setting. Changing the channel requires a separate explicit request. MCP's read-only `get_ota_info`
describes the endpoint and its availability; discovering it does not authorize a write.

Build the intended checkout with the pinned ESP32-S3 Docker toolchain. Reuse `build/local-ota` for
incremental builds; use a fresh directory and its own `SDKCONFIG` path when testing changes to
`sdkconfig.defaults` or the toolchain. Sign to a unique `.bin` file using the host key-by-path
procedure in [`$flash-esp32`](../.agents/skills/flash-esp32/SKILL.md). Replace `attempt-id` with a
unique name and run these as separate commands:

```bash
scripts/idf-docker.sh idf.py -B build/local-ota -D IDF_TARGET=esp32s3 -D SDKCONFIG=/project/build/local-ota/sdkconfig build
espsecure sign-data --version 2 --keyfile "$OTA_SIGNING_KEY_FILE" --output build/local-ota/signed-attempt-id.bin build/local-ota/daikin-altherma-esp32.bin
shasum -a 256 build/local-ota/signed-attempt-id.bin
```

Run the uploader directly, passing `bench`, `production`, or the target board's IP/hostname (add
`--expected-mac '<AA:BB:CC:DD:EE:FF>'` when binding MAC explicitly or when targeting the shared
`daikin-altherma-esp32.local` mDNS name), the absolute signed image path and its printed SHA-256:

```bash
scripts/dev-ota-upload.py --target '<bench|production|ip-or-host>' --image /absolute/path/signed-attempt-id.bin --expected-app-sha256 '<64 lowercase hex>' --execute
```

No source receipt, test suite, format or stack audit, review, commit or published build is
required for local OTA. Boards addressed by IP/hostname do not require a local `production-ota.json`
inventory file: preflight reads and pins the board's live MAC across reboot (while still applying
production health rules automatically if a local inventory identifies that host or MAC as
`production`). Non-production boards bootstrapped over USB may lack a rollback record before their
first OTA. Omit `--execute` for a read-only preflight.
An exclusive `.upload-attempt` marker is recorded beside the signed file and a private upload journal
is retained; one failed, timed-out or lost upload response is never permission to resend — inspect
`/ota/status` and device health read-only first. See [API.md](API.md#ota-operation-contract) for the
binary HTTP contract. Run the applicable repository checks before pushing; PR reviews and CI still
apply before merge.

After upload, verify the actual boot, rollback/safe-mode state, heap/stack, source connectivity and
requested behavior. An unwired bench or desk board does not provide X10A evidence. The observer must
see `pending_verify` followed by `valid` within one distinct boot; seeing only `valid` cannot exclude
a same-build rollback. A 200 response proves completed validation and boot selection, not probation
or plant behavior. Report this as a local test of the uploaded bytes. Official artifact delivery
retains the separate bench-first promotion chain below.

## Role-pinned OTA

Every official agent-run OTA promotion uses the **direct, unchained** `scripts/production-ota-gate.py`.
The explicitly authorized [local dev test](#local-dev-ota-tests) is a separate path. Promotion requires
a clean exact source tree, an official manifest, expected source/version/application SHA,
ESP32-S3 metadata, signature, range behavior and host contracts. Device targets come exclusively
from the local schema-versioned inventory, never a hostname argument:

```json
{
  "schema_version": 1,
  "bench": { "host": "<bench-host>", "mac": "<BENCH-MAC>" },
  "production": { "host": "<production-host>", "mac": "<PRODUCTION-MAC>" }
}
```

Its path is `$XDG_CONFIG_HOME/daikin-altherma-esp32/production-ota.json`, or below `~/.config`.
Roles must identify distinct devices. Inventory is private and untracked.

Default delivery targets `dev/manifest.json` and a `<next-release>-dev.<n>` version. An explicitly
requested stable Release delivery uses `https://0bu.github.io/daikin-altherma-esp32/manifest.json`
and `X.Y.Z` instead in the same command shapes below. Both require the target artifact's source to
match the clean runner `HEAD`; a gate change therefore needs a new publication from its reviewed,
merged source. A Release target also requires its exact source tag from the official GitHub remote.
Publication and device delivery remain separate authorizations.

The gate binds one check/update generation transiently to the chosen official feed and preserves
the device's saved dev or Release preference. Report the installed artifact feed separately from
that preference; installation does not change which feed future checks follow. Arbitrary URLs,
saved channel changes and production downgrade overrides are outside this path.

### Ordinary bench delivery

After the exact artifact is published, an explicitly authorized bench update uses:

```bash
scripts/production-ota-gate.py --manifest-url https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json --expected-source-sha <40-lowercase-hex-main-sha> --expected-version <dev-version> --expected-app-sha256 <64-lowercase-hex-app-sha256> --expected-current-version <bench-current-version> --confirm-bench bench --install-bench
```

This mode returns before constructing a production target or excursion leg. Before its single update
POST it requires the inventory MAC/current-version lease, current ELF, connected non-rollback network (WiFi or Ethernet),
unchanged saved channel, MQTT, no safe mode/fault/allocation skips and safe internal heap.

Acceptance requires the immediate successor operation generation, completed validation, positive
operation-local free/largest-block minima and at least 1 KiB OTA-stack reserve **before reboot**,
plus matching target version/ELF/MAC and software-reset reason. Immediately before pressure, the
exact image must still report `pending_verify` with rollback armed. Start three-minute
status/values/diag plus real manifest-TLS pressure within 120 seconds of boot (requiring stable
counters, recovered heap and MQTT), then confirm the same identity, monotonic stressed uptime and
`valid`/rollback-disarmed state within 150 seconds. Confirmation permits at most three expected
unwired X10A timeouts; the bench requires neither physical X10A nor a configured forecast on legacy
firmware.

Raw board probes wait for peer close within the original request deadline before completing and
journal the exact end sample before final pressure/counter/heap checks (peer close alone does not
prove TCP memory reclamation). Every pressure window (bench delivery, promotion round trip,
production and lab-HIL) requires busy-503s during the gate's own manifest TLS (`tls_busy_503`).
Legacy Weather evidence is required when the transaction pins its configuration, exercises a refresh
or attributes a refusal to it: for legacy firmware only, a `/values` 503 outside the gate's TLS
window counts as expected (`firmware_weather_busy_503`) only when its body is exactly
`network operation in progress` and a `/status` sample within ±1 second shows the board's own
Weather client fetching, bounded by `MAX_WEATHER_REFUSALS_PER_EPISODE` per fetch and
`MAX_WEATHER_REFUSALS_PER_WINDOW` per window. Any other refusal blocks. `status_schema_version:2`
requires the retired Weather object to be absent and issues no Weather refresh; HTTP, MQTT, X10A,
heap, stack and probation rules still apply. Each blocking error names any response text, window
time and last sampled uptime; rejected `/values` refusals also name why they were refused.

The sole old-writer exception is the gate's exact historical `1.0.2` version/ELF identity with an
absent OTA-stack field (numeric below-limit stack, missing validation/heap evidence or another
writer is refused, and the returned target still passes full health/pressure gates). That exception
does not apply to lab-HIL; the 105-second dwell and next accepted OTA start remain compatibility
evidence only for older stable release staging, not current bench acceptance.

### Production promotion

After the same artifact is healthy on the bench, separately authorized production promotion uses:

```bash
scripts/production-ota-gate.py --manifest-url https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json --expected-source-sha <40-lowercase-hex-main-sha> --expected-version <dev-version> --expected-app-sha256 <64-lowercase-hex-app-sha256> --expected-current-version <production-current-version> --confirm-production production --execute
```

The transaction has two stages:

1. **Bench full-download round trip.** A dev target takes a pinned official stable excursion and
   returns to dev; a stable target takes a pinned official dev excursion and returns to Release
   (for stable promotion, require a published official dev build from the exact same `main` source
   commit — whether pre-tag, minor/major-jump or post-tag `X.Y.(Z+1)-dev.0` — and keep both feeds
   frozen). Both signed binaries, their
   source/version/application SHAs and the stable tag (except the gate's exact signed historical
   stable excursion tuple) are verified; raw manifests remain bounded to 1024 bytes (matching the
   historical restore writer's ASCII/no-escape frame, with inventory in sibling `artifacts.json`).
   Rebind raw manifests before each write, preserve the saved channel and bind each check to its
   exact official feed. Download and validate the complete excursion under HTTP pressure, survive
   probation (waiting past pending-image probation before each replacement; the legacy return offer
   must remain continuously idle for three seconds before its restore write), restore the exact
   target, witness pending rollback, run three-minute pressure immediately and confirm the
   valid/disarmed image afterward.
2. **Production canary.** Before the sole production POST, observe two consecutive MQTT-connected
   samples within 15 seconds with stable old identity, uptime and live X10A (and idle Weather on
   legacy firmware), unchanged heap-restart, MQTT-skip, poll-skip and CRC counters, and X10A timeout
   delta within three. Bind the completed target check generation/feed/version/SHA, require
   successor generation, capture validation/heap/stack evidence, run three minutes of pressure
   (extended by any clock wait), then confirm an explicit valid/disarmed image with stable identity,
   uptime, counters and retained X10A MQTT.

**Do not publish either participating feed during this transaction:** the old release cannot retain
transient feed headers and its return reads the mutable dev path. Manifest drift, failed return,
pending image or bad bench pressure aborts before contacting production. Pressure readiness allows a
bounded MQTT reconnect window with at least 24 KiB free heap and a 16 KiB largest block, and must
start within 120 seconds of boot with unchanged uptime/counter guards.

Production pressure exercises manifest TLS via `/ota/check` alongside HTTP, MQTT and X10A; a
configured legacy target also receives a transient `POST /set_weather` refresh (preserving saved
configuration). Before the sole update POST, the gate pins the running status schema and legacy
Weather `configured` boolean; after reboot and transfer checks, any downgrade from schema 2 to the
legacy schema fails acceptance, the target schema stays fixed through pressure/probation, legacy
Weather configuration must match across boots, and schema 2 targets omit Weather checks.

Legacy targets with Weather configured require an exact non-zero requested, started, completed and
successful refresh token plus a success-counter advance (OTA serialization may defer the same
attempt). Only a completed `waiting/heap_headroom` refusal may wait until all pressure workers stop,
passively await two stable 48/20-KiB samples for at most 420 seconds, and issue one distinct retry
within 120 seconds with MQTT/X10A recovered and invariant uptime/counters/heap; a second refusal or
other failure blocks. A later idle fetch is never Weather TLS success under load, and streamed
snapshots require owner evidence rather than assumed simultaneity.

Because legacy firmware waits for SNTP before starting a Weather fetch, a pressure run requiring
Weather first probes while `ntp.synced: false` until the Weather client is idle (at most
`CLOCK_SYNC_WAIT_MAX_S`). The three-minute pressure window and sample minima scale with that wait
(recorded as `clock_wait_s`), while absolute bounds such as the three X10A timeouts do not; refusals
and MQTT gaps during the wait are judged outside that window, and a reboot, allocation failure or
unsynchronized timeout blocks. Without the board's report, the gate does not wait for the clock. A
clock wait can push TLS past probation commit (`kHealthBaseWindowS`, `main/ota_update.cpp`), in which
case the production canary claims no probation coverage.

The gate polls transfer status at a bounded 2 Hz with fixed-size reads and a one-second request
budget; only read-only GETs interrupted by reboot are retried, while malformed complete replies fail.
Version/ELF identity does not prove cryptographic readback of all running flash bytes.

### Abort and evidence

Do not wrap, chain, shorten or retry the gate command or its update POST; the admitted command is
one line with no backslash continuations, no compensating write follows failed acceptance, and a
staging command without `--execute` still writes the bench rather than acting as a read-only
preflight. Preserve failure evidence; later healthy samples never convert a failed transaction.

Leave contacted boards alone while the gate runs (competing UI/API checks, settings saves or legacy
Weather refreshes can resemble faults). A manifest check pauses X10A polling for its whole run,
including heap waits up to `kTransferHeadroomMaxAttempts` × `kHeadroomRetryDelay`
(`main/ota_update.cpp`). Once `last_ok_s` reaches `MQTT_X10A_OFFLINE_GRACE_S`
(`main/logic/mqtt_publish_gate.hpp`), `/status` reports X10A as lost ([API](API.md)) until the next
answering sweep; every X10A liveness or timeout-delta failure names `connected`, `values`,
`last_ok_s` and the timeout delta against baseline (silent buses raise the delta; paused polling
ages `last_ok_s` only).

Firmware predating production's busy/generation/artifact handshake fails before its POST and requires
separately authorized signed, NVS-preserving USB bootstrap (no timing-based fallback exists). This
gate creates no release. Report host/CI checks, signed artifact identity, each injection, pre-reboot
verifier/heap/stack, probation, API/source liveness, retained MQTT and rendered UI separately. The
private atomic receipt journal checkpoints before the sole POST and preserves completed stages and
elapsed times. The official gate reuses local host/contract results under
`~/.cache/daikin-altherma-esp32/release-checks/` for 24 hours on the same machine and account if
the published commit has the identical tree and first parent, otherwise rerunning both checks before
contacting hardware. Ambiguous responses leave execution unknown, pre-write journal failures block,
public output excludes device identifiers, complete status, topics, coordinates and raw errors, and
failure handling exits 2 without querying the device or retrying.

## Standalone lab-HIL

The destructive lab harness is independently authorized test work, never part of release, PR or
ordinary dev publication or an admitted agent command. Schema-3 root-owned policy plus protected
runner inventory pins a non-production board, distinct bootstrap identity/feed, leased candidate
HTTPS URLs and feed/power controllers (denying production identities). The harness has no signing key;
bytes, hashes, signatures and Range behavior are checked before contact, and controller URLs must be
canonical HTTPS without redirects, credentials or query/ambiguous paths.

A controller-owned non-renewable 80-second watchdog wraps rollback-armed installs: first prove
pending state and forced return to bootstrap with unchanged pins/profile/MQTT/channel; on the second
install, require exact candidate identity, completed validation, positive heap and at least 1 KiB
OTA-stack reserve within 45 seconds before releasing the watchdog, then observe 105-second health,
explicit valid/non-pending state and a cold power cycle with retained configuration/history. Before
any feed lease or OTA write, require a synchronized clock and two informative, dated X10A trend
canaries with older completed non-null cells; recapture them on the valid candidate before the cold
cycle and verify the same absolute five-minute buckets, units, values and explicit gaps under stable
boot/epoch, profile and link identities (180-second max wait each for acquisition and restore). Empty,
missing, changed or shifted history fails even if `history.persist` reports `power_cycle`; positive
restoration proves those cells were durable, since the API exposes no pre-write flash-commit counter.

Because the API rounds sample age differently from the journal at subsecond boundaries, an anchor
within six seconds (`HTTP_TIMEOUT_S + 1`) of either bucket edge is unavailable evidence (the
controller never shifts data to obtain a match). Device wall time across bootstrap, candidate and
cold snapshots must track elapsed host monotonic time within 12 seconds; clock discontinuities or
persistent ambiguity fail immediately without retry, and each canary requires variation or an existing
gap. The receipt records clock tolerance, exclusion and counts for the two trends without raw
timestamps or measurements; it proves neither all trends, completed diagnostic hours, physical sensor
truth nor (in host fixtures) a physical cold cycle.

Next, exercise the candidate's own writer through a verified bootstrap downgrade under another
watchdog, capture pre-reboot evidence, prove pending bootstrap, force rollback to the valid candidate,
and run combined HTTP/MQTT/X10A pressure with sampled stack limits and a fresh accepted offer. The
harness pins the bootstrap status schema at preflight and on both returns; the candidate may advance
the schema and must keep it across subsequent candidate boots (schema-3 inventory retains legacy
Weather requirements for older artifacts, while a schema-2 candidate omits only the retired Weather
settings and task from persistence and stack comparisons). Runner failure after candidate approval
still fails the test without promising automatic rollback, and one lab profile proves neither a
production plant nor all physical behavior.

## GitHub wrapper commands

Explicitly authorized GitHub mutations must use one of these exact noninteractive shapes (with literal arguments and no shell chaining):

1. **Canonical PR creation** (after pushing an `agent/<branch>` commit from a clean checkout):

   ```bash
   scripts/gh-with-git-credentials.sh \
     --repo github.com/0Bu/daikin-altherma-esp32 \
     pr create --head agent/<branch> --base main \
     --title '<title>' --body-file <absolute-physical-temp-path>/<reviewed-regular-file>
   ```

   `--body-file` must be an absolute physical regular non-symlinked path owned by the current user, without group/world write bits or secret-path components (for example `/private/tmp/review-body.md` on macOS).

2. **Canonical synchronous CAS merge** (after all applicable review records match the exact PR head):

   ```bash
   scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT \
     repos/0Bu/daikin-altherma-esp32/pulls/<numeric-pr>/merge \
     -f sha=<full-40-hex-head-sha> -f merge_method=squash
   ```

   `gh pr merge`, other REST/GraphQL mutations, and MCP merge, auto-merge, or queue-activation tools are blocked; static read-only REST GET/HEAD requests and read-only GraphQL queries remain allowed.

3. **Explicitly authorized repository ruleset update** (using native `gh` authentication):

   ```bash
   gh api --hostname github.com --method PUT \
     repos/0Bu/daikin-altherma-esp32/rulesets/<numeric-id> \
     --input <absolute-physical-temp-path>/ruleset.json
   ```

   Read the current ruleset first with `gh api --method GET` and verify afterward. `--input` must be a nonempty regular `.json` file up to 1 MiB at an absolute physical non-symlinked path owned by the user without hardlinks or group/world write permission.

## Crash evidence

Keep current redacted status/values/diagnostic evidence and the matching build id before any
explicitly authorized dump deletion. Obtain a raw dump only when needed and keep it private.
Decode with the matching unstripped ELF, not merely the same display version:

```bash
scripts/decode-coredump.sh coredump.bin app.elf.xz
```

The script uses the CI-pinned container, checks raw dump integrity and exactly one valid 72-byte
SDK ELF identity note before associating the matching artifact and starting GDB. Missing, short,
malformed, duplicate or mismatching identity invalidates interpretation; preserve private originals.
The operational status ELF prefix is nine characters, not full artifact verification. Matching ELF
cannot date the stored incident or prove it caused the current reset. Proven foreign dumps are
preserved at boot but suppressed from summary/download for that boot.
The xz wrapper does not alter the ELF bytes inside. RAM logs cannot establish prior
boots; an explicitly configured durable syslog collector can supply additional history.
