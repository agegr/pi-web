#!/usr/bin/env bash
# Build "Pi Web.app": bundled Node.js + the pi-web npm package + a small Swift
# launcher, ad-hoc signed, zipped as out/Pi-Web-macos-<arch>.zip. The zip name
# carries no version, so releases/latest/download/<name> always works, and the
# app's updater finds its asset by that name.
#
#   packaging/macos/build-app.sh
#
# ARCH            arm64 (default) or x64; either builds on either Mac
# PI_WEB_TARBALL  bundle this `npm pack` tarball (CI: the release's own build)
# PI_WEB_VERSION  else this npm version (default: this checkout's package.json)
# NODE_VERSION    Node.js to download from nodejs.org (default: 24.12.0)
# NODE_DIR        use an installed official Node.js instead (e.g. /usr/local)
#
# Needs node and npm on PATH (any platform's: they only install and check).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
arch="${ARCH:-arm64}"
case "$arch" in
  arm64) swift_arch=arm64 ;;
  x64) swift_arch=x86_64 ;;
  *) echo "ARCH must be arm64 or x64" >&2; exit 1 ;;
esac
version="${PI_WEB_VERSION:-$(node -p "require('$repo/package.json').version")}"
node_version="${NODE_VERSION:-24.12.0}"

out="$here/out"
work="$out/work-$arch"
app="$out/Pi Web.app"
payload="$app/Contents/Resources/payload"

rm -rf "$work" "$app"
mkdir -p "$work" "$app/Contents/MacOS" "$payload/node/bin" "$payload/node/lib" "$payload/app"

echo "==> Node.js"
if [[ -n "${NODE_DIR:-}" ]]; then
  node_src="$NODE_DIR"
  echo "    from $node_src ($("$node_src/bin/node" -v))"
else
  name="node-v$node_version-darwin-$arch"
  curl -fsSLo "$work/$name.tar.gz" "https://nodejs.org/dist/v$node_version/$name.tar.gz"
  curl -fsSLo "$work/SHASUMS256.txt" "https://nodejs.org/dist/v$node_version/SHASUMS256.txt"
  (cd "$work" && grep " $name.tar.gz\$" SHASUMS256.txt | shasum -a 256 -c -)
  tar -xzf "$work/$name.tar.gz" -C "$work"
  node_src="$work/$name"
fi
# A universal binary (the nodejs.org .pkg installs one) carries both
# architectures; keep the one this app is for.
if lipo -archs "$node_src/bin/node" | grep -q " "; then
  lipo "$node_src/bin/node" -thin "$swift_arch" -output "$payload/node/bin/node"
else
  cp "$node_src/bin/node" "$payload/node/bin/node"
fi
# npm and npx come along: pi installs packages with them, stdio MCP servers
# start through npx, and lib/node-cli.ts finds them next to the node binary.
cp -R "$node_src/lib/node_modules" "$payload/node/lib/"
rm -rf "$payload/node/lib/node_modules/corepack"
ln -s ../lib/node_modules/npm/bin/npm-cli.js "$payload/node/bin/npm"
ln -s ../lib/node_modules/npm/bin/npx-cli.js "$payload/node/bin/npx"

if [[ -n "${PI_WEB_TARBALL:-}" ]]; then
  spec="$(cd "$(dirname "$PI_WEB_TARBALL")" && pwd)/$(basename "$PI_WEB_TARBALL")"
  version="$(tar -xOzf "$spec" package/package.json | node -p "JSON.parse(require('fs').readFileSync(0)).version")"
else
  spec="@agegr/pi-web@$version"
fi
echo "==> @agegr/pi-web@$version"
echo '{"private":true}' > "$payload/app/package.json"
# The host's npm, told the target platform: it picks the right optional native
# packages (next-swc, sharp) without running the target's node.
npm install --prefix "$payload/app" --omit=dev --no-audit --no-fund --no-package-lock \
  --os=darwin --cpu="$arch" "$spec"
rm -f "$payload/app/package.json"
# pi-web's postinstall (bin/prepare-terminal.js) marks the host's spawn-helper
# executable; on a cross-arch build that is not the one this app runs.
chmod +x "$payload/app/node_modules/node-pty/prebuilds/darwin-$arch/spawn-helper"

echo "==> Prune"
mods="$payload/app/node_modules"
before="$(du -sk "$payload" | cut -f1)"
# @next/swc stays: next start compiles next.config.ts with it, and without it
# downloads it from npm on every first start.
# Other platforms' terminal binaries and sharp's wasm fallback.
find "$mods/node-pty/prebuilds" -mindepth 1 -maxdepth 1 ! -name "darwin-$arch" -exec rm -rf {} +
find "$mods/@earendil-works/pi-tui/native" -path "*/prebuilds/*" -mindepth 3 -maxdepth 3 ! -name "darwin-$arch" -exec rm -rf {} +
rm -rf "$mods/@img/sharp-wasm32" "$mods/next/dist/docs"
find "$payload" -name "*.map" -type f -delete
after="$(du -sk "$payload" | cut -f1)"
echo "    $((before / 1024)) MB -> $((after / 1024)) MB"

cp "$here/launcher/exit-with-app.cjs" "$payload/"
echo "$version-$(date -u +%Y%m%d%H%M%S)" > "$payload/payload-id"

echo "==> Launcher"
# The app claims the macOS that its Node.js needs (13.5 for Node 24): below
# it, macOS refuses the app with a clear message instead of the server
# failing to start.
min_macos="$(otool -l "$payload/node/bin/node" | awk '/LC_BUILD_VERSION/ { found = 1 } found && $1 == "minos" { print $2; exit }')"
[[ -n "$min_macos" ]] || { echo "no minimum macOS in the node binary" >&2; exit 1; }
echo "    macOS $min_macos or later"
swiftc -O -target "$swift_arch-apple-macos$min_macos" -o "$app/Contents/MacOS/PiWeb" "$here"/launcher/*.swift

iconset="$work/AppIcon.iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z $size $size "$repo/public/icons/icon-512.png" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z $double $double "$repo/public/icons/icon-512.png" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/AppIcon.icns"

# Menu and alert text, in the languages of Pi Web's own interface. Each table
# must hold exactly the keys the launcher's Swift files ask for.
node - "$here" <<'JS'
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const dir = process.argv[2];
const swift = fs.readdirSync(path.join(dir, "launcher")).filter((f) => f.endsWith(".swift"))
  .map((f) => fs.readFileSync(path.join(dir, "launcher", f), "utf8")).join("\n");
const used = [...new Set([...swift.matchAll(/\bL\("([^"]+)"/g)].map((m) => m[1]))].sort();
const read = (lproj) => JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-",
  path.join(dir, "locales", lproj, "Localizable.strings")]));
const holes = (text) => (text.match(/%@/g) || []).length;
const en = read("en.lproj");
let bad = false;
for (const lproj of fs.readdirSync(path.join(dir, "locales"))) {
  const table = read(lproj), keys = Object.keys(table);
  const missing = used.filter((k) => !keys.includes(k)), extra = keys.filter((k) => !used.includes(k));
  const holed = keys.filter((k) => k in en && holes(table[k]) !== holes(en[k]));
  if (missing.length || extra.length || holed.length) {
    bad = true;
    console.error(`${lproj}: missing ${missing.join(", ") || "-"}; unused ${extra.join(", ") || "-"}; %@ differs ${holed.join(", ") || "-"}`);
  }
}
if (bad) process.exit(1);
JS
cp -R "$here"/locales/*.lproj "$app/Contents/Resources/"
localizations="$(cd "$here/locales" && for l in *.lproj; do printf '<string>%s</string>' "${l%.lproj}"; done)"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Pi Web</string>
  <key>CFBundleDisplayName</key><string>Pi Web</string>
  <key>CFBundleIdentifier</key><string>io.github.agegr.pi-web</string>
  <key>CFBundleExecutable</key><string>PiWeb</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>$min_macos</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSUIElement</key><true/>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key><array>$localizations</array>
</dict>
</plist>
PLIST

echo "==> Ad-hoc signing"
# AppleDouble files (._name) hold a Mac file's extended attributes when a tool
# like macOS tar writes them as files. Sealed into the bundle, they would come
# back out of the zip as attributes again, and the copy would fail its seal.
find "$app" -name "._*" -delete
# Apple Silicon runs no unsigned Mach-O, and a bundle with none reads as
# "damaged" to Gatekeeper, with no Open Anyway. Sign every binary inside, then
# seal the bundle. A binary that already carries a valid signature (node from
# nodejs.org is Developer ID signed) keeps it.
signed=0
kept=0
while IFS= read -r -d '' file; do
  file -b "$file" | grep -q "Mach-O" || continue
  if codesign --verify "$file" 2>/dev/null; then
    kept=$((kept + 1))
  else
    codesign --force --sign - "$file"
    signed=$((signed + 1))
  fi
done < <(find "$payload" -type f \( -perm -u+x -o -name "*.node" -o -name "*.dylib" \) -print0)
echo "    $kept kept their signature, $signed ad-hoc signed"
codesign --force --sign - "$app"
codesign --verify --strict "$app"

echo "==> Zip"
zip="$out/Pi-Web-macos-$arch.zip"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
# Unpack it as a download or the app's updater would, and check the seal.
mkdir "$work/unzipped"
ditto -x -k "$zip" "$work/unzipped"
codesign --verify --strict "$work/unzipped/Pi Web.app"
rm -rf "$work"
echo "    app $(du -sh "$app" | cut -f1), zip $(du -sh "$zip" | cut -f1)"
echo "    $zip"
