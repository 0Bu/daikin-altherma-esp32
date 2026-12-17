#!/usr/bin/env bash
# Print the selected ESP-IDF version, tag@digest pin, or full GHCR image reference — the ONE
# shell reader of esp-idf-toolchain.txt.
#
# Usage:
#   scripts/idf-version.sh                  ->  v6.1.1
#   scripts/idf-version.sh --image-version  ->  v6.1.1@sha256:...
#   scripts/idf-version.sh --image          ->  ghcr.io/0bu/idf:v6.1.1@sha256:...
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
contract="$repo_root/esp-idf-toolchain.txt"
[ -f "$contract" ] || { echo "idf-version: $contract not found" >&2; exit 1; }

value="$(tr -d '[:space:]' < "$contract")"
if ! [[ "$value" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?@sha256:[0-9a-f]{64}$ ]]; then
  echo "idf-version: invalid toolchain contract in $contract" >&2
  exit 1
fi

case "${1:-}" in
  "")              printf '%s\n' "${value%%@*}" ;;
  --image-version) printf '%s\n' "$value" ;;
  --image)         printf 'ghcr.io/0bu/idf:%s\n' "$value" ;;
  *)               echo "usage: idf-version.sh [--image-version|--image]" >&2; exit 2 ;;
esac
