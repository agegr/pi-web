#!/usr/bin/env bash
# Build Pi Web for Windows: bundled Node.js + the pi-web npm package + the tray
# launcher (launcher/, C# for .NET Framework 4.8), zipped as
# out/Pi-Web-windows-<arch>.zip with one folder, "Pi Web", inside. Like the
# macOS zip, the name carries no version (releases/latest/download/<name>).
#
#   packaging/windows/build-app.sh
#
# ARCH            x64 (default) or arm64
# PI_WEB_TARBALL  bundle this `npm pack` tarball (CI: the release's own build)
# PI_WEB_VERSION  else this npm version (default: this checkout's package.json)
# NODE_VERSION    Node.js to download from nodejs.org (default: packaging/node-version,
#                 shared by both apps: bump it for each Node.js security release)
#
# Needs node, npm, curl and this checkout's node_modules (npm ci). The launcher
# needs the .NET SDK (`dotnet`), and EasyTier's packet.dll the Visual Studio C++ tools
# (../easytier/packet-stub); without `dotnet` (a Mac, say) the payload is built and checked but no zip is made, unless
# REQUIRE_LAUNCHER=1 turns that into an error.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
arch="${ARCH:-x64}"
case "$arch" in x64 | arm64) ;; *) echo "ARCH must be x64 or arm64" >&2; exit 1 ;; esac
# Relative: Git Bash turns a /d/... argument into D:\..., not one inside a script.
version="${PI_WEB_VERSION:-$(cd "$repo" && node -p "require('./package.json').version")}"
node_version="${NODE_VERSION:-$(tr -d '[:space:]' < "$here/../node-version")}"

out="$here/out"
work="$out/work-$arch"
stage="$work/stage"
root="$stage/Pi Web"
payload="$root/payload"

rm -rf "$work"
mkdir -p "$payload/app"

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
unzip_to() {
  if command -v unzip >/dev/null; then unzip -q "$1" -d "$2"
  else /c/Windows/System32/tar.exe -xf "$1" -C "$2"; fi
}

echo "==> Node.js $node_version"
name="node-v$node_version-win-$arch"
curl -fsSLo "$work/$name.zip" "https://nodejs.org/dist/v$node_version/$name.zip"
curl -fsSLo "$work/SHASUMS256.txt" "https://nodejs.org/dist/v$node_version/SHASUMS256.txt"
expected="$(grep " $name.zip\$" "$work/SHASUMS256.txt" | cut -d' ' -f1)"
[[ -n "$expected" && "$(sha256 "$work/$name.zip")" == "$expected" ]] || { echo "$name.zip: checksum mismatch" >&2; exit 1; }
echo "    $name.zip: OK"
unzip_to "$work/$name.zip" "$work"
mv "$work/$name" "$payload/node"
# npm and npx stay (pi installs packages with them, stdio MCP servers start
# through npx, lib/node-cli.ts finds them next to node.exe); corepack goes.
rm -rf "$payload/node/node_modules/corepack" "$payload/node"/corepack*

if [[ -n "${PI_WEB_TARBALL:-}" ]]; then
  spec="$(cd "$(dirname "$PI_WEB_TARBALL")" && pwd)/$(basename "$PI_WEB_TARBALL")"
  version="$(tar -xOzf "$spec" package/package.json | node -p "JSON.parse(require('fs').readFileSync(0)).version")"
else
  spec="@agegr/pi-web@$version"
fi
echo "==> @agegr/pi-web@$version"
echo '{"private":true}' > "$payload/app/package.json"
# The host's npm, told the target: it picks the Windows native packages
# whatever system builds this.
npm install --prefix "$payload/app" --omit=dev --no-audit --no-fund --no-package-lock \
  --os=win32 --cpu="$arch" "$spec"
rm -f "$payload/app/package.json"

echo "==> Prune"
mods="$payload/app/node_modules"
before="$(du -sk "$payload" | cut -f1)"
# What only next build and next dev use: SWC, image optimization, dev and
# experimental React runtimes.
node --disable-warning=ExperimentalWarning "$here/../slim-next.mjs" "$mods"
find "$mods/node-pty/prebuilds" -mindepth 1 -maxdepth 1 ! -name "win32-$arch" -exec rm -rf {} +
find "$mods/@earendil-works/pi-tui/native" -path "*/prebuilds/*" -mindepth 3 -maxdepth 3 ! -name "win32-$arch" -exec rm -rf {} +
rm -rf "$mods/next/dist/docs"
find "$payload" \( -name "*.map" -o -name "._*" \) -type f -delete
# Type declarations and READMEs nothing reads at run time, by exact name
# (a loose HISTORY* took caniuse-lite's features/history.js) (about a third of
# the files: fewer to unzip, copy and delete). pi's own packages stay whole:
# pi points the model at its README, docs and examples (getReadmePath,
# getDocsPath), and pi-web is the app itself. Licenses stay everywhere.
find "$payload" \( -path "*/node_modules/@earendil-works" -o -path "*/node_modules/@agegr" \) -prune -o \
  -type f \( -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" \
    -o -iname "README" -o -iname "README.md" -o -iname "README.markdown" -o -iname "README.txt" \
    -o -iname "CHANGELOG" -o -iname "CHANGELOG.md" -o -iname "CHANGELOG.markdown" -o -iname "CHANGELOG.txt" \
    -o -iname "HISTORY.md" \) \
  -print0 | xargs -0 rm -f
rm -rf "$payload/node/node_modules/npm/docs" "$payload/node/node_modules/npm/man"
after="$(du -sk "$payload" | cut -f1)"
echo "    $((before / 1024)) MB -> $((after / 1024)) MB"

# Phone access runs it (PI_WEB_EASYTIER, set by the launcher).
"$here/../easytier/fetch.sh" windows "$arch" "$work" "$payload/easytier"

# Explorer's own unzip gives up on paths over 260 characters. Leave room for
# C:\Users\<name>\Downloads\Pi-Web-windows-x64\ in front of "Pi Web\...".
longest="$(cd "$stage" && find . -type f | awk '{ if (length($0) > max) { max = length($0); path = $0 } } END { print max " " path }')"
echo "    longest path: $longest"
(( ${longest%% *} <= 180 )) || { echo "a path in the payload is too long for Explorer's unzip" >&2; exit 1; }

# Stops the server if the launcher is gone, behind the launcher's job.
cp "$here/../exit-with-app.cjs" "$here/../move-old-settings.cjs" "$payload/"
# The update check reads this copy's own file (Pi-Web-windows-<arch>.json).
printf '%s\n' "$arch" > "$payload/arch"

echo "==> Locales"
node "$here/../locales/strings.mjs"
mkdir -p "$payload/locales"
cp -R "$here"/../locales/*.lproj "$payload/locales/"

echo "==> Launcher"
if command -v dotnet >/dev/null; then
  # easytier-core.exe does not start without a packet.dll next to it.
  mkdir -p "$work/packet"
  cmd.exe //c "$(cygpath -w "$here/../easytier/packet-stub/build.cmd")" "$arch" "$(cygpath -w "$work/packet")"
  cp "$work/packet/packet.dll" "$payload/easytier/"
  dotnet build "$here/launcher/PiWeb.csproj" -c Release --nologo -v quiet \
    -p:Version="$version" -o "$work/launcher"
  cp "$work/launcher/Pi Web.exe" "$root/"
  [[ -f "$work/launcher/Pi Web.exe.config" ]] && cp "$work/launcher/Pi Web.exe.config" "$root/"
elif [[ "${REQUIRE_LAUNCHER:-}" == 1 ]]; then
  echo "dotnet is needed to build the launcher" >&2
  exit 1
else
  echo "    skipped: no dotnet here, so no zip either (payload left in $stage)"
  exit 0
fi

echo "==> Zip"
mkdir -p "$out"
zip="$out/Pi-Web-windows-$arch.zip"
rm -f "$zip"
if command -v 7z >/dev/null; then (cd "$stage" && 7z a -tzip -bso0 -bsp0 "$zip" "Pi Web")
elif command -v zip >/dev/null; then (cd "$stage" && zip -qr "$zip" "Pi Web")
else (cd "$stage" && powershell.exe -NoProfile -Command "Compress-Archive -Path 'Pi Web' -DestinationPath '$(cygpath -w "$zip")'"); fi
rm -rf "$work"
echo "    zip $(du -sh "$zip" | cut -f1)"
echo "    $zip"
# What installed apps read to find this one.
node "$here/../update-feed.mjs" "$zip" "$version"
