import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { getMarkdownListContinuation, getMarkdownListIndentEdit } = await createJiti(import.meta.url).import("./markdown-list-continuation.ts");

// One | marks the caret, two enclose a selection. Null leaves the edit to the browser.
function breakLine(input) {
  const start = input.indexOf("|");
  const end = Math.max(start, input.lastIndexOf("|") - 1);
  const value = input.replaceAll("|", "");
  const edit = getMarkdownListContinuation(value, start, end);
  if (!edit) return null;
  const next = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
  return next.slice(0, edit.caret) + "|" + next.slice(edit.caret);
}

// "|" marks the caret. Returns the text and caret after Tab, or null when the
// textarea should keep its native focus move.
function pressTab(input, direction = "indent") {
  const caret = input.indexOf("|");
  const value = input.slice(0, caret) + input.slice(caret + 1);
  const edit = getMarkdownListIndentEdit(value, caret, caret, direction);
  if (!edit) return null;
  const next = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
  return `${next.slice(0, edit.selectionStart)}|${next.slice(edit.selectionStart)}`;
}

// "[…]" marks a selection; returns the new text with "[" and "]" around it.
function pressTabOnSelection(input, direction) {
  const start = input.indexOf("[");
  const rest = input.slice(0, start) + input.slice(start + 1);
  const end = rest.indexOf("]");
  const value = rest.slice(0, end) + rest.slice(end + 1);
  const edit = getMarkdownListIndentEdit(value, start, end, direction);
  if (!edit) return null;
  const next = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
  return `${next.slice(0, edit.selectionStart)}[${next.slice(edit.selectionStart, edit.selectionEnd)}]${next.slice(edit.selectionEnd)}`;
}

test("continues ordered lists with the next number and the same delimiter", () => {
  assert.equal(breakLine("1. first|"), "1. first\n2. |");
  assert.equal(breakLine("1) first|"), "1) first\n2) |");
  assert.equal(breakLine("9. ninth|"), "9. ninth\n10. |");
  assert.equal(breakLine("09. ninth|"), "09. ninth\n10. |");
  assert.equal(breakLine("1.  wide gap|"), "1.  wide gap\n2.  |");
});

test("continues Chinese enumerations with or without a following space", () => {
  assert.equal(breakLine("1、第一项|"), "1、第一项\n2、|");
  assert.equal(breakLine("1、 第一项|"), "1、 第一项\n2、 |");
  assert.equal(breakLine("2020、2021年都有更新|"), null);
});

test("continues bullet and task lists", () => {
  assert.equal(breakLine("- apple|"), "- apple\n- |");
  assert.equal(breakLine("* apple|"), "* apple\n* |");
  assert.equal(breakLine("+ apple|"), "+ apple\n+ |");
  assert.equal(breakLine("- [x] done|"), "- [x] done\n- [ ] |");
  assert.equal(breakLine("- [ ] todo|"), "- [ ] todo\n- [ ] |");
  assert.equal(breakLine("1. [X] done|"), "1. [X] done\n2. [ ] |");
});

test("renumbers consecutive siblings, keeping nested lists and their indentation", () => {
  assert.equal(breakLine("1. parent\n   - child|"), "1. parent\n   - child\n   - |");
  assert.equal(breakLine("- a\n\t2. tabbed|"), "- a\n\t2. tabbed\n\t3. |");
  assert.equal(breakLine("1. one|\n2. two"), "1. one\n2. |\n3. two");
  assert.equal(breakLine("1. a|b\n2. c\n   1. child\n3. d"), "1. a\n2. |b\n3. c\n   1. child\n4. d");
  assert.equal(breakLine("1. a\n   1. b|\n   2. c\n2. d"), "1. a\n   1. b\n   2. |\n   3. c\n2. d");
});

test("keeps the original markers and stops at jumps, different lists and prose", () => {
  assert.equal(breakLine("08) a|\n09)  [X] b\n10) c"), "08) a\n09) |\n10)  [X] b\n11) c");
  assert.equal(breakLine("1、甲|\n2、乙\n7、丙"), "1、甲\n2、|\n3、乙\n7、丙");
  for (const tail of ["2) b", "1. b", "\n2. b", "text\n2. b", "```\n2. b\n```"]) {
    assert.equal(breakLine(`1. a|\n${tail}`), `1. a\n2. |\n${tail}`);
  }
});

test("clearing an empty item gives the following numbers back", () => {
  assert.equal(breakLine("1. a\n2. |\n3. b\n4. c"), "1. a\n|\n2. b\n3. c");
  assert.equal(breakLine("1. a\n2. |\n3. b\n7. c"), "1. a\n|\n2. b\n7. c");
  assert.equal(breakLine("- a\n- |\n- b"), "- a\n|\n- b");
});

test("moves text after the caret into the new item", () => {
  assert.equal(breakLine("1. first|second"), "1. first\n2. |second");
});

test("an empty item ends the list instead of adding another marker", () => {
  assert.equal(breakLine("1. first\n2. |"), "1. first\n|");
  assert.equal(breakLine("- a\n- |"), "- a\n|");
  assert.equal(breakLine("- a\n- [ ] |"), "- a\n|");
  assert.equal(breakLine("- a\n- [ ]|"), "- a\n|");
  assert.equal(breakLine("- a\n  -   |\nnext"), "- a\n|\nnext");
  assert.equal(breakLine("1、第一项\n2、|"), "1、第一项\n|");
});

test("leaves ordinary lines and non-list syntax to the native newline", () => {
  for (const input of [
    "plain text|",
    "-no space|",
    "**bold**|",
    "1.5 meters|",
    "2024.|",
    "---|",
    "* * *|",
    "- - -|",
    "#1. heading|",
    "",
  ]) {
    assert.equal(breakLine(input.includes("|") ? input : "|"), null, input);
  }
});

test("does not continue when the caret is inside the marker or before it", () => {
  assert.equal(breakLine("|1. first"), null);
  assert.equal(breakLine("1.| first"), null);
  assert.equal(breakLine("  |- nested"), null);
});

test("does not continue list-looking lines inside fenced code", () => {
  assert.equal(breakLine("```\n- not a list|"), null);
  assert.equal(breakLine("~~~md\n1. not a list|"), null);
  assert.equal(breakLine("````\n```\n- still code|"), null);
  assert.equal(breakLine("```\ncode\n```\n- list|"), "```\ncode\n```\n- list\n- |");
});

test("leaves selections to the native newline", () => {
  assert.equal(breakLine("1. |first|"), null);
});

test("Tab nests a list item one level, aligned under the item above", () => {
  assert.equal(pressTab("1. parent\n2. child|"), "1. parent\n   1. child|");
  assert.equal(pressTab("- parent\n- child|"), "- parent\n  - child|");
  assert.equal(pressTab("1) parent\n2) child|"), "1) parent\n   1) child|");
  assert.equal(pressTab("1、父项\n2、子项|"), "1、父项\n  1、子项|");
  assert.equal(pressTab("- a\n- [ ] b|"), "- a\n  - [ ] b|");
  assert.equal(pressTab("- a\n\t- b|"), "- a\n\t\t- b|");
});

test("Tab indents from anywhere in the item, including its marker", () => {
  assert.equal(pressTab("1.| first"), "   1.| first");
  assert.equal(pressTab("|- item"), "  |- item");
});

test("Shift+Tab moves an item back under the item above it", () => {
  assert.equal(pressTab("- a\n  - b\n    - c|", "outdent"), "- a\n  - b\n  - c|");
  assert.equal(pressTab("  - a|", "outdent"), "- a|");
  assert.equal(pressTab("- a|", "outdent"), null);
});

test("indenting an ordered list numbers the nested list from 1", () => {
  assert.equal(pressTab("1. a\n2. b|"), "1. a\n   1. b|");
  assert.equal(pressTab("1. a\n   1. b\n   2. c|"), "1. a\n   1. b\n      1. c|");
  assert.equal(pressTab("09. a\n10. b|"), "09. a\n    1. b|");
  assert.equal(pressTab("10. a\n11. b|"), "10. a\n    1. b|");
  assert.equal(pressTab("1. a\n05. b|"), "1. a\n   01. b|");
  assert.equal(pressTab("- a\n2. b|"), "- a\n  1. b|");
  // A parent whose marker is wider than this item's decides the columns.
  assert.equal(pressTab("1. a\n   - x\n1. b|"), "1. a\n   - x\n   1. b|");
  // Prose above ends the list, so there the item's own marker sets the width.
  assert.equal(pressTab("intro\n2. b|"), "intro\n   1. b|");
});

test("outdenting an ordered list counts on from the list above it", () => {
  assert.equal(pressTab("1. a\n   1. b|", "outdent"), "1. a\n2. b|");
  assert.equal(pressTab("1. a\n   1. b\n   2. c|", "outdent"), "1. a\n   1. b\n2. c|");
  assert.equal(pressTab("9. a\n   9. b|", "outdent"), "9. a\n10. b|");
  assert.equal(pressTab("   - bullet|", "outdent"), "- bullet|");
});

test("the numbers after the moved items count on as a line break would shift them", () => {
  assert.equal(pressTab("1. a\n2. b|\n3. c\n4. d"), "1. a\n   1. b|\n2. c\n3. d");
  assert.equal(pressTab("1. a\n   1. b|\n2. c", "outdent"), "1. a\n2. b|\n3. c");
  assert.equal(pressTab("1. a|\n2. b"), "   1. a|\n1. b");
  // A nested list keeps its own numbers; a jump, prose or another list stops the shift.
  assert.equal(pressTab("1. a\n2. b|\n   1. x\n3. c"), "1. a\n   1. b|\n   1. x\n2. c");
  assert.equal(pressTab("1. a\n2. b|\n7. c"), "1. a\n   1. b|\n7. c");
  assert.equal(pressTab("1. a\n2. b|\n3) c"), "1. a\n   1. b|\n3) c");
  assert.equal(pressTab("- a\n- b|\n- c"), "- a\n  - b|\n- c");
  assert.equal(pressTabOnSelection("[1. a\n2. b]\n3. c", "indent"), "   [1. a\n   2. b]\n1. c");
});

test("Tab and Shift+Tab move a numbered item with its children without mixing their numbers", () => {
  const original = "1. a\n2. b\n[3. c\n   1. child]\n4. d";
  const nested = "1. a\n2. b\n   [1. c\n      1. child]\n3. d";
  assert.equal(pressTabOnSelection(original, "indent"), nested);
  assert.equal(pressTabOnSelection(nested, "outdent"), original);
});

test("outdenting a subtree preserves the relative indent under a narrower bullet", () => {
  assert.equal(
    pressTabOnSelection("1. a\n   [1. b\n      - child\n        1. deep]\n2. c", "outdent"),
    "1. a\n[2. b\n   - child\n     1. deep]\n3. c",
  );
});

test("nested numbers and bullets leave the selected siblings' sequence intact", () => {
  assert.equal(
    pressTabOnSelection("1. a\n[2. b\n   07) child\n   - bullet\n3. c]\n4. d", "indent"),
    "1. a\n   [1. b\n      07) child\n      - bullet\n   2. c]\n2. d",
  );
});

test("a selected number below the one before it starts another list at 1", () => {
  assert.equal(pressTabOnSelection("[7) a\n1. b]", "indent"), "   [1) a\n   1. b]");
  assert.equal(pressTabOnSelection("1. a\n[7) b\n   - c\n1. d]", "indent"), "1. a\n   [1) b\n      - c\n   1. d]");
});

test("Tab edits every list item the selection touches", () => {
  assert.equal(pressTabOnSelection("[1. a\n1. b]", "indent"), "   [1. a\n   1. b]");
  assert.equal(pressTabOnSelection("[1. a\n   1. b]", "outdent"), "[1. a\n2. b]");
  assert.equal(pressTabOnSelection("[2. b\n3. c]", "indent"), "   [1. b\n   2. c]");
});

test("a selection ending at a line start leaves that line alone", () => {
  assert.equal(pressTabOnSelection("[1. a\n1. b]\nplain", "indent"), "   [1. a\n   1. b]\nplain");
});

test("a selection keeps the lines it covered", () => {
  const input = "[1. a\n1. b]";
  const start = input.indexOf("[");
  const rest = input.slice(0, start) + input.slice(start + 1);
  const end = rest.indexOf("]");
  const value = rest.slice(0, end) + rest.slice(end + 1);
  const edit = getMarkdownListIndentEdit(value, start, end, "indent");
  const next = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
  const selected = next.slice(edit.selectionStart, edit.selectionEnd);
  // The indentation grows inside the block; the lines the selection covers do not change.
  assert.deepEqual(
    selected.split("\n").map((line) => line.trimStart()),
    value.slice(start, end).split("\n"),
  );
});

test("Tab leaves everything that is not a list item to the native focus move", () => {
  for (const input of ["plain text|", "1.5 meters|", "2024.|", "---|", "# heading|", "|"]) {
    assert.equal(pressTab(input), null, input);
  }
  assert.equal(pressTabOnSelection("[- a\nplain]", "indent"), null);
});

test("a line that starts with a triple-backtick code span opens no fence", () => {
  const value = "```npm test``` runs these:\n- one";
  assert.deepEqual(getMarkdownListContinuation(value, value.length, value.length), {
    start: value.length, end: value.length, text: "\n- ", caret: value.length + 3,
  });
});

test("Tab ignores list-looking lines inside fenced code", () => {
  assert.equal(pressTab("```\n- not a list|"), null);
  assert.equal(pressTab("```\ncode\n```\n- list|"), "```\ncode\n```\n  - list|");
});

test("a fence in a list item or a quote holds its list-looking lines, and ends with its container", () => {
  for (const input of [
    "- ```sh|",
    "1. ~~~|",
    "- ```sh\n  - flag|",
    "1. ~~~\n   2. not a step|",
    "10. Run:\n    ```sh\n    - flag|",
    "1. a\n   - b\n     ```\n     - flag|",
  ]) {
    assert.equal(breakLine(input), null, input);
    assert.equal(pressTab(input), null, input);
  }
  // An item that opens a fence still counts in the numbering of the items below it, while a code span opens no fence.
  assert.equal(pressTab("1. ```sh\n   echo one\n   ```\n   1. nested|", "outdent"), "1. ```sh\n   echo one\n   ```\n2. nested|");
  assert.equal(pressTab("1. ```sh\n   echo one\n   ```\n2. second|\n3. third"), "1. ```sh\n   echo one\n   ```\n   1. second|\n2. third");
  assert.equal(breakLine("- ```npm test``` runs it|"), "- ```npm test``` runs it\n- |");
  // Leaving the item or the quote ends the fence, closed or not.
  assert.equal(breakLine("- step:\n  ```sh\n  echo hi\n\n- real item|"), "- step:\n  ```sh\n  echo hi\n\n- real item\n- |");
  assert.equal(breakLine("> ```\n> - x\n\n- real item|"), "> ```\n> - x\n\n- real item\n- |");
  assert.equal(pressTab("- step:\n  ```sh\n  echo hi\n\n- real item|"), "- step:\n  ```sh\n  echo hi\n\n  - real item|");
  assert.equal(breakLine("- step:\n  ```sh\n  - flag\n  ```\n- next|"), "- step:\n  ```sh\n  - flag\n  ```\n- next\n- |");
  // Four columns past the margin with no item above is indented code, not a fence.
  assert.equal(breakLine("    ```\n- list|"), "    ```\n- list\n- |");
});
