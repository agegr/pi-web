import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-index-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRootsCache = globalThis.__piAllowedRootsCache;
const previousAdditionalRoots = globalThis.__piAdditionalAllowedRoots;
delete globalThis.__piAllowedRootsCache;
delete globalThis.__piAdditionalAllowedRoots;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR);
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRootsCache;
  globalThis.__piAdditionalAllowedRoots = previousAdditionalRoots;
  delete globalThis.__piFileIndexCache;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");
const { NextRequest } = await jiti.import("next/server");

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", stdio: "pipe" });
}

async function list(cwd) {
  const url = new URL("http://localhost/api/file-index");
  url.searchParams.set("cwd", cwd);
  return (await (await GET(new NextRequest(url))).json()).files;
}

/** Runs `read` as the route does on Windows, whichever system the test runs on. */
async function onWindows(read) {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    return await read();
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
}

test("the @ index lists a file in a merge conflict once", async () => {
  const root = fs.mkdtempSync(path.join(base, "repo-"));
  git(root, "init", "--quiet", "-b", "main");
  allowFileRoot(root);
  fs.writeFileSync(path.join(root, "keep.txt"), "base\n");
  fs.writeFileSync(path.join(root, "other.txt"), "x\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  git(root, "checkout", "-qb", "other");
  fs.writeFileSync(path.join(root, "keep.txt"), "other\n");
  git(root, "commit", "-qam", "other");
  git(root, "checkout", "-q", "main");
  fs.writeFileSync(path.join(root, "keep.txt"), "main\n");
  git(root, "commit", "-qam", "main");
  assert.throws(() => git(root, "merge", "other"));
  fs.writeFileSync(path.join(root, "new file.txt"), "n\n");

  assert.deepEqual((await list(root)).sort(), ["keep.txt", "new file.txt", "other.txt"]);
});

test("the @ index lists tracked and untracked files as git ls-files does, in a repository and a folder of one", async () => {
  const root = fs.mkdtempSync(path.join(base, "repo-"));
  git(root, "init", "--quiet", "-b", "main");
  allowFileRoot(root);
  const write = (name) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), `${name}\n`);
  };
  for (const name of ["changed.txt", "deleted.txt", "renamed.txt", "sub dir/tracked.txt", "outside/tracked.txt"]) write(name);
  fs.writeFileSync(path.join(root, ".gitignore"), "*.log\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  for (const name of ["changed.txt", "new.txt", "debug.log", "sub dir/new/a \u00fc.txt", "sub dir/debug.log", "outside/new.txt"]) write(name);
  fs.rmSync(path.join(root, "deleted.txt"));
  git(root, "mv", "renamed.txt", "moved.txt");
  write("added.txt");
  git(root, "add", "added.txt");

  for (const cwd of [root, path.join(root, "sub dir")]) {
    const expected = git(cwd, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
    assert.ok(expected.length >= 2);
    assert.deepEqual(await list(cwd), expected);
    delete globalThis.__piFileIndexCache;
    assert.deepEqual(await onWindows(() => list(cwd)), expected);
  }
});

test("on Windows, a git status that takes too long gives way to one ls-files, and is not tried again at once", { skip: process.platform === "win32" }, async (t) => {
  const root = fs.mkdtempSync(path.join(base, "repo-"));
  git(root, "init", "--quiet", "-b", "main");
  allowFileRoot(root);
  fs.writeFileSync(path.join(root, ".gitignore"), "*.log\n");
  fs.writeFileSync(path.join(root, "debug.log"), "x\n");
  git(root, "add", ".");
  fs.writeFileSync(path.join(root, "new.txt"), "x\n");

  // A git whose `status` never ends, noting each command it is asked for.
  const bin = fs.mkdtempSync(path.join(base, "bin-"));
  const log = path.join(bin, "asked");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$3" >> "${log}"\n[ "$3" = status ] && exec sleep 60\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  const savedPath = process.env.PATH;
  t.after(() => { process.env.PATH = savedPath; });
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`;

  for (const asked of [["ls-files", "ls-files", "rev-parse", "status"], ["ls-files"]]) {
    fs.rmSync(log, { force: true });
    delete globalThis.__piFileIndexCache;
    assert.deepEqual(await onWindows(() => list(root)), ["new.txt", ".gitignore"]);
    assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n").sort(), asked);
  }
});

const LAST_FILE = "d1/d2/d3/d4/d5/d6/d7/d8/last.txt";

/** A folder outside git: five levels of three folders with two files each, and what the walk leaves out. */
function createPlainFolder() {
  const root = fs.mkdtempSync(path.join(base, "plain-"));
  const fill = (dir, depth) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const file of ["a.txt", "z.txt"]) fs.writeFileSync(path.join(dir, file), "");
    if (depth < 4) for (const child of ["m", "n", "o"]) fill(path.join(dir, child), depth + 1);
  };
  fill(root, 0);
  fs.mkdirSync(path.join(root, "node_modules", "dep"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules", "dep", "index.js"), "");
  // The walk reads eight levels below the root: d8, not d9.
  const tooDeep = path.join(root, path.dirname(LAST_FILE), "d9");
  fs.mkdirSync(tooDeep, { recursive: true });
  fs.writeFileSync(path.join(root, LAST_FILE), "");
  fs.writeFileSync(path.join(tooDeep, "too-deep.txt"), "");
  allowFileRoot(root);
  return root;
}

/** The listing's definition: one folder after the other, breadth first, entries in readdir order. */
function breadthFirst(root) {
  const files = [];
  const queue = [{ rel: "", depth: 0 }];
  for (const { rel, depth } of queue) {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isFile()) files.push(child);
      else if (depth < 8) queue.push({ rel: child, depth: depth + 1 });
    }
  }
  return files;
}

const readsIn = (mock, root) => mock.mock.calls.map((call) => String(call.arguments[0])).filter((dir) => dir.startsWith(root));

test("a folder outside git is listed breadth first, without synchronous reads", async (t) => {
  const root = createPlainFolder();
  const expected = breadthFirst(root);
  const readdirSync = t.mock.method(fs, "readdirSync");
  const files = await list(root);

  assert.deepEqual(readsIn(readdirSync, root), []);
  assert.deepEqual(files, expected);
  assert.ok(files.includes(LAST_FILE));
  assert.ok(!files.some((file) => file.includes("too-deep") || file.includes("node_modules")));
});

test("a link outside git is listed by its own name, as in a repository", async () => {
  const outside = fs.mkdtempSync(path.join(base, "linked-"));
  fs.writeFileSync(path.join(outside, "inside.txt"), "");
  const fill = (root) => {
    fs.writeFileSync(path.join(root, "a.txt"), "");
    // A junction on Windows, where a symbolic link needs a privilege.
    fs.symlinkSync(outside, path.join(root, "shared"), "junction");
    allowFileRoot(root);
    return root;
  };
  const repository = fill(fs.mkdtempSync(path.join(base, "repo-")));
  git(repository, "init", "--quiet", "-b", "main");
  const plain = fill(fs.mkdtempSync(path.join(base, "plain-")));

  assert.deepEqual((await list(plain)).sort(), ["a.txt", "shared"]);
  if (process.platform !== "win32") assert.deepEqual((await list(repository)).sort(), ["a.txt", "shared"]);
});

test("requests made while a folder is being walked share that walk", async (t) => {
  const root = createPlainFolder();
  const readdir = t.mock.method(fs.promises, "readdir");
  const [first, second] = await Promise.all([list(root), list(root)]);
  await list(root);

  const reads = readsIn(readdir, root);
  assert.ok(reads.length > 0);
  assert.equal(new Set(reads).size, reads.length, "no folder is read twice");
  assert.ok(first.includes(LAST_FILE));
  assert.deepEqual(second, first);
});
