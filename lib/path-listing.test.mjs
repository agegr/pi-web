import assert from "node:assert/strict";
import fs from "node:fs";
import os, { homedir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { parseAtPath, listAtPath, PATH_LISTING_LIMIT } = await jiti.import("./path-listing.ts");

const cwd = path.resolve("/home/me/project");

test("splits the typed prefix into the directory to list and the segment begun", () => {
  assert.deepEqual(parseAtPath(cwd, "~/Dev/ap"), {
    displayBase: "~/Dev/",
    directory: path.resolve(homedir(), "Dev"),
    namePrefix: "ap",
  });
  assert.deepEqual(parseAtPath(cwd, "../other/"), {
    displayBase: "../other/",
    directory: path.resolve("/home/me/other"),
    namePrefix: "",
  });
  assert.deepEqual(parseAtPath(cwd, "./src"), {
    displayBase: "./",
    directory: cwd,
    namePrefix: "src",
  });
  assert.deepEqual(parseAtPath(cwd, "/usr/lo"), {
    displayBase: "/usr/",
    directory: path.resolve("/usr"),
    namePrefix: "lo",
  });
});

test("names the home, current and parent directory themselves", () => {
  assert.deepEqual(parseAtPath(cwd, "~"), {
    displayBase: "~/",
    directory: homedir(),
    namePrefix: "",
  });
  assert.deepEqual(parseAtPath(cwd, "."), {
    displayBase: "./",
    directory: cwd,
    namePrefix: "",
  });
  assert.deepEqual(parseAtPath(cwd, ".."), {
    displayBase: "../",
    directory: path.resolve("/home/me"),
    namePrefix: "",
  });
});

test("splits a Windows path on its backslashes and keeps them as typed", () => {
  assert.deepEqual(
    { displayBase: parseAtPath(cwd, "C:\\Users\\da").displayBase, namePrefix: parseAtPath(cwd, "C:\\Users\\da").namePrefix },
    { displayBase: "C:\\Users\\", namePrefix: "da" },
  );
  assert.equal(parseAtPath(cwd, "C:/Users/da").displayBase, "C:/Users/");
});

test("a Windows-looking prefix is absolute on Windows only; elsewhere it names a child of the cwd", () => {
  // On Windows path.resolve answers C:\Users; on POSIX the same text is a
  // legal file name, and listing a child of the cwd that nobody typed is
  // harmless: the menu shows no entries.
  const expected = process.platform === "win32" ? path.resolve("C:\\Users") : path.resolve(cwd, "C:\\Users\\");
  assert.equal(parseAtPath(cwd, "C:\\Users\\da").directory, expected);
});

test("a project path without a directory part is not a path listing", async () => {
  assert.equal(parseAtPath(cwd, "src"), null);
  assert.equal(parseAtPath(cwd, "~someone"), null);
  assert.deepEqual(await listAtPath(cwd, "src"), { entries: [], truncated: false });
});

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-path-listing-")));
const target = path.join(base, "target");
fs.mkdirSync(path.join(target, "sub"), { recursive: true });
fs.writeFileSync(path.join(target, "sub", "inner.ts"), "");
fs.writeFileSync(path.join(target, "z.txt"), "");
fs.symlinkSync(path.join(target, "sub"), path.join(target, "link"), "junction");
fs.symlinkSync(path.join(target, "nowhere"), path.join(target, "broken"), "junction");
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

test("lists files and folders under the typed prefix, folders first, a symlink to a folder as one", async () => {
  assert.deepEqual(await listAtPath(cwd, `${target}${path.sep}`), {
    entries: [
      { path: `${target}${path.sep}link`, isDir: true },
      { path: `${target}${path.sep}sub`, isDir: true },
      { path: `${target}${path.sep}z.txt`, isDir: false },
    ],
    truncated: false,
  });
  assert.deepEqual(await listAtPath(cwd, `${target}/z`), {
    entries: [{ path: `${target}/z.txt`, isDir: false }],
    truncated: false,
  });
});

const fuzzy = path.join(base, "fuzzy");
fs.mkdirSync(path.join(fuzzy, "nested"), { recursive: true });
fs.mkdirSync(path.join(fuzzy, "nest"), { recursive: true });
fs.writeFileSync(path.join(fuzzy, "nest.txt"), "");
fs.writeFileSync(path.join(fuzzy, "ChatInput.tsx"), "");
fs.writeFileSync(path.join(fuzzy, "notes.md"), "");

test("matches a name by prefix, substring or letters in order, folders before files", async () => {
  const listed = `${fuzzy}${path.sep}`;
  // Prefix matches, folders first even though `nest` and `nested` differ.
  assert.deepEqual((await listAtPath(cwd, `${listed}nest`)).entries.map((entry) => entry.path), [
    `${listed}nest`,
    `${listed}nested`,
    `${listed}nest.txt`,
  ]);
  // A substring of the name, as the TUI's fd search finds it.
  assert.deepEqual((await listAtPath(cwd, `${listed}put`)).entries, [
    { path: `${listed}ChatInput.tsx`, isDir: false },
  ]);
  // The letters in order, the index's low-weight fuzzy fallback.
  assert.deepEqual((await listAtPath(cwd, `${listed}chinput`)).entries, [
    { path: `${listed}ChatInput.tsx`, isDir: false },
  ]);
  assert.deepEqual((await listAtPath(cwd, `${listed}zzz`)).entries, []);
});

test("a directory past the limit is capped and flagged; a begun segment narrows it server-side", async () => {
  for (let i = 0; i < PATH_LISTING_LIMIT + 1; i++) fs.writeFileSync(path.join(target, `f-${String(i).padStart(4, "0")}`), "");

  const capped = await listAtPath(cwd, `${target}${path.sep}`);
  assert.equal(capped.entries.length, PATH_LISTING_LIMIT);
  assert.equal(capped.truncated, true);
  assert.deepEqual(await listAtPath(cwd, `${target}/f-0200`), {
    entries: [{ path: `${target}/f-0200`, isDir: false }],
    truncated: false,
  });
});
