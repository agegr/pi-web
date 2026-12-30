import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { closeAllPageStreams, listPageStreams, pageStreamLabel, registerPageStream } = await jiti.import("./page-stream-registry.ts");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

test("a stream's label: its page from ?holder=, its client from the headers", () => {
  const request = new Request("http://localhost/api/terminal/t1/events?holder=mvth86th-nw4hseqy&after=4", {
    headers: { "x-forwarded-for": "192.168.32.6", "user-agent": UA },
  });
  assert.deepEqual(pageStreamLabel("terminal", request), {
    kind: "terminal",
    holder: "mvth86th-nw4hseqy",
    address: "192.168.32.6",
    client: "Chrome · Windows",
  });
  // An invalid page id is no page id.
  const odd = pageStreamLabel("file-watch", new Request("http://localhost/api/files/a?type=watch&holder=%3Cx%3E"));
  assert.equal(odd.holder, null);
});

test("listed until released, once however often the release runs", () => {
  const before = listPageStreams().length;
  const release = registerPageStream({ kind: "file-watch", holder: "page-1", address: null, client: null }, () => {});
  assert.equal(listPageStreams().length, before + 1);
  release();
  release();
  assert.equal(listPageStreams().length, before);
});

test("a server that stops breaks every page's stream off, so that it need not wait for the pages", { timeout: 10_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-web-page-streams-"));
  const file = join(root, "a.txt");
  await writeFile(file, "a");
  globalThis.__piAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 60_000 };
  const { NextRequest } = await jiti.import("next/server");
  const terminals = await jiti.import("@/app/api/terminal/events/route.ts");
  const notifications = await jiti.import("@/app/api/push/events/route.ts");
  const files = await jiti.import("@/app/api/files/[...path]/route.ts");
  const request = (path) => new NextRequest(`http://localhost${path}`, { headers: { host: "localhost" } });
  try {
    const before = listPageStreams().length;
    const responses = [
      await terminals.GET(request("/api/terminal/events")),
      await notifications.GET(request("/api/push/events")),
      await files.GET(request(`/api/files${file}?type=watch`), { params: Promise.resolve({ path: file.split("/").filter(Boolean) }) }),
    ];
    assert.deepEqual(responses.map(({ status }) => status), [200, 200, 200]);
    assert.equal(listPageStreams().length, before + 3);
    closeAllPageStreams();
    for (const response of responses) await assert.rejects(response.text(), /shutting down/);
    assert.equal(listPageStreams().length, before);
  } finally {
    delete globalThis.__piAllowedRootsCache;
    await rm(root, { recursive: true, force: true });
  }
});

test("terminal streams and file watches register their page, and the page sends it", async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const terminalRoute = await read("../app/api/terminal/events/route.ts");
  assert.match(terminalRoute, /const releasePage = registerPageStream\(pageStreamLabel\("terminal", req\), /);
  assert.match(terminalRoute, /closed = true;\s*releasePage\(\);/, "released with the stream");
  const filesRoute = await read("../app/api/files/[...path]/route.ts");
  assert.match(filesRoute, /registerPageStream\(pageStreamLabel\("file-watch", request\), /);
  assert.match(await read("../lib/terminal-stream.ts"), /new URLSearchParams\(\{ holder: pageId\(\) \}\)/);
  assert.match(await read("../hooks/useFileWatch.ts"), /if \(type === "watch"\) searchParams\.set\("holder", pageId\(\)\);/);
});
