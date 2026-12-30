import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);

async function loadSubject() {
  return jiti.import("./directory-browser.ts");
}

test("lists directories and directory symlinks without returning files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-web-browse-"));
  try {
    await mkdir(path.join(root, "project"));
    await writeFile(path.join(root, "notes.txt"), "test", "utf8");
    await symlink(path.join(root, "project"), path.join(root, "linked-project"), "junction");

    const { listDirectories } = await loadSubject();
    const directories = await listDirectories(root);

    assert.deepEqual(directories.map((entry) => entry.name), ["linked-project", "project"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lists directories by the numbers in their names", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-web-browse-order-"));
  try {
    for (const name of ["step10", "step2", "Step1"]) await mkdir(path.join(root, name));

    const { listDirectories } = await loadSubject();
    const directories = await listDirectories(root);

    assert.deepEqual(directories.map((entry) => entry.name), ["Step1", "step2", "step10"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lists hidden directories after the others (#2297)", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-web-browse-hidden-"));
  try {
    for (const name of [".cache", "work", ".agents", "Documents"]) await mkdir(path.join(root, name));

    const { listDirectories } = await loadSubject();
    const directories = await listDirectories(root);

    assert.deepEqual(directories.map((entry) => entry.name), ["Documents", "work", ".agents", ".cache"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("expands home-relative paths and rejects missing directories", async () => {
  const {
    getBrowseStartDirectory,
    normalizeDirectory,
    resolveDirectory,
    shouldShowWindowsDrivePicker,
  } = await loadSubject();
  assert.equal(getBrowseStartDirectory(), homedir());
  assert.equal(getBrowseStartDirectory("/project"), "/project");
  assert.equal(shouldShowWindowsDrivePicker(undefined, "win32"), true);
  assert.equal(shouldShowWindowsDrivePicker(undefined, "darwin"), false);
  assert.equal(shouldShowWindowsDrivePicker(undefined, "linux"), false);
  assert.equal(shouldShowWindowsDrivePicker("C:\\Projects", "win32"), false);
  assert.equal(normalizeDirectory("~/project"), path.join(homedir(), "project"));
  await assert.rejects(resolveDirectory(path.join(tmpdir(), `pi-web-missing-${Date.now()}`)));
});

test("reads a path in the quotes Explorer's Copy as path puts around it", async () => {
  const { normalizeDirectory, resolveDirectory } = await loadSubject();
  const directory = await mkdtemp(path.join(tmpdir(), "pi-web quoted "));
  try {
    assert.equal(await resolveDirectory(`"${directory}"`), await resolveDirectory(directory));
    assert.equal(normalizeDirectory('"~/project"'), path.join(homedir(), "project"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("builds every Windows drive-letter candidate", async () => {
  const { getWindowsDriveCandidates } = await loadSubject();
  const drives = getWindowsDriveCandidates();

  assert.equal(drives.length, 26);
  assert.deepEqual(drives[0], { name: "A:", path: "A:\\" });
  assert.deepEqual(drives.at(-1), { name: "Z:", path: "Z:\\" });
});

test("finds parent directories across POSIX and Windows paths", async () => {
  const { getParentDirectory } = await loadSubject();

  assert.equal(getParentDirectory("/Users/alex/project"), "/Users/alex");
  assert.equal(getParentDirectory("/"), null);
  assert.equal(getParentDirectory("C:\\Users\\Alex\\project"), "C:\\Users\\Alex");
  assert.equal(getParentDirectory("C:\\"), null);
});

test("creates one direct child directory and returns its resolved path", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-web-create-directory-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { createDirectory, resolveDirectory } = await loadSubject();
  const createdPath = await createDirectory(root, "new-project");

  assert.equal(createdPath, await resolveDirectory(path.join(root, "new-project")));
  await assert.rejects(createDirectory(root, "new-project"), { code: "EEXIST" });
});

test("new directory names cannot escape the current directory", async () => {
  const { isValidDirectoryName } = await loadSubject();

  assert.equal(isValidDirectoryName("project"), true);
  assert.equal(isValidDirectoryName("project name"), true);
  assert.equal(isValidDirectoryName(""), false);
  assert.equal(isValidDirectoryName("."), false);
  assert.equal(isValidDirectoryName(".."), false);
  assert.equal(isValidDirectoryName("../outside"), false);
  assert.equal(isValidDirectoryName("nested/directory"), false);
  assert.equal(isValidDirectoryName("nested\\directory"), false);
  assert.equal(isValidDirectoryName("bad\0name"), false);
});

test("on Windows, ~\\ starts at the home folder like ~/", async () => {
  const { isHomeRelative, normalizeDirectory } = await loadSubject();

  assert.equal(isHomeRelative("~\\project", "win32"), true);
  assert.equal(isHomeRelative("~/project", "win32"), true);
  assert.equal(isHomeRelative("~/project", "linux"), true);
  // A POSIX file name may hold a backslash: `~\project` is a relative path there.
  assert.equal(isHomeRelative("~\\project", "linux"), false);
  assert.equal(isHomeRelative("~project", "win32"), false);
  if (process.platform === "win32") {
    assert.equal(normalizeDirectory("~\\project"), path.join(homedir(), "project"));
  }
});
