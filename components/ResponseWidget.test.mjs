import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ResponseHost } = await jiti.import("./response-context.ts");
const { ResponseWidget } = await jiti.import("./ResponseWidget.tsx");
const { builtInRegistry, responseExample } = await jiti.import("@/lib/response-registry.ts");
const { parseResponse, responseRegistry } = await jiti.import("@/lib/response-runtime.ts");

const render = (code, registry = builtInRegistry) => renderToStaticMarkup(React.createElement(I18nProvider, null,
  React.createElement(ResponseHost.Provider, { value: { registry } }, React.createElement(ResponseWidget, {
    code, id: null, fallback: React.createElement("pre", { "data-fallback": true }, code),
  }))));
const encode = value => JSON.stringify(value);
const ext = { version: 1, type: "ext.demo.reading", description: "A reading", fields: { value: "number" },
  example: { value: 42 }, template: { type: "metric", props: { label: "Reading", value: { field: "value" } } } };

test("every registered built-in example renders through the real widget host", () => {
  assert.ok(builtInRegistry.size >= 26);
  for (const definition of builtInRegistry.values()) {
    const code = encode(responseExample(definition));
    const html = render(code);
    assert.doesNotMatch(html, /data-fallback/, definition.type);
  }
});

test("mixed prose is never touched, while a full compound tree renders the result and honest actions", () => {
  const code = encode({
    version: 1, type: "column", state: { input: 2 }, derived: { cost: ["mul", { ref: "input" }, 3] },
    props: { gap: "md", children: [
      { id: "heading", type: "heading", props: { text: "Estimate" } },
      { id: "input", type: "number", props: { label: "Units", bind: "input", min: 0, max: 10, step: 1 } },
      { id: "cost", type: "metric", props: { label: "Cost", value: { ref: "cost" }, unit: "USD" } },
      { type: "button", props: { label: "Reset", action: { type: "reset" } } },
      { type: "button", props: { label: "Copy", action: { type: "copy", text: "Units: 2" } } },
      { type: "button", props: { label: "Explain", action: { type: "ask", text: "Explain the estimate." } } },
      { type: "button", props: { label: "Reference", action: { type: "link", url: "https://example.org/docs" } } },
    ] },
  });
  const html = render(code);
  assert.match(html, /<h3[^>]*>Estimate/);
  assert.match(html, /<input[^>]*type="number"[^>]*min="0"[^>]*max="10"[^>]*step="1"[^>]*value="2"/);
  assert.match(html, /<dd class="response-metric-value[^"]*"><span[^>]*>6<\/span><span[^>]*>USD/);
  assert.match(html, /Reset/); assert.match(html, /Copy/); assert.match(html, /Explain/);
  assert.match(html, /href="https:\/\/example\.org\/docs"[^>]*target="_blank"[^>]*rel="noopener noreferrer"|rel="noopener noreferrer"[^>]*target="_blank"/);
  assert.match(html, /example\.org/);
});

test("an extension is catalogued only while registered and its fixture renders validated text", () => {
  const registry = responseRegistry([ext]);
  assert.ok(registry.has(ext.type));
  const html = render(encode({ version: 1, type: ext.type, props: { value: 17 } }), registry);
  assert.match(html, />17</); assert.match(html, /Reading/);
  assert.equal(builtInRegistry.has(ext.type), false);
  assert.match(render(encode({ version: 1, type: ext.type, props: { value: 17 } })), /data-fallback/);
  assert.throws(() => parseResponse(encode({ version: 1, type: ext.type, props: { value: "17" } }), registry));
  assert.match(render(encode({ version: 1, type: ext.type, props: { value: "17" } }), registry), /data-fallback/);
});

test("invalid versions, nested actions, unbounded controls and malicious text keep the source fallback", () => {
  const examples = [
    '{"version":2,"type":"metric","props":{"label":"x","value":1}}',
    encode({ version: 1, type: "column", props: { children: [
      { type: "button", props: { label: "Run", action: { type: "tool", name: "bash", text: "ls" } } },
    ] } }),
    encode({ version: 1, type: "slider", props: { label: "Missing bind", bind: "x", min: 0, max: 1, step: 1 } }),
    encode({ version: 1, type: "column", state: { n: 1 }, props: { children: [
      { type: "number", props: { label: "N", bind: "n", min: 0, max: 10, step: 1 } },
      { type: "metric", props: { label: "x", value: ["constructor", 1] } },
    ] } }),
    encode({ version: 1, type: "box", props: { children: [{ type: "text", props: { text: "<img src=x onerror=alert(1)>" }, when: false }] } }),
  ];
  for (const code of examples.slice(0, 4)) assert.match(render(code), /data-fallback/);
  const html = render(examples[4]);
  assert.doesNotMatch(html, /<img|onerror=alert/);
  const invalidJson = render('{"version":1,"type":"metric",');
  assert.match(invalidJson, /data-fallback/);
  assert.match(render("```pi-ui\n{}\n```"), /data-fallback/);
});
