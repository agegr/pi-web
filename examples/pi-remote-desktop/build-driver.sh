#!/bin/sh
# Builds the two programs of the Mac's side, each for Apple silicon and Intel in one file: the sound's
# from mac/, and the driver from the source of pi-roam-computer-use (MIT), at the commit this extension
# was made with. It needs Xcode's command line tools, git and Node.
#
#   sh build-driver.sh [a checkout of that repository]
set -eu
cd "$(dirname "$0")"
commit=$(cat driver-commit)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# program <its name in bin/> <its identifier> <its source...>
program() {
	name=$1 identifier=$2
	shift 2
	for arch in arm64 x86_64; do
		xcrun swiftc -O -whole-module-optimization -swift-version 5 -target "$arch-apple-macosx14.0" -o "$work/$name-$arch" "$@" &
	done
	# Of one that failed there is nothing to join.
	wait
	xcrun lipo -create "$work/$name-arm64" "$work/$name-x86_64" -output "$work/$name"
	xcrun strip -x "$work/$name"
	codesign --force --sign - --options hard,kill --identifier "$identifier" "$work/$name"
	mkdir -p bin
	mv -f "$work/$name" "bin/$name"
	echo "bin/$name"
}
program sound agegr.pi-remote-desktop.sound mac/sound.swift
source=${1:-}
if [ -z "$source" ]; then
	source=$work/source
	git init -q "$source"
	git -C "$source" fetch -q --depth 1 https://github.com/badlogic/pi-roam-computer-use "$commit"
	git -C "$source" checkout -q FETCH_HEAD
fi
test "$(git -C "$source" rev-parse HEAD)" = "$commit" || { echo "not the commit $commit" >&2; exit 1; }
program computer-use-driver badlogic.mac-cu "$source"/driver/*.swift
node check-driver.mjs bin/computer-use-driver
