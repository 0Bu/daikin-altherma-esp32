#!/usr/bin/env bash
# Run any command in the SAME ESP-IDF Docker image CI uses — so local build/debug never drifts
# from CI. The tag and immutable digest are read at runtime from the single source of truth,
# esp-idf-toolchain.txt (kept current by Renovate). When that bumps, the next build here auto-pulls
# the matching GHCR mirror image.
#
# There is no local ESP-IDF install — this wrapper is the only build path. Flashing still happens
# on the HOST with `esptool` (Docker Desktop on macOS has no USB passthrough).
#
# Usage:
#   scripts/idf-docker.sh idf.py build                 # target comes from sdkconfig.defaults
#   scripts/idf-docker.sh idf.py menuconfig            # interactive (-it auto)
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Read the pin through the shared reader — CI derives its ccache key from the SAME script, so the
# image this builds in and the cache that build is served cannot key on different versions.
idf_image_version="$("$repo_root/scripts/idf-version.sh" --image-version)"
image="$("$repo_root/scripts/idf-version.sh" --image)"
echo "idf-docker: using ${image} (from esp-idf-toolchain.txt)" >&2
if [ "${1:-}" = "--with-host-tests" ]; then
  shift
  # Match the compile-only CI environment, keeping the additional tools in one cached image.
  recipe="$repo_root/tools/release/LocalBuild.Dockerfile"
  base_id="$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null || true)"
  if [ -z "$base_id" ]; then
    docker pull "$image"
    base_id="$(docker image inspect --format '{{.Id}}' "$image")"
  fi
  recipe_hash="$(git hash-object -- "$recipe")"
  base_tag="${base_id#sha256:}"
  image="daikin-altherma-esp32-idf-tests:${base_tag:0:16}-${recipe_hash}"
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    docker build --quiet --build-arg "IDF_IMAGE_VERSION=$idf_image_version" --tag "$image" - < "$recipe"
  fi
fi

tty_flags=()
if [ -t 0 ] && [ -t 1 ]; then tty_flags=(-it); fi

cache_enabled=true
case "${CCACHE_DISABLE:-0}" in
  0|''|false|FALSE|no|NO|off|OFF) ;;
  *) cache_enabled=false ;;
esac
case "${IDF_CCACHE_ENABLE:-1}" in
  0|false|FALSE|no|NO|off|OFF) cache_enabled=false ;;
esac
case "${DAIKIN_IDF_CCACHE:-1}" in
  0|false|FALSE|no|NO|off|OFF) cache_enabled=false ;;
esac
for arg in "$@"; do
  case "$arg" in
    *--verify-reproducible*) cache_enabled=false ;;
  esac
done

prepare_private_cache_dir() {
  local dir="$1" label="$2" cur="$1"
  case "$dir" in
    /*) ;;
    *)
      echo "idf-docker: $label must be an absolute path: $dir" >&2
      exit 2 ;;
  esac
  case "/$dir/" in
    */../*)
      echo "idf-docker: $label must not contain '..': $dir" >&2
      exit 2 ;;
  esac
  while [ "$cur" != "/" ] && [ -n "$cur" ]; do
    if [ -L "$cur" ]; then
      case "$cur" in
        /tmp|/var|/etc) ;;
        *)
          echo "idf-docker: refusing symlinked $label path component: $cur" >&2
          exit 2 ;;
      esac
    fi
    cur="$(dirname -- "$cur")"
  done
  if [ -e "$dir" ] && [ ! -d "$dir" ]; then
    echo "idf-docker: $label exists and is not a directory: $dir" >&2
    exit 2
  fi
  (umask 077 && mkdir -p -- "$dir") || exit 2
  if [ ! -d "$dir" ] || [ -L "$dir" ] || [ ! -O "$dir" ] || [ ! -w "$dir" ]; then
    echo "idf-docker: $label must be an owned writable directory: $dir" >&2
    exit 2
  fi
  # GNU and BSD stat use different flags. Check existing paths without changing their mode.
  local mode
  mode="$(stat -c '%a' "$dir" 2>/dev/null || stat -f '%Lp' "$dir")" || exit 2
  if (( (8#$mode & 077) != 0 )); then
    echo "idf-docker: $label must be private (no group or other access): $dir" >&2
    exit 2
  fi
  if (( (8#$mode & 0700) != 0700 )); then
    echo "idf-docker: $label requires owner read, write and search permissions: $dir" >&2
    exit 2
  fi
}

resolved_cache_dir=""
resolve_cache_dir() {
  local explicit="$1" suffix="$2" label="$3" base=""
  resolved_cache_dir=""
  if [ -n "$explicit" ]; then
    prepare_private_cache_dir "$explicit" "$label"
    resolved_cache_dir="$explicit"
    return 0
  fi
  if [[ "${XDG_CACHE_HOME:-}" == /* ]]; then
    base="${XDG_CACHE_HOME%/}"
  elif [ -n "${HOME:-}" ]; then
    base="${HOME%/}/.cache"
  else
    return 1
  fi
  local target="${base}/daikin-altherma-esp32/${suffix}"
  prepare_private_cache_dir "$target" "$label"
  resolved_cache_dir="$target"
  return 0
}

cache_flags=()
if [ "$cache_enabled" = true ]; then
  if resolve_cache_dir "${DAIKIN_CCACHE_DIR:-}" "ccache" "ccache directory"; then
    ccache_host_dir="$resolved_cache_dir"
    cache_flags+=(
      -v "${ccache_host_dir}:/ccache"
      -e IDF_CCACHE_ENABLE=1
      -e CCACHE_DIR=/ccache
      -e "CCACHE_MAXSIZE=${CCACHE_MAXSIZE:-1.5G}"
      -e CCACHE_COMPILERCHECK=content
      -e CCACHE_BASEDIR=/project
    )
  fi
  if resolve_cache_dir "${DAIKIN_IDF_COMPONENT_CACHE_DIR:-}" "idf-components" "component cache directory"; then
    comp_host_dir="$resolved_cache_dir"
    cache_flags+=(
      -v "${comp_host_dir}:/idf-components"
      -e IDF_COMPONENT_CACHE_PATH=/idf-components
    )
  fi
else
  cache_flags+=(
    -e CCACHE_DISABLE=1
    -e IDF_CCACHE_ENABLE=0
  )
fi

exec docker run --rm ${tty_flags[@]+"${tty_flags[@]}"} \
  -v "$repo_root":/project -w /project \
  -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
  ${cache_flags[@]+"${cache_flags[@]}"} \
  "$image" "$@"
