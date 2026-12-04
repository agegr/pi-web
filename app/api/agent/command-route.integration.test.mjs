import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
});

// A refused command answers with a client status (400 for the request, 404 for the session,
// 409 for the session's state), so a refusal reads apart from a server fault (500).
test("a refused command answers with its refusal's status, not 500", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-agent-command-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  let session;
  t.after(async () => {
    await session?.shutdown();
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });
  const cwd = join(dir, "project");
  await mkdir(cwd);
  await writeFile(join(dir, "settings.json"), "{}");

  const { startRpcSession } = await jiti.import("../../../lib/rpc-manager.ts");
  const { POST } = await jiti.import("./[id]/route.ts");
  const started = await startRpcSession("__new__agent-command", "", cwd, {});
  session = started.session;
  const id = started.realSessionId;

  const post = async (sessionId, body) => {
    const response = await POST(
      new Request(`http://localhost/api/agent/${sessionId}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
      { params: Promise.resolve({ id: sessionId }) },
    );
    return { status: response.status, body: await response.json() };
  };

  assert.deepEqual(await post(id, "{not json"), { status: 400, body: { error: "Request body must be JSON" } });
  assert.deepEqual(await post(id, { type: "no_such_command" }), { status: 400, body: { error: "Unsupported command: no_such_command" } });
  assert.deepEqual(await post(id, { type: "set_session_name", name: " " }), { status: 400, body: { error: "Session name cannot be empty" } });
  assert.equal((await post(id, { type: "set_model", provider: "nowhere", modelId: "none" })).status, 400);
  assert.equal((await post(id, { type: "prompt", message: "hi", toolNames: "read" })).status, 400);

  const unknown = await post("no-such-session", { type: "prompt", message: "hi" });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, "prompt_rejected");

  // The session's folder is gone: its state refuses the prompt, and the body still names the folder.
  await rm(cwd, { recursive: true, force: true });
  const gone = await post(id, { type: "prompt", message: "hi" });
  assert.equal(gone.status, 409);
  assert.equal(gone.body.reason, "cwd-missing");
  assert.equal(gone.body.cwd, cwd);
  assert.equal(gone.body.code, "prompt_rejected");
  assert.equal(gone.body.accepted, false);

  // A command that is no refusal still succeeds.
  assert.equal((await post(id, { type: "get_state" })).status, 200);
});
