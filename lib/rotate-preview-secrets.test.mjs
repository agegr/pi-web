import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { rotatePreviewSecrets, PRERENDER_MANIFEST } = require("../bin/rotate-preview-secrets.js");

const PUBLISHED_PREVIEW = {
  previewModeId: "187a04243912e842766b031c8ae4e039",
  previewModeSigningKey: "a6cb3eb43a40bc5906a7c3b6ea7bee61454ac753c56033ddf559119fd886923b",
  previewModeEncryptionKey: "51cd808625edbab713c49062a44fa8d588fd7da6fbf6186834bc54501ec01858",
};

const runtimeFile = path.join("server", "preview-props.json");

function makeNextDir(t, manifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-rotate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const nextDir = path.join(dir, ".next");
  fs.mkdirSync(path.join(nextDir, "server"), { recursive: true });
  fs.writeFileSync(path.join(nextDir, runtimeFile), JSON.stringify(PUBLISHED_PREVIEW));
  if (manifest !== undefined) {
    fs.writeFileSync(path.join(nextDir, PRERENDER_MANIFEST), JSON.stringify(manifest));
  }
  return nextDir;
}

function readManifest(nextDir) {
  return JSON.parse(fs.readFileSync(path.join(nextDir, PRERENDER_MANIFEST), "utf8"));
}

test("rotates all three preview secrets away from the published values", (t) => {
  const nextDir = makeNextDir(t, {
    version: 4,
    routes: {},
    dynamicRoutes: {},
    notFoundRoutes: [],
    preview: { ...PUBLISHED_PREVIEW },
  });

  assert.deepEqual(rotatePreviewSecrets(nextDir), { ok: true });

  const preview = readManifest(nextDir).preview;
  // Exercise the installed Next reader. A change of file or format on an
  // upgrade must break this test even if the two fixture files still agree.
  const NextServer = require("next/dist/server/next-server").default;
  assert.deepEqual(NextServer.prototype.getPreviewProps.call({ distDir: nextDir }), preview);
  assert.notEqual(preview.previewModeId, PUBLISHED_PREVIEW.previewModeId);
  assert.notEqual(preview.previewModeSigningKey, PUBLISHED_PREVIEW.previewModeSigningKey);
  assert.notEqual(preview.previewModeEncryptionKey, PUBLISHED_PREVIEW.previewModeEncryptionKey);
  // Lengths mirror Next's build-time secrets: 16-byte id, 32-byte keys (hex).
  assert.equal(preview.previewModeId.length, 32);
  assert.equal(preview.previewModeSigningKey.length, 64);
  assert.equal(preview.previewModeEncryptionKey.length, 64);
});

test("preserves the rest of the manifest and leaves no temp files", (t) => {
  const manifest = {
    version: 4,
    routes: { "/x": { initialRevalidateSeconds: false } },
    dynamicRoutes: {},
    notFoundRoutes: ["/404"],
    preview: { ...PUBLISHED_PREVIEW },
  };
  const nextDir = makeNextDir(t, manifest);
  const runtimePath = path.join(nextDir, runtimeFile);
  fs.writeFileSync(runtimePath, JSON.stringify({ ...PUBLISHED_PREVIEW, extra: 42 }));

  rotatePreviewSecrets(nextDir);

  const after = readManifest(nextDir);
  assert.equal(after.version, manifest.version);
  assert.deepEqual(after.routes, manifest.routes);
  assert.deepEqual(after.notFoundRoutes, manifest.notFoundRoutes);
  assert.deepEqual(Object.keys(after), Object.keys(manifest));
  assert.deepEqual(JSON.parse(fs.readFileSync(runtimePath, "utf8")), { ...after.preview, extra: 42 });
  assert.deepEqual(fs.readdirSync(nextDir).sort(), [PRERENDER_MANIFEST, "server"]);
  assert.deepEqual(fs.readdirSync(path.join(nextDir, "server")), ["preview-props.json"]);
});

test("rotates both copies again on restart even after a partial replacement", (t) => {
  const nextDir = makeNextDir(t, { preview: PUBLISHED_PREVIEW });
  const runtimePath = path.join(nextDir, runtimeFile);
  assert.equal(rotatePreviewSecrets(nextDir).ok, true);
  const first = readManifest(nextDir).preview;
  fs.writeFileSync(runtimePath, JSON.stringify(PUBLISHED_PREVIEW));
  assert.equal(rotatePreviewSecrets(nextDir).ok, true);
  const second = readManifest(nextDir).preview;
  for (const key of Object.keys(PUBLISHED_PREVIEW)) {
    assert.notEqual(first[key], second[key]);
    assert.notEqual(second[key], PUBLISHED_PREVIEW[key]);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(runtimePath, "utf8")), second);
});

test("reports a reason instead of throwing when the manifest is missing", (t) => {
  const nextDir = makeNextDir(t, undefined);
  assert.deepEqual(rotatePreviewSecrets(nextDir), { ok: false, reason: "missing", file: PRERENDER_MANIFEST });
});

test("reports unreadable for malformed JSON", (t) => {
  const nextDir = makeNextDir(t, undefined);
  fs.writeFileSync(path.join(nextDir, PRERENDER_MANIFEST), "{ not json");
  const result = rotatePreviewSecrets(nextDir);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "unreadable");
});

test("reports unexpected-shape when there is no preview block", (t) => {
  const nextDir = makeNextDir(t, { version: 4 });
  assert.deepEqual(rotatePreviewSecrets(nextDir), { ok: false, reason: "unexpected-shape", file: PRERENDER_MANIFEST });
});

test("refuses a missing, malformed or incomplete runtime file before changing the manifest", (t) => {
  const nextDir = makeNextDir(t, { preview: PUBLISHED_PREVIEW });
  const runtimePath = path.join(nextDir, runtimeFile);
  fs.unlinkSync(runtimePath);
  assert.equal(rotatePreviewSecrets(nextDir).reason, "missing");
  fs.writeFileSync(runtimePath, "{");
  assert.equal(rotatePreviewSecrets(nextDir).reason, "unreadable");
  for (const value of [null, [], {}, { ...PUBLISHED_PREVIEW, previewModeId: "" }]) {
    fs.writeFileSync(runtimePath, JSON.stringify(value));
    assert.equal(rotatePreviewSecrets(nextDir).reason, "unexpected-shape");
  }
  assert.deepEqual(readManifest(nextDir).preview, PUBLISHED_PREVIEW);
});

for (const file of [PRERENDER_MANIFEST, runtimeFile]) {
  test(`reports a failed replacement of ${file} and cleans up the temp file`, (t) => {
    const nextDir = makeNextDir(t, { preview: PUBLISHED_PREVIEW });
    const target = path.join(nextDir, file);
    const original = fs.readFileSync(target, "utf8");
    // chmod on a directory cannot simulate a read-only install on Windows or as root.
    const rename = fs.renameSync;
    t.mock.method(fs, "renameSync", (from, to) => {
      if (to === target) throw Object.assign(new Error("read-only"), { code: "EROFS" });
      return rename(from, to);
    });
    const result = rotatePreviewSecrets(nextDir);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "unwritable");
    assert.equal(fs.readFileSync(target, "utf8"), original);
    assert.equal(fs.readdirSync(path.dirname(target)).some((name) => name.endsWith(".tmp")), false);
  });
}

function makeInstall(t) {
  const nextDir = makeNextDir(t, { preview: PUBLISHED_PREVIEW });
  const pkg = path.dirname(nextDir);
  fs.cpSync(new URL("../bin/", import.meta.url), path.join(pkg, "bin"), { recursive: true });
  fs.copyFileSync(new URL("../package.json", import.meta.url), path.join(pkg, "package.json"));
  return { pkg, nextDir };
}

test("the launcher exits before starting Next if rotation fails, even on loopback", (t) => {
  const { pkg, nextDir } = makeInstall(t);
  const nextBin = path.join(pkg, "node_modules/next/dist/bin");
  fs.mkdirSync(nextBin, { recursive: true });
  fs.writeFileSync(path.join(nextBin, "next.js"), 'require("node:fs").writeFileSync("started", "1")');
  const launch = () => spawnSync(process.execPath, ["bin/pi-web.js", "--no-open", "-H", "127.0.0.1", "-p", "0"], {
    cwd: pkg, encoding: "utf8", timeout: 5000,
  });
  const started = path.join(pkg, "started");
  assert.equal(launch().status, 0);
  assert.equal(fs.existsSync(started), true);
  assert.notEqual(readManifest(nextDir).preview.previewModeId, PUBLISHED_PREVIEW.previewModeId);
  fs.unlinkSync(started);

  fs.unlinkSync(path.join(nextDir, runtimeFile));
  const result = launch();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /preview-props\.json/);
  assert.equal(fs.existsSync(started), false);
});

test("both npm start scripts require successful rotation before next start", (t) => {
  const { pkg, nextDir } = makeInstall(t);
  const { scripts } = require("../package.json");
  for (const name of ["start", "start:lan"]) {
    assert.match(scripts[name], /^node bin\/rotate-preview-secrets\.js && next start\b/);
  }
  const prepare = () => spawnSync(process.execPath, ["bin/rotate-preview-secrets.js"], {
    cwd: pkg, encoding: "utf8", timeout: 5000,
  });
  assert.equal(prepare().status, 0);
  assert.notEqual(readManifest(nextDir).preview.previewModeId, PUBLISHED_PREVIEW.previewModeId);
  fs.unlinkSync(path.join(nextDir, PRERENDER_MANIFEST));
  const result = prepare();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /prerender-manifest\.json/);
});
