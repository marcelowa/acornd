#!/bin/sh
# Build the bubblewrap release acornd pins for CI. Upstream publishes no release binaries, and
# the runtime never vendors bubblewrap (ADR 0026); hosts use the distribution package, and this
# builds the verified source tarball so the test tiers measure the pinned release. Keep version
# and sha256 in sync with bwrapVersion and bwrapSourceSHA256 in gateway/internal/sandbox/bwrap/bwrap.go.
set -eu

version=0.13.1
sha256=0e85c8702248b8dd64144f594147553650cdd0e4c951690345faace79c217c4d
url="https://github.com/containers/bubblewrap/releases/download/v${version}/bubblewrap-${version}.tar.xz"

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
	echo "usage: $0 <prefix>" >&2
	exit 2
fi
prefix=$1

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM

archive="$work/bubblewrap-${version}.tar.xz"
echo "fetching bubblewrap ${version} from ${url}"
curl -fsSL -o "$archive" "$url"
echo "${sha256}  ${archive}" | sha256sum -c -
tar -xJf "$archive" -C "$work"
staging="$work/prefix"
meson setup "$work/build" "$work/bubblewrap-${version}" \
	--prefix "$staging" \
	--buildtype=release \
	-Dtests=false \
	-Dman=disabled \
	-Dselinux=disabled \
	-Dbash_completion=disabled \
	-Dzsh_completion=disabled
meson install -C "$work/build"
built=$("$staging/bin/bwrap" --version)
if [ "$built" != "bubblewrap ${version}" ]; then
	echo "built bubblewrap reported '${built}', want 'bubblewrap ${version}'" >&2
	exit 1
fi
mkdir -p "$prefix"
cp -a "$staging/." "$prefix/"
echo "$built"
