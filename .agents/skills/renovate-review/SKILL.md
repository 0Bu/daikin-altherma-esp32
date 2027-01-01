---
name: renovate-review
description: Review a Renovate dependency PR and merge only when the user explicitly requests it after validation. The two tracked firmware dependencies (esp-flasher-stub and espressif/idf) are never auto-merged because a green build cannot prove hardware behavior. Use when a Renovate PR needs review or an explicitly authorized merge.
---

# renovate-review

## Authorization boundary

Read-only by default (see [AGENTS.md](../../../AGENTS.md#authorization-boundary)). Updating dependencies, lockfiles, or PR state requires explicit authorization.

## Step 0 — pin the baseline

Record `git rev-parse HEAD`, comparison base, and `git status --short`; verify checkout matches the exact PR head and fail fast on divergence.

## 1. Classify the PR from its diff

```bash
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr diff <N> --name-only
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr checks <N>
```

| Changed | Dependency | Requirement |
|---|---|---|
| `docs/index.html` (`stubPath: "./esp-flasher-stub-*-esp32s3.json"`) | `esp-flasher-stub` | §2 — vendor stub + dual licenses + real Web Serial flash |
| `esp-idf-toolchain.txt` | `espressif/idf` | §3 — mirror to GHCR + clean lock/build + running board |
| Runner pin in `.github/workflows/renovate.yaml` | `renovatebot/github-action` | Protected-base CI attests exact pin-line patch -> GitHub-native automerge without human records |
| Other GitHub Actions | Other actions | Ordinary human review records and manual CAS merge |

Authority lives in `.github/renovate.json` (`matchManagers: ["github-actions"]` + `matchDepNames: ["renovatebot/github-action"]`, including semantic runner bumps). Protected-base `pr-policy.yml` rejects missing/partial context, tags, renamed actions, mixed edits, forks, extra commits, or identity mismatches.

## 2. `esp-flasher-stub` — browser installer

Renovate updates only `stubPath` in `docs/index.html`; vendor the new stub and dual licenses first: download the npm tarball, verify `dist.integrity` SHA-512, copy `package/stubs/esp32s3.json` -> `docs/vendor/esp-flasher-stub-<new>-esp32s3.json`, `package/LICENSE-APACHE` -> `docs/vendor/esp-flasher-stub-<new>.LICENSE-APACHE`, and `package/LICENSE-MIT` -> `docs/vendor/esp-flasher-stub-<new>.LICENSE-MIT`, delete the old triple, and update pinned version/hashes/filenames in `scripts/verify-vendored-stub.sh`, `docs/index.html` (`stubSha256` and footer links), `scripts/build-pages.sh`, `scripts/verify-published-artifacts.py`, `THIRD_PARTY_NOTICES.md`, `scripts/run-ci-release-contract-tests.sh`, `test/esp_serial_flasher.test.mjs`, `test/web_installer.test.mjs`, and `tools/release/` tests.

Nothing automated tests the electrical flash path (`WebSerialTransport` open/read/reset/release/disconnect, `EspSerialFlasher.readFlash()` 256-byte reads with `maxInFlight: 1`, sparse compressed `writeFlash()`, and `after("hard_reset")` over native USB-Serial/JTAG and USB-UART).

### 2.1 Verify the npm tarball and protocol contract outside the repo

```bash
scripts/verify-vendored-stub.sh --source
review_tmp="$(mktemp -d "${TMPDIR:-/tmp}/daikin-renovate-review.XXXXXX")"
for v in <old> <new>; do
  mkdir -p "$review_tmp/$v"
  curl -sSL "https://registry.npmjs.org/esp-flasher-stub/-/esp-flasher-stub-$v.tgz" | tar xz -C "$review_tmp/$v"
done
diff -u "$review_tmp/<old>/package/stubs/esp32s3.json" "$review_tmp/<new>/package/stubs/esp32s3.json"
```

Verify the `esp32s3.json` payload shape (`entry`, `text_start`, `data_start`, `text`, `data`), `OHAI` greeting, sync/command responses, `ESP_READ_FLASH` ACK framing and trailing MD5, `ESP_ERASE_FLASH`, and `ESP_FLASH_DEFL_*` behavior, then run `node --test test/esp_serial_flasher.test.mjs test/web_installer.test.mjs`.

### 2.2 Pre-merge flash boundary

PR CI is **compile-only** (no signing key, no PR preview installer, no flashable artifact). Pre-merge USB flashing requires an explicit `$flash-esp32` request (`bench` or named board), built locally and signed via unchained `espsecure sign-data` (`AGENTS.md`). Never fabricate a one-part `ota_0` browser shortcut (`otadata` may select `ota_1`, and bootloader/partition parts interact with the stub flasher). Report pre-merge browser hardware evidence as unavailable (post-merge dev flashing cannot be backdated).

## 3. `espressif/idf` — toolchain

`scripts/idf-docker.sh` pins the GHCR mirror image from `esp-idf-toolchain.txt`. Mirror any bumped `<tag>@sha256:<digest>` to `ghcr.io/0bu/idf` (`scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 workflow run mirror-idf-image.yml -f pin='<tag>@sha256:<digest>'`) so PR CI can pull it. `ci-build-all.sh` fails if configuration rewrites `dependencies.lock`, so an IDF pin bump needs matching lock resolution. Only after explicit branch-edit authorization, regenerate in a clean dedicated worktree (never touch user `build/` or `sdkconfig`):

```bash
scripts/idf-docker.sh idf.py -B build-renovate update-dependencies
git diff -- dependencies.lock main/idf_component.yml
scripts/idf-docker.sh idf.py -B build-renovate build
scripts/run-mock-tests.sh && scripts/run-domain-audit.sh
```

Otherwise report the missing lockfile update as a blocking finding. Check any Renovate major-bump migration guide in the PR body. Hardware validation requires explicit `$flash-esp32` authorization followed by `$device-triage` (WiFi, MQTT, X10A, heap); otherwise report missing hardware evidence.

## 4. Merging

Derive applicable gates from [`tools/agent-hooks/require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh). For non-exempt PRs, only edit the PR body when separately authorized (append boxes/stamps to Renovate's body), and merge only when explicitly requested with all gates/CI green via [`docs/MAINTENANCE.md`](../../../docs/MAINTENANCE.md#github-wrapper-commands):

```bash
scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT \
  repos/0Bu/daikin-altherma-esp32/pulls/<number>/merge \
  -f sha=<full-current-head-sha> -f merge_method=squash
```

## 4b. Self-analysis and review audit

1. **Eligibility:** Confirm whether the PR qualifies for the CI-attested Renovate runner pin-line exception or requires manual review and hardware validation.
2. **Lockfile & workspace purity:** Confirm clean `dependencies.lock` regeneration (no trailing edits or stray `build-renovate/`, `dist/`, `_site/` files).
3. **Stamp integrity:** Confirm every applied stamp uses bare `git rev-parse --short=12 HEAD` of the exact current commit.

## Notes
- Manifest/heredoc changes in `ci-build-all.sh` are firmware-adjacent—run full gates.
- Leave Renovate's rebase checkbox untouched; a Renovate rebase invalidates prior stamps.
- Record whether the validation board had a live X10A source connected (all-timeout on an unconnected bench does not prove X10A compatibility).
