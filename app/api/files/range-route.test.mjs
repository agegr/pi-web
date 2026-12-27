import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { createJiti } from "jiti";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-range-")));
process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const { GET } = await jiti.import("./[...path]/route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/allowed-roots.ts");
allowFileRoot(root);

test("download ranges require at least one bound and preserve valid suffix/open ranges", async () => {
  const file = path.join(root, "download.txt");
  fs.writeFileSync(file, "abcdef");
  const request = (range) => GET(new NextRequest("http://localhost/api/files/x?type=download", { headers: { range } }), {
    params: Promise.resolve({ path: file.replace(/\\/g, "/").split("/").filter(Boolean) }),
  });
  const invalid = await request("bytes=-");
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), "bytes */6");
  for (const [range, content] of [["bytes=-2", "ef"], ["bytes=2-", "cdef"], ["bytes=1-3", "bcd"]]) {
    const response = await request(range);
    assert.equal(response.status, 206);
    assert.equal(await response.text(), content);
  }
});

test("a file's bytes are sent again only once the file changed", async (t) => {
  const file = path.join(root, "chart.png");
  fs.writeFileSync(file, "first!");
  const request = (headers = {}, type = "read") => GET(new NextRequest(`http://localhost/api/files/x?type=${type}`, { headers }), {
    params: Promise.resolve({ path: file.replace(/\\/g, "/").split("/").filter(Boolean) }),
  });
  // Written a moment ago, it could change again within one tick of the file system's clock.
  assert.equal((await request()).headers.get("etag"), null);
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 60_000);

  const first = await request();
  const etag = first.headers.get("etag");
  assert.match(etag, /^"[^"]+"$/);
  assert.equal(first.headers.get("cache-control"), "no-cache, no-transform");
  assert.equal(await first.text(), "first!");
  for (const value of [etag, `W/${etag}`, `"other", ${etag}`]) {
    const unchanged = await request({ "if-none-match": value });
    assert.equal(unchanged.status, 304, value);
    assert.equal(unchanged.headers.get("etag"), etag);
    assert.equal(await unchanged.text(), "");
  }
  assert.equal((await request({ "if-none-match": etag }, "download")).status, 304);

  // Playback goes on from a copy of the same bytes; after a change it starts over.
  const resumed = await request({ range: "bytes=2-", "if-range": etag });
  assert.equal(resumed.status, 206);
  assert.equal(await resumed.text(), "rst!");
  fs.writeFileSync(file, "second");
  const changed = await request({ "if-none-match": etag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), etag);
  assert.equal(await changed.text(), "second");
  const restarted = await request({ range: "bytes=2-", "if-range": etag });
  assert.equal(restarted.status, 200);
  assert.equal(await restarted.text(), "second");
});
