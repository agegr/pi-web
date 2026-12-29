import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { detectIndentUnit, editableText, indentEdit, plainTextHtml } = await jiti.import("./text-editor.ts");

function apply(value, edit) {
  return value.slice(0, edit.start) + edit.text + value.slice(edit.end);
}

test("the editor starts from the text without a BOM and with LF", () => {
  assert.equal(editableText("\uFEFFa\r\nb\r\n"), "a\nb\n");
  assert.equal(editableText("a\nb"), "a\nb");
});

test("a block is inserted as HTML with nothing left to parse", () => {
  assert.equal(plainTextHtml("  if (a < b && c) {\n    x = \"&lt;\";\n  }"), "  if (a &lt; b &amp;&amp; c) {\n    x = \"&amp;lt;\";\n  }");
  assert.doesNotMatch(plainTextHtml("</textarea><script>1</script><!-- -->"), /</);
});

test("the indent unit follows the file", () => {
  assert.equal(detectIndentUnit("a:\n  b: 1\n    c: 2\n"), "  ");
  assert.equal(detectIndentUnit("def f():\n    return 1\n"), "    ");
  assert.equal(detectIndentUnit("all:\n\tmake x\n\tmake y\n"), "\t");
  // A one-space run is alignment, not indentation.
  assert.equal(detectIndentUnit("/**\n * doc\n */\nfunction f() {\n    return 1;\n}\n"), "    ");
  assert.equal(detectIndentUnit("plain\ntext\n"), "  ");
});

test("Tab within a line replaces the selection with the unit", () => {
  const edit = indentEdit("ab", 1, 1, "  ", false);
  assert.equal(apply("ab", edit), "a  b");
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [3, 3]);
  assert.equal(apply("abc", indentEdit("abc", 1, 2, "\t", false)), "a\tc");
});

test("Tab over several lines indents each, skipping empty ones", () => {
  const value = "a\n\nb\nc";
  const edit = indentEdit(value, 0, 4, "  ", false);
  assert.equal(apply(value, edit), "  a\n\n  b\nc");
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [2, 8]);
});

test("a selection that ends at a line start leaves that line out", () => {
  const value = "a\nb\nc";
  assert.equal(apply(value, indentEdit(value, 0, 4, "  ", false)), "  a\n  b\nc");
});

test("Shift+Tab outdents the caret's line or the selected lines", () => {
  const value = "    a\n  b\nc";
  const one = indentEdit(value, 5, 5, "  ", true);
  assert.equal(apply(value, one), "  a\n  b\nc");
  assert.deepEqual([one.selectionStart, one.selectionEnd], [3, 3]);
  assert.equal(apply(value, indentEdit(value, 0, value.length, "  ", true)), "  a\nb\nc");
  assert.equal(apply("\tx", indentEdit("\tx", 1, 1, "  ", true)), "x");
  assert.equal(indentEdit("x\ny", 0, 3, "  ", true), null);
});
