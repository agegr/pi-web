import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildResponsePrompt, calculationExample, responsePolicy } = await jiti.import("./response-policy.ts");
const { responseRegistry, parseResponse, dispatchResponse, responseUrl } = await jiti.import("./response-runtime.ts");
const { responseExample, signature } = await jiti.import("./response-registry.ts");
const node = (type, props, extras = {}) => ({ type, props, ...extras });
const code = root => JSON.stringify({ version: 1, ...root });
const group = (children, state = {}) => node("column", { children }, { state });
const metric = node("metric", { label: "USD", value: 42 });
const qty = { ref: "qty" };
const set = value => node("button", { label: "Change", action: { type: "set", key: "qty", value } }, { id: "apply" });
const extension = { version: 1, type: "ext.runner.duration", description: "Duration of a run", fields: { seconds: "number" },
  example: { seconds: 42 }, template: node("metric", { label: "Seconds", value: { field: "seconds" } }) };

test("policy and catalog share all active definitions and runnable examples", () => {
  const registry = responseRegistry([extension]);
  const prompt = buildResponsePrompt([extension]);
  assert.ok(buildResponsePrompt().length < 5500);
  assert.ok(!responsePolicy.includes("pi-ui"));
  assert.match(responsePolicy, /Simple questions/);
  assert.ok(registry.has(extension.type));
  for (const def of registry.values()) {
    assert.ok(prompt.includes(signature(def)), def.type);
    assert.ok(def.use && def.avoid && def.fallback && def.renderer && def.description);
    assert.equal(parseResponse(code(responseExample(def)), registry).root.type, def.type);
  }
  assert.ok(!buildResponsePrompt().includes(extension.type));
  assert.ok(!buildResponsePrompt().includes("eval("));
});

test("only valid static templates survive registration and removal immediately stops resolution", () => {
  const sample = code(node(extension.type, { seconds: 19 }));
  assert.equal(parseResponse(sample, responseRegistry([extension])).root.children[0].props.value, 19);
  assert.throws(() => parseResponse(sample));
  assert.throws(() => parseResponse(code(node(extension.type, { seconds: "19" })), responseRegistry([extension])));
  for (const defs of [[extension, extension], [{ ...extension, version: 2 }], [{ ...extension, type: "metric" }],
    [{ ...extension, template: set(1) }], [{ ...extension, template: node("progress", { label: "Bad", value: 5, max: 1 }) }],
    [{ ...extension, template: node("metric", { label: "Bad", value: ["add", 1, 2] }) }],
    [{ ...extension, description: "x".repeat(500) }]]) {
    assert.equal(responseRegistry(defs).size, responseRegistry().size);
    assert.equal(buildResponsePrompt(defs), buildResponsePrompt());
  }
});

test("a cost change updates metric and chart together, with no change to the original data", () => {
  const root = structuredClone(calculationExample);
  root.props.children.push(node("chart", { title: "USD", labels: ["Now", "Budget"], series: [{ name: "Total", values: [{ ref: "cost" }, 20] }] }));
  root.props.children.push(node("text", { text: "Over budget" }, { when: ["gt", { ref: "cost" }, 20] }));
  const source = code(root);
  const before = parseResponse(source);
  const after = dispatchResponse(before, { type: "change", id: "$.0", value: 12 }, source).tree;
  assert.equal(after.root.children[1].props.value, 24);
  assert.deepEqual(after.root.children[2].props.series[0].values, [24, 20]);
  assert.equal(after.root.children[3].visible, true);
  assert.equal(before.root.children[3].visible, false);
  assert.deepEqual(parseResponse(source), before);
  for (const value of [-1, 0.1, 101, true, NaN, "6", {}, null]) {
    assert.throws(() => dispatchResponse(before, { type: "change", id: "$.0", value }, source));
  }
});

test("events resolve against the active branch and reject invalid or partial transactions", () => {
  const source = code(group([
    node("tabs", { label: "Plan", options: ["A", "B"], bind: "tab", children: [set(["add", qty, 1]), metric] }, { id: "tabs" }),
    node("button", { label: "Reset", action: { type: "reset" } }, { id: "reset" }),
    node("metric", { label: "Ratio", value: ["div", 1, ["sub", 3, qty]] }),
  ], { qty: 1, tab: "A" }));
  const before = parseResponse(source);
  const click = { type: "click", id: "apply" };
  const next = dispatchResponse(before, click, source).tree;
  assert.equal(next.state.qty, 2);
  assert.throws(() => dispatchResponse(next, click, source));
  const switched = dispatchResponse(next, { type: "change", id: "tabs", value: "B" }, source).tree;
  assert.throws(() => dispatchResponse(switched, click, source));
  assert.throws(() => dispatchResponse(switched, { ...click, id: "reset", tool: "bash" }, source));
  assert.throws(() => dispatchResponse(switched, { ...click, id: "missing" }, source));
  const result = dispatchResponse(switched, { type: "click", id: "reset" }, source);
  assert.equal(result.reset, true);
  assert.deepEqual(result.tree.state, before.state);
});

test("tree, schema and data budgets are applied to all descendants, even when hidden", () => {
  const invalid = [group([metric, { ...metric, when: false, props: { ...metric.props, style: {} } }]),
    group([{ ...metric, id: "same" }, { ...metric, id: "same" }]), group([{ ...metric, version: 1 }]),
    group(Array(17).fill(metric)), group(Array(4).fill(groupWithoutState(Array(12).fill(metric)))),
    Array.from({ length: 6 }).reduce(value => groupWithoutState([value]), metric),
    node("checkbox", { label: "X", bind: "missing" }), { ...metric, props: { ...metric.props, value: ["eval", 1] } },
    node("tabs", { label: "View", bind: "plan", options: ["A", "B"], children: [metric] }, { state: { plan: "A" } }),
    node("gallery", { items: Array(9).fill({ src: "https://example.org/a", alt: "image" }) }),
    { ...metric, derived: { x: { ref: "y" }, y: { ref: "x" } } }, { ...metric, id: "constructor" },
    { ...metric, state: { qty: 1 }, derived: { qty: 2 } }, node("progress", { label: "Test", value: 2, max: 1 })];
  for (const root of invalid) assert.throws(() => parseResponse(code(root)), code(root));
  function groupWithoutState(children) { return node("box", { children }); }
});

test("actions cannot route to shell, slash commands, tools or dynamic URLs", () => {
  const button = action => code(node("button", { label: "Continue", action }));
  for (const text of [" !pwd", "!!pwd", " /reload", "@file", "#chat", "hello\n!pwd", "a\u202eb"]) {
    assert.throws(() => parseResponse(button({ type: "ask", text })));
  }
  for (const url of ["javascript:alert(1)", "data:,test", "file:///x", "http://example.org", "https://a:b@example.org", "https://0x7f000001", "https://[::1]", "https://a.local", "https://example.org:8443", "https://a.test"]) {
    assert.throws(() => responseUrl(url));
    assert.throws(() => parseResponse(button({ type: "link", url })));
  }
  for (const action of [{ type: "tool", tool: "bash" }, { type: "ask", text: { ref: "x" } }, { type: "link", url: "https://example.org", target: "top" }]) {
    assert.throws(() => parseResponse(button(action)));
  }
  for (const type of ["ask", "insert", "copy"]) {
    const source = button({ type, text: "Explain further" });
    const result = dispatchResponse(parseResponse(source), { type: "click", id: "$" }, source);
    assert.deepEqual(result.client, { type, text: "Explain further" });
  }
});
