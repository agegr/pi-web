import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { rememberWebCards } = await jiti.import("../../../lib/web-plugins.ts");

test("module responses carry Cross-Origin-Resource-Policy: same-origin", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pi-web-plugins-route-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = path.join(dir, "card.js");
  await writeFile(entry, "export default function card() {}\n");

  rememberWebCards(dir, new Map([["ask_user", { tool: "ask_user", root: dir, entry }]]));
  const url = `http://localhost:30141/api/web-plugins?cwd=${encodeURIComponent(dir)}&tool=ask_user`;
  const response = await GET(new Request(url));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});
