#!/usr/bin/env bash
# Verify the immutable npm source contract and exact locally-served esp-flasher-stub bytes.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
verify_source=0
if [[ $# -eq 0 ]]; then
  verify_source=0
elif [[ $# -eq 1 && "$1" == "--source" ]]; then
  verify_source=1
else
  echo "usage: verify-vendored-stub.sh [--source]" >&2
  exit 2
fi
version=2.2.0
tarball_url="https://registry.npmjs.org/esp-flasher-stub/-/esp-flasher-stub-${version}.tgz"
expected_sri='sha512-bkoFZf/BJV9cYqZdP4T+ktzGlMr6Y0OpMWEHkhL7BCLqrzjA7pve4PXASIRyYWQlMm7RHkKdrULyrEBJB+llaw=='
expected_stub_sha256=02363c2674ee9d8df3d2087ae3e68a3090b6cba14fa85c7c75c78c5d11e97ede
expected_apache_sha256=3caf7db4e38f3b3a5e6eb3d7004473188e03f2e18129a0da6289a02c012d7277
expected_mit_sha256=de9c9e7b2f939f909b27eea39630893885604c8cde7de4a822b53cb37d0036a0

vendor_dir="$repo_root/docs/vendor"
stub_json="$vendor_dir/esp-flasher-stub-${version}-esp32s3.json"
license_apache="$vendor_dir/esp-flasher-stub-${version}.LICENSE-APACHE"
license_mit="$vendor_dir/esp-flasher-stub-${version}.LICENSE-MIT"
flasher_mjs="$repo_root/docs/esp-serial-flasher.mjs"
improv_serial_mjs="$repo_root/docs/improv-serial.mjs"
web_installer_mjs="$repo_root/docs/web-installer.mjs"
port_release_mjs="$repo_root/docs/serial-port-release.mjs"
index_html="$repo_root/docs/index.html"
build_pages="$repo_root/scripts/build-pages.sh"
verify_published="$repo_root/scripts/verify-published-artifacts.py"
notices="$repo_root/THIRD_PARTY_NOTICES.md"

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

[[ -d "$vendor_dir" && ! -L "$vendor_dir" ]] || { echo "missing/unsafe vendor directory: $vendor_dir" >&2; exit 1; }

for path in \
  "$stub_json" "$license_apache" "$license_mit" \
  "$flasher_mjs" "$improv_serial_mjs" "$web_installer_mjs" "$port_release_mjs" \
  "$index_html" "$build_pages" "$verify_published" "$notices"; do
  [[ -f "$path" && ! -L "$path" ]] || { echo "missing/unsafe vendored file: $path" >&2; exit 1; }
done

[[ "$(sha256 "$stub_json")" == "$expected_stub_sha256" ]] || {
  echo "vendored esp-flasher-stub esp32s3.json hash mismatch" >&2; exit 1;
}
[[ "$(sha256 "$license_apache")" == "$expected_apache_sha256" ]] || {
  echo "vendored esp-flasher-stub LICENSE-APACHE hash mismatch" >&2; exit 1;
}
[[ "$(sha256 "$license_mit")" == "$expected_mit_sha256" ]] || {
  echo "vendored esp-flasher-stub LICENSE-MIT hash mismatch" >&2; exit 1;
}

# Require the exact pinned esp-flasher-stub triple and reject stray or leftover esptool-js files.
expected_vendor_files="$(printf '%s\n' \
  "esp-flasher-stub-${version}-esp32s3.json" \
  "esp-flasher-stub-${version}.LICENSE-APACHE" \
  "esp-flasher-stub-${version}.LICENSE-MIT" | LC_ALL=C sort)"
actual_vendor_files="$(find "$vendor_dir" -mindepth 1 -maxdepth 1 -exec basename {} \; | LC_ALL=C sort)"
[[ "$actual_vendor_files" == "$expected_vendor_files" ]] || {
  echo "unexpected files in docs/vendor:" >&2
  printf '%s\n' "$actual_vendor_files" >&2
  exit 1;
}

version_re="${version//./\\.}"
grep -Eq "^[[:space:]]*stubPath:[[:space:]]*\"\\./esp-flasher-stub-${version_re}-esp32s3\\.json\",?[[:space:]]*$" "$index_html" || {
  echo "docs/index.html does not pin stubPath ./esp-flasher-stub-${version}-esp32s3.json" >&2; exit 1;
}
grep -Eq "^[[:space:]]*stubSha256:[[:space:]]*\"${expected_stub_sha256}\",?[[:space:]]*$" "$index_html" || {
  echo "docs/index.html does not pin stubSha256 ${expected_stub_sha256}" >&2; exit 1;
}
grep -Fq "href=\"./esp-flasher-stub-${version}.LICENSE-APACHE\"" "$index_html" || {
  echo "docs/index.html does not link esp-flasher-stub-${version}.LICENSE-APACHE" >&2; exit 1;
}
grep -Fq "href=\"./esp-flasher-stub-${version}.LICENSE-MIT\"" "$index_html" || {
  echo "docs/index.html does not link esp-flasher-stub-${version}.LICENSE-MIT" >&2; exit 1;
}
for browser_file in "$index_html" "$flasher_mjs" "$improv_serial_mjs" "$web_installer_mjs" "$port_release_mjs"; do
  if grep -Fq "esptool-js" "$browser_file"; then
    echo "$browser_file must not reference esptool-js" >&2; exit 1;
  fi
done
for module_file in "$flasher_mjs" "$improv_serial_mjs" "$web_installer_mjs" "$port_release_mjs"; do
  if grep -Fq "./vendor/" "$module_file"; then
    echo "$module_file must not hardcode ./vendor/ paths" >&2; exit 1;
  fi
done
grep -Eq "^[[:space:]]*cp docs/index\\.html docs/serial-port-release\\.mjs docs/esp-serial-flasher\\.mjs docs/improv-serial\\.mjs docs/web-installer\\.mjs \"\\\$OUT/\"[[:space:]]*$" "$build_pages" || {
  echo "scripts/build-pages.sh does not copy docs/esp-serial-flasher.mjs flat" >&2; exit 1;
}
grep -Eq "^[[:space:]]*cp docs/vendor/esp-flasher-stub-${version_re}-esp32s3\\.json docs/vendor/esp-flasher-stub-${version_re}\\.LICENSE-APACHE docs/vendor/esp-flasher-stub-${version_re}\\.LICENSE-MIT \"\\\$OUT/\"[[:space:]]*$" "$build_pages" || {
  echo "scripts/build-pages.sh does not copy esp-flasher-stub ${version} files flat" >&2; exit 1;
}
python3 - "$verify_published" "$version" <<'PY'
import ast
import sys
from pathlib import Path

path = Path(sys.argv[1])
version = sys.argv[2]
required = {
    "esp-serial-flasher.mjs",
    f"esp-flasher-stub-{version}-esp32s3.json",
    f"esp-flasher-stub-{version}.LICENSE-APACHE",
    f"esp-flasher-stub-{version}.LICENSE-MIT",
}
tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
actual = None
for node in tree.body:
    if isinstance(node, ast.Assign):
        for target in node.targets:
            if isinstance(target, ast.Name) and target.id == "REQUIRED_SITE_FILES":
                actual = ast.literal_eval(node.value)
                break
if not isinstance(actual, set):
    sys.exit("scripts/verify-published-artifacts.py missing REQUIRED_SITE_FILES set")
missing = sorted(required - actual)
if missing:
    sys.exit(f"scripts/verify-published-artifacts.py missing required files: {', '.join(missing)}")
PY
grep -Fq "[\`esp-flasher-stub\`](https://github.com/espressif/esp-flasher-stub) ${version}" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing esp-flasher-stub ${version} entry" >&2; exit 1;
}
grep -Fq "Apache-2.0 OR MIT" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing Apache-2.0 OR MIT license notice" >&2; exit 1;
}
grep -Fq "docs/vendor/esp-flasher-stub-${version}.LICENSE-APACHE" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing LICENSE-APACHE notice link" >&2; exit 1;
}
grep -Fq "docs/vendor/esp-flasher-stub-${version}.LICENSE-MIT" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing LICENSE-MIT notice link" >&2; exit 1;
}
grep -Fq "Source: \`${tarball_url}\`" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing pinned npm tarball Source URL" >&2; exit 1;
}
grep -Fq "Tarball integrity: ${expected_sri}" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing pinned esp-flasher-stub SRI" >&2; exit 1;
}
grep -Fq "Stub esp32s3.json SHA-256: ${expected_stub_sha256}" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing pinned esp32s3.json SHA-256" >&2; exit 1;
}

if [[ "$verify_source" -eq 1 ]]; then
  command -v curl >/dev/null 2>&1 || { echo "curl required for --source" >&2; exit 1; }
  command -v openssl >/dev/null 2>&1 || { echo "openssl required for --source" >&2; exit 1; }
  temp="$(mktemp -d)"
  trap 'rm -rf "$temp"' EXIT
  curl -fsSL --proto =https --proto-redir =https --max-filesize 2097152 \
    --retry 3 --retry-delay 2 --retry-all-errors --connect-timeout 10 --max-time 45 \
    "$tarball_url" -o "$temp/stub.tgz"
  got_sri="sha512-$(openssl dgst -sha512 -binary "$temp/stub.tgz" | openssl base64 -A)"
  [[ "$got_sri" == "$expected_sri" ]] || {
    echo "esp-flasher-stub tarball SRI mismatch: expected $expected_sri, got $got_sri" >&2; exit 1;
  }
  tar -xOf "$temp/stub.tgz" package/stubs/esp32s3.json > "$temp/esp32s3.json"
  tar -xOf "$temp/stub.tgz" package/LICENSE-APACHE > "$temp/LICENSE-APACHE"
  tar -xOf "$temp/stub.tgz" package/LICENSE-MIT > "$temp/LICENSE-MIT"
  cmp "$temp/esp32s3.json" "$stub_json" || { echo "vendored esp32s3.json differs from npm tarball" >&2; exit 1; }
  cmp "$temp/LICENSE-APACHE" "$license_apache" || { echo "vendored LICENSE-APACHE differs from npm tarball" >&2; exit 1; }
  cmp "$temp/LICENSE-MIT" "$license_mit" || { echo "vendored LICENSE-MIT differs from npm tarball" >&2; exit 1; }
fi

echo "vendored esp-flasher-stub $version (esp32s3): PASS"
