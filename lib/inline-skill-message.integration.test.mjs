import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { skillExpansionToCommand } = await jiti.import("./slash-display.ts");
const { MessageView } = await jiti.import("../components/MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");

test("an invoked inline skill keeps its position in the live bubble and reopened session", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-inline-skill-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const skillDir = join(dir, "skills", "review");
  await mkdir(skillDir, { recursive: true });
  await writeFile(join(skillDir, "SKILL.md"), "---\nname: review\ndescription: Check text\n---\nREVIEW_SKILL_BODY");
  const faux = fauxProvider({ models: [{ id: "faux-model" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, modelRuntime,
    settingsManager: SettingsManager.inMemory(), resourceLoaderOptions: { noExtensions: true, noContextFiles: true },
  });
  const manager = SessionManager.create(dir, join(dir, "sessions"));
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: faux.getModel("faux-model"), tools: [] });
  const wrapper = new AgentSessionWrapper(session);
  wrapper.start();
  wrapper.beginExtensionBinding();
  t.after(() => wrapper.shutdown());
  await wrapper.waitUntilReady();
  const draft = "> 引文也提到 /skill:review\n\n你好 /skill:review 再见";
  let live;
  const done = new Promise(resolve => {
    wrapper.onEvent(event => {
      if (event.type === "message_end" && event.message.role === "user") live = event.message;
      if (event.type === "prompt_done") resolve();
    });
  });
  faux.setResponses([ctx => {
    assert.match(JSON.stringify(ctx.messages.filter(m => m.role === "user")), /REVIEW_SKILL_BODY/);
    return fauxAssistantMessage([fauxText("ok")]);
  }]);
  await wrapper.send({ type: "prompt", message: draft });
  await done;
  assert.equal(session.getLastAssistantText(), "ok");
  const saved = SessionManager.open(manager.getSessionFile()).getEntries().find(e => e.type === "message" && e.message.role === "user").message;
  for (const message of [live, saved]) {
    const text = message.content.find(b => b.type === "text").text;
    assert.equal(skillExpansionToCommand(text), draft);
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(MessageView, { message })));
    assert.match(html, /引文也提到 \/skill:review/);
    assert.match(html, /你好 <button[^>]*aria-expanded="false"[^>]*>review<\/button> 再见/);
    assert.doesNotMatch(html, /REVIEW_SKILL_BODY|pi-web:inline-skill-v1/);
  }
});
