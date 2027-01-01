import assert from "node:assert/strict";
import test from "node:test";
import { terminalLinkHandler, TERMINAL_URL_REGEX } from "./terminal-links.ts";

const linkIn = (line) => line.match(TERMINAL_URL_REGEX)?.[0];

test("an address ends where the sentence around it goes on", () => {
  assert.equal(linkIn("  Local:   http://localhost:3000/"), "http://localhost:3000/");
  assert.equal(linkIn("https://github.com/o/r/pull/12."), "https://github.com/o/r/pull/12");
  assert.equal(linkIn("(see https://example.com/a)"), "https://example.com/a");
  assert.equal(linkIn("访问 http://localhost:3000，然后刷新"), "http://localhost:3000");
  assert.equal(linkIn("打开 https://example.com/docs。"), "https://example.com/docs");
  assert.equal(linkIn("【https://example.com/a】"), "https://example.com/a");
  assert.equal(linkIn("（https://example.com/a?q=1）"), "https://example.com/a?q=1");
  assert.equal(linkIn("“https://example.com/a”"), "https://example.com/a");
  assert.equal(linkIn("ftp://example.com/a"), undefined);
});

function opened(t) {
  const calls = [];
  globalThis.window = { open: (...args) => calls.push(args) };
  t.after(() => { delete globalThis.window; });
  return calls;
}

const terminal = ({ selection = false, mouse = "none" } = {}) => ({ hasSelection: () => selection, modes: { mouseTrackingMode: mouse } });
const click = (init = {}) => ({ button: 0, shiftKey: false, ...init });

test("a plain click opens the address in a new tab without opener", (t) => {
  const calls = opened(t);
  terminalLinkHandler(terminal())(click(), "https://example.com/a");
  assert.deepEqual(calls, [["https://example.com/a", "_blank", "noopener,noreferrer"]]);
});

test("other buttons, a press that ended a selection and other schemes open nothing", (t) => {
  const calls = opened(t);
  terminalLinkHandler(terminal())(click({ button: 1 }), "https://example.com/a");
  terminalLinkHandler(terminal())(click({ button: 2 }), "https://example.com/a");
  terminalLinkHandler(terminal({ selection: true }))(click(), "https://example.com/a");
  terminalLinkHandler(terminal())(click(), "javascript:alert(1)");
  assert.deepEqual(calls, []);
});

test("a program that reports the mouse gets the click, unless Shift is held", (t) => {
  const calls = opened(t);
  terminalLinkHandler(terminal({ mouse: "vt200" }))(click(), "https://example.com/a");
  assert.equal(calls.length, 0);
  terminalLinkHandler(terminal({ mouse: "vt200" }))(click({ shiftKey: true }), "https://example.com/a");
  assert.equal(calls.length, 1);
});
