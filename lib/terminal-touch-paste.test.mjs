import assert from "node:assert/strict";
import test from "node:test";
import {
  attachTouchPaste,
  keepPasteOutOfTextarea,
  TOUCH_PASTE_CLASS,
  TOUCH_PASTE_HELD_CLASS,
  touchPastePosition,
} from "./terminal-touch-paste.ts";

function fakeElement() {
  const target = new EventTarget();
  const classes = new Set();
  const style = new Map();
  return Object.assign(target, {
    classes,
    style: { setProperty: (name, value) => style.set(name, value), get: (name) => style.get(name) },
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
    getBoundingClientRect: () => ({ left: 10, top: 100 }),
  });
}

function touchStart(...points) {
  const event = new Event("touchstart");
  event.touches = points;
  return event;
}

test("the text box is centred under the finger, relative to the terminal's screen", () => {
  assert.deepEqual(touchPastePosition({ clientX: 110, clientY: 250 }, { left: 10, top: 100 }), { x: 78, y: 128 });
});

test("a touch holds the text box under the finger until something is typed, pasted or the focus leaves", async () => {
  const root = fakeElement();
  const screen = fakeElement();
  const textarea = fakeElement();
  const detach = attachTouchPaste(root, screen, textarea);
  assert.ok(root.classes.has(TOUCH_PASTE_CLASS));

  root.dispatchEvent(touchStart({ clientX: 60, clientY: 140 }));
  assert.ok(root.classes.has(TOUCH_PASTE_HELD_CLASS));
  assert.equal(root.style.get("--touch-paste-x"), "28px");
  assert.equal(root.style.get("--touch-paste-y"), "18px");

  for (const type of ["keydown", "compositionstart", "input", "blur"]) {
    root.dispatchEvent(touchStart({ clientX: 60, clientY: 140 }));
    textarea.dispatchEvent(new Event(type));
    assert.ok(!root.classes.has(TOUCH_PASTE_HELD_CLASS), type);
  }

  // A paste lets the text box go only after the paste event, which the menu sends to it.
  root.dispatchEvent(touchStart({ clientX: 60, clientY: 140 }));
  textarea.dispatchEvent(new Event("paste"));
  assert.ok(root.classes.has(TOUCH_PASTE_HELD_CLASS));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(!root.classes.has(TOUCH_PASTE_HELD_CLASS));

  // Two fingers (a pinch) are not a press-and-hold.
  root.dispatchEvent(touchStart({ clientX: 60, clientY: 140 }));
  root.dispatchEvent(touchStart({ clientX: 60, clientY: 140 }, { clientX: 90, clientY: 140 }));
  assert.ok(!root.classes.has(TOUCH_PASTE_HELD_CLASS));

  root.dispatchEvent(touchStart({ clientX: 60, clientY: 140 }));
  detach();
  assert.equal(root.classes.size, 0);
  root.dispatchEvent(touchStart({ clientX: 60, clientY: 140 }));
  assert.equal(root.classes.size, 0, "detached: touches change nothing");
});

test("a paste with text is kept out of the hidden text box; one without is left alone", () => {
  const textarea = new EventTarget();
  const detach = keepPasteOutOfTextarea(textarea);
  const paste = (types) => {
    const event = new Event("paste", { cancelable: true });
    event.clipboardData = { types };
    textarea.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(paste(["text/plain"]), true);
  assert.equal(paste(["Files"]), false);
  detach();
  assert.equal(paste(["text/plain"]), false);
});
