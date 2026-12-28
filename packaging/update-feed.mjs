// Writes what an installed app reads to find its update, next to the zip it
// describes: Pi-Web-macos-arm64.json for Pi-Web-macos-arm64.zip. Both are
// attached to the release, and the app asks for the file at
// releases/latest/download/<name>. That is a plain download: api.github.com
// answers 60 anonymous requests an hour per address, which everyone behind one
// proxy or office network shares (#2385).
//
//   node packaging/update-feed.mjs <zip> <version>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

export function writeUpdateFeed(zip, version) {
  const feed = zip.replace(/\.zip$/, ".json");
  if (feed === zip) throw new Error(`not a zip: ${zip}`);
  writeFileSync(feed, `${JSON.stringify({
    version,
    url: `https://github.com/agegr/pi-web/releases/download/v${version}/${basename(zip)}`,
    sha256: createHash("sha256").update(readFileSync(zip)).digest("hex"),
  }, null, 2)}\n`);
  return feed;
}

// import.meta.main, as in slim-next.mjs.
if (import.meta.main) {
  const [zip, version] = process.argv.slice(2);
  if (!zip || !version) throw new Error("usage: update-feed.mjs <zip> <version>");
  console.log(`    ${writeUpdateFeed(zip, version)}`);
}
