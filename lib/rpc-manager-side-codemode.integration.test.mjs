import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });

// ADR 0007: a side chat's request matches its parent's, so its first turn
// reuses the parent's cached prefix. A Code mode parent shapes its requests
// through codemode's `prepareLoadout` hook (under `codemode.mode: "only"` the
// direct tools' declarations are hidden), so the side chat loads the same
// built-in, and its policy bounds the calls scripts make.

/** A scratch agent dir whose settings turn Code mode on, and a project. */
async function scratch(t, codemode) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-side-codemode-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  await mkdir(join(dir, "agent"), { recursive: true });
  await writeFile(join(dir, "agent", "settings.json"), JSON.stringify({ defaultTools: ["+codemode"], ...(codemode ? { codemode } : {}) }));
  const cwd = join(dir, "project");
  await mkdir(cwd, { recursive: true });
  return cwd;
}

const faux = fauxProvider({ models: [{ id: "faux-side-codemode" }] });

async function answerWithFaux(session) {
  session.inner.modelRuntime.registerNativeProvider(faux.provider);
  await session.inner.setModel(faux.getModel("faux-side-codemode"));
}

/** A parent that answered one turn, and the request that turn sent. */
async function parentWithOneTurn(t, cwd) {
  const { startRpcSession } = await jiti.import("./rpc-manager.ts");
  const { session } = await startRpcSession(`side-codemode-${randomUUID()}`, "", cwd, {});
  t.after(() => session.shutdown());
  await answerWithFaux(session);
  let request;
  faux.setResponses([(context) => {
    request = structuredClone(context);
    return fauxAssistantMessage([fauxText("parent answer")]);
  }]);
  await session.send({ type: "prompt", message: "parent question" });
  await session.inner.agent.waitForIdle();
  assert.ok(request, "the parent sent a request");
  return { file: session.inner.sessionManager.getSessionFile(), request };
}

async function startSide(t, parentFile) {
  const { createSideSession } = await jiti.import("./session-fork.ts");
  const { startRpcSession } = await jiti.import("./rpc-manager.ts");
  const side = createSideSession(parentFile);
  const { session } = await startRpcSession(side.sessionId, side.path, undefined);
  t.after(() => session.shutdown());
  await answerWithFaux(session);
  return session;
}

const declaredAtHead = (request) => (request.messages[0].toolsAdded ?? []).map((tool) => tool.name);

for (const [label, codemode, head] of [
  ["only", { mode: "only" }, ["codemode"]],
  ["direct", undefined, ["read", "bash", "edit", "write", "codemode"]],
]) {
  test(`a side chat of a Code mode parent (${label}) sends the parent's request unchanged`, async (t) => {
    const cwd = await scratch(t, codemode);
    const parent = await parentWithOneTurn(t, cwd);
    // Under "only" codemode hides the direct tools' declarations from every request.
    assert.deepEqual(declaredAtHead(parent.request), head);

    const side = await startSide(t, parent.file);
    let request;
    faux.setResponses([(context) => {
      request = structuredClone(context);
      return fauxAssistantMessage([fauxText("side answer")]);
    }]);
    await side.send({ type: "prompt", message: "side question" });
    await side.inner.agent.waitForIdle();
    // Byte for byte what the parent sent, so the parent's cached prefix holds on every provider.
    assert.deepEqual(request.messages.slice(0, parent.request.messages.length), parent.request.messages);
  });
}

test("a side chat's codemode scripts run only the tools the side chat runs", async (t) => {
  const cwd = await scratch(t, { mode: "only" });
  await writeFile(join(cwd, "note.txt"), "NOTE-TEXT\n");
  const parent = await parentWithOneTurn(t, cwd);
  const side = await startSide(t, parent.file);

  const code = [
    "const text = await tools.read({ path: \"note.txt\" });",
    "const write = await tools.write({ path: \"out.txt\", content: \"x\" }).then(() => \"ran\", (error) => error.message);",
    "return { text, write };",
  ].join("\n");
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("codemode", { code }, { id: "call-script" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("done")]),
  ]);
  await side.send({ type: "prompt", message: "run a script" });
  await side.inner.agent.waitForIdle();

  const script = side.inner.agent.state.messages.find((message) => message.role === "toolResult" && message.toolCallId === "call-script");
  assert.ok(script, "the script ran");
  const output = script.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
  assert.equal(script.isError, false, output);
  const returned = JSON.parse(script.content.at(-1).text);
  assert.match(returned.text, /NOTE-TEXT/);
  assert.match(returned.write, /"write" was blocked: this side chat only runs read, bash, codemode/);
  assert.equal(existsSync(join(cwd, "out.txt")), false);
});
