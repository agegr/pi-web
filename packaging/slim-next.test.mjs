import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { slimNext, writeNextConfigMjs } from "./slim-next.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "slim-next-"));
after(() => rmSync(root, { recursive: true, force: true }));

function touch(path, text = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function nodeModules(name, serverChunk) {
  const mods = join(root, name, "node_modules");
  const app = join(mods, "@agegr/pi-web");
  mkdirSync(app, { recursive: true });
  copyFileSync(join(repo, "next.config.ts"), join(app, "next.config.ts"));
  copyFileSync(join(repo, "package.json"), join(app, "package.json"));
  touch(join(app, ".next/server/app/page.js"), serverChunk);
  for (const file of [
    "@next/swc-darwin-arm64/next-swc.darwin-arm64.node",
    "@next/env/index.js",
    "@next/safe-image-optimization/index.js",
    "@next/safe-image-optimization-darwin-arm64/index.js",
    "sharp/package.json",
    "@img/sharp-darwin-arm64/package.json",
    "next/dist/compiled/next-server/app-page.runtime.prod.js",
    "next/dist/compiled/next-server/app-page.runtime.dev.js",
    "next/dist/compiled/next-server/app-page-experimental.runtime.prod.js",
    "next/dist/compiled/react-dom/index.js",
    "next/dist/compiled/react-dom-experimental/index.js",
  ]) {
    touch(join(mods, file));
  }
  return mods;
}

test("the repository's next.config.ts becomes a working next.config.mjs", async () => {
  const dir = join(root, "config");
  mkdirSync(dir);
  copyFileSync(join(repo, "next.config.ts"), join(dir, "next.config.ts"));
  copyFileSync(join(repo, "package.json"), join(dir, "package.json"));

  const config = await writeNextConfigMjs(dir);

  assert.equal(existsSync(join(dir, "next.config.ts")), false);
  assert.equal(existsSync(join(dir, "next.config.mjs")), true);
  assert.equal(config.experimental.proxyClientMaxBodySize, "128mb");
  assert.equal(config.images.unoptimized, true);
});

test("only what next start does not load goes", async () => {
  const mods = nodeModules("stable", 'require("next/dist/compiled/next-server/app-page.runtime.prod.js")');

  await slimNext(mods);

  const gone = [
    "@next/swc-darwin-arm64",
    "@next/safe-image-optimization",
    "@next/safe-image-optimization-darwin-arm64",
    "sharp",
    "@img",
    "next/dist/compiled/next-server/app-page.runtime.dev.js",
    "next/dist/compiled/next-server/app-page-experimental.runtime.prod.js",
    "next/dist/compiled/react-dom-experimental",
  ];
  const kept = [
    "@next/env/index.js",
    "next/dist/compiled/next-server/app-page.runtime.prod.js",
    "next/dist/compiled/react-dom/index.js",
    "@agegr/pi-web/next.config.mjs",
  ];
  for (const path of gone) assert.equal(existsSync(join(mods, path)), false, path);
  for (const path of kept) assert.equal(existsSync(join(mods, path)), true, path);
});

test("an app next to its node_modules, as in the Docker image, is slimmed too", async () => {
  const mods = nodeModules("docker", "");
  const app = join(root, "docker");
  copyFileSync(join(repo, "next.config.ts"), join(app, "next.config.ts"));
  copyFileSync(join(repo, "package.json"), join(app, "package.json"));
  touch(join(app, ".next/server/app/page.js"), 'require("next/dist/compiled/next-server/app-page.runtime.prod.js")');

  await slimNext(mods, app);

  assert.equal(existsSync(join(mods, "@next/swc-darwin-arm64")), false);
  assert.equal(existsSync(join(mods, "next/dist/compiled/react-dom-experimental")), false);
  assert.equal(existsSync(join(mods, "next/dist/compiled/next-server/app-page.runtime.prod.js")), true);
  assert.equal(existsSync(join(app, "next.config.mjs")), true);
  assert.equal(existsSync(join(app, "next.config.ts")), false);
});

test("a build on React's experimental channel keeps the experimental runtimes", async () => {
  const mods = nodeModules(
    "experimental",
    'require("next/dist/compiled/next-server/app-page-experimental.runtime.prod.js")',
  );

  await slimNext(mods);

  assert.equal(existsSync(join(mods, "next/dist/compiled/next-server/app-page-experimental.runtime.prod.js")), true);
  assert.equal(existsSync(join(mods, "next/dist/compiled/react-dom-experimental/index.js")), true);
});

test("run through a symlinked path, the command still slims", () => {
  const mods = nodeModules("cli", 'require("next/dist/compiled/next-server/app-page.runtime.prod.js")');
  // A symlinked folder, as /tmp is on macOS: the path Node is given is not
  // the one import.meta.url resolves to.
  const link = join(root, "packaging-link");
  symlinkSync(join(repo, "packaging"), link, "junction");

  execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(link, "slim-next.mjs"), mods]);

  assert.equal(existsSync(join(mods, "@next/swc-darwin-arm64")), false);
  assert.equal(existsSync(join(mods, "@agegr/pi-web/next.config.mjs")), true);
});
