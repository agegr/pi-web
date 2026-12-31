#!/usr/bin/env bash
# Put phone access into a desktop app's payload: these scripts, what they
# import, and EasyTier (../easytier).
#
#   packaging/phone-access/bundle.sh <macos|windows> <arm64|x64> <work dir> <payload dir>
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
payload="$4"
qrcode="$here/../../node_modules/qrcode-generator"
[[ -f "$qrcode/dist/qrcode.mjs" ]] || { echo "qrcode-generator is missing: run npm ci first" >&2; exit 1; }

"$here/../easytier/fetch.sh" "$1" "$2" "$3" "$payload/easytier"
target="$payload/phone-access"
mkdir -p "$target/node_modules/qrcode-generator/dist" "$payload/locales"
cp "$here/main.mjs" "$here/gate.mjs" "$here/login.mjs" "$here/network.mjs" "$here/page.mjs" "$here/peers.mjs" "$target/"
cp "$here/../locales/strings.mjs" "$payload/locales/"
cp "$qrcode/package.json" "$target/node_modules/qrcode-generator/"
cp "$qrcode/dist/qrcode.mjs" "$target/node_modules/qrcode-generator/dist/"
