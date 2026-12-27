import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, interopDefault: true, moduleCache: false });
const { ExtensionUiHost } = await jiti.import("./extension-ui-host.ts");
const { WebPluginHost, WEB_CARD_CHANNEL } = await jiti.import("./web-plugins.ts");

function definition() {
  return {
    type: "ext.ask_user.summary",
    version: 1,
    description: "A metric card",
    fields: { score: "number" },
    template: {
      type: "card",
      props: {
        title: "Score",
        children: [{ type: "metric", props: { label: "Points", value: { field: "score" } } }],
      },
    },
    example: { score: 12 },
  };
}

function fakeBus() {
  const handlers = new Map();
  return {
    on(channel, handler) {
      handlers.set(channel, handler);
      return () => handlers.delete(channel);
    },
    emit(channel, data) {
      handlers.get(channel)?.(data);
    },
  };
}

async function setup(t, options = {}) {
  const sidecar = "sidecar" in options ? options.sidecar : [definition()];
  const dir = await mkdtemp(join(tmpdir(), "pi-web-host-response-ext-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "ask");
  const web = join(root, "web");
  await mkdir(web, { recursive: true });
  const entry = join(web, "card.js");
  await writeFile(entry, "globalThis.__piWebHostCardLoaded = true;\nthrow new Error('card JS must not run');\n");
  if (sidecar !== undefined) await writeFile(`${entry}.responses.json`, JSON.stringify(sidecar));

  const bus = fakeBus();
  const webPlugins = new WebPluginHost(bus);
  bus.emit(WEB_CARD_CHANNEL, { tool: "ask_user", entry: "./web/card.js" });

  const state = {
    alive: true,
    tools: [{ name: "ask_user", sourceInfo: { path: join(root, "index.ts"), origin: "package", baseDir: root } }],
    webPlugins,
  };
  const makeHost = (rememberWebCards = true) => new ExtensionUiHost({
    sessionId: () => "host-test",
    cwd: () => dir,
    emit: () => {},
    isAlive: () => state.alive,
    getAllTools: () => state.tools,
    toolNameOfCall: () => undefined,
    commandScope: () => undefined,
    isCommandsOwnUi: () => false,
    webPlugins,
    rememberWebCards,
  });
  return { dir, root, entry, host: makeHost(), makeHost, state };
}

test("a live normal session exposes its card's sidecar without loading the card module", async (t) => {
  const previous = globalThis.__piWebHostCardLoaded;
  t.after(() => {
    if (previous === undefined) delete globalThis.__piWebHostCardLoaded;
    else globalThis.__piWebHostCardLoaded = previous;
  });
  const { entry, root, host, state } = await setup(t);
  assert.equal(globalThis.__piWebHostCardLoaded, undefined);
  // The original WebCard behavior is unchanged: the card still resolves to its module.
  assert.deepEqual([...host.getWebCards().values()], [{ tool: "ask_user", root, entry }]);
  assert.deepEqual(host.getResponseExtensions(), [definition()]);
  assert.equal(globalThis.__piWebHostCardLoaded, undefined, "the card module was never loaded");
  assert.deepEqual(host.getResponseExtensions(), [definition()], "repeated reads are stable");

  // Removing the tool (uninstall, disable, untrust or filter) removes the definitions at once.
  state.tools = [];
  assert.deepEqual(host.getResponseExtensions(), []);
});

test("closed, non-normal and missing-runtime hosts return no response extensions", async (t) => {
  const { host, makeHost, state, root, entry } = await setup(t);
  state.alive = false;
  assert.deepEqual(host.getResponseExtensions(), []);
  state.alive = true;
  assert.equal(host.getResponseExtensions().length, 1);

  // rememberWebCards is true only for normal live sessions, not Chat only, side chats or subagents.
  const nonNormal = makeHost(false);
  assert.deepEqual(nonNormal.getResponseExtensions(), []);

  const noRuntime = new ExtensionUiHost({
    sessionId: () => "none",
    cwd: () => root,
    emit: () => {},
    isAlive: () => true,
    getAllTools: () => [{ name: "ask_user", sourceInfo: { path: join(root, "index.ts"), origin: "package", baseDir: root } }],
    toolNameOfCall: () => undefined,
    commandScope: () => undefined,
    isCommandsOwnUi: () => false,
    rememberWebCards: true,
  });
  assert.deepEqual(noRuntime.getResponseExtensions(), []);
  assert.ok(entry);
});

test("a missing sidecar returns empty", async (t) => {
  const { host } = await setup(t, { sidecar: undefined });
  assert.equal(host.getWebCards().size, 1);
  assert.deepEqual(host.getResponseExtensions(), []);
});
