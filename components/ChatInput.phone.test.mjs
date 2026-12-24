import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The composer as a phone renders it, with useIsMobile aliased to a fixture, in
// a process of its own (SessionSidebar.tabs.test.mjs says why, and why the
// alias takes this form).
const mobileHook = fileURLToPath(new URL("../hooks/useIsMobile", import.meta.url))
  .replaceAll("\\", "/")
  .replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: { [mobileHook]: fileURLToPath(new URL("./__fixtures__/phone-viewport.mjs", import.meta.url)) },
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { setDraft } = await jiti.import("@/lib/draft-store");
const { ChatInput } = await jiti.import("./ChatInput.tsx");

/** The names of the composer row's buttons in order, and the folded controls' markup. */
function render(props) {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ChatInput, {
    onSend() {}, onAbort() {}, onSteer() {}, onFollowUp() {}, onSideChat() {}, ...props,
  })));
  const [row, controls] = html.split('class="chat-input-controls"');
  const buttons = row.slice(row.indexOf("<textarea")).matchAll(/<button\b[^>]*aria-label="([^"]+)"/g);
  return { row: [...buttons].map((match) => match[1]), controls };
}

test("the fixture stands in for the whole hook module", async () => {
  const hookSource = await readFile(new URL("../hooks/useIsMobile.ts", import.meta.url), "utf8");
  const fixture = await import("./__fixtures__/phone-viewport.mjs");
  const exported = [...hookSource.matchAll(/^export (?:const|function) (\w+)/gm)].map((match) => match[1]);
  assert.deepEqual(Object.keys(fixture).sort(), exported.sort());
});

test("on a phone a run's Stop starts the row under the draft, and the folded controls have none", () => {
  const { row, controls } = render({ isStreaming: true });
  assert.deepEqual(row, ["Stop", "Side chat", "Steer", "Follow-up"]);
  assert.doesNotMatch(controls, /title="Stop agent"/);
});

test("a phone's `!` draft during a run keeps Stop", () => {
  setDraft("phone-bash", { value: "!ls", images: [] });
  const { row, controls } = render({ isStreaming: true, draftKey: "phone-bash" });
  assert.deepEqual(row, ["Stop", "Send"]);
  assert.doesNotMatch(controls, /title="Stop agent"/);
});

test("an idle phone's row is the draft and Send", () => {
  const { row } = render({ isStreaming: false });
  assert.deepEqual(row, ["Send"]);
});
