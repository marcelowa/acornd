#!/usr/bin/env bash
# Write sha256sums.txt for every published asset, upload what the platform
# jobs did not upload directly, fill the release notes, and publish the
# draft release once.
set -euo pipefail

: "${GH_TOKEN:?GH_TOKEN is required}"
: "${GH_REPO:?GH_REPO is required}"
: "${CHANNEL:?CHANNEL is required}"
: "${TAG:?TAG is required}"
: "${TITLE:?TITLE is required}"
: "${APP_VERSION:?APP_VERSION is required}"
: "${HUMAN_VERSION:?HUMAN_VERSION is required}"
: "${SOURCE_SHA:?SOURCE_SHA is required}"

dist="${DIST_DIR:-dist}"
mkdir -p "$dist"
rm -f "$dist/sha256sums.txt"

# Platform jobs upload installers straight to the draft release; the
# version-release shared jobs pass gateway binaries and worker.tar.gz as
# handoff artifacts, downloaded into dist by the workflow.
gh release download "$TAG" --repo "$GH_REPO" --dir "$dist" --clobber

for path in "$dist"/*; do
  [ -e "$path" ] || continue
  name=${path##*/}
  case "$name" in
    *.AppImage|*.deb|*.rpm|*.dmg|*.exe|*.msi|*.apk|*.aab|*.ipa|*-ios-simulator.zip)
      ;;
    acornd-linux-amd64|acornd-linux-arm64|acornd-darwin-amd64|acornd-darwin-arm64|worker.tar.gz)
      if [ "$CHANNEL" != "release" ]; then
        echo "publish-release.sh: internal file '$name' is not allowed on a PR release" >&2
        exit 1
      fi
      ;;
    *)
      echo "publish-release.sh: unexpected release asset '$name'" >&2
      exit 1
      ;;
  esac
done

bash .github/scripts/checksums.sh "$dist"

if [ "$CHANNEL" = "release" ]; then
  for arch in linux-amd64 linux-arm64 darwin-amd64 darwin-arm64; do
    if [ ! -f "$dist/acornd-$arch" ]; then
      echo "publish-release.sh: missing gateway binary acornd-$arch" >&2
      exit 1
    fi
  done
  if [ ! -f "$dist/worker.tar.gz" ]; then
    echo "publish-release.sh: missing worker.tar.gz" >&2
    exit 1
  fi
  for arch in linux-amd64 linux-arm64 darwin-amd64 darwin-arm64; do
    gh release upload "$TAG" "$dist/acornd-$arch" --repo "$GH_REPO" --clobber
  done
  gh release upload "$TAG" "$dist/worker.tar.gz" "$dist/sha256sums.txt" --repo "$GH_REPO" --clobber
else
  gh release upload "$TAG" "$dist/sha256sums.txt" --repo "$GH_REPO" --clobber
fi

notes=$(mktemp)
trap 'rm -f "$notes"' EXIT

if [ "$CHANNEL" = "release" ]; then
  git tag -l --format='%(contents)' "$TAG" > "$notes"
  if [ ! -s "$notes" ]; then
    printf 'Release %s.\n' "$TAG" > "$notes"
  fi
  {
    printf '\n\n## Signing\n\n'
    if [ "${SIGNED_MACOS_ARM64:-false}" = "true" ]; then
      printf -- '- macOS arm64: signed\n'
    else
      printf -- '- macOS arm64: unsigned/ad-hoc (not notarized; right-click and choose Open)\n'
    fi
    if [ "${SIGNED_MACOS_INTEL:-false}" = "true" ]; then
      printf -- '- macOS Intel: signed\n'
    else
      printf -- '- macOS Intel: unsigned/ad-hoc (not notarized; right-click and choose Open)\n'
    fi
    if [ "${SIGNED_WINDOWS:-false}" = "true" ]; then
      printf -- '- Windows: signed\n'
    else
      printf -- '- Windows: unsigned (SmartScreen may warn)\n'
    fi
    if [ "${SIGNED_ANDROID:-false}" = "true" ]; then
      printf -- '- Android: signed with the release keystore\n'
    else
      printf -- '- Android: debug-signed or unsigned (no release keystore configured)\n'
    fi
    if [ "${SIGNED_IOS:-false}" = "true" ]; then
      printf -- '- iOS: signed IPA\n'
    else
      printf -- '- iOS: unsigned simulator build only (no iOS signing configured)\n'
    fi
    printf -- '- Linux: unsigned (no Linux signing configured)\n'
  } >> "$notes"
else
  cat > "$notes" <<EOF
Automated test build for pull request #${PR_NUMBER:-?}.

- Version: \`${APP_VERSION}\` (build label \`${HUMAN_VERSION}\`)
- Commit: \`${SOURCE_SHA}\`

These are unsigned or ad-hoc/debug-signed test builds. macOS may need right-click and choose Open; Android uses a debug key; iOS is an unsigned simulator build. Do not use them for production.
EOF
fi

if [ "${PRERELEASE:-false}" = "true" ]; then
  gh release edit "$TAG" \
    --repo "$GH_REPO" \
    --draft=false \
    --prerelease \
    --latest=false \
    --title "$TITLE" \
    --notes-file "$notes"
else
  gh release edit "$TAG" \
    --repo "$GH_REPO" \
    --draft=false \
    --prerelease=false \
    --latest \
    --title "$TITLE" \
    --notes-file "$notes"
fi
