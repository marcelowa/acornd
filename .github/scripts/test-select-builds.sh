#!/usr/bin/env bash
# Deterministic tests for select-builds.sh. Run from make build-check and CI.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
selector="$script_dir/select-builds.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

checks=0
failures=0

expect() {
  local any="$1" frontend="$2" worker="$3" gateway="$4"
  local linux_desktop="$5" windows_desktop="$6" macos_arm64="$7" macos_intel="$8"
  local android="$9" ios="${10}" publish="${11}"
  printf 'any=%s\nfrontend=%s\nworker=%s\ngateway=%s\nlinux_desktop=%s\nwindows_desktop=%s\nmacos_arm64=%s\nmacos_intel=%s\nandroid=%s\nios=%s\npublish=%s\n' \
    "$any" "$frontend" "$worker" "$gateway" "$linux_desktop" "$windows_desktop" \
    "$macos_arm64" "$macos_intel" "$android" "$ios" "$publish"
}

assert_selection() {
  local name="$1" changed="$2" wanted="$3"
  shift 3
  local changed_file="$tmp/changed-files.txt"
  printf '%s\n' "$changed" > "$changed_file"
  local actual
  if ! actual=$(env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
    CHANGED_FILES_FILE="$changed_file" "$@" bash "$selector" 2>"$tmp/stderr"); then
    echo "FAIL: $name: selector exited non-zero" >&2
    sed -n '1,5p' "$tmp/stderr" >&2
    failures=$((failures + 1))
    return
  fi
  if [ "$actual" != "$wanted" ]; then
    echo "FAIL: $name" >&2
    diff -u <(printf '%s\n' "$wanted") <(printf '%s\n' "$actual") >&2 || true
    failures=$((failures + 1))
    return
  fi
  checks=$((checks + 1))
}

none="$(expect false false false false false false false false false false false)"
smoke="$(expect true true false false true false false false false false false)"
desktop_publish="$(expect true true false false true false false false false false true)"
android_only="$(expect true true false false false false false false true false false)"
android_publish="$(expect true true false false false false false false true false true)"
ios_only="$(expect true true false false false false false false false true false)"
mobile_both="$(expect true true false false false false false false true true false)"
smoke_android="$(expect true true false false true false false false true false false)"
full="$(expect true true true true true true true true true true false)"
full_publish="$(expect true true true true true true true true true true true)"

assert_selection "PR docs only skips native builds" \
  $'docs/engineering/builds.md\nREADME.md\nfrontend/README.md' \
  "$none" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR Go-only skips native builds" \
  $'gateway/internal/httpapi/server.go\ngateway/go.mod' \
  "$none" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR scripts and workflow skips native builds" \
  $'scripts/install.sh\n.github/workflows/build.yml\nMakefile' \
  "$none" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR frontend change gets a desktop smoke build" \
  $'frontend/src/App.tsx' \
  "$smoke" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR worker change gets a desktop smoke build" \
  $'worker/src/config.ts' \
  "$smoke" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR desktop core change gets a desktop smoke build" \
  $'desktop/core/src/shell.rs' \
  "$smoke" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR desktop markdown is docs only" \
  $'desktop/README.md' \
  "$none" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR Android native change gets the Android build" \
  $'desktop/src-tauri/gen/android/app/build.gradle.kts' \
  "$android_only" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR Android icon change gets the Android build" \
  $'desktop/src-tauri/icons/android/mipmap-hdpi/ic_launcher.png' \
  "$android_only" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR iOS change gets the iOS build" \
  $'desktop/src-tauri/gen/apple/project.yml\ndesktop/src-tauri/icons/ios/AppIcon-60x60@2x.png' \
  "$ios_only" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR shared mobile change gets Android and iOS" \
  $'desktop/core/src/mobile.rs\ndesktop/src-tauri/src/mobile_native.rs' \
  "$mobile_both" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR frontend and Android changes combine" \
  $'frontend/src/App.tsx\ndesktop/src-tauri/gen/android/app/src/main/AndroidManifest.xml' \
  "$smoke_android" EVENT_NAME=pull_request PR_LABELS=

assert_selection "PR build:desktop label selects the desktop smoke build" \
  $'docs/engineering/builds.md' \
  "$smoke" EVENT_NAME=pull_request PR_LABELS=build:desktop

assert_selection "PR build:android label selects Android" \
  $'docs/engineering/builds.md' \
  "$android_only" EVENT_NAME=pull_request PR_LABELS=build:android

assert_selection "PR build:ios label selects iOS" \
  $'docs/engineering/builds.md' \
  "$ios_only" EVENT_NAME=pull_request PR_LABELS=build:ios

assert_selection "PR build:all label selects the full matrix without publishing" \
  $'docs/engineering/builds.md' \
  "$full" EVENT_NAME=pull_request PR_LABELS=build:all

assert_selection "PR build:all with build:publish publishes" \
  $'docs/engineering/builds.md' \
  "$full_publish" EVENT_NAME=pull_request PR_LABELS=build:all,build:publish

assert_selection "PR build:desktop with build:publish publishes the smoke build" \
  $'docs/engineering/builds.md' \
  "$desktop_publish" EVENT_NAME=pull_request PR_LABELS=build:desktop,build:publish

assert_selection "PR Android path with build:publish publishes Android" \
  $'desktop/src-tauri/gen/android/app/build.gradle.kts' \
  "$android_publish" EVENT_NAME=pull_request PR_LABELS=build:publish

assert_selection "PR build:publish alone does not publish or build" \
  $'docs/engineering/builds.md' \
  "$none" EVENT_NAME=pull_request PR_LABELS=build:publish

assert_selection "push of a v* tag runs the full matrix and publishes" \
  "" "$full_publish" EVENT_NAME=push REF_TYPE=tag REF_NAME=v1.2.3

assert_selection "manual dispatch all runs the full matrix without publishing" \
  "" "$full" EVENT_NAME=workflow_dispatch DISPATCH_PLATFORM=all

assert_selection "manual dispatch defaults to all" \
  "" "$full" EVENT_NAME=workflow_dispatch

assert_selection "manual dispatch desktop runs the smoke build" \
  "" "$smoke" EVENT_NAME=workflow_dispatch DISPATCH_PLATFORM=desktop

assert_selection "manual dispatch android runs Android" \
  "" "$android_only" EVENT_NAME=workflow_dispatch DISPATCH_PLATFORM=android

assert_selection "manual dispatch ios runs iOS" \
  "" "$ios_only" EVENT_NAME=workflow_dispatch DISPATCH_PLATFORM=ios

assert_selection "manual dispatch none skips all builds" \
  "" "$none" EVENT_NAME=workflow_dispatch DISPATCH_PLATFORM=none

if env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
  EVENT_NAME=workflow_dispatch DISPATCH_PLATFORM=windows bash "$selector" >/dev/null 2>&1; then
  echo "FAIL: unknown dispatch platform was accepted" >&2
  failures=$((failures + 1))
else
  checks=$((checks + 1))
fi

if env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
  EVENT_NAME=push REF_TYPE=branch REF_NAME=main bash "$selector" >/dev/null 2>&1; then
  echo "FAIL: branch push was accepted" >&2
  failures=$((failures + 1))
else
  checks=$((checks + 1))
fi

if [ "$failures" -ne 0 ]; then
  echo "select-builds tests: $failures failed, $checks passed" >&2
  exit 1
fi
echo "select-builds tests: $checks passed"
