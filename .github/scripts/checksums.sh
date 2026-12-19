#!/usr/bin/env bash
# Write a sorted sha256sums.txt covering every regular file in a directory,
# excluding any older checksum file. The publish job runs on Ubuntu, but the
# fallback keeps the helper usable on macOS too.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: checksums.sh <asset-directory>" >&2
  exit 2
fi
dir="$1"
if [ ! -d "$dir" ]; then
  echo "checksums.sh: '$dir' is not a directory" >&2
  exit 1
fi

names=$(mktemp)
trap 'rm -f "$names"' EXIT
for path in "$dir"/*; do
  [ -f "$path" ] || continue
  name=${path##*/}
  [ "$name" = "sha256sums.txt" ] && continue
  printf '%s\n' "$name" >> "$names"
done
if [ ! -s "$names" ]; then
  echo "checksums.sh: no release files in '$dir'" >&2
  exit 1
fi

LC_ALL=C sort -o "$names" "$names"
out="$dir/sha256sums.txt"
: > "$out"
while IFS= read -r name; do
  if command -v sha256sum >/dev/null 2>&1; then
    hash=$(sha256sum "$dir/$name" | awk '{print $1}')
  else
    hash=$(shasum -a 256 "$dir/$name" | awk '{print $1}')
  fi
  printf '%s  %s\n' "$hash" "$name" >> "$out"
done < "$names"
