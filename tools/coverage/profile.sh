#!/usr/bin/env bash
# Select the exact branch-outcome inventory for the compiler execution environment.  Local profiles
# bind compiler family/major, the platform/packaging slug, and (on Linux) CPU architecture;
# authoritative GitHub hosted runners bind runner OS and image.  An unreviewed local or hosted
# environment deliberately selects a missing profile and fails closed instead of silently borrowing
# another packaging's or architecture's baseline.

coverage_branch_profile() {
    local family="$1" major="$2" github_actions="$3" runner_os="$4" image_os="$5"
    local arch="${6:-}"
    local runner_slug image_slug arch_slug="" profile

    case "$family" in gcc|clang) ;; *) return 2 ;; esac
    printf '%s' "$major" | grep -Eq '^[0-9]+$' || return 2
    if [ -n "$arch" ]; then
        case "$(printf '%s' "$arch" | tr '[:upper:]' '[:lower:]')" in
            arm64|aarch64) arch_slug="aarch64" ;;
            x86_64|amd64) arch_slug="x86_64" ;;
            *) return 2 ;;
        esac
    fi

    profile="${family}-${major}"
    if [ "$github_actions" = true ]; then
        runner_slug="$(printf '%s' "$runner_os" | tr '[:upper:]' '[:lower:]' |
            sed -E 's/[^a-z0-9._-]+/-/g; s/^-+//; s/-+$//')"
        image_slug="$(printf '%s' "$image_os" | tr '[:upper:]' '[:lower:]' |
            sed -E 's/[^a-z0-9._-]+/-/g; s/^-+//; s/-+$//')"
        [ -n "$runner_slug" ] && [ -n "$image_slug" ] || return 2
        profile="${profile}-github-${runner_slug}-${image_slug}"
    elif [ -n "$runner_os" ]; then
        runner_slug="$(printf '%s' "$runner_os" | tr '[:upper:]' '[:lower:]' |
            sed -E 's/[^a-z0-9._-]+/-/g; s/^-+//; s/-+$//')"
        [ -n "$runner_slug" ] || return 2
        if [ -n "$image_os" ]; then
            image_slug="$(printf '%s' "$image_os" | tr '[:upper:]' '[:lower:]' |
                sed -E 's/[^a-z0-9._-]+/-/g; s/^-+//; s/-+$//')"
            [ -n "$image_slug" ] || return 2
            profile="${profile}-${runner_slug}-${image_slug}"
        else
            profile="${profile}-${runner_slug}"
        fi
        if [ "$runner_slug" = linux ] && [ -n "$arch_slug" ]; then
            profile="${profile}-${arch_slug}"
        fi
    fi
    printf '%s\n' "$profile"
}
