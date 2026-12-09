import assert from "node:assert/strict";
import test from "node:test";

test("recognizes a token naming a directory to list instead of a query for the index", async () => {
  const { isOutsideCwdPathQuery } = await import("./at-path.ts");

  for (const query of ["/", "/etc/ng", "~", "~/Dev/", "./src", ".", "..", "../lib", "src/../lib", "\\\\host\\share", "C:\\Users", "C:/Users"]) {
    assert.equal(isOutsideCwdPathQuery(query), true, query);
  }
  for (const query of ["", "src", "src/comp", "chat.tsx", "..foo", "a/.hidden", "~someone", "C:", "...", "..\\x"]) {
    assert.equal(isOutsideCwdPathQuery(query), false, query);
  }
});

test("every path query splits into a prefix and a begun segment, so the server can list it", async () => {
  const { isOutsideCwdPathQuery, splitAtPath } = await import("./at-path.ts");

  const queries = ["~/Dev/ap", "~", ".", "..", "./src", "../other/", "/usr/lo", "/", "C:\\Users\\da", "C:/Users/da", "\\\\host\\share\\d", "a/./b", "x/../", "lib/../lib/x", "foo/.."];
  for (const query of queries) {
    assert.equal(isOutsideCwdPathQuery(query), true, query);
    assert.ok(splitAtPath(query), query);
  }
  // A backslash separates only inside a Windows-style path: elsewhere it is
  // part of one name, which the index filters like any other.
  assert.equal(splitAtPath("..\\x"), null);
});

test("a Windows-looking prefix keeps its backslashes, a POSIX one ignores them", async () => {
  const { splitAtPath, lastPathSeparator } = await import("./at-path.ts");

  assert.deepEqual(splitAtPath("C:\\Users\\da"), { displayBase: "C:\\Users\\", namePrefix: "da" });
  assert.deepEqual(splitAtPath("C:/Users/da"), { displayBase: "C:/Users/", namePrefix: "da" });
  assert.equal(lastPathSeparator("..\\x"), -1);
  assert.equal(lastPathSeparator("src/app.ts"), 3);
});
