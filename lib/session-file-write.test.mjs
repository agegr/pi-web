import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { writeUnflushedSession } = await jiti.import("./session-file-write.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

test("a session pi has not written is written with its folder, and never over an existing file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-web-session-file-write-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessionDir = join(root, "sessions", "--project--");
  // pi 1.8 creates the folder only with the session's first write.
  const manager = SessionManager.create(join(root, "project"), sessionDir);
  const file = manager.getSessionFile();
  assert.equal(existsSync(sessionDir), false);

  assert.equal(writeUnflushedSession(manager, file), true);
  const [header] = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(header.type, "session");
  assert.equal(header.id, manager.getSessionId());
  assert.throws(() => writeUnflushedSession(manager, file), { code: "EEXIST" });
});

test("a session without a header writes nothing", () => {
  const manager = { getHeader: () => null, getEntries: () => [] };
  assert.equal(writeUnflushedSession(manager, join(tmpdir(), "pi-web-never-written", "x.jsonl")), false);
  assert.equal(existsSync(join(tmpdir(), "pi-web-never-written")), false);
});
