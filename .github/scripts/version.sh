#!/usr/bin/env bash
# Compute the app and release version for one build run.
#
# Pull request builds get a human label `pr-<n>+<sha>`. Tauri requires a
# semver version, so the config value is `<base>-pr.<n>+<sha>` where <base>
# is the version in desktop/src-tauri/tauri.conf.json. Tag builds use the
# tag without the leading `v`, matching the release name. Main branch and
# manual builds are validation builds: they need a unique semver label but
# never create a release.
set -euo pipefail

: "${EVENT_NAME:?EVENT_NAME is required}"
: "${SHA:?SHA is required}"

config="desktop/src-tauri/tauri.conf.json"
base_version=$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$config" | head -n 1)
if ! printf '%s\n' "$base_version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "version.sh: could not read a semver base version from $config (got '${base_version}')" >&2
  exit 1
fi

case "$EVENT_NAME" in
  pull_request)
    : "${PR_NUMBER:?PR_NUMBER is required for pull request builds}"
    short_sha="${SHA:0:7}"
    human_version="pr-${PR_NUMBER}+${short_sha}"
    app_version="${base_version}-pr.${PR_NUMBER}+${short_sha}"
    gateway_version="$human_version"
    release_tag="pr-${PR_NUMBER}"
    channel="pr"
    prerelease="true"
    release_title="acornd ${human_version} (PR #${PR_NUMBER})"
    ;;
  push)
    : "${REF_NAME:?REF_NAME is required for push builds}"
    : "${REF_TYPE:?REF_TYPE is required for push builds}"
    short_sha="${SHA:0:7}"
    case "$REF_TYPE" in
      tag)
        case "$REF_NAME" in
          v*) ;;
          *)
            echo "version.sh: expected a v* tag, got '$REF_NAME'" >&2
            exit 1
            ;;
        esac
        app_version="${REF_NAME#v}"
        if ! printf '%s\n' "$app_version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'; then
          echo "version.sh: tag '$REF_NAME' is not vX.Y.Z or vX.Y.Z-suffix" >&2
          exit 1
        fi
        human_version="$app_version"
        gateway_version="$REF_NAME"
        release_tag="$REF_NAME"
        channel="release"
        case "$app_version" in
          *-*) prerelease="true" ;;
          *) prerelease="false" ;;
        esac
        release_title="acornd ${app_version}"
        ;;
      branch)
        if [ "$REF_NAME" != "main" ]; then
          echo "version.sh: push validation builds are for main; got '$REF_NAME'" >&2
          exit 1
        fi
        human_version="main+${short_sha}"
        app_version="${base_version}-main.${short_sha}"
        gateway_version="$human_version"
        release_tag=""
        channel="main"
        prerelease="false"
        release_title="acornd ${human_version} (main)"
        ;;
      *)
        echo "version.sh: unsupported push ref type '$REF_TYPE'" >&2
        exit 1
        ;;
    esac
    ;;
  workflow_dispatch)
    short_sha="${SHA:0:7}"
    human_version="manual+${short_sha}"
    app_version="${base_version}-manual.${short_sha}"
    gateway_version="$human_version"
    release_tag=""
    channel="manual"
    prerelease="false"
    release_title="acornd ${human_version} (manual)"
    ;;
  *)
    echo "version.sh: unsupported event '$EVENT_NAME'" >&2
    exit 1
    ;;
esac

printf 'app_version=%s\n' "$app_version"
printf 'human_version=%s\n' "$human_version"
printf 'gateway_version=%s\n' "$gateway_version"
printf 'release_tag=%s\n' "$release_tag"
printf 'release_title=%s\n' "$release_title"
printf 'channel=%s\n' "$channel"
printf 'prerelease=%s\n' "$prerelease"
printf 'source_sha=%s\n' "$SHA"
printf 'pr_number=%s\n' "${PR_NUMBER:-}"
