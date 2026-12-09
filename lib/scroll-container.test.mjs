import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { scrollIntoNearestContainer, scrollIntoNestedContainers } = await createJiti(import.meta.url).import("./scroll-container.ts");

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
  scrollMarginTop = "0px",
  scrollMarginBottom = "0px",
  parentElement = null,
} = {}) {
  return { rect, overflowY, scrollHeight, clientHeight, scrollTop, borderTopWidth, borderBottomWidth, scrollMarginTop, scrollMarginBottom, parentElement, getBoundingClientRect: () => rect };
}

globalThis.getComputedStyle = (element) => ({
  overflowY: element.overflowY,
  borderTopWidth: element.borderTopWidth,
  borderBottomWidth: element.borderBottomWidth,
  scrollMarginTop: element.scrollMarginTop,
  scrollMarginBottom: element.scrollMarginBottom,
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

test("nearest keeps an element's scroll margin, as scrollIntoView does", () => {
  // A dialog option sets `scroll-margin: 14px` so the focus ring is not clipped.
  // The scroll must leave that gap rather than land the row flush on the edge,
  // where a sub-pixel of rounding decides whether it reads as inside the pane.
  const container = node(
    { top: 100, bottom: 600 },
    { overflowY: "auto", scrollHeight: 2000, clientHeight: 500, scrollTop: 0, parentElement: body },
  );
  const below = node({ top: 570, bottom: 613, height: 43 }, { scrollMarginTop: "14px", scrollMarginBottom: "14px", parentElement: container });
  assert.equal(scrollIntoNearestContainer(below, "nearest"), true);
  assert.equal(container.scrollTop, 27);

  const inside = node({ top: 200, bottom: 243, height: 43 }, { scrollMarginTop: "14px", scrollMarginBottom: "14px", parentElement: container });
  container.scrollTop = 0;
  assert.equal(scrollIntoNearestContainer(inside, "nearest"), false);
  assert.equal(container.scrollTop, 0);

  const above = node({ top: 92, bottom: 135, height: 43 }, { scrollMarginTop: "14px", scrollMarginBottom: "14px", parentElement: container });
  container.scrollTop = 30;
  assert.equal(scrollIntoNearestContainer(above, "nearest"), true);
  assert.equal(container.scrollTop, 8);
});

test("a start block offset leaves the scroll margin above the target", () => {
  const container = node(
    { top: 100, bottom: 600 },
    { overflowY: "auto", scrollHeight: 2000, clientHeight: 500, scrollTop: 0, parentElement: body },
  );
  const element = node({ top: 400, bottom: 420, height: 20 }, { scrollMarginTop: "14px", parentElement: container });
  assert.equal(scrollIntoNearestContainer(element), true);
  assert.equal(container.scrollTop, 286);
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

// A layout that moves with its scroll containers: a node's visual top is its
// layout top minus every scrolling ancestor's offset, as the browser reports it.
function flowNode(layoutTop, height, {
  overflowY = "visible",
  scrollHeight = 0,
  clientHeight = 0,
  borderTopWidth = "0px",
  borderBottomWidth = "0px",
  scrollMarginTop = "0px",
  scrollMarginBottom = "0px",
  parentElement = null,
} = {}) {
  return {
    layoutTop,
    height,
    overflowY,
    scrollHeight,
    clientHeight,
    scrollTop: 0,
    borderTopWidth,
    borderBottomWidth,
    scrollMarginTop,
    scrollMarginBottom,
    parentElement,
    getBoundingClientRect() {
      let shift = 0;
      for (let ancestor = this.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor !== body && ancestor !== documentElement) shift += ancestor.scrollTop;
      }
      return { top: this.layoutTop - shift, bottom: this.layoutTop - shift + this.height };
    },
  };
}

function isVisible(element, container) {
  const target = element.getBoundingClientRect();
  const pane = container.getBoundingClientRect();
  return target.top >= pane.top && target.bottom <= pane.bottom;
}

function assertVisible(element, container, where) {
  const target = element.getBoundingClientRect();
  const pane = container.getBoundingClientRect();
  assert.ok(
    isVisible(element, container),
    `${where}: target ${target.top}..${target.bottom} is outside ${pane.top}..${pane.bottom}`,
  );
}

// A capped user message: a 300px scrollport inside a 400px transcript, with the
// message starting below the transcript's visible area. The target's own pane
// ends far below the transcript, so scrolling the inner pane alone leaves it
// clipped by the transcript.
function cappedMessage({ targetInInnerView = false } = {}) {
  const outer = flowNode(100, 400, {
    overflowY: "auto", scrollHeight: 1200, clientHeight: 400, parentElement: body,
  });
  const inner = flowNode(650, 300, {
    overflowY: "auto", scrollHeight: 900, clientHeight: 300, parentElement: outer,
  });
  const element = flowNode(targetInInnerView ? 750 : 1200, 20, { parentElement: inner });
  return { outer, inner, element };
}

test("nearest scrolls only its own list, so a navigation target stays clipped by the pane", () => {
  const { outer, inner, element } = cappedMessage({ targetInInnerView: true });
  assert.equal(scrollIntoNearestContainer(element, "nearest"), false);
  assert.equal(inner.scrollTop, 0);
  assert.equal(outer.scrollTop, 0);
  assertVisible(element, inner, "inside the message");
  assert.ok(!isVisible(element, outer), "the menu helper must not scroll the transcript");
});

test("nested brings a target inside the message and the transcript into view", () => {
  const { outer, inner, element } = cappedMessage();
  assert.equal(scrollIntoNestedContainers(element), true);
  assert.ok(inner.scrollTop > 0, "the message scrolls");
  assert.ok(outer.scrollTop > 0, "the transcript scrolls too");
  assertVisible(element, inner, "inside the message");
  assertVisible(element, outer, "inside the transcript");
  assert.equal(body.scrollTop, undefined);
});

test("nested scrolls the transcript for a target already visible in the message", () => {
  const { outer, inner, element } = cappedMessage({ targetInInnerView: true });
  assert.equal(scrollIntoNestedContainers(element, "nearest"), true);
  assert.equal(inner.scrollTop, 0);
  assert.ok(outer.scrollTop > 0, "the transcript scrolls for an inner-visible target");
  assertVisible(element, inner, "inside the message");
  assertVisible(element, outer, "inside the transcript");
  assert.equal(body.scrollTop, undefined);
});

test("nested leaves the document alone when no in-app pane owns the element", () => {
  const wrapper = flowNode(100, 400, { parentElement: body });
  const element = flowNode(200, 20, { parentElement: wrapper });
  assert.equal(scrollIntoNestedContainers(element), false);
  assert.equal(body.scrollTop, undefined);
  assert.equal(documentElement.scrollTop, undefined);
});
