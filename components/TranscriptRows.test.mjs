import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// What an event costs in a long transcript is how many rows it renders: these
// count them, with MessageView's stand-in. The DOM below is the part React's
// commit touches.
const stub = fileURLToPath(new URL("./__fixtures__/counted-message-view.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  alias: { "@/components/MessageView": stub, "@": fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "") },
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { rendered } = await jiti.import(stub);

const noop = () => {};
class Node {
  constructor(tagName, ownerDocument) {
    Object.assign(this, { nodeType: 1, nodeName: tagName, tagName, ownerDocument, namespaceURI: "http://www.w3.org/1999/xhtml", childNodes: [], parentNode: null, style: { setProperty: noop }, attributes: {} });
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  set textContent(_) { this.childNodes = []; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener() {}
  removeEventListener() {}
  insertBefore(child, before) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
  }
  appendChild(child) { this.insertBefore(child, null); }
  removeChild(child) {
    child.parentNode = null;
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
  }
}
const document = { nodeType: 9, activeElement: null, addEventListener: noop, removeEventListener: noop };
document.createElement = (tag) => new Node(tag.toUpperCase(), document);
document.createElementNS = (_, tag) => document.createElement(tag);
document.createTextNode = (text) => ({ nodeType: 3, nodeValue: text, parentNode: null });
document.defaultView = { event: undefined, document, navigator: { languages: ["en"] }, localStorage: { getItem: () => null }, HTMLIFrameElement: class {}, addEventListener: noop, removeEventListener: noop };
document.documentElement = document.createElement("html");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { TranscriptRows, ownToolResults } = await jiti.import("./TranscriptRows.tsx");
globalThis.document = document;
globalThis.window = document.defaultView;
const { createRoot } = await jiti.import("react-dom/client");

const user = (text) => ({ role: "user", content: text, timestamp: 1 });
const call = (id) => ({ role: "assistant", content: [{ type: "toolCall", toolCallId: id, toolName: "bash", input: {} }], timestamp: 2 });
const result = (id) => ({ role: "toolResult", toolCallId: id, toolName: "bash", content: [], isError: false, timestamp: 3 });
const reply = (text) => ({ role: "assistant", content: [{ type: "text", text }], timestamp: 4 });

/** `turns` finished turns of two steps, then a running one of `steps`. */
function history(turns, steps) {
  const messages = [];
  const entryIds = [];
  const add = (id, message) => { messages.push(message); entryIds.push(id); };
  for (let turn = 0; turn < turns; turn++) {
    add(`q${turn}`, user("go"));
    add(`c${turn}`, call(`t${turn}`));
    add(`r${turn}`, result(`t${turn}`));
    add(`a${turn}`, reply("done"));
  }
  if (steps > 0) add("q-live", user("go on"));
  for (let step = 0; step < steps; step++) {
    add(`s${step}`, call(`live${step}`));
    add(`o${step}`, result(`live${step}`));
  }
  return { messages, entryIds };
}

const context = {
  modelNames: {}, forkingEntryId: null, liveUserEntryIds: new Map(), editEntryId: null,
  sideHasInherited: false, sideExpanded: true, onToggleSide: noop, rowElements: new Map(),
};
const recovery = { onCompact: noop, isCompacting: false, compactError: null };

function propsFor({ messages, entryIds, ...rest }) {
  return {
    context: { ...context, rowElements: new Map() }, messages, entryIds, messageKeys: entryIds, toolClocks: new Map(),
    toolResults: new Map(messages.filter((message) => message.role === "toolResult").map((message) => [message.toolCallId, message])),
    from: 0, turnAnchors: messages.map((message) => message.role === "user"), boundaryIndex: -1,
    live: false, isStreaming: false, recovery, lastUserRowRef: { current: null }, attachRows: noop, ...rest,
  };
}

async function mount(t, initial) {
  let props = propsFor(initial);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => React.act(async () => root.render(React.createElement(I18nProvider, null, React.createElement(TranscriptRows, props))));
  await render();
  t.after(() => React.act(async () => root.unmount()));
  return {
    get props() { return props; },
    rows: () => container.firstChild.childNodes,
    /** Renders with `change` applied; the entries whose view rendered. */
    update: async (change) => {
      rendered.length = 0;
      props = { ...props, ...change };
      await render();
      return [...rendered];
    },
  };
}

function append(props, ...added) {
  const messages = [...props.messages, ...added.map(([, message]) => message)];
  const entryIds = [...props.entryIds, ...added.map(([id]) => id)];
  const toolResults = new Map(props.toolResults);
  for (const [, message] of added) if (message.role === "toolResult") toolResults.set(message.toolCallId, message);
  return { messages, entryIds, messageKeys: entryIds, toolResults, turnAnchors: messages.map((message) => message.role === "user") };
}

test("Retry shows on the last turn alone, when it failed before running a tool (#2466)", () => {
  const failed = (content = []) => ({ role: "assistant", content, stopReason: "error", errorMessage: "503", timestamp: 4 });
  const offered = (messages, { entryIds = messages.map((_, index) => `e${index}`), onRetry = noop } = {}) => {
    const props = { ...propsFor({ messages, entryIds }), messageKeys: messages.map((_, index) => `k${index}`), recovery: { ...recovery, onRetry } };
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(TranscriptRows, props)));
    return [...html.matchAll(/<article id="(\w+)" data-retry/g)].map((match) => match[1]);
  };
  assert.deepEqual(offered([user("go"), failed()]), ["e1"]);
  assert.deepEqual(offered([user("go"), failed([{ type: "text", text: "half an ans" }])]), ["e1"]);
  assert.deepEqual(offered([user("go"), failed(), user("again"), failed()]), ["e3"]);
  assert.deepEqual(offered([user("go"), failed(), user("again"), reply("done")]), []);
  // The tool's work is done: the same prompt again could repeat it.
  assert.deepEqual(offered([user("go"), call("t"), result("t"), failed()]), []);
  // Stopped on purpose.
  assert.deepEqual(offered([user("go"), { ...failed(), stopReason: "aborted" }]), []);
  // Not in the session file yet, or the session is busy.
  assert.deepEqual(offered([user("go"), failed()], { entryIds: [] }), []);
  assert.deepEqual(offered([user("go"), failed()], { onRetry: null }), []);
});

test("the folded header adds up the whole turn's cost, the answer's included (#2454)", () => {
  const costing = (message, total) => ({ ...message, usage: { cost: { total } } });
  const answer = costing({ ...reply("done"), content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "done" }] }, 0.1167);
  const props = propsFor({ messages: [user("go"), costing(call("t"), 0.1346), result("t"), answer], entryIds: ["q", "c", "r", "a"] });
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(TranscriptRows, props)));
  const header = html.match(/data-process-header.*?<\/button>/s)[0].replace(/<[^>]+>/g, "");
  assert.match(header, /2 messages · 1 tool call · \$0\.2513/);
});

test("in a long run a new step, a tool's result and its clock render the last group of steps alone", async (t) => {
  rendered.length = 0;
  const chat = await mount(t, { ...history(50, 400), live: true });
  assert.ok(rendered.length >= 850, "the stand-in counts");
  const near = (entries) => {
    assert.ok(entries.length > 0 && entries.length <= 64, `${entries.length} rows rendered`);
    // The turn's prompt is handed to its view again, which is memoized.
    assert.ok(entries.every((id) => /^(q-live|(s|o)(3[6-9]\d|400))$/.test(id)), entries.join(" "));
  };
  near(await chat.update(append(chat.props, ["s400", call("live400")])));
  near(await chat.update({ toolClocks: new Map([["live400", { startedAt: 1 }]]) }));
  near(await chat.update(append(chat.props, ["o400", result("live400")])));
});

test("a run's steps are a few dozen rows of the page, not one each", async (t) => {
  const chat = await mount(t, { ...history(0, 400), live: true });
  assert.ok(chat.rows().length <= 30, `${chat.rows().length} rows`);
  assert.ok(chat.rows().slice(1).every((row) => row.attributes.class === "transcript-steps"));
});

test("new lists with the same content, and a reply starting to stream, render nothing settled", async (t) => {
  const labels = (messages) => messages.map((_, index) => (index === 5 ? ["kept"] : undefined));
  const chat = await mount(t, { ...history(30, 0), labels: labels(history(30, 0).messages) });
  const { messages, entryIds, toolResults, turnAnchors } = chat.props;
  assert.deepEqual(await chat.update({ labels: labels(messages), messages: [...messages], entryIds: [...entryIds], messageKeys: [...entryIds], toolResults: new Map(toolResults), turnAnchors: [...turnAnchors] }), []);
  assert.ok((await chat.update({ live: true, isStreaming: true })).every((id) => id.endsWith("29")));
});

test("older messages landing above leave the loaded turns alone, and the turn they complete mounted", async (t) => {
  const { messages, entryIds } = history(20, 0);
  // The page starts inside turn 10: its prompt and first step are not loaded.
  const cut = entryIds.indexOf("r10");
  const chat = await mount(t, { messages: messages.slice(cut), entryIds: entryIds.slice(cut) });
  const answer = chat.rows().find((row) => row.attributes["data-entry-id"] === "a10");
  assert.ok(answer);
  const landed = await chat.update({ ...propsFor({ messages, entryIds }), context: chat.props.context });
  assert.ok(landed.every((id) => Number(id.slice(1)) <= 10), landed.join(" "));
  assert.ok(chat.rows().includes(answer), "the answer's row is the same element");
});

test("a run that ends folds its steps and keeps the prompt's and the answer's rows", async (t) => {
  const chat = await mount(t, { ...history(3, 10), live: true });
  await chat.update(append(chat.props, ["a-live", reply("all done")]));
  const byId = (id) => chat.rows().find((row) => row.attributes["data-entry-id"] === id);
  const [prompt, answer] = [byId("q-live"), byId("a-live")];
  assert.ok(prompt && answer);
  await chat.update({ live: false });
  assert.equal(byId("q-live"), prompt);
  assert.equal(byId("a-live"), answer);
  assert.ok(!chat.rows().some((row) => row.attributes.class === "transcript-steps"));
  assert.equal(chat.props.context.rowElements.get("a-live"), answer);
  assert.equal(chat.props.context.rowElements.has("s3"), false, "a folded step has no row to scroll to");
  assert.equal(chat.props.lastUserRowRef.current, prompt);
});

const aborted = (id) => ({ ...call(id), stopReason: "aborted" });
const compacted = { role: "custom", customType: "compaction", content: "Summary", display: true, timestamp: 5 };
/** Whether each turn's Process details are open, top to bottom. */
const openGroups = (chat) => {
  const found = [];
  const walk = (node) => {
    if (node.attributes?.["aria-expanded"] !== undefined) found.push(String(node.attributes["aria-expanded"]) === "true");
    node.childNodes?.forEach(walk);
  };
  chat.rows().forEach(walk);
  return found;
};
/** Turns of [entry id, message], a prompt or a compaction starting each. */
const turnsOf = (...entries) => ({
  messages: entries.map(([, message]) => message),
  entryIds: entries.map(([id]) => id),
  turnAnchors: entries.map(([, message]) => message.role === "user" || message.customType === "compaction"),
});

test("a stopped turn folds once the next prompt is delivered, not while it is only sent", async (t) => {
  const stopped = [["q", user("go")], ["c", call("t")], ["r", result("t")], ["x", aborted("t2")]];
  const next = user("next");
  const chat = await mount(t, turnsOf(...stopped));
  assert.deepEqual(openGroups(chat), [true]);
  await chat.update({ live: true });
  assert.deepEqual(openGroups(chat), [true], "another page sees the run start before its prompt");
  const sent = turnsOf(...stopped, [undefined, next]);
  await chat.update({ ...sent, messageKeys: ["q", "c", "r", "x", "live"] });
  assert.deepEqual(openGroups(chat), [true], "a sent prompt can still be refused");
  await chat.update({ context: { ...chat.props.context, liveUserEntryIds: new Map([[next, "n"]]) } });
  assert.deepEqual(openGroups(chat), [false]);
});

test("an answer after a compaction folds the steps above the summary, back to the prompt and no further", async (t) => {
  const failed = [["q0", user("go")], ["c0", call("t0")], ["r0", result("t0")]];
  const steps = [["q", user("go")], ["c", call("t")], ["r", result("t")], ["s1", compacted], ["c1", call("t1")], ["r1", result("t1")], ["s2", compacted]];
  const chat = await mount(t, turnsOf(...failed, ...steps));
  assert.deepEqual(openGroups(chat), [true, true, true]);
  await chat.update({ ...turnsOf(...failed, ...steps, ["a", reply("done")]), messageKeys: [...failed, ...steps, ["a"]].map(([id]) => id) });
  assert.deepEqual(openGroups(chat), [true, false, false]);
});

const markup = (props) => renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(TranscriptRows, props)));

test("a message's labels sit above it, a turn's folded steps' labels above the fold, the answer's above the answer", () => {
  const props = propsFor(history(1, 0));
  const html = markup({ ...props, labels: [["prompt"], ["step"], ["tool"], ["answer"]] });
  const order = ["Label: prompt", '<article id="q0"', "Label: step", "Label: tool", "data-process-details", "Label: answer", '<article id="a0"'].map((part) => {
    assert.equal(html.split(part).length, 2, `${part} shows once`);
    return html.indexOf(part);
  });
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("inside a running turn each step carries its own labels", () => {
  const html = markup({ ...propsFor(history(0, 2)), live: true, labels: [undefined, undefined, undefined, ["second"], undefined] });
  assert.ok(html.indexOf('<article id="s0"') < html.indexOf("Label: second") && html.indexOf("Label: second") < html.indexOf('<article id="s1"'));
});

test("a reply is handed its own results only, the same Map while they are the same", () => {
  const first = call("t1");
  const r1 = result("t1");
  const own = ownToolResults(first, new Map([["t0", result("t0")], ["t1", r1]]));
  assert.deepEqual([...own], [["t1", r1]]);
  assert.equal(ownToolResults(first, new Map([["t1", r1], ["t2", result("t2")]])), own, "another call's result changes nothing");
  const partial = result("t1");
  assert.equal(ownToolResults(first, new Map([["t1", partial]])).get("t1"), partial);
  assert.equal(ownToolResults(user("hi"), new Map([["t1", r1]])), undefined);
});
