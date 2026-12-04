import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { replaceFileContents, replaceFileContentsSync } = await createJiti(import.meta.url).import("./file-upload.ts");

test("overwriting an upload preserves existing permissions despite the process umask", { skip: process.platform === "win32" }, async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "pi-upload-mode-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "script.sh");
  writeFileSync(file, "echo old\n");
  chmodSync(file, 0o755);
  const previousMask = process.umask(0o077);
  try {
    await replaceFileContents(file, Buffer.from("echo updated\n"));
  } finally {
    process.umask(previousMask);
  }
  assert.equal(readFileSync(file, "utf8"), "echo updated\n");
  assert.equal(statSync(file).mode & 0o777, 0o755);
});

test("the save's synchronous replace keeps the mode, and leaves nothing behind when refused", { skip: process.platform === "win32" }, (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "pi-upload-mode-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "config.yaml");
  writeFileSync(file, "a: 1\n");
  chmodSync(file, 0o640);

  replaceFileContentsSync(file, Buffer.from("a: 2\n"));
  assert.equal(readFileSync(file, "utf8"), "a: 2\n");
  assert.equal(statSync(file).mode & 0o777, 0o640);

  assert.throws(() => replaceFileContentsSync(file, Buffer.from("a: 3\n"), () => {
    throw new Error("changed");
  }), /changed/);
  assert.equal(readFileSync(file, "utf8"), "a: 2\n");
  assert.deepEqual(readdirSync(directory), ["config.yaml"]);

  symlinkSync(file, path.join(directory, "link.yaml"));
  assert.throws(() => replaceFileContentsSync(path.join(directory, "link.yaml"), Buffer.from("x")), /symbolic link/);
  assert.equal(readFileSync(file, "utf8"), "a: 2\n");
});
