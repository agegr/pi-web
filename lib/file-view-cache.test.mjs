import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  createFileViewCache,
  fileViewCacheKey,
} = await jiti.import("./file-view-cache.ts");

function makeEntry(content, extra = {}) {
  return {
    data: {
      content,
      language: "typescript",
      size: content.length,
      nextOffset: content.length,
      truncated: false,
    },
    version: `${content.length}:2026-01-01T00:00:00.000Z`,
    ...extra,
  };
}

test("fileViewCacheKey distinguishes different sessions for the same file path", () => {
  assert.notEqual(
    fileViewCacheKey("/repo/a.ts", "session-1"),
    fileViewCacheKey("/repo/a.ts", "session-2"),
  );
  assert.equal(
    fileViewCacheKey("/repo/a.ts", null),
    fileViewCacheKey("/repo/a.ts", undefined),
  );
});

test("evicts least-recently-used entries when maxEntries is exceeded", () => {
  const cache = createFileViewCache({ maxEntries: 2, maxBytes: 1024 });
  cache.set("a", makeEntry("aaa"));
  cache.set("b", makeEntry("bbb"));
  // Touch "a" so "b" becomes the oldest entry.
  assert.equal(cache.get("a")?.data.content, "aaa");

  cache.set("c", makeEntry("ccc"));
  assert.equal(cache.size, 2);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a")?.data.content, "aaa");
  assert.equal(cache.get("c")?.data.content, "ccc");
});

test("evicts oldest entries to stay under maxBytes and skips oversized single entries", () => {
  const cache = createFileViewCache({ maxEntries: 10, maxBytes: 10 });
  cache.set("a", makeEntry("12345")); // 5 bytes
  cache.set("b", makeEntry("67890")); // 5 bytes -> total 10
  assert.equal(cache.totalBytes, 10);

  cache.set("c", makeEntry("abcd")); // 4 bytes -> evicts "a" (total 9)
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("b")?.data.content, "67890");
  assert.equal(cache.get("c")?.data.content, "abcd");
  assert.equal(cache.totalBytes, 9);

  // Oversized single entry (> maxBytes) does not wipe existing entries.
  cache.set("huge", makeEntry("x".repeat(20)));
  assert.equal(cache.get("huge"), undefined);
  assert.equal(cache.size, 2);
  assert.equal(cache.totalBytes, 9);
});

test("patch updates cached gitDiff/htmlFull while accounting for byte budget and delete removes entries", () => {
  const cache = createFileViewCache({ maxEntries: 5, maxBytes: 100 });
  cache.set("a", makeEntry("hello"));
  cache.patch("a", {
    gitDiff: { supported: true, patch: "+line\n" },
    gitDiffResolved: true,
    htmlFull: { text: "<html>hi</html>", version: "5:v1" },
  });

  const entry = cache.get("a");
  assert.equal(entry?.gitDiffResolved, true);
  assert.equal(entry?.gitDiff?.patch, "+line\n");
  assert.equal(entry?.htmlFull?.text, "<html>hi</html>");
  assert.equal(cache.totalBytes, 5 + 6 + 15);

  // Patching a missing key is a no-op.
  cache.patch("missing", { gitDiffResolved: true });
  assert.equal(cache.get("missing"), undefined);

  cache.delete("a");
  assert.equal(cache.size, 0);
  assert.equal(cache.totalBytes, 0);
});

test("deleteByPathPrefix evicts a file or folder's cached entries across sessions without touching sibling prefixes", () => {
  const cache = createFileViewCache({ maxEntries: 10, maxBytes: 1024 });
  const k1 = fileViewCacheKey("/repo/src/a.ts", null);
  const k2 = fileViewCacheKey("/repo/src/sub/b.ts", "session-1");
  const k3 = fileViewCacheKey("/repo/src-old/c.ts", null);
  cache.set(k1, makeEntry("111"));
  cache.set(k2, makeEntry("2222"));
  cache.set(k3, makeEntry("33333"));

  cache.deleteByPathPrefix("/repo/src");
  assert.equal(cache.get(k1), undefined);
  assert.equal(cache.get(k2), undefined);
  assert.equal(cache.get(k3)?.data.content, "33333");
  assert.equal(cache.size, 1);
  assert.equal(cache.totalBytes, 5);
});
