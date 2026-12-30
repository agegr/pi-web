import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { createJiti } from "jiti";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-remote-disconnected-")));
process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, POST } = await jiti.import("./[...path]/route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/allowed-roots.ts");
const { saveRemoteState } = await jiti.import("../../../lib/remote-connection.ts");
allowFileRoot(root);

fs.writeFileSync(path.join(root, "local.txt"), "hello");

test("a configured-but-disconnected remote session refuses local fallback, even for a path inside the allowed local roots", async () => {
  const sessionId = "remote-session-not-connected";
  // Saved state with no live runtime entry: configured = true, connected = false.
  await saveRemoteState(sessionId, { version: 1, connected: true, command: "ssh host", cwd: "/home/user" });

  const segments = path.join(root, "local.txt").replace(/\\/g, "/").split("/").filter(Boolean);
  const url = `http://localhost/api/files/x?type=read&sessionId=${sessionId}`;

  const getResponse = await GET(new NextRequest(url), { params: Promise.resolve({ path: segments }) });
  assert.equal(getResponse.status, 409);
  assert.equal((await getResponse.json()).error, "Remote is disconnected");

  const postResponse = await POST(
    new NextRequest(`http://localhost/api/files/x?type=write&sessionId=${sessionId}`, {
      method: "POST",
      body: JSON.stringify({ content: "x" }),
      headers: { host: "localhost", "content-type": "application/json" },
    }),
    { params: Promise.resolve({ path: segments }) },
  );
  assert.equal(postResponse.status, 409);
  assert.equal((await postResponse.json()).error, "Remote is disconnected");
});

test("a session with no remote state configured still serves local files normally", async () => {
  const segments = path.join(root, "local.txt").replace(/\\/g, "/").split("/").filter(Boolean);
  const response = await GET(
    new NextRequest("http://localhost/api/files/x?type=read&sessionId=no-such-session"),
    { params: Promise.resolve({ path: segments }) },
  );
  assert.equal(response.status, 200);
});
