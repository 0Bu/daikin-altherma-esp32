#!/usr/bin/env bash
# Verify the immutable npm source contract and exact locally-served esp-flasher-stub bytes.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
version=1.5.0
tarball_url="https://registry.npmjs.org/esp-flasher-stub/-/esp-flasher-stub-${version}.tgz"
expected_sri='sha512-EzT5sZXggqUB+yHeSPhKXKfmpzSaTtND7xbBEO19JTDnIfOhT6LA/yKYDmD12IDd6ZCGBpCb7pp15i3VXgqmNw=='
expected_stub_sha256=7b414c1efb473c724e5b62e8fa0785370111c407a7b1f70b3afe747a47390403
expected_apache_sha256=3caf7db4e38f3b3a5e6eb3d7004473188e03f2e18129a0da6289a02c012d7277
expected_mit_sha256=de9c9e7b2f939f909b27eea39630893885604c8cde7de4a822b53cb37d0036a0

vendor_dir="$repo_root/docs/vendor"
stub_json="$vendor_dir/esp-flasher-stub-${version}-esp32s3.json"
license_apache="$vendor_dir/esp-flasher-stub-${version}.LICENSE-APACHE"
license_mit="$vendor_dir/esp-flasher-stub-${version}.LICENSE-MIT"
flasher_mjs="$repo_root/docs/esp-serial-flasher.mjs"
index_html="$repo_root/docs/index.html"
build_pages="$repo_root/scripts/build-pages.sh"
verify_published="$repo_root/scripts/verify-published-artifacts.py"
notices="$repo_root/THIRD_PARTY_NOTICES.md"

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

for path in "$stub_json" "$license_apache" "$license_mit" "$flasher_mjs" "$index_html" "$build_pages" "$verify_published" "$notices"; do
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

grep -Fq "stubPath: \"./esp-flasher-stub-${version}-esp32s3.json\"" "$index_html" || {
  echo "docs/index.html does not pin stubPath ./esp-flasher-stub-${version}-esp32s3.json" >&2; exit 1;
}
grep -Fq "stubSha256: \"${expected_stub_sha256}\"" "$index_html" || {
  echo "docs/index.html does not pin stubSha256 ${expected_stub_sha256}" >&2; exit 1;
}
grep -Fq "href=\"./esp-flasher-stub-${version}.LICENSE-APACHE\"" "$index_html" || {
  echo "docs/index.html does not link esp-flasher-stub-${version}.LICENSE-APACHE" >&2; exit 1;
}
grep -Fq "href=\"./esp-flasher-stub-${version}.LICENSE-MIT\"" "$index_html" || {
  echo "docs/index.html does not link esp-flasher-stub-${version}.LICENSE-MIT" >&2; exit 1;
}
if grep -Fq "esptool-js" "$index_html"; then
  echo "docs/index.html must not reference esptool-js" >&2; exit 1;
fi
if grep -Fq "./vendor/" "$flasher_mjs"; then
  echo "docs/esp-serial-flasher.mjs must not hardcode ./vendor/ paths" >&2; exit 1;
fi
if grep -Fq "esptool-js" "$flasher_mjs"; then
  echo "docs/esp-serial-flasher.mjs must not reference esptool-js" >&2; exit 1;
fi
grep -Fq "cp docs/index.html docs/serial-port-release.mjs docs/esp-serial-flasher.mjs docs/web-installer.mjs \"\$OUT/\"" "$build_pages" || {
  echo "scripts/build-pages.sh does not copy docs/esp-serial-flasher.mjs flat" >&2; exit 1;
}
grep -Fq "cp docs/vendor/esp-flasher-stub-${version}-esp32s3.json docs/vendor/esp-flasher-stub-${version}.LICENSE-APACHE docs/vendor/esp-flasher-stub-${version}.LICENSE-MIT \"\$OUT/\"" "$build_pages" || {
  echo "scripts/build-pages.sh does not copy esp-flasher-stub ${version} files flat" >&2; exit 1;
}
for required_file in \
  "esp-serial-flasher.mjs" \
  "esp-flasher-stub-${version}-esp32s3.json" \
  "esp-flasher-stub-${version}.LICENSE-APACHE" \
  "esp-flasher-stub-${version}.LICENSE-MIT"; do
  grep -Fq "\"${required_file}\"" "$verify_published" || {
    echo "scripts/verify-published-artifacts.py missing required file ${required_file}" >&2; exit 1;
  }
done
grep -Fq "[\`esp-flasher-stub\`](https://github.com/espressif/esp-flasher-stub) ${version}" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing esp-flasher-stub ${version} entry" >&2; exit 1;
}
grep -Fq "Tarball integrity: ${expected_sri}" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing pinned esp-flasher-stub SRI" >&2; exit 1;
}
grep -Fq "Stub esp32s3.json SHA-256: ${expected_stub_sha256}" "$notices" || {
  echo "THIRD_PARTY_NOTICES.md missing pinned esp32s3.json SHA-256" >&2; exit 1;
}

case "${1:-}" in
  "") ;;
  --source)
    command -v curl >/dev/null 2>&1 || { echo "curl required for --source" >&2; exit 1; }
    command -v openssl >/dev/null 2>&1 || { echo "openssl required for --source" >&2; exit 1; }
    temp="$(mktemp -d)"
    trap 'rm -rf "$temp"' EXIT
    curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors --connect-timeout 10 --max-time 45 "$tarball_url" -o "$temp/stub.tgz"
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
    ;;
  *) echo "usage: verify-vendored-stub.sh [--source]" >&2; exit 2 ;;
esac

echo "vendored esp-flasher-stub $version (esp32s3): PASS"
