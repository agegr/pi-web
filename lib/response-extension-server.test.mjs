import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const {
  readResponseExtensions,
  RESPONSE_EXTENSION_MAX_BYTES,
  RESPONSE_EXTENSION_SIDECAR_SUFFIX,
} = await jiti.import("./response-extension-server.ts");

function definition(type = "ext.ask_user.summary") {
  return {
    type,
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

async function makeDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-response-ext-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeCard(base, id, tool, manifest, moduleSource = "throw new Error('card module must not load');\n") {
  const root = join(base, id);
  const web = join(root, "web");
  await mkdir(web, { recursive: true });
  const entry = join(web, "card.js");
  await writeFile(entry, moduleSource);
  if (manifest !== undefined) {
    await writeFile(`${entry}${RESPONSE_EXTENSION_SIDECAR_SUFFIX}`, typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  }
  return { tool, root, entry };
}

test("reads the sidecar next to a card module without loading the module", async (t) => {
  const dir = await makeDir(t);
  let executed = false;
  const card = await makeCard(dir, "ask", "ask_user", [definition()], "globalThis.__piWebResponseExtensionLoaded = true;\n");
  const previous = globalThis.__piWebResponseExtensionLoaded;
  t.after(() => {
    if (previous === undefined) delete globalThis.__piWebResponseExtensionLoaded;
    else globalThis.__piWebResponseExtensionLoaded = previous;
  });
  executed = globalThis.__piWebResponseExtensionLoaded === true;
  const extensions = readResponseExtensions(new Map([[card.tool, card]]));
  assert.deepEqual(extensions, [definition()]);
  assert.equal(executed, false, "no fixture flag before reading");
  assert.equal(globalThis.__piWebResponseExtensionLoaded, undefined, "the module was never executed");
  // An array of cards works too.
  assert.deepEqual(readResponseExtensions([card]), [definition()]);
});

test("missing or invalid sidecars contribute nothing", async (t) => {
  const dir = await makeDir(t);
  const missing = await makeCard(dir, "missing", "ask_user", undefined);
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", missing]])), []);

  for (const [id, manifest] of [
    ["bad-json", "{"],
    ["not-array", JSON.stringify(definition())],
    ["empty", "[]"],
    ["wrong-tool", JSON.stringify([definition("ext.other_tool.summary")])],
    ["bad-manifest", JSON.stringify([{ ...definition(), version: 2 }])],
    ["code", JSON.stringify([{ ...definition(), template: { type: "script", props: {} } }])],
  ]) {
    const card = await makeCard(dir, id, "ask_user", manifest);
    assert.deepEqual(readResponseExtensions(new Map([["ask_user", card]])), [], id);
  }
});

test("the sidecar must be a regular file inside the real root and within 16 KiB", async (t) => {
  const dir = await makeDir(t);
  const card = await makeCard(dir, "card", "ask_user", [definition()]);
  const sidecar = `${card.entry}${RESPONSE_EXTENSION_SIDECAR_SUFFIX}`;

  // Exactly 16 KiB is allowed, one byte more is not (whitespace keeps the JSON valid).
  const json = JSON.stringify([definition()]);
  await writeFile(sidecar, json + " ".repeat(RESPONSE_EXTENSION_MAX_BYTES - Buffer.byteLength(json)));
  assert.equal(readResponseExtensions(new Map([["ask_user", card]])).length, 1);
  await writeFile(sidecar, json + " ".repeat(RESPONSE_EXTENSION_MAX_BYTES - Buffer.byteLength(json) + 1));
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", card]])), []);

  // A directory at the sidecar path is not a regular file.
  await rm(sidecar);
  await mkdir(sidecar);
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", card]])), []);

  // A symlink to a valid manifest outside the card's root is refused.
  const outside = join(dir, "outside.json");
  await writeFile(outside, json);
  await rm(sidecar, { recursive: true });
  await symlink(outside, sidecar);
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", card]])), []);

  // A module symlink pointing outside its root gives no sidecar either.
  const realRoot = join(dir, "real-root");
  await mkdir(join(realRoot, "web"), { recursive: true });
  await writeFile(join(dir, "outside.js"), "export default 1;\n");
  await symlink(join(dir, "outside.js"), join(realRoot, "web", "card.js"));
  const escaped = { tool: "ask_user", root: realRoot, entry: join(realRoot, "web", "card.js") };
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", escaped]])), []);

  // A module file that is gone gives nothing even if a JSON file sits beside it.
  const gone = await makeCard(dir, "gone", "ask_user", [definition()]);
  await rm(gone.entry);
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", gone]])), []);

  // Lexical escape, relative paths and a different same-folder file are refused.
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", { ...card, entry: join(dir, "card", "..", "..", "x.js") }]])), []);
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", { ...card, root: "relative/root" }]])), []);
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", { ...card, entry: "web/card.js" }]])), []);
  const other = await makeCard(dir, "other-file", "ask_user", undefined);
  await writeFile(join(other.root, "web", "other.responses.json"), json);
  assert.deepEqual(readResponseExtensions(new Map([["ask_user", other]])), []);
});

test("duplicate types reject every declaration that conflicts and unique ones survive", async (t) => {
  const dir = await makeDir(t);
  const first = await makeCard(dir, "first", "tool_a", [
    definition("ext.tool_a.one"),
    definition("ext.tool_a.two"),
  ]);
  const second = await makeCard(dir, "second", "tool_b", [
    definition("ext.tool_b.one"),
    // A tool name is part of the type, so construct a real collision by hand below.
  ]);
  assert.equal(readResponseExtensions(new Map([["a", first], ["b", second]])).length, 3);

  // Two card entries claiming the same tool collision (possible in a malformed input set).
  const duplicate = await makeCard(dir, "duplicate", "ask_user", [definition("ext.ask_user.summary")]);
  const conflict = readResponseExtensions([duplicate, { ...duplicate }]);
  assert.deepEqual(conflict, []);

  const mixedFirst = await makeCard(dir, "mixed-first", "ask_user", [
    definition("ext.ask_user.one"),
    definition("ext.ask_user.two"),
  ]);
  const mixedSecond = await makeCard(dir, "mixed-second", "ask_user", [definition("ext.ask_user.one")]);
  const mixed = readResponseExtensions([mixedFirst, mixedSecond]);
  assert.deepEqual(mixed.map((entry) => entry.type), ["ext.ask_user.two"]);
});

test("at most four discovered declarations are returned, sorted by type", async (t) => {
  const dir = await makeDir(t);
  const a = await makeCard(dir, "a", "tool_a", [definition("ext.tool_a.b")]);
  const b = await makeCard(dir, "b", "tool_b", [definition("ext.tool_b.a")]);
  const sorted = readResponseExtensions(new Map([["b", b], ["a", a]]));
  assert.deepEqual(sorted.map((entry) => entry.type), ["ext.tool_a.b", "ext.tool_b.a"]);

  const cards = [];
  for (let index = 0; index < 3; index++) {
    cards.push(await makeCard(dir, `many-${index}`, `tool${index}`, [
      definition(`ext.tool${index}.one`),
      definition(`ext.tool${index}.two`),
    ]));
  }
  assert.deepEqual(readResponseExtensions(cards), [], "six declarations exceed the cap of four");
});
