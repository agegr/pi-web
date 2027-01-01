import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./extension-ui-focus.ts");
}

const classes = (...names) => ({ contains: (name) => names.includes(name) });

test("a composer counts as writing only while it holds text", async () => {
  const { isWritingIn } = await loadSubject();
  assert.equal(isWritingIn({ tagName: "TEXTAREA", value: "", classList: classes("chat-input-textarea") }), false);
  assert.equal(isWritingIn({ tagName: "TEXTAREA", value: "my next mess", classList: classes("chat-input-textarea") }), true);
  // An IME composition is already in the value.
  assert.equal(isWritingIn({ tagName: "TEXTAREA", value: "nihao", classList: classes("chat-input-textarea") }), true);
});

test("any other editable counts even when empty", async () => {
  const { isWritingIn } = await loadSubject();
  assert.equal(isWritingIn({ tagName: "TEXTAREA", value: "", classList: classes("xterm-helper-textarea") }), true);
  assert.equal(isWritingIn({ tagName: "INPUT", type: "text", value: "" }), true);
  assert.equal(isWritingIn({ tagName: "INPUT", type: "search", value: "" }), true);
  assert.equal(isWritingIn({ tagName: "DIV", isContentEditable: true }), true);
});

test("controls that take no text hand the focus over", async () => {
  const { isWritingIn } = await loadSubject();
  assert.equal(isWritingIn(null), false);
  assert.equal(isWritingIn({ tagName: "BODY", isContentEditable: false }), false);
  assert.equal(isWritingIn({ tagName: "BUTTON", isContentEditable: false }), false);
  assert.equal(isWritingIn({ tagName: "INPUT", type: "checkbox" }), false);
  assert.equal(isWritingIn({ tagName: "DIV", isContentEditable: false }), false);
});
