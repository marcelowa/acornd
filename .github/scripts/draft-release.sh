#!/usr/bin/env bash
# Create the draft release that platform jobs upload their installers into.
#
# Pull request builds replace the previous `pr-<n>` release and tag so the
# tag always points at the current head commit. Version releases keep their
# tag and refuse to replace an already published release.
set -euo pipefail

: "${GH_TOKEN:?GH_TOKEN is required}"
: "${GH_REPO:?GH_REPO is required}"
: "${CHANNEL:?CHANNEL is required}"
: "${TAG:?TAG is required}"
: "${TITLE:?TITLE is required}"

note=$(mktemp)
trap 'rm -f "$note"' EXIT
printf 'Draft build; the publish job fills the notes and checksums.\n' > "$note"

if [ "$CHANNEL" = "pr" ]; then
  : "${SOURCE_SHA:?SOURCE_SHA is required for pull request builds}"
  if gh release view "$TAG" --repo "$GH_REPO" >/dev/null 2>&1; then
    gh release delete "$TAG" --repo "$GH_REPO" --yes
  fi
  # A tag can outlive its release if an earlier run was interrupted.
  if gh api "repos/$GH_REPO/git/ref/tags/$TAG" >/dev/null 2>&1; then
    gh api -X DELETE "repos/$GH_REPO/git/refs/tags/$TAG" >/dev/null 2>&1 || true
  fi
  gh release create "$TAG" \
    --repo "$GH_REPO" \
    --draft \
    --prerelease \
    --target "$SOURCE_SHA" \
    --title "$TITLE" \
    --notes-file "$note"
else
  if existing=$(gh release view "$TAG" --repo "$GH_REPO" --json isDraft --jq '.isDraft' 2>/dev/null); then
    if [ "$existing" = "true" ]; then
      gh release delete "$TAG" --repo "$GH_REPO" --yes
    else
      echo "draft-release.sh: release $TAG is already published; refusing to replace it" >&2
      exit 1
    fi
  fi
  args=(--repo "$GH_REPO" --draft --verify-tag --title "$TITLE" --notes-file "$note")
  if [ "${PRERELEASE:-false}" = "true" ]; then
    args+=(--prerelease)
  fi
  gh release create "$TAG" "${args[@]}"
fi
