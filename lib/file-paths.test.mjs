import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  const { createJiti } = await import("jiti");
  return createJiti(import.meta.url).import("./file-paths.ts");
}

test("encodeFilePathForApi keeps a UNC root inside the first segment", async () => {
  const { encodeFilePathForApi } = await loadSubject();
  // The catch-all route cannot carry a literal "//" prefix — URL routing
  // normalizes it away — so the root is folded into segment one as %2F%2Fhost.
  assert.equal(
    encodeFilePathForApi("\\\\192.0.2.1\\share\\dir"),
    "%2F%2F192.0.2.1/share/dir",
  );
  assert.equal(
    encodeFilePathForApi("//192.0.2.1/share/dir"),
    "%2F%2F192.0.2.1/share/dir",
  );
  assert.equal(
    encodeFilePathForApi("\\\\192.0.2.1\\share"),
    "%2F%2F192.0.2.1/share",
  );
});

test("encodeFilePathForApi encodes drive and POSIX paths per segment", async () => {
  const { encodeFilePathForApi } = await loadSubject();
  assert.equal(encodeFilePathForApi("D:\\repo\\a file.ts"), "D%3A/repo/a%20file.ts");
  assert.equal(encodeFilePathForApi("/tmp/a file.ts"), "tmp/a%20file.ts");
  assert.equal(encodeFilePathForApi("/tmp/dir/"), "tmp/dir");
});

test("getFileName and getFileDirectory handle UNC paths", async () => {
  const { getFileName, getFileDirectory } = await loadSubject();
  assert.equal(getFileName("\\\\host\\share\\dir\\file.ts"), "file.ts");
  assert.equal(getFileDirectory("\\\\host\\share\\dir\\file.ts"), "//host/share/dir");
  assert.equal(getFileDirectory("//host/share/dir"), "//host/share");
});

test("joinFilePath preserves the UNC root", async () => {
  const { joinFilePath } = await loadSubject();
  assert.equal(joinFilePath("\\\\host\\share\\dir", "child"), "//host/share/dir/child");
  assert.equal(joinFilePath("\\\\host\\share\\dir\\\\", "child"), "//host/share/dir/child");
  assert.equal(joinFilePath("/work/app///", "child.ts"), "/work/app/child.ts");
  assert.equal(joinFilePath("D:\\\\", "child.ts"), "D:/child.ts");
});

test("getRelativeFilePath strips a UNC cwd prefix", async () => {
  const { getRelativeFilePath } = await loadSubject();
  assert.equal(
    getRelativeFilePath("\\\\host\\share\\dir\\sub\\file.ts", "\\\\host\\share\\dir"),
    "sub/file.ts",
  );
  assert.equal(
    getRelativeFilePath("\\\\Server\\Share\\Dir\\Sub\\File.ts", "\\\\server\\share\\dir\\\\"),
    "Sub/File.ts",
  );
  assert.equal(
    getRelativeFilePath("//SERVER/SHARE/Sub/File.ts", "\\\\server\\share"),
    "Sub/File.ts",
  );
});

test("getRelativeFilePath matches Windows drive paths case-insensitively while keeping POSIX case-sensitive", async () => {
  const { getRelativeFilePath } = await loadSubject();
  assert.equal(getRelativeFilePath("D:/Work/App/Src/File.ts", "d:\\work\\app"), "Src/File.ts");
  assert.equal(getRelativeFilePath("d:\\work\\app\\Src\\File.ts", "D:/Work/App///"), "Src/File.ts");
  assert.equal(getRelativeFilePath("D:\\Sub\\File.ts", "d:\\"), "Sub/File.ts");
  assert.equal(getRelativeFilePath("/work/app/src/a.ts", "/work/app///"), "src/a.ts");
  assert.equal(getRelativeFilePath("/Work/app/src/a.ts", "/work/app"), "/Work/app/src/a.ts");
  assert.equal(getRelativeFilePath("D:\\Work\\App", "d:\\work\\app"), "D:\\Work\\App");
  assert.equal(getRelativeFilePath("/work/app", "/work/app"), "/work/app");
  assert.equal(getRelativeFilePath("/work/a.ts", "\\\\"), "/work/a.ts");
});
