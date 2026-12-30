import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../../../../", import.meta.url)) },
});

// Windows ignores the mode bits, and root reads every folder.
const skip = process.platform === "win32" || process.getuid?.() === 0;

test("a folder that cannot be read is refused as such, not reported missing", { skip }, async () => {
  const { GET } = await jiti.import("./route.ts");
  const browse = async (directory) => {
    const response = await GET(new NextRequest(`http://localhost/api/cwd/browse?path=${encodeURIComponent(directory)}`));
    return [response.status, (await response.json()).error];
  };
  const root = await mkdtemp(path.join(tmpdir(), "pi-web-browse-route-"));
  const locked = path.join(root, "locked");
  try {
    await mkdir(path.join(locked, "inner"), { recursive: true });
    await chmod(locked, 0o000);
    assert.deepEqual(await browse(locked), [403, "Permission denied"]);
    assert.deepEqual(await browse(path.join(locked, "inner")), [403, "Permission denied"]);
    assert.deepEqual(await browse(path.join(root, "missing")), [404, "Directory does not exist"]);
  } finally {
    await chmod(locked, 0o755);
    await rm(root, { recursive: true, force: true });
  }
});
