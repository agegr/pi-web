import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-upload-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRoots = globalThis.__piAllowedRootsCache;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { POST } = await jiti.import("./[...path]/route.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { NextRequest } = await jiti.import("next/server");

function fixture() {
  const directory = fs.mkdtempSync(path.join(base, "files-"));
  globalThis.__piAllowedRootsCache = { roots: new Set([directory]), expiresAt: Date.now() + 60_000 };
  const destination = path.join(directory, "important.txt");
  fs.writeFileSync(destination, "original contents");
  return { directory, destination };
}

async function upload(directory, strategy = "overwrite", names = ["important.txt"], contents = "replacement", paths = [], sessionId = null) {
  const encoded = encodeFilePathForApi(directory);
  const query = `type=upload&conflict=${strategy}${sessionId ? `&sessionId=${sessionId}` : ""}`;
  const form = new FormData();
  for (const name of names) form.append("files", new File([contents], name));
  for (const uploadPath of paths) form.append("paths", uploadPath);
  return POST(new NextRequest(`http://localhost/api/files/${encoded}?${query}`, {
    method: "POST", headers: { host: "localhost" }, body: form,
  }), { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) });
}

for (const partial of [false, true]) {
  test(`failed overwrite preserves original and cleans staging (partial write: ${partial})`, async (t) => {
    const { directory, destination } = fixture();
    const write = fs.promises.writeFile;
    let injected = false;
    t.mock.method(fs.promises, "writeFile", async (target, ...args) => {
      if (String(target).startsWith(directory + path.sep)) {
        injected = true;
        if (partial) await write(target, "partial replacement", args[1]);
        throw Object.assign(new Error("simulated ENOSPC"), { code: "ENOSPC" });
      }
      return write(target, ...args);
    });
    const response = await upload(directory);
    assert.equal(injected, true);
    assert.equal(response.status, 207);
    assert.deepEqual(await response.json(), {
      uploaded: [], skipped: [], errors: [{ name: "important.txt", error: "simulated ENOSPC" }],
    });
    assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
    assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
  });
}

test("failed replacement rename preserves original and cleans staging", async (t) => {
  const { directory, destination } = fixture();
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === destination) {
      assert.equal(fs.readFileSync(from, "utf8"), "replacement");
      assert.equal(fs.readFileSync(to, "utf8"), "original contents");
      throw Object.assign(new Error("simulated EACCES"), { code: "EACCES" });
    }
    return rename(from, to);
  });
  const response = await upload(directory);
  assert.equal(response.status, 207);
  assert.equal((await response.json()).errors[0].error, "simulated EACCES");
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("successful overwrite and fresh upload leave only complete destination files", async () => {
  const { directory, destination } = fixture();
  const response = await upload(directory, "overwrite", ["important.txt", "new.txt"]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: ["important.txt", "new.txt"], skipped: [], errors: [] });
  assert.equal(fs.readFileSync(destination, "utf8"), "replacement");
  assert.equal(fs.readFileSync(path.join(directory, "new.txt"), "utf8"), "replacement");
  assert.deepEqual(fs.readdirSync(directory).sort(), ["important.txt", "new.txt"]);
});

test("refuses a destination changed to a link while the replacement is staged", async (t) => {
  const { directory, destination } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "changed-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "private contents");
  const write = fs.promises.writeFile;
  t.mock.method(fs.promises, "writeFile", async (target, ...args) => {
    const result = await write(target, ...args);
    if (String(target).startsWith(directory + path.sep)) {
      fs.unlinkSync(destination);
      fs.symlinkSync(outside, destination, process.platform === "win32" ? "junction" : "dir");
    }
    return result;
  });
  const response = await upload(directory);
  assert.equal(response.status, 207);
  assert.equal((await response.json()).errors[0].error, "Cannot replace a directory or symbolic link");
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "private contents");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("one file may fill the 100MB limit, and one byte more is refused", async () => {
  const { directory } = fixture();
  const limit = 100 * 1024 * 1024;

  const atLimit = await upload(directory, "error", ["full.bin"], Buffer.alloc(limit));
  assert.equal(atLimit.status, 200);
  assert.deepEqual(await atLimit.json(), { uploaded: ["full.bin"], skipped: [], errors: [] });
  assert.equal(fs.statSync(path.join(directory, "full.bin")).size, limit);

  const over = await upload(directory, "error", ["over.bin"], Buffer.alloc(limit + 1));
  assert.equal(over.status, 413);
  assert.deepEqual(await over.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(fs.readdirSync(directory).sort(), ["full.bin", "important.txt"]);
});

test("files that pass the limit only together are refused before any is written", async () => {
  const { directory } = fixture();
  const half = Buffer.alloc(50 * 1024 * 1024 + 1);
  const response = await upload(directory, "error", ["first.bin", "second.bin"], half);
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("error and skip conflict strategies preserve the existing file", async () => {
  const { directory, destination } = fixture();
  assert.equal((await upload(directory, "error")).status, 409);
  const response = await upload(directory, "skip");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: [], skipped: ["important.txt"], errors: [] });
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
});

test("overwrite refuses directories and directory links without touching their targets", async () => {
  const { directory } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "private contents");
  fs.mkdirSync(path.join(directory, "folder"));
  fs.symlinkSync(outside, path.join(directory, "linked"), process.platform === "win32" ? "junction" : "dir");
  const response = await upload(directory, "overwrite", ["folder", "linked"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.uploaded, []);
  assert.deepEqual(body.errors.map((entry) => entry.name), ["folder", "linked"]);
  assert.equal(fs.lstatSync(path.join(directory, "linked")).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "private contents");
});

async function check(directory, paths) {
  const encoded = encodeFilePathForApi(directory);
  return POST(new NextRequest(`http://localhost/api/files/${encoded}?type=upload-check`, {
    method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ paths }),
  }), { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) });
}

test("a folder upload writes each file at its path, creating the folders", async () => {
  const { directory } = fixture();
  const paths = ["data/a.csv", "data/sub/b.csv"];
  const response = await upload(directory, "error", ["a.csv", "b.csv"], "rows", paths);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: paths, skipped: [], errors: [] });
  assert.equal(fs.readFileSync(path.join(directory, "data", "sub", "b.csv"), "utf8"), "rows");

  const checked = await check(directory, [...paths, "data/new.csv"]);
  assert.deepEqual(await checked.json(), { conflicts: paths, nonReplaceable: [] });
  const skipped = await upload(directory, "skip", ["a.csv", "new.csv"], "again", ["data/a.csv", "data/new.csv"]);
  assert.deepEqual(await skipped.json(), { uploaded: ["data/new.csv"], skipped: ["data/a.csv"], errors: [] });
  assert.equal(fs.readFileSync(path.join(directory, "data", "a.csv"), "utf8"), "rows");
});

test("a folder upload refuses unsafe paths before writing anything", async () => {
  const { directory } = fixture();
  fs.mkdirSync(path.join(directory, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(directory, ".git", "config"), "[core]\n");
  for (const unsafe of [
    "../escape.txt",
    "/abs.txt",
    "data/../../escape.txt",
    ".git/hooks/pre-commit",
    ".git::$INDEX_ALLOCATION/config",
    ".git:$I30:$INDEX_ALLOCATION/hooks/post-commit",
    ".git::$DATA",
  ]) {
    const response = await upload(directory, "overwrite", ["ok.txt", "x.txt"], "x", ["ok.txt", unsafe]);
    assert.equal(response.status, 400, unsafe);
    const checked = await check(directory, [unsafe]);
    assert.equal(checked.status, 400, unsafe);
  }
  // Targeting `.git` via NTFS stream syntax as the upload directory itself is refused too.
  assert.equal((await upload(path.join(directory, ".git::$INDEX_ALLOCATION"), "overwrite", ["config"], "pwned")).status, 403);
  assert.equal(fs.readFileSync(path.join(directory, ".git", "config"), "utf8"), "[core]\n");
  const mismatched = await upload(directory, "error", ["a.txt", "b.txt"], "x", ["a.txt"]);
  assert.equal(mismatched.status, 400);
  assert.deepEqual(fs.readdirSync(directory).sort(), [".git", "important.txt"]);
  assert.equal(fs.existsSync(path.join(base, "escape.txt")), false);
});

test("a folder upload never writes through a link or into a file on its way", async () => {
  const { directory } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "upload-link-outside-"));
  fs.symlinkSync(outside, path.join(directory, "linked"), process.platform === "win32" ? "junction" : "dir");
  const response = await upload(directory, "overwrite", ["x.txt", "y.txt", "z.txt"], "x", ["linked/x.txt", "important.txt/y.txt", "fine/z.txt"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.uploaded, ["fine/z.txt"]);
  assert.deepEqual(body.errors, [
    { name: "linked/x.txt", error: "linked is not a folder" },
    { name: "important.txt/y.txt", error: "important.txt is not a folder" },
  ]);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("a name taken after the check fails as already existing, without the server's path", async (t) => {
  const { directory } = fixture();
  const write = fs.promises.writeFile;
  // Another writer (or, on a case-insensitive disk, `A/x` before `a/x`) takes the name first.
  t.mock.method(fs.promises, "writeFile", async (target, ...args) => {
    if (String(target) === path.join(directory, "data", "late.txt")) fs.writeFileSync(target, "theirs");
    return write(target, ...args);
  });
  const response = await upload(directory, "error", ["late.txt"], "mine", ["data/late.txt"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.errors, [{ name: "data/late.txt", error: "Already exists" }]);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(fs.readFileSync(path.join(directory, "data", "late.txt"), "utf8"), "theirs");
});

test("on a case-insensitive disk, overwriting never lets one file of the upload replace another", async (t) => {
  const { directory } = fixture();
  if (!fs.existsSync(path.join(directory, "IMPORTANT.txt"))) {
    t.skip("case-sensitive disk: important.txt and IMPORTANT.txt are two files");
    return;
  }
  const encoded = encodeFilePathForApi(directory);
  const form = new FormData();
  form.append("files", new File(["first"], "important.txt"));
  form.append("files", new File(["second"], "IMPORTANT.txt"));
  const response = await POST(new NextRequest(`http://localhost/api/files/${encoded}?type=upload&conflict=overwrite`, {
    method: "POST", headers: { host: "localhost" }, body: form,
  }), { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) });
  assert.equal(response.status, 207);
  assert.deepEqual(await response.json(), {
    uploaded: ["important.txt"], skipped: [], errors: [{ name: "IMPORTANT.txt", error: "Already exists" }],
  });
  assert.equal(fs.readFileSync(path.join(directory, "important.txt"), "utf8"), "first");
});

// A session whose tools are routed to another machine (the `pi-ssh-remote`
// extension): its upload belongs in that machine's folder, and a name that is
// already there is refused before any byte goes out.
test("an upload of a remote-workspace session goes over ssh, and nothing is written here", async () => {
  const { directory } = fixture();
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const projectDir = path.join(agentDir, "sessions", directory.replace(/[/\\]/g, "-"));
  fs.mkdirSync(projectDir, { recursive: true });
  const record = (data) => JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: "2026-12-04T00:00:00.000Z", cwd: directory }) + "\n"
    + JSON.stringify({ type: "custom", id: "c1", parentId: null, timestamp: "2026-12-04T00:00:00.000Z", customType: "pi-ssh-remote-state", data }) + "\n";
  fs.writeFileSync(path.join(projectDir, `2026-12-04T00-00-00-000_${sessionId}.jsonl`), record({
    version: 1, connected: true, command: "ssh testuser@example.invalid", cwd: "/remote/work", routeRemoteTools: true,
  }));
  // What the extension recorded is the only endpoint an upload may reach.
  fs.writeFileSync(path.join(agentDir, "ssh-remote-config.json"), JSON.stringify({
    endpoints: { "testuser@example.invalid:22": { sshCommand: "ssh testuser@example.invalid" } },
  }));
  // A stand-in for ssh: it records the words it was given and takes the bytes.
  const bin = fs.mkdtempSync(path.join(base, "bin-"));
  const log = path.join(bin, "ssh.log");
  fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\nprintf '%s\\n' "$@" >> ${log}\ncat > ${path.join(bin, "received")}\n`);
  fs.chmodSync(path.join(bin, "ssh"), 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}:${previousPath}`;
  try {
    const response = await upload(directory, "error", ["a file.txt"], "payload", ["a file.txt"], sessionId);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      uploaded: ["a file.txt"],
      skipped: [],
      errors: [],
      remote: { endpoint: "testuser@example.invalid:22", directory: "/remote/work" },
    });
    assert.equal(fs.existsSync(path.join(directory, "a file.txt")), false, "nothing was written on this machine");
    const asked = fs.readFileSync(log, "utf8");
    assert.ok(asked.includes("BatchMode=yes"), "an endpoint needing a password fails instead of waiting");
    assert.ok(asked.includes(`cat > '/remote/work/a file.txt'`), "the name stays one quoted word of the remote command");
    assert.equal(fs.readFileSync(path.join(bin, "received"), "utf8"), "payload");

    // A word in the session parameter that is not a session id is refused; a
    // well-formed id of a session that recorded no workspace uploads here.
    const malformed = await upload(directory, "overwrite", ["important.txt"], "replacement", [], "../../etc/passwd");
    assert.equal(malformed.status, 400);
    assert.equal(fs.readFileSync(path.join(directory, "important.txt"), "utf8"), "original contents", "a bad session word writes nothing");
  } finally {
    process.env.PATH = previousPath;
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(path.join(agentDir, "ssh-remote-config.json"), { force: true });
  }
});

test("a session that recorded no remote workspace uploads here, as always", async () => {
  const { directory } = fixture();
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const sessionId = "33333333-3333-4333-8333-333333333333";
  const projectDir = path.join(agentDir, "sessions", directory.replace(/[/\\]/g, "-"));
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, `2026-12-04T00-00-00-000_${sessionId}.jsonl`), JSON.stringify({
    type: "session", version: 3, id: sessionId, timestamp: "2026-12-04T00:00:00.000Z", cwd: directory,
  }) + "\n");
  try {
    const response = await upload(directory, "overwrite", ["important.txt"], "replacement", ["important.txt"], sessionId);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { uploaded: ["important.txt"], skipped: [], errors: [] });
    assert.equal(fs.readFileSync(path.join(directory, "important.txt"), "utf8"), "replacement");
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});
