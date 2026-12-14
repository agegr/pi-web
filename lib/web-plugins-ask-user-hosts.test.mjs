// examples/pi-ask-user outside Pi Web: an RPC host's own dialogs (VS Code, Zed), a run with no
// UI (pi -p), the model's arguments as some models send them, and the questions' checks.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { askWithDialogs } = await jiti.import("../examples/pi-ask-user/dialogs.ts");
const { prepareArguments, questionsProblem, NOT_SHOWN } = await jiti.import("../examples/pi-ask-user/answers.ts");
const { default: askUser } = await jiti.import("../examples/pi-ask-user/extension.ts");

const SINGLE = {
  question: "Which database?",
  header: "Database",
  options: [
    { label: "SQLite", description: "One file, no server" },
    { label: "Postgres", description: "A server", preview: "docker run postgres" },
  ],
};
const MULTI = {
  question: "Which extras?",
  header: "Extras",
  multiSelect: true,
  options: [
    { label: "Search", description: "Full-text search" },
    { label: "Export", description: "CSV export" },
    { label: "Audit", description: "An audit log" },
  ],
};

/** A host whose dialogs answer from a script, and remember what they were asked. */
function scriptedUi(replies) {
  const asked = [];
  const next = (kind, title, extra) => {
    asked.push({ kind, title, extra });
    if (replies.length === 0) throw new Error(`no reply left for ${kind}: ${title}`);
    return Promise.resolve(replies.shift());
  };
  return {
    asked,
    select: (title, options) => next("select", title, options),
    input: (title, placeholder) => next("input", title, placeholder),
  };
}

test("an RPC host picks an option by its line, number or label", async () => {
  const lines = scriptedUi(["2. Postgres — A server"]);
  assert.deepEqual(await askWithDialogs(lines, [SINGLE]), [{ selected: ["Postgres"] }]);
  assert.deepEqual(lines.asked[0].extra, ["1. SQLite — One file, no server", "2. Postgres — A server", "3. Other"]);
  assert.match(lines.asked[0].title, /^\[Database\] Which database\?/);
  assert.match(lines.asked[0].title, /--- 2\. Postgres ---\ndocker run postgres/, "previews folded into the title");
  assert.deepEqual(await askWithDialogs(scriptedUi(["1"]), [SINGLE]), [{ selected: ["SQLite"] }]);
  assert.deepEqual(await askWithDialogs(scriptedUi(["SQLite"]), [SINGLE]), [{ selected: ["SQLite"] }]);
});

test("an RPC host's own reply, or Other, is the person's own words", async () => {
  assert.deepEqual(await askWithDialogs(scriptedUi(["MySQL, please"]), [SINGLE]), [{ selected: [], other: "MySQL, please" }]);
  const other = scriptedUi(["3. Other", "  DuckDB  "]);
  assert.deepEqual(await askWithDialogs(other, [SINGLE]), [{ selected: [], other: "DuckDB" }]);
  assert.match(other.asked[1].title, /Your own answer:$/);
  // Cancelling or leaving Other blank goes back to the options.
  const back = scriptedUi(["3. Other", undefined, "3. Other", " ", "1. SQLite — One file, no server"]);
  assert.deepEqual(await askWithDialogs(back, [SINGLE]), [{ selected: ["SQLite"] }]);
});

test("an RPC host's multi-select takes numbers, own words, or both", async () => {
  assert.deepEqual(await askWithDialogs(scriptedUi(["3, 1"]), [MULTI]), [{ selected: ["Search", "Audit"] }]);
  assert.deepEqual(
    await askWithDialogs(scriptedUi(["2; and dark mode"]), [MULTI]),
    [{ selected: ["Export"], other: "and dark mode" }],
  );
  assert.deepEqual(await askWithDialogs(scriptedUi(["dark mode"]), [MULTI]), [{ selected: [], other: "dark mode" }]);
  const blank = scriptedUi(["", "1"]);
  assert.deepEqual(await askWithDialogs(blank, [MULTI]), [{ selected: ["Search"] }], "a blank reply asks again");
  assert.equal(blank.asked.length, 2);
});

test("dismissing any of an RPC host's dialogs declines them all", async () => {
  const ui = scriptedUi(["1", undefined]);
  assert.equal(await askWithDialogs(ui, [SINGLE, MULTI]), undefined);
  assert.equal(ui.asked.length, 2);
});

test("a list sent as a JSON string is decoded before the schema checks it", () => {
  const sent = { questions: JSON.stringify([{ ...SINGLE, options: JSON.stringify(SINGLE.options) }]) };
  assert.deepEqual(prepareArguments(sent), { questions: [SINGLE] });
  assert.deepEqual(prepareArguments({ questions: [SINGLE] }), { questions: [SINGLE] });
  assert.deepEqual(prepareArguments({ questions: "not json" }), { questions: "not json" }, "left for the schema");
  assert.equal(prepareArguments(null), null);
});

test("the questions are checked before they are asked", () => {
  assert.equal(questionsProblem([SINGLE, MULTI]), undefined);
  assert.match(questionsProblem([SINGLE, SINGLE]), /same/);
  assert.match(
    questionsProblem([{ ...SINGLE, options: [...SINGLE.options, { label: "other", description: "" }] }]),
    /"Other" option/,
  );
});

/** The extension loaded against a stand-in for pi: what it registers, and its handlers. */
function loadExtension() {
  let tool;
  const handlers = {};
  let active = ["read", "ask_user"];
  const pi = {
    registerTool: (definition) => { tool = definition; },
    registerCommand: () => {},
    on: (event, handler) => { (handlers[event] ??= []).push(handler); },
    events: { emit: () => {} },
    getActiveTools: () => [...active],
    setActiveTools: (names) => { active = [...names]; },
    sendUserMessage: () => {},
  };
  askUser(pi);
  const beforeAgentStart = (ctx) => handlers.before_agent_start.forEach((handler) => handler({}, ctx));
  return { tool, beforeAgentStart, active: () => active, setActive: (names) => { active = names; } };
}

test("a run with no UI never offers the tool, and gives back only what it took", () => {
  const extension = loadExtension();
  extension.beforeAgentStart({ hasUI: false, mode: "print" });
  assert.deepEqual(extension.active(), ["read"]);
  extension.beforeAgentStart({ hasUI: true, mode: "tui" });
  assert.deepEqual(extension.active(), ["read", "ask_user"]);
  // Turned off by the session itself: a session with UI leaves it off.
  extension.setActive(["read"]);
  extension.beforeAgentStart({ hasUI: true, mode: "tui" });
  assert.deepEqual(extension.active(), ["read"]);
});

test("a call that reaches a run with no UI tells the model to ask in the chat", async () => {
  const { tool } = loadExtension();
  const result = await tool.execute("call-1", { questions: [SINGLE] }, undefined, undefined, { hasUI: false, mode: "print" });
  assert.equal(result.content[0].text, NOT_SHOWN);
  assert.deepEqual(result.details, { questions: [SINGLE], answers: null, notShown: true });
});

test("an RPC host answers through its dialogs, with the TUI's result", async () => {
  const { tool } = loadExtension();
  const ui = scriptedUi(["2", "1,3"]);
  const ctx = { hasUI: true, mode: "rpc", ui };
  const result = await tool.execute("call-1", { questions: [SINGLE, MULTI] }, undefined, undefined, ctx);
  assert.equal(result.content[0].text, "The user answered:\n- Which database? → Postgres\n- Which extras? → Search; Audit");
  assert.deepEqual(result.details.answers, [{ selected: ["Postgres"] }, { selected: ["Search", "Audit"] }]);
});
