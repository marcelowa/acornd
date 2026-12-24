#!/usr/bin/env bash
# Select the build.yml jobs for one event and print them as GITHUB_OUTPUT lines.
#
# Pull requests are selective: changed paths choose a Linux desktop smoke build,
# Android, iOS, or both mobile builds, and labels can add targets or opt into a
# test pre-release. Push to main, v* tags and manual "all" dispatches run the
# full matrix; only tag releases publish a version release. The script is a pure
# function of its inputs so the workflow and the tests use the same rules.
set -euo pipefail

: "${EVENT_NAME:?EVENT_NAME is required}"

frontend=false
worker=false
gateway=false
linux_desktop=false
windows_desktop=false
macos_arm64=false
macos_intel=false
android=false
ios=false
publish=false

enable_desktop_smoke() {
  frontend=true
  linux_desktop=true
}

enable_android() {
  frontend=true
  android=true
}

enable_ios() {
  frontend=true
  ios=true
}

enable_full() {
  frontend=true
  worker=true
  gateway=true
  linux_desktop=true
  windows_desktop=true
  macos_arm64=true
  macos_intel=true
  android=true
  ios=true
}

any_build() {
  [ "$frontend" = true ] || [ "$worker" = true ] || [ "$gateway" = true ] ||
    [ "$linux_desktop" = true ] || [ "$windows_desktop" = true ] ||
    [ "$macos_arm64" = true ] || [ "$macos_intel" = true ] ||
    [ "$android" = true ] || [ "$ios" = true ]
}

has_label() {
  local wanted="$1" label
  while IFS= read -r label; do
    [ "$label" = "$wanted" ] && return 0
  done < <(printf '%s\n' "${PR_LABELS:-}" | tr ',' '\n' | tr -d '\r')
  return 1
}

case "$EVENT_NAME" in
  pull_request)
    changed_file="${CHANGED_FILES_FILE:-}"
    if [ -z "$changed_file" ] || [ ! -f "$changed_file" ]; then
      echo "select-builds: CHANGED_FILES_FILE is required for pull_request" >&2
      exit 1
    fi
    while IFS= read -r path || [ -n "$path" ]; do
      [ -n "$path" ] || continue
      case "$path" in
        docs/*|*.md)
          ;;
        desktop/src-tauri/gen/android/*|desktop/src-tauri/icons/android/*|desktop/src-tauri/src/android_jni.rs)
          enable_android
          ;;
        desktop/src-tauri/gen/apple/*|desktop/src-tauri/icons/ios/*)
          enable_ios
          ;;
        desktop/core/src/mobile.rs|desktop/src-tauri/src/mobile_*.rs|desktop/src-tauri/capabilities/mobile.json)
          enable_android
          enable_ios
          ;;
        desktop/*)
          enable_desktop_smoke
          ;;
        frontend/*|worker/*)
          enable_desktop_smoke
          ;;
        *)
          ;;
      esac
    done < "$changed_file"

    if has_label "build:all"; then enable_full; fi
    if has_label "build:desktop"; then enable_desktop_smoke; fi
    if has_label "build:android"; then enable_android; fi
    if has_label "build:ios"; then enable_ios; fi
    if has_label "build:publish"; then
      if any_build; then
        publish=true
      else
        echo "select-builds: build:publish needs a selected build; ignoring it" >&2
      fi
    fi
    ;;
  push)
    case "${REF_TYPE:-}" in
      tag)
        case "${REF_NAME:-}" in
          v*)
            enable_full
            publish=true
            ;;
          *)
            echo "select-builds: expected a v* tag, got '${REF_NAME:-}'" >&2
            exit 1
            ;;
        esac
        ;;
      branch)
        if [ "${REF_NAME:-}" != "main" ]; then
          echo "select-builds: expected the main branch, got '${REF_NAME:-}'" >&2
          exit 1
        fi
        enable_full
        ;;
      *)
        echo "select-builds: unsupported push ref type '${REF_TYPE:-}'" >&2
        exit 1
        ;;
    esac
    ;;
  workflow_dispatch)
    case "${DISPATCH_PLATFORM:-all}" in
      all) enable_full ;;
      desktop) enable_desktop_smoke ;;
      android) enable_android ;;
      ios) enable_ios ;;
      none) ;;
      *)
        echo "select-builds: unknown dispatch platform '${DISPATCH_PLATFORM:-}'" >&2
        exit 1
        ;;
    esac
    ;;
  *)
    echo "select-builds: unsupported event '${EVENT_NAME}'" >&2
    exit 1
    ;;
esac

any=false
if any_build; then any=true; fi

echo "select-builds: event=$EVENT_NAME any=$any frontend=$frontend worker=$worker gateway=$gateway linux_desktop=$linux_desktop windows_desktop=$windows_desktop macos_arm64=$macos_arm64 macos_intel=$macos_intel android=$android ios=$ios publish=$publish" >&2
printf 'any=%s\n' "$any"
printf 'frontend=%s\n' "$frontend"
printf 'worker=%s\n' "$worker"
printf 'gateway=%s\n' "$gateway"
printf 'linux_desktop=%s\n' "$linux_desktop"
printf 'windows_desktop=%s\n' "$windows_desktop"
printf 'macos_arm64=%s\n' "$macos_arm64"
printf 'macos_intel=%s\n' "$macos_intel"
printf 'android=%s\n' "$android"
printf 'ios=%s\n' "$ios"
printf 'publish=%s\n' "$publish"
