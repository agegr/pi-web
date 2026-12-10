import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// `/` renders entirely on the client, so one chunk old Safari cannot parse is a
// blank page. Next 16 targets Safari 16.4+; lowering Safari and iOS to 16.2
// makes SWC turn class `static {}` blocks into private static fields. Other
// node_modules keep their syntax unless transpiled (mermaid's lazy chunks are).
// The other entries stay at Next's defaults. Lookbehind is linted (eslint.config.mjs).
const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const nextConfig = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");

test("the client build targets Safari and iOS 16.2, other browsers at Next's defaults", () => {
  assert.deepEqual(packageJson.browserslist, ["chrome 111", "edge 111", "firefox 111", "safari 16.2", "ios_saf 16.2"]);
});

test("mermaid and its parser are transpiled for old Safari", () => {
  const list = nextConfig.match(/transpilePackages:\s*\[([^\]]*)\]/)?.[1] ?? "";
  for (const name of ["mermaid", "@mermaid-js/parser"]) assert.ok(list.includes(`"${name}"`), `${name} in transpilePackages`);
});
