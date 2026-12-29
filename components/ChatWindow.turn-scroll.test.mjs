import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  },
});
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { TurnScrollAnchor } = await jiti.import("./ChatWindow.tsx");

/** A transcript 500 px tall: each row has its place in the content, `folded` ones hold a turn's process details. */
function transcript(scrollTop) {
  const scrolls = [];
  let rows = [];
  const container = {
    scrollTop,
    getBoundingClientRect: () => ({ top: 0, bottom: 500 }),
    querySelector: () => null,
    querySelectorAll: () => rows.flatMap((row) => row.details ?? []),
  };
  const row = (top, folded = false) => {
    const element = {
      style: { removeProperty() {} },
      querySelector: () => (folded ? {} : null),
      getBoundingClientRect: () => ({ top: top - container.scrollTop, bottom: top + 40 - container.scrollTop }),
      get nextElementSibling() { return rows[rows.indexOf(element) + 1] ?? null; },
    };
    if (folded) element.details = { parentElement: element, querySelector: () => ({}) };
    return element;
  };
  const scroll = {
    scrollContainerRef: { current: container },
    lastUserMsgRef: { current: null },
    isReadingHistory: () => true,
    scrollToMessage: (element) => scrolls.push(element),
  };
  /** The run ends: what stood before it, then after it. */
  const end = (before, after) => {
    const anchor = new TurnScrollAnchor({ scroll, live: false, streaming: false });
    rows = before;
    const prev = { scroll, live: true, streaming: false };
    const snapshot = anchor.getSnapshotBeforeUpdate(prev);
    rows = after;
    anchor.componentDidUpdate(prev, null, snapshot);
    return scrolls;
  };
  return { row, scroll, end };
}

test("steps folded after the prompt take the reader to the prompt", () => {
  const { row, scroll, end } = transcript(2000);
  const [prompt, step, fold, answer] = [row(1000), row(1100), row(1100, true), row(1200)];
  scroll.lastUserMsgRef.current = prompt;
  assert.deepEqual(end([prompt, step], [prompt, fold, answer]), [prompt]);
});

test("a turn a notification started: the last prompt's own fold is no fold now", () => {
  const read = (scrollTop) => {
    const { row, scroll, end } = transcript(scrollTop);
    const [prompt, oldFold, reply, notice, step, fold, answer] = [row(0), row(100, true), row(200), row(3000), row(3100), row(3100, true), row(3200)];
    scroll.lastUserMsgRef.current = prompt;
    const before = [prompt, oldFold, reply, notice];
    return { scrolls: end([...before, step], [...before, fold, answer]), fold };
  };
  assert.deepEqual(read(1300).scrolls, [], "the reply above it stays where it is");
  const below = read(4000);
  assert.deepEqual(below.scrolls, [below.fold], "from inside its steps, to where they start");
});

test("a run without steps folds nothing", () => {
  const { row, scroll, end } = transcript(1300);
  const [prompt, oldFold, reply, notice, answer] = [row(0), row(100, true), row(200), row(3000), row(3100)];
  scroll.lastUserMsgRef.current = prompt;
  assert.deepEqual(end([prompt, oldFold, reply, notice], [prompt, oldFold, reply, notice, answer]), []);
});
