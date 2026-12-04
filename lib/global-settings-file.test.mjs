import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { readGlobalSettings, updateGlobalSettings } = await createJiti(import.meta.url, { moduleCache: false })
  .import("./global-settings-file.ts");

async function settingsDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-global-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, settingsPath: join(dir, "settings.json") };
}

test("a settings file that does not parse is reported, naming the file, and left where it is", async (t) => {
  const { dir, settingsPath } = await settingsDir(t);
  await writeFile(settingsPath, "{ not json");

  // The parser's text alone does not say which file is broken, so the path is
  // in the message.
  await assert.rejects(
    readGlobalSettings(settingsPath, (settings) => settings),
    (error) => {
      assert.ok(error instanceof SyntaxError, "the parser's own error type");
      assert.ok(error.message.startsWith(`${settingsPath}: `), error.message);
      return true;
    },
  );

  // The file is pi's own, and pi reads it too: it stays where it is, so pi
  // keeps reporting the same failure and the user can repair it by hand.
  assert.deepEqual(await readdir(dir), ["settings.json"]);
  assert.equal(await readFile(settingsPath, "utf8"), "{ not json");
});

test("a write against a settings file that does not parse is refused, and its bytes are kept", async (t) => {
  const { dir, settingsPath } = await settingsDir(t);
  await writeFile(settingsPath, "{ not json");

  await assert.rejects(
    updateGlobalSettings(settingsPath, (settings) => { settings.defaultTools = ["read"]; }),
    (error) => {
      assert.ok(error instanceof SyntaxError, "the parser's own error type");
      assert.ok(error.message.startsWith(`${settingsPath}: `), error.message);
      return true;
    },
  );
  assert.deepEqual(await readdir(dir), ["settings.json"]);
  assert.equal(await readFile(settingsPath, "utf8"), "{ not json");
});

test("a settings file that is not an object keeps its own message", async (t) => {
  const { dir, settingsPath } = await settingsDir(t);
  await writeFile(settingsPath, "[1, 2]");

  await assert.rejects(
    updateGlobalSettings(settingsPath, (settings) => { settings.defaultTools = ["read"]; }),
    /Invalid settings\.json: expected an object/,
  );
  assert.deepEqual(await readdir(dir), ["settings.json"]);
  assert.equal(await readFile(settingsPath, "utf8"), "[1, 2]");
});

test("a settings file pi reads, with a byte-order mark or empty, is read the same way", async (t) => {
  const { SettingsManager } = await createJiti(import.meta.url).import("@earendil-works/pi-coding-agent");
  // Windows PowerShell 5.1's `-Encoding utf8` and Notepad's "UTF-8 with BOM" write the mark.
  for (const [label, content, expected] of [
    ["BOM", `﻿${JSON.stringify({ defaultModel: "m" })}`, { defaultModel: "m" }],
    ["empty", "", {}],
  ]) {
    const { dir, settingsPath } = await settingsDir(t);
    await writeFile(settingsPath, content);
    // pi itself loads this file without an error.
    assert.deepEqual(SettingsManager.create(dir, dir).drainErrors(), [], label);

    assert.deepEqual(await readGlobalSettings(settingsPath, (settings) => settings), expected, label);
    await updateGlobalSettings(settingsPath, (settings) => { settings.defaultTools = ["read"]; });
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { ...expected, defaultTools: ["read"] }, label);
  }
});

test("a valid settings file is read and written as it is", async (t) => {
  const { dir, settingsPath } = await settingsDir(t);
  await writeFile(settingsPath, JSON.stringify({ defaultModel: "m" }));

  assert.deepEqual(await readGlobalSettings(settingsPath, (settings) => settings), { defaultModel: "m" });
  await updateGlobalSettings(settingsPath, (settings) => { settings.defaultTools = ["read"]; });
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { defaultModel: "m", defaultTools: ["read"] });
  assert.deepEqual(await readdir(dir), ["settings.json"]);
});

test("parallel reads of the settings file wait milliseconds on each other's lock, not seconds", async (t) => {
  const { settingsPath } = await settingsDir(t);
  await writeFile(settingsPath, JSON.stringify({ steeringMode: "all" }));

  // Settings › General reads the file from several routes at once. Each holds
  // the lock for milliseconds, so a reader that finds it held must not back
  // off for `retry`'s default 1 s, 2 s, 4 s.
  const started = performance.now();
  const reads = await Promise.all(
    Array.from({ length: 4 }, () => readGlobalSettings(settingsPath, (settings) => settings.steeringMode)),
  );
  const elapsed = performance.now() - started;

  assert.deepEqual(reads, ["all", "all", "all", "all"]);
  assert.ok(elapsed < 900, `four parallel reads took ${Math.round(elapsed)} ms`);
});
