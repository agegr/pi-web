import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// #1746: pi appends a user message to the session only after emitting its
// message_end and announces the entry id to no one, so the chat had no id for a
// prompt (or a steer) sent during the run and offered no "New session" on it
// until the run's end read the file. The wrapper names the entry right after.

const agentDir = await mkdtemp(join(tmpdir(), "pi-web-user-entry-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { createAgentEventStream } = await jiti.import("./agent-event-stream.ts");
const { withImageUrls } = await jiti.import("./live-images.ts");
const { userMessageKey } = await jiti.import("./prompt-recovery.ts");
test.after(() => rm(agentDir, { recursive: true, force: true }));
const tick = () => new Promise((r) => setTimeout(r, 10));

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-user-entry-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // Each `wait` call runs until the test releases it.
  const waits = [];
  const extension = (pi) => {
    pi.registerTool({
      name: "wait", label: "wait", description: "waits", parameters: { type: "object", properties: {} },
      async execute() {
        await new Promise((resolve) => waits.push(resolve));
        return { content: [{ type: "text", text: "done" }], details: undefined };
      },
    });
    pi.registerTool({
      name: "shoot", label: "shoot", description: "takes a screenshot", parameters: { type: "object", properties: {} },
      async execute() {
        return { content: [{ type: "text", text: "taken" }, { type: "image", data: noisyPng(320).toString("base64"), mimeType: "image/png" }], details: undefined };
      },
    });
  };
  const faux = fauxProvider({ models: [{ id: "faux-user-entry", input: ["text", "image"] }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({});
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, extensionFactories: [extension], noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await resourceLoader.reload();
  const sessionManager = SessionManager.create(cwd, join(cwd, "sessions"));
  const { session } = await createAgentSession({ cwd, agentDir, modelRuntime, model: faux.getModel("faux-user-entry"), sessionManager, settingsManager, resourceLoader });
  const wrapper = new AgentSessionWrapper(session);
  t.after(() => wrapper.destroy());
  wrapper.start();
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  const waitFor = async (check) => { for (let i = 0; i < 300 && !check(); i += 1) await tick(); assert.ok(check()); };
  const settle = async () => { for (let i = 0; i < 300 && (wrapper.isRunning() || !session.isIdle); i += 1) await tick(); };
  return { session, wrapper, faux, waits, events, waitFor, settle };
}

/** The entry pi appended for a user message, by text. */
function userEntry(session, text) {
  return session.sessionManager.getBranch().find((entry) =>
    entry.type === "message" && entry.message.role === "user"
    && (typeof entry.message.content === "string" ? entry.message.content : entry.message.content[0]?.text) === text);
}

test("names the entry of each user message delivered during the run, which New session forks from mid-run", async (t) => {
  const { session, wrapper, faux, waits, events, waitFor, settle } = await setup(t);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("wait", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("wait", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("reply")]),
  ]);

  await wrapper.send({ type: "prompt", message: "start" });
  await waitFor(() => waits.length === 1);
  const prompt = userEntry(session, "start");
  assert.ok(prompt);
  const promptEnd = events.findIndex((event) => event.type === "message_end" && event.message.role === "user");
  assert.deepEqual(events[promptEnd + 1], { type: "user_message_entry", entryId: prompt.id, timestamp: prompt.message.timestamp });

  // A steer, delivered at the turn boundary once the first call returns.
  await wrapper.send({ type: "prompt", message: "steer", streamingBehavior: "steer" });
  waits.shift()();
  await waitFor(() => waits.length === 1);
  const steer = userEntry(session, "steer");
  assert.ok(steer);
  const steerEnd = events.findLastIndex((event) => event.type === "message_end" && event.message.role === "user");
  assert.notEqual(steerEnd, promptEnd);
  assert.deepEqual(events[steerEnd + 1], { type: "user_message_entry", entryId: steer.id, timestamp: steer.message.timestamp });
  assert.equal(events.filter((event) => event.type === "user_message_entry").length, 2);

  // New session on the steer while the run goes on: the copy ends before it, and the source keeps running.
  assert.equal(wrapper.isRunning(), true);
  const forked = await wrapper.send({ type: "fork", entryId: steer.id });
  assert.equal(forked.cancelled, false);
  assert.equal(wrapper.isRunning(), true);
  const sessionDir = session.sessionManager.getSessionDir();
  const copyName = (await readdir(sessionDir)).find((name) => name.includes(forked.newSessionId));
  assert.ok(copyName, "the copy is in the source's session directory");
  const copied = SessionManager.open(join(sessionDir, copyName), sessionDir).getBranch()
    .filter((entry) => entry.type === "message" && entry.message.role !== "system")
    .map((entry) => entry.message.role === "user" ? `user:${entry.message.content[0]?.text ?? entry.message.content}` : entry.message.role);
  assert.deepEqual(copied, ["user:start", "assistant", "toolResult"]);

  waits.shift()();
  await settle();
  assert.equal(session.messages.at(-1).role, "assistant");
});

/** A noisy PNG, which does not compress: pi decodes a prompt's images and leaves out one it cannot read. */
function noisyPng(size) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(size * (size * 3 + 1));
  let seed = 7;
  for (let i = 0; i < rows.length; i += 1) {
    seed = (seed * 48271) % 2147483647;
    rows[i] = i % (size * 3 + 1) === 0 ? 0 : seed & 255;
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** Reads the wrapper's event stream as a page does. */
function openStreams(t, wrapper) {
  const read = (options) => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const reader = createAgentEventStream(new Request("http://localhost/events", { signal: abort.signal }), "s", Promise.resolve(wrapper), undefined, options).getReader();
    const got = { bytes: 0, events: [] };
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        got.bytes += value.length;
        const text = new TextDecoder().decode(value);
        if (text.startsWith("data: ")) got.events.push(JSON.parse(text.slice(6)));
      }
    })().catch(() => {});
    return got;
  };
  return { whole: read(), deferred: read({ deferImages: true }) };
}

test("a sent image does not come back on a stream that asks, and its entry serves it", async (t) => {
  const { session, wrapper, faux, settle } = await setup(t);
  faux.setResponses([fauxAssistantMessage([fauxText("reply")])]);
  const { whole, deferred } = openStreams(t, wrapper);
  await tick();

  const png = noisyPng(320);
  const image = { type: "image", data: png.toString("base64"), mimeType: "image/png" };
  await wrapper.send({ type: "prompt", message: "look", images: [image] });
  await settle();
  await tick();

  const userEnd = (got) => got.events.find((event) => event.type === "message_end" && event.message.role === "user").message;
  const entry = deferred.events.find((event) => event.type === "user_message_entry");
  assert.ok(userEnd(whole).content.at(-1).data === image.data, "a client that does not ask gets what pi announced");
  const left = userEnd(deferred);
  assert.deepEqual(left.content.at(-1), { type: "image", source: { type: "url", media_type: "image/png", uploadBytes: png.length } });
  assert.ok(whole.bytes > 400_000 && deferred.bytes < 5_000, `${whole.bytes} and ${deferred.bytes} bytes`);
  // The page still knows it for the prompt it sent.
  assert.equal(userMessageKey(left), userMessageKey({ role: "user", content: [{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: image.data } }] }));

  const { url } = withImageUrls(left, "s", entry.entryId).content.at(-1).source;
  const blockIndex = Number(new URL(url, "http://localhost").searchParams.get("blockIndex"));
  assert.equal(url, `/api/sessions/s/entries/${entry.entryId}/user-image?blockIndex=${blockIndex}`);
  assert.ok(session.sessionManager.getEntry(entry.entryId).message.content[blockIndex].data === image.data);
});

test("a tool's image goes out by its entry on a stream that asks", async (t) => {
  const { session, wrapper, faux, settle } = await setup(t);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("shoot", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("reply")]),
  ]);
  const { whole, deferred } = openStreams(t, wrapper);
  await tick();
  await wrapper.send({ type: "prompt", message: "look" });
  await settle();
  await tick();

  const isResult = (event) => event.type === "message_end" && event.message.role === "toolResult";
  const inline = whole.events.find(isResult).message.content[1];
  assert.equal(inline.mimeType, "image/png");
  const at = deferred.events.findIndex(isResult);
  const left = deferred.events[at].message;
  assert.deepEqual(left.content, [{ type: "text", text: "taken" }, { type: "image", source: { type: "url", media_type: "image/png" } }]);
  const entry = deferred.events[at + 1];
  assert.deepEqual(entry, { type: "tool_result_entry", entryId: entry.entryId, toolCallId: left.toolCallId });
  assert.equal(withImageUrls(left, "s", entry.entryId).content[1].source.url, `/api/sessions/s/entries/${entry.entryId}/tool-result-image?blockIndex=1`);
  assert.ok(session.sessionManager.getEntry(entry.entryId).message.content[1].data === inline.data);
  assert.ok(whole.bytes > 400_000 && deferred.bytes < 5_000, `${whole.bytes} and ${deferred.bytes} bytes`);
});

test("sends one entry per user message, none for the reply", async (t) => {
  const { wrapper, faux, events, settle } = await setup(t);
  faux.setResponses([fauxAssistantMessage([fauxText("reply")])]);
  await wrapper.send({ type: "prompt", message: "hello" });
  await settle();
  const types = events.map((event) => event.type);
  assert.equal(types.filter((type) => type === "user_message_entry").length, 1);
  assert.equal(types.filter((type) => type === "message_end").length >= 2, true);
});
