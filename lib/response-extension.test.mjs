import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const {
  expandResponseExtension,
  parseResponseExtensions,
  RESPONSE_EXTENSION_MAX_DEPTH,
  RESPONSE_EXTENSION_MAX_NODES,
  RESPONSE_EXTENSION_NODE_TYPES,
} = await jiti.import("./response-extension.ts");

function definition(overrides = {}) {
  return {
    type: "ext.ask_user.score",
    version: 1,
    description: "Show a score card",
    fields: { score: "number", title: "string", ok: "boolean" },
    template: {
      type: "card",
      props: {
        title: "Result",
        children: [
          { type: "metric", props: { label: "Score", value: { field: "score" } } },
          { type: "text", props: { text: { field: "title" } } },
          { type: "metric", props: { label: "OK", value: { field: "ok" } } },
        ],
      },
    },
    example: { score: 7, title: "done", ok: true },
    ...overrides,
  };
}

const manifest = (entry = definition(), tool = "ask_user") => parseResponseExtensions([entry], tool);

test("the documented card shape parses and expands its field placeholder", () => {
  const entry = {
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
  const parsed = parseResponseExtensions([entry], "ask_user");
  assert.deepEqual(parsed, [entry]);
  assert.deepEqual(expandResponseExtension(parsed[0], { score: 42 }), {
    type: "card",
    props: {
      title: "Score",
      children: [{ type: "metric", props: { label: "Points", value: 42 } }],
    },
  });
  // Expanding never mutates the parsed template and keeps its placeholder.
  assert.deepEqual(parsed[0].template.props.children[0].props.value, { field: "score" });
  assert.deepEqual(entry.template.props.children[0].props.value, { field: "score" });
});

test("all static node types are accepted, including nested children", () => {
  assert.deepEqual([...RESPONSE_EXTENSION_NODE_TYPES].sort(), [
    "box", "card", "column", "comparison", "divider", "grid", "heading",
    "metric", "progress", "row", "text", "timeline",
  ]);
  const entry = definition({
    template: {
      type: "card",
      props: {
        title: "All",
        children: [
          { type: "box", props: { children: [{ type: "divider", props: {} }] } },
          { type: "row", props: { children: [{ type: "text", props: { text: "row" } }] } },
          { type: "column", props: { children: [{ type: "heading", props: { text: "column" } }] } },
          { type: "grid", props: { children: [{ type: "metric", props: { label: "m", value: { field: "score" } } }] } },
          { type: "progress", props: { value: 5, max: 10 } },
          { type: "comparison", props: { rows: [{ label: "a", value: 1 }] } },
          { type: "timeline", props: { items: [{ label: "start", at: 1 }] } },
        ],
      },
    },
  });
  const parsed = manifest(entry);
  assert.equal(parsed.length, 1);
  const expanded = expandResponseExtension(parsed[0], { score: 3, title: "x", ok: false });
  assert.equal(expanded.type, "card");
  assert.equal(expanded.props.children.length, 7);
});

test("the manifest is a bounded array of uniquely typed definitions", () => {
  assert.equal(parseResponseExtensions([definition()], "other_tool").length, 0);
  assert.equal(parseResponseExtensions({}).length, 0);
  assert.equal(parseResponseExtensions([]).length, 0);
  assert.equal(parseResponseExtensions([
    definition({ type: "ext.ask_user.a" }),
    definition({ type: "ext.ask_user.b" }),
    definition({ type: "ext.ask_user.c" }),
    definition({ type: "ext.ask_user.d" }),
  ]).length, 4);
  const five = Array.from({ length: 5 }, (_, index) => definition({
    type: `ext.ask_user.c${index}`,
  }));
  assert.equal(parseResponseExtensions(five).length, 0);
  assert.equal(parseResponseExtensions([definition(), definition({ example: { score: 1, title: "x", ok: true } })]).length, 0, "duplicate type");

  for (const type of ["ask_user.score", "ext.ask_user", "ext..score", "ext.ask_user.", "ext.ask_user.a.b"]) {
    assert.equal(parseResponseExtensions([definition({ type })], "ask_user").length, 0, type);
  }
  assert.equal(parseResponseExtensions([definition({ type: "ext.ask.user.score" })], "ask.user").length, 1);
  assert.equal(parseResponseExtensions([definition({ type: "ext.ask_user.score" })]).length, 1);
  assert.equal(parseResponseExtensions([definition({ type: "ext.ask_user.score" })], null).length, 0);

  for (const overrides of [
    { version: 2 },
    { version: "1" },
    { description: "" },
    { description: "  " },
    { description: "line\nbreak" },
    { extra: true },
  ]) {
    assert.equal(manifest(definition(overrides)).length, 0, JSON.stringify(overrides));
  }
  const missingExample = definition();
  delete missingExample.example;
  assert.equal(manifest(missingExample).length, 0);
});

test("fields, placeholders and examples are checked exactly", () => {
  const nineFields = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`f${index}`, "string"]));
  assert.equal(manifest(definition({ fields: nineFields, example: Object.fromEntries(Object.keys(nineFields).map((key) => [key, "x"])) })).length, 0);
  assert.equal(manifest(definition({ fields: { "bad-name": "number" }, example: { "bad-name": 1 } })).length, 0);
  assert.equal(manifest(definition({ fields: { constructor: "number" }, example: { constructor: 1 } })).length, 0);
  assert.equal(manifest(definition({ fields: { score: "array" } })).length, 0);

  assert.equal(manifest(definition({ fields: { score: "number" }, template: { type: "text", props: { text: { field: "missing" } } }, example: { score: 1 } })).length, 0);
  assert.equal(manifest(definition({ fields: { score: "number" }, template: { type: "text", props: { text: { field: "score", extra: 1 } } }, example: { score: 1 } })).length, 0);
  assert.equal(manifest(definition({ fields: { score: "number" }, template: { type: "text", props: { text: { field: 1 } } }, example: { score: 1 } })).length, 0);
  assert.equal(manifest(definition({ fields: { score: "number" }, template: { type: "box", props: { children: [{ field: "score" }] } }, example: { score: 1 } })).length, 0);

  assert.equal(manifest(definition({ example: { score: 7, title: "x" } })).length, 0, "missing example field");
  assert.equal(manifest(definition({ example: { ...definition().example, extra: "x" } })).length, 0, "extra example field");
  assert.equal(manifest(definition({ example: { ...definition().example, score: "7" } })).length, 0, "wrong example type");
  assert.equal(manifest(definition({ example: { ...definition().example, score: Number.NaN } })).length, 0);

  const noFields = definition({
    fields: {},
    template: { type: "text", props: { text: "static" } },
    example: {},
  });
  assert.equal(manifest(noFields).length, 1);
});

test("templates allow only static whitelisted nodes and safe prop keys", () => {
  for (const type of ["button", "script", "html", "remote", "chart", "link", "form"]) {
    assert.equal(manifest(definition({ template: { type, props: {} } })).length, 0, type);
  }
  assert.equal(manifest(definition({ template: { type: "text", props: {}, extra: 1 } })).length, 0);
  assert.equal(manifest(definition({ template: { type: "text", props: [] } })).length, 0);
  assert.equal(manifest(definition({ template: { type: "text", props: { text: () => "x" } } })).length, 0);
  assert.equal(manifest(definition({ template: { type: "progress", props: { value: Number.POSITIVE_INFINITY } } })).length, 0);
  assert.equal(manifest(definition({ template: { type: "box", props: { children: "nope" } } })).length, 0);
  assert.equal(manifest(definition({ template: { type: "box", props: { children: [{ type: "box", props: {}, extra: 1 }] } } })).length, 0);

  for (const key of ["onClick", "onload", "action", "href", "url", "remote", "expression", "eval", "script", "html", "submit"]) {
    assert.equal(manifest(definition({ template: { type: "text", props: { [key]: "x" } } })).length, 0, key);
  }
  const polluted = JSON.parse('{"__proto__":{"x":1}}');
  assert.equal(manifest(definition({ template: { type: "text", props: polluted } })).length, 0);
  assert.equal(manifest(definition({ template: { type: "box", props: { children: [], hidden: { type: "text", props: {} } } } })).length, 0, "nodes only under children");
  assert.equal(manifest(definition({ template: { type: "text", props: { text: "x".repeat(4097) } } })).length, 0);
});

test("template depth and node count budgets reject overruns at the boundary", () => {
  const nested = (depth) => depth <= 0 ? [{ type: "text", props: { text: "leaf" } }]
    : [{ type: "box", props: { children: nested(depth - 1) } }];
  // Root is depth 1; reaching the maximum depth is accepted, one more refused.
  const atLimit = definition({ template: { type: "box", props: { children: nested(RESPONSE_EXTENSION_MAX_DEPTH - 2) } } });
  assert.equal(manifest(atLimit).length, 1);
  const overDepth = definition({ template: { type: "box", props: { children: nested(RESPONSE_EXTENSION_MAX_DEPTH - 1) } } });
  assert.equal(manifest(overDepth).length, 0);

  const atNodes = definition({
    template: {
      type: "box",
      props: {
        children: Array.from({ length: RESPONSE_EXTENSION_MAX_NODES - 1 }, () => ({ type: "text", props: { text: "x" } })),
      },
    },
  });
  assert.equal(manifest(atNodes).length, 1);
  const overNodes = definition({
    template: {
      type: "box",
      props: {
        children: Array.from({ length: RESPONSE_EXTENSION_MAX_NODES }, () => ({ type: "text", props: { text: "x" } })),
      },
    },
  });
  assert.equal(manifest(overNodes).length, 0);

  const deepData = { value: { field: "score" } };
  let cursor = deepData;
  for (let index = 0; index <= RESPONSE_EXTENSION_MAX_DEPTH; index++) {
    cursor.next = {};
    cursor = cursor.next;
  }
  assert.equal(manifest(definition({ template: { type: "text", props: { extra: deepData } } })).length, 0);
});

test("expandResponseExtension replaces placeholders in nested props and rejects bad input", () => {
  const entry = definition({
    template: {
      type: "box",
      props: {
        title: { field: "title" },
        numbers: [{ field: "score" }, 1],
        meta: { flag: { field: "ok" }, nested: { text: { field: "title" } } },
        children: [
          { type: "metric", props: { label: { field: "title" }, value: { field: "score" } } },
        ],
      },
    },
  });
  const [parsed] = manifest(entry);
  const expanded = expandResponseExtension(parsed, { score: 5, title: "five", ok: false });
  assert.deepEqual(expanded, {
    type: "box",
    props: {
      title: "five",
      numbers: [5, 1],
      meta: { flag: false, nested: { text: "five" } },
      children: [{ type: "metric", props: { label: "five", value: 5 } }],
    },
  });

  assert.throws(() => expandResponseExtension(parsed, null), /props/);
  assert.throws(() => expandResponseExtension(parsed, { score: 5, title: "five" }), /props/);
  assert.throws(() => expandResponseExtension(parsed, { score: 5, title: "five", ok: false, extra: 1 }), /props/);
  assert.throws(() => expandResponseExtension(parsed, { score: "5", title: "five", ok: false }), /props\.score/);
  assert.throws(() => expandResponseExtension({ ...parsed, template: { type: "button", props: {} } }, {}), /unsupported/);
  assert.throws(() => expandResponseExtension({ ...parsed, example: { score: "bad", title: "x", ok: true } }, { score: 1, title: "x", ok: true }), /example/);
});

test("the shared module imports no Node modules", () => {
  const source = readFileSync(new URL("./response-extension.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from\s+["']node:/);
  assert.doesNotMatch(source, /require\s*\(/);
});

test("the installed ask_user example declaration is valid and expands", () => {
  const source = readFileSync(new URL("../examples/pi-ask-user/web/ask-user.ts.responses.json", import.meta.url), "utf8");
  const parsed = parseResponseExtensions(JSON.parse(source), "ask_user");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].type, "ext.ask_user.summary");
  const expanded = expandResponseExtension(parsed[0], parsed[0].example);
  assert.equal(expanded.type, "card");
  assert.equal(expanded.props.children.length, 2);
});
