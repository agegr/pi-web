import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { getPackageDir } from "@earendil-works/pi-coding-agent";

const { readInterruptKeys } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./pi-keybindings.ts");
// Not exported by the package: the reader is held to what pi itself makes of each file.
const { KeybindingsManager } = await import(pathToFileURL(join(getPackageDir(), "dist/core/keybindings.js")).href);

test("reads app.interrupt as pi does", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-keybindings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "keybindings.json");
  assert.deepEqual(readInterruptKeys(path), ["escape"], "no file");

  const files = [
    ['{"app.interrupt": "ctrl+shift+x"}', ["ctrl+shift+x"]],
    ['{"app.interrupt": ["escape", "f8"]}', ["escape", "f8"]],
    ['{"app.interrupt": []}', []],
    ['\uFEFF{"app.interrupt": "f8"}', ["f8"]],
    ['{"interrupt": "f8"}', ["f8"]],
    ['{"interrupt": "f8", "app.interrupt": "f9"}', ["f9"]],
    ['{"app.clear": "f8"}', ["escape"]],
    ['{"app.interrupt": "cmd+x"}', ["escape"]],
    ['{"app.interrupt": ["f8", "nonsense"]}', ["escape"]],
    ['{"app.interrupt": null}', ["escape"]],
    ["[]", ["escape"]],
    ["{", ["escape"]],
  ];
  for (const [content, expected] of files) {
    await writeFile(path, content);
    assert.deepEqual(readInterruptKeys(path), expected, content);
    assert.deepEqual(KeybindingsManager.create(dir).getKeys("app.interrupt"), expected, `pi: ${content}`);
  }
});
