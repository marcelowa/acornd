#!/usr/bin/env bash
# Remove a closed pull request's test release, its tag and its caches.
# A PR that never changed a client input has none of these: every step is
# guarded so closing it leaves nothing to fail on.
set -u

: "${GH_TOKEN:?GH_TOKEN is required}"
: "${GH_REPO:?GH_REPO is required}"
: "${PR_NUMBER:?PR_NUMBER is required}"

tag="pr-${PR_NUMBER}"

if gh release view "$tag" --repo "$GH_REPO" >/dev/null 2>&1; then
  # --cleanup-tag fails when a draft has no tag yet, so delete the tag separately.
  gh release delete "$tag" --repo "$GH_REPO" --yes
else
  echo "pr-close: release $tag not found; skipping"
fi

# Delete a leftover tag even if the release was already removed.
if gh api "repos/$GH_REPO/git/ref/tags/$tag" >/dev/null 2>&1; then
  gh api -X DELETE "repos/$GH_REPO/git/refs/tags/$tag" >/dev/null 2>&1 || true
fi

# Pull request caches are scoped to the merge or head ref of the PR.
for ref in "refs%2Fpull%2F${PR_NUMBER}%2Fmerge" "refs%2Fpull%2F${PR_NUMBER}%2Fhead"; do
  ids=$(gh api --paginate "repos/$GH_REPO/actions/caches?ref=${ref}&per_page=100" \
    --jq '.actions_caches[]?.id' 2>/dev/null) || ids=""
  for id in $ids; do
    gh api -X DELETE "repos/$GH_REPO/actions/caches/$id" >/dev/null 2>&1 || true
  done
done
