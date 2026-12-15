import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("Next file tracing leaves the build user's home out of the server bundle", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-web-trace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  await mkdir(home);
  await writeFile(join(home, "private.txt"), "private");
  const key = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  process.env[key] = home;
  assert.equal(homedir(), home);

  // Trace plain JS as webpack does. Put the fake home inside the trace root
  // so even a single-drive runner catches an overly broad directory glob.
  for (const name of ["directory-browser", "runtime-home"]) {
    const source = await readFile(new URL(`./${name}.ts`, import.meta.url), "utf8");
    await writeFile(join(root, `${name}.js`), stripTypeScriptTypes(source));
  }
  const { nodeFileTrace } = createRequire(import.meta.url)("next/dist/compiled/@vercel/nft");
  const { fileList } = await nodeFileTrace([join(root, "directory-browser.js")], { base: root, processCwd: root });
  assert.ok(fileList.has("runtime-home.js"));
  assert.ok(!fileList.has(join("home", "private.txt")));
});
