import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { buildQuotedSelection, isQuoteKey, quoteSeparator } = await createJiti(import.meta.url).import("./quoted-selection.ts");

test("selected message text becomes a markdown quote and a blank line", () => {
  assert.equal(
    buildQuotedSelection(" first line\nsecond line "),
    "> first line\n> second line\n\n",
  );
});

test("text from a file is headed by the file's path", () => {
  assert.equal(buildQuotedSelection("step one", "docs/plan.md"), "docs/plan.md:\n\n> step one\n\n");
});

test("a quote inserted into a draft starts a paragraph of its own", () => {
  assert.equal(quoteSeparator(""), "");
  assert.equal(quoteSeparator("  "), "");
  assert.equal(quoteSeparator("> first\n\nreply\n\n"), "");
  assert.equal(quoteSeparator("> first\n\nreply\n"), "\n");
  assert.equal(quoteSeparator("> first\n\nreply"), "\n\n");
});

test("Q alone quotes, outside any field", () => {
  const page = { closest: () => null };
  const field = { closest: (selector) => (selector.includes("textarea") ? {} : null) };
  const key = (overrides) => ({ key: "q", ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: page, ...overrides });
  assert.equal(isQuoteKey(key({})), true);
  assert.equal(isQuoteKey(key({ key: "Q" })), true, "Shift or Caps Lock still quotes");
  assert.equal(isQuoteKey(key({ target: null })), true);
  assert.equal(isQuoteKey(key({ key: "w" })), false);
  assert.equal(isQuoteKey(key({ metaKey: true })), false, "Cmd+Q stays the browser's");
  assert.equal(isQuoteKey(key({ ctrlKey: true })), false);
  assert.equal(isQuoteKey(key({ altKey: true })), false);
  assert.equal(isQuoteKey(key({ repeat: true })), false, "a held key quotes once");
  assert.equal(isQuoteKey(key({ target: field })), false, "typing q in a field stays typing");
});
