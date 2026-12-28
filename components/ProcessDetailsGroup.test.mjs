import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ProcessDetailsGroup } = await jiti.import("./ProcessDetailsGroup.tsx");

function render(props = {}) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement("div", null,
      React.createElement(ProcessDetailsGroup, {
        messageCount: 3,
        toolCallCount: 2,
        durationMs: 65_000,
        cost: 0.1234,
        ...props,
      }, React.createElement("p", { "data-step-row": "" }, "step row")))));
}

test("folded inline: the chevron header sums the turn and keeps its rows out", () => {
  const html = render();
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /title="Expand process details"/);
  assert.match(html, /aria-label="Process details · 3 messages · 2 tool calls · took 1m 5s · \$0\.1234"/);
  assert.match(html, /<polyline points="4 2\.5 7\.5 6 4 9\.5"/);
  assert.doesNotMatch(html, /data-step-row/);
});

test("open inline: the rows show and the folded cost moves under its steps", () => {
  const html = render({ defaultExpanded: true });
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /title="Collapse process details"/);
  assert.doesNotMatch(html, /\$0\.1234/);
  assert.match(html, /data-step-row=""/);
  assert.match(html, /--stuck-top:calc\(24px - var\(--spacing\) \* 4\)/);
});

test("a search hit opens the rows inline even when onOpen is given", () => {
  const html = render({ onOpen() {}, reveal: true });
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /data-step-row=""/);
  assert.doesNotMatch(html, /title="Open process details in the side panel"/);
});

test("a Steps line uses the original summary, single left chevron and transparent button", () => {
  const html = render({ onOpen() {}, defaultExpanded: true });
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /title="Open process details in the side panel"/);
  assert.match(html, /aria-label="Process details · 3 messages · 2 tool calls · took 1m 5s · \$0\.1234"/);
  assert.match(html, /background:transparent/);
  assert.match(html, /<svg[^>]+transform:none[\s\S]*>3 messages<[\s\S]*>2 tool calls<[\s\S]*>took 1m 5s<[\s\S]*>\$0\.1234</);
  assert.equal(html.split("<svg").length - 1, 1);
  assert.doesNotMatch(html, /data-step-row|data-process-elapsed|data-process-working|<rect/);
});

test("an open Steps line points left; an open inline fold still points down", () => {
  const open = render({ onOpen() {}, panelOpen: true });
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /title="Collapse process details"/);
  assert.match(open, /transform:rotate\(180deg\)/);
  assert.doesNotMatch(open, /data-step-row/);
  assert.match(render({ defaultExpanded: true }), /transform:rotate\(90deg\)/);
});

test("the first frame and a running tool share the same dot and a trailing live clock", () => {
  const first = render({ onOpen() {}, running: true, messageCount: 0, toolCallCount: 0 });
  assert.match(first, /Working…/);
  assert.match(first, /data-process-elapsed=""[^>]*>took 0s</);
  const html = render({ onOpen() {}, panelOpen: true, running: true, status: "Running sleep 5; echo hi", startedAt: Date.now() - 65_000 });
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /aria-label="Process details · Running sleep 5; echo hi"/);
  assert.doesNotMatch(html, /3 messages|2 tool calls|\$0\.1234|data-step-row/);
  assert.match(html, /<svg[^>]+rotate\(180deg\)[\s\S]*data-process-working=""[\s\S]*>Running sleep 5; echo hi<[\s\S]*data-process-elapsed=""[^>]*>took 1m 5s</);
  assert.match(html, /data-process-working=""[^>]*width:6px;height:6px;border-radius:999px;background:var\(--accent\)/);
  assert.equal(html.split("<svg").length - 1, 1);
  const idle = render({ onOpen() {}, status: "Running sleep 5; echo hi" });
  assert.doesNotMatch(idle, /Running sleep 5|data-process-working/);
});
