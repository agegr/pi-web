import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
const { NoticeShelf } = await jiti.import("./ChatWindow.tsx");

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const globals = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

test("centres a one-line notice in the card the entrance animation pins", () => {
  const minHeight = Number(source.match(/const NOTICE_MIN_HEIGHT_PX = (\d+);/)[1]);
  const lineBox = Number(source.match(/const NOTICE_LINE_BOX_PX = (\d+);/)[1]);

  // The padding is half of what one line leaves of the card - the two 1px
  // borders and a 21px line box out - so the line sits in the middle of the
  // card. Filling the card's min-height from the top instead leaves its
  // leftover under the text, which pushes the line above the centre.
  assert.match(source, /const NOTICE_TEXT_PADDING_Y_PX = \(NOTICE_MIN_HEIGHT_PX - 2 - NOTICE_LINE_BOX_PX\) \/ 2;/);
  const padding = (minHeight - 2 - lineBox) / 2;

  // Both keyframes pin the card to one line's height while a notice animates in
  // and out (the "backwards" fill returns the height to the inline styles after
  // it), so the text between the borders has to add up to exactly that height.
  const animatedHeight = Number(globals.match(/@keyframes notice-shelf-in \{[\s\S]*?height: (\d+)px/)[1]);
  assert.equal(2 * padding + lineBox + 2, animatedHeight);
});

test("measures the notice line box from the card's own font size and line height", () => {
  const lineBox = Number(source.match(/const NOTICE_LINE_BOX_PX = (\d+);/)[1]);
  const card = source.match(/className="notice-shelf-item"[\s\S]*?fontSize: (\d+),\s*lineHeight: ([\d.]+),/);
  assert.equal(Number(card[1]) * Number(card[2]), lineBox);
});

test("keeps the floating notices above the composer, scrolling when they do not fit (#1780)", () => {
  // The shelf floats inside the transcript's box, which ends where the composer
  // starts. Anchored to the whole chat column, a stack of tall notices ran over
  // the composer on a phone and took its taps.
  const transcriptBox = source.indexOf('<div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">');
  const shelf = source.indexOf("<NoticeShelf notices={notices} floating");
  const composer = source.indexOf("{chatInputElement}");
  assert.ok(transcriptBox !== -1 && shelf > transcriptBox && shelf < composer);
  const wrapper = source.slice(source.lastIndexOf("<div", shelf), shelf);
  assert.match(wrapper, /position: "absolute",\s*top: 12,\s*bottom: 12,/);

  // The floating shelf is capped to that box and scrolls; its cards keep their
  // own height instead of being squeezed to the minimum.
  const shelfBody = source.slice(source.indexOf("function NoticeShelf("));
  assert.match(shelfBody, /\.\.\.\(floating \? \{\s*maxHeight: "100%",\s*overflowY: "auto",/);
  assert.match(shelfBody, /className="notice-shelf-item"[\s\S]*?flexShrink: 0,/);
});

test("a clicked notice goes on leaving once the pointer is off it; the keyboard's focus or a phone's tap holds one", (t) => {
  let hovers = true;
  const saved = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: hovers }) };
  t.after(() => { globalThis.window = saved; });
  let held = null;
  const hold = (next) => { held = typeof next === "function" ? next(held) : next; };
  const notices = ["n1", "n2"].map((id) => ({ id, message: "Saved", type: "info" }));
  const [card, other] = NoticeShelf({ notices, floating: true, onPauseChange: hold }).props.children.map((child) => child.props);
  // The notice's text, as the browser reports its focus: a click's is not :focus-visible.
  const text = (byKeyboard) => ({ matches: (selector) => selector === ":focus-visible" && byKeyboard });
  const event = (byKeyboard, hovered) => ({
    target: text(byKeyboard),
    currentTarget: {
      contains: () => true,
      matches: (selector) => selector === ":hover" && hovered,
      querySelector: (selector) => (selector === ":focus-visible" && byKeyboard ? text(true) : null),
    },
  });

  card.onMouseEnter(event(false, true));
  card.onFocus(event(false, true));
  assert.equal(held, "n1", "the pointer holds it");
  card.onMouseLeave(event(false, false));
  assert.equal(held, null, "the click's focus does not");

  card.onFocus(event(true, false));
  assert.equal(held, "n1");
  card.onMouseEnter(event(true, true));
  card.onMouseLeave(event(true, false));
  assert.equal(held, "n1", "the pointer passing over it does not let go for the keyboard");
  card.onBlur(event(false, false));
  assert.equal(held, null);

  // The text of one clicked, then the other's: the click takes the first one's focus away.
  other.onMouseEnter(event(false, true));
  card.onBlur(event(false, false));
  other.onFocus(event(false, true));
  assert.equal(held, "n2", "the pointer still rests on the other");
  other.onMouseLeave(event(false, false));
  assert.equal(held, null);

  // A phone: nothing hovers, and a tap's focus is no keyboard's.
  hovers = false;
  card.onFocus(event(false, false));
  assert.equal(held, "n1", "a tap keeps it");
  card.onBlur(event(false, false));
  assert.equal(held, null, "until the next one elsewhere");
});

test("each notice has a close button that closes that one", () => {
  const closed = [];
  const notices = ["n1", "n2"].map((id) => ({ id, message: "Saved", type: "info" }));
  const cards = NoticeShelf({ notices, floating: true, onClose: (id) => closed.push(id), closeLabel: "Close" }).props.children;
  const button = cards[1].props.children.find((child) => child.type === "button");
  assert.equal(button.props["aria-label"], "Close");
  button.props.onClick();
  assert.deepEqual(closed, ["n2"]);

  // Centered on the first line: what one line leaves of the card between its two borders.
  const minHeight = Number(source.match(/const NOTICE_MIN_HEIGHT_PX = (\d+);/)[1]);
  assert.equal(Number(globals.match(/\.notice-shelf-close \{[\s\S]*?margin-top: calc\(\((\d+)px/)[1]), minHeight - 2);
});
