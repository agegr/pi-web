// A command's card with a binary channel, through a session: the claim's `onConnect`, bytes both
// ways, and the channel's end with the card's.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  createAgentSession,
  createEventBus,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { WebPluginHost } = await jiti.import("./web-plugins.ts");
const { ChannelMessageReader, encodeChannelMessages } = await jiti.import("./web-card-channel.ts");

const ECHO = `export default function (pi) {
  const open = (name, claim) => pi.registerCommand(name, {
    handler: async (_args, ctx) => {
      await ctx.ui.custom((_tui, _theme, _keys, done) => {
        pi.events.emit("pi-web/v1/claim-ui", { entry: "./card.js", placement: "panel", ...claim });
        return { render: () => [name], invalidate() {} };
      });
    },
  });
  globalThis.echoClosed = 0;
  open("echo", {
    onConnect: (connection) => {
      connection.send(Uint8Array.of(1, 2, 3));
      return {
        onMessage: (message) => connection.send(message.slice().reverse()),
        onClose: () => { globalThis.echoClosed += 1; },
      };
    },
  });
  open("silent", {});
}`;

const CHANNEL = "c".repeat(32);
const signal = () => new AbortController().signal;

test("a card's channel reaches the extension that claimed its request, for as long as it is open", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-card-channel-"));
  const extension = join(dir, "echo");
  await mkdir(extension);
  await writeFile(join(extension, "index.ts"), ECHO);
  await writeFile(join(extension, "card.js"), "export default function () {}\n");
  const eventBus = createEventBus();
  const webPlugins = new WebPluginHost(eventBus);
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir, agentDir: dir, settingsManager, eventBus, additionalExtensionPaths: [extension],
    noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, sessionManager: SessionManager.inMemory(dir), settingsManager, resourceLoader });
  const wrapper = new AgentSessionWrapper(session, { webPlugins });
  wrapper.start();
  t.after(async () => {
    wrapper.destroy();
    delete globalThis.echoClosed;
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  });
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  const requests = [];
  wrapper.onEvent((event) => {
    if (event.type === "extension_ui_request" && event.method === "custom" && !event.closed) requests.push(event.id);
  });

  await wrapper.send({ type: "prompt", message: "/silent" });
  assert.equal(wrapper.ui.connectCardChannel(requests.at(-1), CHANNEL, signal()), null, "an extension that takes none has none");
  await wrapper.send({ type: "prompt", message: "/echo" });
  const id = requests.at(-1);
  assert.equal(wrapper.ui.connectCardChannel("no such request", CHANNEL, signal()), null);

  const stream = wrapper.ui.connectCardChannel(id, CHANNEL, signal());
  const got = [];
  const reader = new ChannelMessageReader((message) => got.push([...message]));
  const ended = (async () => { for await (const chunk of stream) reader.push(chunk); })();
  assert.equal(await wrapper.ui.takeCardChannelInput(id, CHANNEL, 1, encodeChannelMessages([Uint8Array.of(7, 8)])), "taken");
  while (got.length < 2) await delay(5);
  assert.deepEqual(got, [[1, 2, 3], [8, 7]]);

  await wrapper.send({ type: "custom_ui_result", id });
  await ended;
  assert.equal(globalThis.echoClosed, 1);
  assert.equal(await wrapper.ui.takeCardChannelInput(id, CHANNEL, 2, encodeChannelMessages([Uint8Array.of(9)])), "gone");
});
