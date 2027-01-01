#!/usr/bin/env bash
# Put EasyTier's easytier-core, which carries phone access, into a desktop
# app's payload folder, from the official release that `release` pins: its tag,
# then the SHA-256 of each platform's zip. To move to a new release, replace
# both (GitHub lists the digests).
#
#   packaging/easytier/fetch.sh <macos|windows> <arm64|x64> <work dir> <target dir>
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
os="$1" arch="$2" work="$3" target="$4"
case "$os-$arch" in
  macos-arm64) name=macos-aarch64 ;;
  macos-x64 | windows-x64) name="$os-x86_64" ;;
  windows-arm64) name=windows-arm64 ;;
  *) echo "no EasyTier build for $os-$arch" >&2; exit 1 ;;
esac
tag="$(head -1 "$here/release" | tr -d '[:space:]')"
zip="easytier-$name-$tag.zip"
binary=easytier-core
[[ "$os" == windows ]] && binary=easytier-core.exe

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

echo "==> EasyTier $tag"
curl -fsSL --retry 3 -o "$work/$zip" "https://github.com/EasyTier/EasyTier/releases/download/$tag/$zip"
expected="$(tr -d '\r' < "$here/release" | grep " $zip\$" | cut -d' ' -f1)"
[[ -n "$expected" && "$(sha256 "$work/$zip")" == "$expected" ]] || { echo "$zip: checksum mismatch" >&2; exit 1; }
echo "    $zip: OK"
mkdir -p "$target" "$work/easytier"
if command -v unzip >/dev/null; then unzip -qoj "$work/$zip" "*/$binary" -d "$work/easytier"
else /c/Windows/System32/tar.exe -xf "$work/$zip" --strip-components 1 -C "$work/easytier"; fi
# Only the program itself: the web console, the CLI and the drivers in the zip
# serve modes Pi Web does not use. Its Packet.dll is Npcap's, whose license
# does not let Pi Web pass it on (packet-stub/); who has Pi Web from npm gets it
# from EasyTier with the download (lib/phone-access/easytier.ts).
cp "$work/easytier/$binary" "$target/"
chmod +x "$target/$binary"
cp "$here/LICENSE" "$here/GPL-3.0.txt" "$here/NOTICE.txt" "$target/"
