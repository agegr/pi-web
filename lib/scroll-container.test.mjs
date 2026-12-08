import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { scrollIntoNearestContainer } = await createJiti(import.meta.url).import("./scroll-container.ts");

const body = { body: true };
const documentElement = { root: true };
globalThis.document = { body, documentElement };

function node(rect, {
  overflowY = "visible",
  scrollHeight = 0,
  clientHeight = 0,
  scrollTop = 0,
  borderTopWidth = "0px",
  borderBottomWidth = "0px",
  parentElement = null,
} = {}) {
  return { rect, overflowY, scrollHeight, clientHeight, scrollTop, borderTopWidth, borderBottomWidth, parentElement, getBoundingClientRect: () => rect };
}

globalThis.getComputedStyle = (element) => ({
  overflowY: element.overflowY,
  borderTopWidth: element.borderTopWidth,
  borderBottomWidth: element.borderBottomWidth,
});

test("scrolls the nearest scrollable ancestor to the element's top", () => {
  const container = node({ top: 100, bottom: 600 }, { overflowY: "auto", scrollHeight: 2000, clientHeight: 500, parentElement: body });
  const element = node({ top: 400, bottom: 420, height: 20 }, { parentElement: container });
  assert.equal(scrollIntoNearestContainer(element), true);
  assert.equal(container.scrollTop, 300);
});

test("skips a non-scrolling parent for the pane that actually scrolls", () => {
  const pane = node({ top: 0, bottom: 500 }, { overflowY: "auto", scrollHeight: 2000, clientHeight: 500, parentElement: body });
  const wrapper = node({ top: 0, bottom: 500 }, { parentElement: pane });
  const element = node({ top: 250, bottom: 270, height: 20 }, { parentElement: wrapper });
  assert.equal(scrollIntoNearestContainer(element), true);
  assert.equal(pane.scrollTop, 250);
});

test("nearest leaves an element that is already fully visible where it is", () => {
  const container = node({ top: 0, bottom: 500 }, { overflowY: "auto", scrollHeight: 2000, clientHeight: 500, parentElement: body });
  const element = node({ top: 200, bottom: 220, height: 20 }, { parentElement: container });
  assert.equal(scrollIntoNearestContainer(element, "nearest"), false);
  assert.equal(container.scrollTop, 0);
});

test("nearest brings an element below the pane up to its bottom edge", () => {
  const container = node({ top: 0, bottom: 500 }, { overflowY: "auto", scrollHeight: 2000, clientHeight: 500, parentElement: body });
  const element = node({ top: 600, bottom: 620, height: 20 }, { parentElement: container });
  assert.equal(scrollIntoNearestContainer(element, "nearest"), true);
  assert.equal(container.scrollTop, 120);
});

test("nearest lands an element inside a scrollport, not a fraction past its edge", () => {
  // Rects as a real dialog reports them: the container's padding box, and an
  // option whose bottom is 0.14px under it before the scroll.
  const container = node(
    { top: 94.734375, bottom: 617.5 },
    { overflowY: "auto", scrollHeight: 1574, clientHeight: 523, scrollTop: 1037, parentElement: body },
  );
  const element = node({ top: 573.84, bottom: 617.640625, height: 43.8 }, { parentElement: container });
  assert.equal(scrollIntoNearestContainer(element, "nearest"), true);
  assert.equal(container.scrollTop, 1038);
});

test("a border is outside the scrollport, so an element ends above it", () => {
  const container = node(
    { top: 100, bottom: 601 },
    { overflowY: "auto", scrollHeight: 2000, clientHeight: 500, scrollTop: 0, borderTopWidth: "1px", borderBottomWidth: "1px", parentElement: body },
  );
  const element = node({ top: 600, bottom: 620, height: 20 }, { parentElement: container });
  assert.equal(scrollIntoNearestContainer(element, "nearest"), true);
  assert.equal(container.scrollTop, 20);
});

test("never scrolls the document when no pane owns the element", () => {
  const element = node({ top: 400, bottom: 420, height: 20 }, { parentElement: body });
  assert.equal(scrollIntoNearestContainer(element), false);
  assert.equal(body.scrollTop, undefined);
});
