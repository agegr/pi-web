// Exercise the package with Pi Web's real session wrapper and no network calls.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createEventBus,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const root = import.meta.dirname;
const agentDir = await mkdtemp(join(tmpdir(), "pi-buddy-test-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => rm(agentDir, { recursive: true, force: true, maxRetries: 5 }));

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("../../lib/rpc-manager.ts");
const { WebPluginHost, readWebCardModule } = await jiti.import("../../lib/web-plugins.ts");

async function waitFor(check) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail("Timed out waiting for the panel to update");
    await delay(15);
  }
}

test("/buddy follows activity, survives Stop and releases the card on close", async (t) => {
  const faux = fauxProvider({ models: [{ id: "buddy-test" }] });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({ packages: [root] });
  const eventBus = createEventBus();
  const webPlugins = new WebPluginHost(eventBus);
  const options = { cwd: agentDir, agentDir, settingsManager };
  const resourceLoader = new DefaultResourceLoader({
    ...options,
    eventBus,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    ...options,
    modelRuntime,
    model: faux.getModel(),
    resourceLoader,
    sessionManager: SessionManager.inMemory(agentDir),
  });
  const wrapper = new AgentSessionWrapper(session, { webPlugins });
  t.after(() => wrapper.destroy());
  wrapper.start();
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  const requests = [];
  wrapper.onEvent((event) => {
    if (event.type === "extension_ui_request" && event.method === "custom") requests.push(event);
  });
  const prompt = (message) => wrapper.send({ type: "prompt", message });
  await prompt("/buddy");
  const { id, webCard, lines } = requests[0];
  assert.equal(lines[0], "Pi Buddy");
  assert.deepEqual(webCard, { placement: "panel", props: { active: false } });
  assert.equal(wrapper.isAwaitingInput(), false);
  assert.equal(wrapper.isRunning(), false);
  const card = wrapper.ui.getCustomUiCardModule(id);
  assert.equal(card.entry, join(root, "dist", "buddy.mjs"));
  const loaded = readWebCardModule(card);
  assert.equal(loaded.ok, true);
  const cardModule = await import(`data:text/javascript;base64,${Buffer.from(loaded.code).toString("base64")}`);
  assert.equal(typeof cardModule.default, "function");

  const answer = fauxAssistantMessage([fauxText("OK")]);
  let pending = false;
  faux.setResponses([
    answer,
    async (_context, opts) => {
      pending = true;
      await delay(3000, null, { signal: opts.signal });
      return answer;
    },
  ]);
  await prompt("normal run");
  await waitFor(() => requests.length >= 3 && !wrapper.isRunning());
  assert.deepEqual(
    requests.map((event) => event.webCard.props),
    [{ active: false }, { active: true }, { active: false }],
  );

  await prompt("interrupt this run");
  await waitFor(() => pending && requests.at(-1).webCard?.props.active);
  await wrapper.send({ type: "abort" });
  await waitFor(() => requests.at(-1).webCard?.props.active === false && !wrapper.isRunning());
  assert.ok(wrapper.ui.getCustomUiCardModule(id));

  await wrapper.send({ type: "custom_ui_result", id });
  await waitFor(() => requests.at(-1).closed);
  assert.equal(wrapper.ui.getCustomUiCardModule(id), null);
  await prompt("/buddy");
  assert.notEqual(requests.at(-1).id, id);
  assert.deepEqual(requests.at(-1).webCard, webCard);
  await wrapper.send({ type: "custom_ui_result", id: requests.at(-1).id });
});
