#!/bin/sh
# Builds the Mac's driver from the source of pi-roam-computer-use (MIT), at the commit this extension
# was made with, for this Mac's own processor. It needs Xcode's command line tools and git.
#
#   sh build-driver.sh [a checkout of that repository]
set -eu
commit=4590adb244314255810e27fd9b47617aad8cdea6
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
source=${1:-}
if [ -z "$source" ]; then
	source=$work/source
	git init -q "$source"
	git -C "$source" fetch -q --depth 1 https://github.com/badlogic/pi-roam-computer-use "$commit"
	git -C "$source" checkout -q FETCH_HEAD
fi
test "$(git -C "$source" rev-parse HEAD)" = "$commit" || { echo "not the commit $commit" >&2; exit 1; }
xcrun swiftc -O -whole-module-optimization -swift-version 5 -target "$(uname -m)-apple-macosx14.0" \
	-o "$work/driver" "$source"/driver/*.swift
xcrun strip -x "$work/driver"
codesign --force --sign - --options hard,kill --identifier badlogic.mac-cu "$work/driver"
mkdir -p bin
mv -f "$work/driver" bin/computer-use-driver
echo "bin/computer-use-driver"
